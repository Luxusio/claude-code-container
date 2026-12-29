import { cliSessionEvents } from "../presentation/cli.js";
import type { SessionEvents } from "../ports/events.js";
import { join } from "path";
import { locksDir } from "../../home-layout.js";
import { withSharedMutationLock, withSharedMutationLockAsync } from "@ccc/device-lab/device-lab-shared-state.js";
import { createNativeSessionClaims, ensureNativeSessionClaimsDirectory } from "../composition/session-claims.js";
import { armNativeSessionOwnership, assertNativeSessionOwnership, validateNativeSessionOwnership } from "../composition/session-ownership.js";
import { awaitsCleanupSuccessor, waitingSignalsHandled } from "../adapters/session-cleanup.js";
import { captureNativeSessionOwnership, nativeSessionOwnershipMatches, removeCapturedNativeSessionOwnership } from "../adapters/session-ownership.js";
import { createSessionAcquisition } from "../application/session-acquisition.js";
import { createSessionPublicationCoordinator } from "../application/session-publication-coordinator.js";
import type { SessionAcquisitionPorts, SessionAcquisitionRequest, SessionAcquisitionResult } from "../ports/session-acquisition.js";
import { getRuntimeInvocation, runWithNativeRuntimeInvocation } from "../../container-runtime.js";
import { namedContainerWait } from "../../runtime/domain/container-change-wait.js";
import type { NativeRuntimeInvocation } from "../../runtime/ports/container-runtime-invocation.js";
import type { SessionOwnershipHandle, SessionOwnershipReceipt } from "../ports/session-ownership.js";
import { createNativeSessionClaimObservationStore } from "../adapters/session-claim-observation.js";
import { currentSessionClaimAuthority } from "../domain/session-claim-observation.js";
import { CleanupResponsibilityIncomplete, sessionClaimPrefix } from "../domain/session-claims.js";
import { getProjectId } from "../../utils.js";
import {
    createNativeSessionCleanup,
} from "../composition/session-cleanup.js";

function containerLifecycleLock(containerPrefix: string): string {
    return join(locksDir(), `${containerPrefix}.container-lifecycle.guard`);
}

function containerSetupLock(containerPrefix: string): string {
    return join(locksDir(), `${containerPrefix}.container-setup.guard`);
}

function projectFamilyLifecycleLock(projectId: string): string {
    return join(locksDir(), `${projectId}.project-family-lifecycle.guard`);
}

function waitedFor<T>(lock: string, work: (lock: string) => T): T {
    try { return work(lock); } catch (error) { throw namedContainerWait(error, lock); }
}

async function waitedForAsync<T>(lock: string, work: (lock: string) => Promise<T>): Promise<T> {
    try { return await work(lock); } catch (error) { throw namedContainerWait(error, lock); }
}

function ensureLocksDirectory(): void {
    ensureNativeSessionClaimsDirectory();
}

export function withContainerLifecycleLock<T>(containerPrefix: string, operation: () => T): T {
    ensureLocksDirectory();
    return waitedFor(containerLifecycleLock(containerPrefix), lock => withSharedMutationLock(lock, operation, { waitMs: 180_000 }));
}

export function withProjectFamilyLifecycleLock<T>(projectId: string, operation: () => T): T {
    ensureLocksDirectory();
    return waitedFor(projectFamilyLifecycleLock(projectId), lock => withSharedMutationLock(lock, operation, { waitMs: 180_000 }));
}

export async function withProjectFamilyLifecycleLockAsync<T>(projectId: string, operation: () => Promise<T> | T): Promise<T> {
    ensureLocksDirectory();
    return waitedForAsync(projectFamilyLifecycleLock(projectId), lock => withSharedMutationLockAsync(lock, operation, { waitMs: 180_000 }));
}

export async function withContainerLifecycleLockAsync<T>(containerPrefix: string, operation: () => Promise<T> | T, waitMs = 180_000): Promise<T> {
    ensureLocksDirectory();
    return waitedForAsync(containerLifecycleLock(containerPrefix), lock => withSharedMutationLockAsync(lock, operation, { waitMs }));
}

export async function withContainerSetupLockAsync<T>(containerPrefix: string, operation: () => Promise<T> | T): Promise<T> {
    ensureLocksDirectory();
    return waitedForAsync(containerSetupLock(containerPrefix), lock => withSharedMutationLockAsync(lock, operation, { waitMs: 900_000 }));
}

const sessionClaims = createNativeSessionClaims((prefix, operation) =>
    withContainerLifecycleLock(prefix, operation),
);
/** The one session of this process, with its acquisition, receipts and cancellation handlers. */
export const cliSession = composeSession(cliSessionEvents);

function composeSession(events: SessionEvents) {
    const directClaims = new Map<string, { prefix: string; receipt: SessionOwnershipReceipt }>();

    function capturedRuntime(): NativeRuntimeInvocation {
        if (!capturedRuntimeInvocation) throw new Error("No captured native runtime invocation for session cleanup.");
        return capturedRuntimeInvocation;
    }

    const sessionCleanup = createNativeSessionCleanup(
        (prefix, operation) => withContainerLifecycleLock(prefix, () => {
            ownershipAuthorization?.();
            return operation();
        }),
        (prefix, ownPath, pinnedId) => sessionClaims.peerVetoesInHeldLifecycleLock(prefix, ownPath, pinnedId, capturedRuntime()),
        (path, settlement) => {
            const current = sessionCleanup.getCurrentSession();
            const receipt = capturedOwnership?.path === path ? capturedOwnership : directClaims.get(path)?.receipt;
            if (!receipt || !current.projectPath) throw new Error("Session cleanup lacks its captured ownership receipt.");
            sessionClaims.retireOwnedClaimInHeldLifecycleLock(receipt, {
                lockFile: path, projectPath: current.projectPath, profile: current.profile, toolName: current.toolName ?? undefined,
            }, capturedRuntime(), settlement);
            directClaims.delete(path);
            return undefined;
        },
        capturedRuntime,
    );

    let ownership: SessionOwnershipHandle | null = null;
    let armingOwnership = false;
    let acquiringOwnership = false;
    let acquisitionFailure: Error | null = null;
    let acquisitionCancellation: Error | null = null;
    type AcquisitionOutcome = { kind: "completed" } | { kind: "failed"; error: unknown; cancellation: Error | null };
    let acquisitionSettled: Promise<AcquisitionOutcome> = Promise.resolve({ kind: "completed" });
    let ownershipAuthorization: (() => void) | null = null;
    let capturedOwnership: SessionOwnershipReceipt | null = null;
    let capturedRuntimeInvocation: NativeRuntimeInvocation | null = null;
    let disposeSessionCleanupSignals: (() => void) | null = null;
    /** The cleanup of a signal waits for the guardian, and then ends this process. */
    let endedBySignal = false;

    function detachCleanup() {
        const dispose = disposeSessionCleanupSignals;
        disposeSessionCleanupSignals = null;
        dispose?.();
    }

    const sessionPublication = createSessionPublicationCoordinator({
        currentOwnership: () => ownership,
        prepareStandaloneUpdate(activeOwnership, containerId, enabled) {
            const current = sessionCleanup.getCurrentSession();
            // Cleanup may already have retired this claim while its outer guard returns.
            if (!current.lockFile) return;
            if (!current.projectPath) throw new Error("Session update lacks its captured project binding.");
            const prefix = sessionClaimPrefix(getProjectId(current.projectPath), current.profile);
            return withContainerLifecycleLock(prefix, () =>
                activeOwnership.prepareContainerUpdateInHeldLifecycleLock(containerId, enabled));
        },
        setCleanupEnabled: enabled => sessionCleanup.setSessionCleanupEnabled(enabled),
        setContainerId: containerId => sessionCleanup.setSessionContainerId(containerId),
    });

    function ownershipFailed(error: Error): void {
        if (acquiringOwnership) { acquisitionFailure = error; return; }
        events.ownershipLost(error);
    }

    async function armOwnershipInContext(rollback?: (binding: unknown, receipt: SessionOwnershipReceipt) => void, lifecycleLockHeld = false): Promise<number | undefined> {
        const current = sessionCleanup.getCurrentSession();
        if (!current.lockFile || !current.projectPath || ownership || armingOwnership) {
            throw new Error("Cannot arm host session ownership without a unique current session.");
        }
        if (!capturedRuntimeInvocation) throw new Error("Cannot arm host session ownership without a captured native runtime invocation.");
        armingOwnership = true;
        if (!ownershipAuthorization) {
            ownershipAuthorization = () => { throw new Error("Host session ownership was not established."); };
        }
        try {
            if (capturedOwnership) ownershipAuthorization();
            ownership = await armNativeSessionOwnership({
                lockFile: current.lockFile, projectPath: current.projectPath,
                profile: current.profile, toolName: current.toolName ?? undefined,
            }, ownershipFailed, {
                runtimeInvocation: capturedRuntimeInvocation,
                onCaptured: (receipt) => {
                    if (capturedOwnership) ownershipAuthorization!();
                    else {
                        const captured = Object.freeze({ ...receipt });
                        capturedOwnership = captured;
                        ownershipAuthorization = () => assertNativeSessionOwnership(captured);
                    }
                },
                rollback,
                lifecycleLockHeld,
            });
            return ownership.pid;
        } catch (error) {
            ownershipAuthorization = () => { throw error; };
            throw error;
        } finally {
            armingOwnership = false;
        }
    }

    async function armSessionOwnership(): Promise<number | undefined> {
        if (acquiringOwnership) throw new Error("Host session ownership is already being acquired.");
        return armOwnershipInContext();
    }

    async function acquireHostSessionOwnership(
        request: SessionAcquisitionRequest,
        inspectExisting: SessionAcquisitionPorts["inspectExisting"],
    ): Promise<SessionAcquisitionResult> {
        if (ownership || armingOwnership || acquiringOwnership || sessionCleanup.getCurrentSession().lockFile) {
            throw new Error("Host session ownership is already being acquired.");
        }
        const runtimeInvocation = getRuntimeInvocation();
        acquiringOwnership = true;
        acquisitionFailure = null;
        acquisitionCancellation = null;
        let settleAcquisition!: (outcome: AcquisitionOutcome) => void;
        let acquisitionOutcome: AcquisitionOutcome = { kind: "completed" };
        let acquisitionRolledBack = false;
        acquisitionSettled = new Promise<AcquisitionOutcome>((resolve) => { settleAcquisition = resolve; });
        const checkCancelled = () => {
            if (acquisitionCancellation) throw acquisitionCancellation;
        };
        // This closure is confined to acquisition, before startup can be entered.
        // It is never inferred from an absent observation during later recovery.
        // A failed arming already calls it. The rollback that follows then only has the state left to clear.
        let reservationRemoved = false;
        const rollbackOwn = (_binding: unknown, receipt: SessionOwnershipReceipt) => {
            if (reservationRemoved) return;
            if (!nativeSessionOwnershipMatches(receipt)) throw new Error("Unarmed session reservation was replaced before rollback.");
            const current = sessionCleanup.getCurrentSession();
            const store = createNativeSessionClaimObservationStore();
            const prefix = sessionClaimPrefix(request.projectId, request.profile);
            let observation;
            try { observation = store.read(receipt, { prefix }); }
            catch { /* Unreferenced auxiliary files are preserved; this acquisition never entered startup. */ }
            if (observation && (currentSessionClaimAuthority(observation.observation)
                || observation.observation.pending?.kind === "startup")) {
                throw new Error("Session reservation acquired a cleanup responsibility before rollback.");
            }
            if (current.lockFile !== receipt.path) throw new Error("Session reservation changed before rollback.");
            removeCapturedNativeSessionOwnership(receipt);
            reservationRemoved = true;
            if (observation) {
                try { store.retire(observation); } catch { /* Main retirement is already complete; never reopen its claim. */ }
            }
        };
        try {
            const acquired = await runWithNativeRuntimeInvocation(runtimeInvocation, () => createSessionAcquisition({
                withLifecycleLock: withContainerLifecycleLockAsync,
                recoverPredecessors(prefix) {
                    sessionClaims.recoverPredecessorsInHeldLifecycleLock(prefix);
                },
                reserve: sessionClaims.reserveSessionLockInHeldLifecycleLock,
                initializeCapture(binding, lockFile) {
                    sessionCleanup.clearSession();
                    capturedRuntimeInvocation = runtimeInvocation;
                    sessionCleanup.setSession(lockFile, binding.projectPath, binding.profile, binding.toolName);
                    sessionPublication.beginCapture(false);
                    ownershipAuthorization = () => { throw new Error("Host session ownership was not established."); };
                    const receipt = captureNativeSessionOwnership(lockFile);
                    validateNativeSessionOwnership({ ...binding, lockFile }, receipt, process.pid);
                    const captured = Object.freeze({ ...receipt });
                    capturedOwnership = captured;
                    ownershipAuthorization = () => assertNativeSessionOwnership(captured);
                    setupSignalHandlers();
                },
                inspectExisting,
                async arm() {
                    await armOwnershipInContext(rollbackOwn, true);
                    if (acquisitionFailure) throw acquisitionFailure;
                },
                async acknowledge(id, runtime) {
                    if (runtime !== runtimeInvocation.runtime) throw new Error("Existing session container runtime does not match its captured invocation.");
                    if (!await ownership!.updateContainerInHeldLifecycleLock(id, false)) {
                        throw new Error("Existing session ownership acknowledgement was superseded.");
                    }
                    sessionPublication.captureAcknowledgedContainer(id);
                },
                reconcileForeign(prefix, lockFile) {
                    if (acquisitionFailure) throw acquisitionFailure;
                    return sessionClaims.reconcileForeignClaimsInHeldLifecycleLock(prefix, lockFile);
                },
                async rollback() {
                    try {
                        if (capturedOwnership) rollbackOwn(undefined, capturedOwnership);
                    } catch (error) {
                        ownershipAuthorization = () => { throw error; };
                        throw error;
                    }
                    const previous = ownership;
                    ownership = null;
                    sessionCleanup.clearSession();
                    ownershipAuthorization = null;
                    capturedOwnership = null;
                    capturedRuntimeInvocation = null;
                    sessionPublication.retire();
                    if (previous) await previous.release();
                    acquisitionRolledBack = true;
                    // This session was perhaps the last one. If that fails, the duty stays, and the user hears why the session did not start.
                    try { sessionClaims.settleLeftDutiesInHeldLifecycleLock(sessionClaimPrefix(request.projectId, request.profile)); }
                    catch { /* The next one does it. */ }
                },
            }).run(request, checkCancelled));
            if (acquisitionFailure) throw acquisitionFailure;
            return acquired;
        } catch (error) {
            const failure = error === acquisitionCancellation && acquisitionFailure
                ? new AggregateError([error, acquisitionFailure], "Session cancellation and ownership monitoring failed.", { cause: error })
                : error;
            acquisitionOutcome = { kind: "failed", error: failure, cancellation: acquisitionCancellation };
            throw failure;
        } finally {
            acquiringOwnership = false;
            acquisitionFailure = null;
            acquisitionCancellation = null;
            try {
                if (acquisitionRolledBack) detachCleanup();
            } catch (error) {
                if (acquisitionOutcome.kind === "failed") {
                    throw new AggregateError([acquisitionOutcome.error, error], "Session acquisition and cleanup disposal failed.", { cause: acquisitionOutcome.error });
                }
                throw error;
            } finally {
                settleAcquisition(acquisitionOutcome);
            }
        }
    }

    /** A signal that came while a program held this process ends the session here, before anything is taken from what that program answered. */
    async function confirmSessionOwnership(): Promise<void> {
        await waitingSignalsHandled();
        await sessionPublication.confirm();
        if (endedBySignal) await new Promise<never>(() => undefined);
    }

    function setSession(lockFile: string, projectPath: string, profile?: string, toolName?: string): void {
        if (ownership || armingOwnership || acquiringOwnership || ownershipAuthorization) {
            throw new Error("Cannot replace an owned host session before cleanup.");
        }
        const runtimeInvocation = getRuntimeInvocation();
        const direct = directClaims.get(lockFile);
        const receipt = direct?.receipt ?? Object.freeze(captureNativeSessionOwnership(lockFile));
        if (direct) assertNativeSessionOwnership(receipt);
        validateNativeSessionOwnership({ lockFile, projectPath, profile, toolName }, receipt, process.pid);
        sessionCleanup.setSession(lockFile, projectPath, profile, toolName);
        capturedRuntimeInvocation = runtimeInvocation;
        sessionPublication.beginCapture(true);
        ownershipAuthorization = () => assertNativeSessionOwnership(receipt);
        capturedOwnership = receipt;
    }

    /** Capture and shutdown authorization are separate; a failed join only drops its claim. */
    function setSessionCleanupEnabled(enabled: boolean): void {
        if (typeof enabled !== "boolean") throw new TypeError("Invalid session cleanup authorization.");
        if (acquiringOwnership) throw new Error("Cannot update host session ownership during acquisition.");
        sessionPublication.setCleanupEnabled(enabled);
    }

    function beginSessionStartupInHeldLifecycleLock(): void {
        if (!ownership || acquiringOwnership) throw new Error("Session startup requires an armed ownership guardian.");
        sessionPublication.beginStartupInHeldLifecycleLock(ownership);
    }

    function withdrawSessionStartupInHeldLifecycleLock(): void {
        if (!ownership || acquiringOwnership) throw new Error("Session startup requires an armed ownership guardian.");
        sessionPublication.withdrawStartupInHeldLifecycleLock(ownership);
    }

    function recordSessionOwnStartInHeldLifecycleLock(containerId: string): void {
        if (!ownership || acquiringOwnership) throw new Error("Session start requires an armed ownership guardian.");
        sessionPublication.recordOwnStartInHeldLifecycleLock(ownership, containerId);
    }

    function publishSessionReadyInHeldLifecycleLock(containerId: string, handoff: { startedByInvocation: boolean }): void {
        if (!ownership || acquiringOwnership) throw new Error("Session readiness requires an armed ownership guardian.");
        sessionPublication.publishReadyInHeldLifecycleLock(ownership, containerId, handoff);
    }

    function setSessionContainerId(containerId: string | null): void {
        if (acquiringOwnership) throw new Error("Cannot update host session ownership during acquisition.");
        sessionPublication.setContainerId(containerId);
    }

    /** Existing exact claim receipt; callers cannot manufacture a basename exclusion. */
    function getCurrentSessionOwnershipReceipt(): SessionOwnershipReceipt | undefined {
        return capturedOwnership ?? undefined;
    }

    function getCurrentSession(): { lockFile: string | null; projectPath: string | null; profile?: string; toolName: string | null } {
        return sessionCleanup.getCurrentSession();
    }

    function clearSession(): void {
        if (armingOwnership || acquiringOwnership) throw new Error("Cannot clear host session ownership during acquisition.");
        if (ownership) cleanupSession();
        sessionCleanup.clearSession();
        sessionPublication.beginCapture(true);
        ownershipAuthorization = null;
        capturedOwnership = null;
        capturedRuntimeInvocation = null;
        detachCleanup();
    }

    function createSessionLock(projectId: string, profile?: string): string {
        const prefix = sessionClaimPrefix(projectId, profile);
        return withContainerLifecycleLock(prefix, () => {
            const path = sessionClaims.createSessionLockInHeldLifecycleLock(projectId, profile);
            directClaims.set(path, { prefix, receipt: Object.freeze(captureNativeSessionOwnership(path)) });
            return path;
        });
    }

    function removeSessionLock(lockFile: string): void {
        const claim = directClaims.get(lockFile);
        if (!claim) throw new Error("Session claim removal lacks its original direct-claim receipt.");
        withContainerLifecycleLock(claim.prefix, () => removeSessionLockInHeldLifecycleLock(lockFile));
    }

    function removeSessionLockInHeldLifecycleLock(lockFile: string): void {
        const claim = directClaims.get(lockFile);
        if (!claim) throw new Error("Session claim removal lacks its original direct-claim receipt.");
        removeCapturedNativeSessionOwnership(claim.receipt);
        directClaims.delete(lockFile);
    }

    /**
     * Get active sessions for a container prefix.
     * containerPrefix is the full container name without trailing "--".
     * For non-profile containers (e.g. "projectId"), only returns files that match
     * `${containerPrefix}--<sessionId>.lock` and do NOT contain "--p--" after the prefix.
     * For profile containers (e.g. "projectId--p--work"), returns files that match
     * `${containerPrefix}--<sessionId>.lock`.
     */
    function getActiveSessionsForContainer(
        containerPrefix: string,
        currentLockFile?: string,
    ): string[] {
        return sessionClaims.getActiveSessionsForContainer(containerPrefix, currentLockFile);
    }

    function getSessionsHoldingContainer(containerPrefix: string, currentLockFile: string): string[] {
        return sessionClaims.getSessionsHoldingContainer(containerPrefix, currentLockFile);
    }

    function observeActiveSessionsForContainer(
        containerPrefix: string,
        currentLockFile?: string,
    ): string[] {
        return sessionClaims.observeActiveSessionsForContainer(containerPrefix, currentLockFile);
    }

    /** Return raw claims, or first remove those of ended processes when a project is named. */
    function getSessionLockClaimsForContainer(containerPrefix: string, recovery?: {
        projectPath: string;
        profile?: string;
    }): string[] {
        if (!recovery) return sessionClaims.getSessionLockClaimsForContainer(containerPrefix);
        if (sessionClaimPrefix(getProjectId(recovery.projectPath), recovery.profile) !== containerPrefix) {
            throw new Error("Session reconciliation project/profile does not match its lifecycle guard.");
        }
        const result = sessionClaims.reconcileSessionClaimsInHeldLifecycleLock(containerPrefix);
        if (result.error) console.warn(`[ccc] ${result.error.message}`);
        return result.claims;
    }

    function getSessionLockClaimsForProjectFamily(projectId: string): string[] {
        return sessionClaims.getSessionLockClaimsForProjectFamily(projectId);
    }

    /**
     * Return every live session for one project path, including all profile
     * containers. This broader query is reserved for removing the project path.
     */
    function getActiveSessionsForProjectFamily(projectId: string): string[] {
        return sessionClaims.getActiveSessionsForProjectFamily(projectId);
    }

    function hasOtherActiveSessions(
        containerPrefix: string,
        currentLockFile: string,
    ): boolean {
        return sessionClaims.hasOtherActiveSessions(containerPrefix, currentLockFile);
    }

    function hasOtherSessionClaims(
        containerPrefix: string,
        currentLockFile: string,
    ): boolean {
        return sessionClaims.hasOtherSessionClaims(containerPrefix, currentLockFile);
    }

    /**
     * Atomically prove replacement is currently allowed, then require that no
     * foreign ownership claim exists before destructive replacement. Session
     * creation takes the same lock, so a new CCC process cannot appear between
     * the final check and stop/rm.
     */
    function recreateContainerWithoutInterruptingSessions(
        containerPrefix: string,
        currentLockFile: string,
        recreate: () => void,
        replacementAllowed: () => boolean = () => true,
    ): boolean {
        return sessionClaims.recreateContainerWithoutInterruptingSessions(
            containerPrefix, currentLockFile, recreate, () => {
                if (!replacementAllowed()) return false;
                const direct = directClaims.get(currentLockFile);
                if (direct) return direct.prefix === containerPrefix && nativeSessionOwnershipMatches(direct.receipt);
                if (capturedOwnership?.path === currentLockFile) {
                    const current = sessionCleanup.getCurrentSession();
                    return !!current.projectPath && sessionClaimPrefix(getProjectId(current.projectPath), current.profile) === containerPrefix
                        && nativeSessionOwnershipMatches(capturedOwnership);
                }
                return true;
            },
        );
    }

    /** A shell that was just opened in the page may still get the process that takes this duty over. */
    function settleSession(): void {
        for (const end = Date.now() + 8000; ;) {
            const { lockFile, projectPath, profile } = sessionCleanup.getCurrentSession();
            // Asked after the cleanup, which checks what the identity of the folder stands for.
            const prefix = () => projectPath ? sessionClaimPrefix(getProjectId(projectPath), profile) : undefined;
            try {
                sessionCleanup.cleanupSession();
                const own = prefix();
                if (own !== undefined) sessionClaims.settleLeftDuties(own);
                return;
            } catch (error) {
                if (Date.now() > end || !lockFile || !(error instanceof CleanupResponsibilityIncomplete)) throw error;
                const own = prefix();
                if (own === undefined || !getActiveSessionsForContainer(own).some(name => awaitsCleanupSuccessor(join(locksDir(), name)))) throw error;
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
            }
        }
    }

    function cleanupSession(): void {
        if (acquiringOwnership) throw new Error("Cannot clean up host session ownership during acquisition.");
        if (armingOwnership) throw new Error("Cannot clean up host session ownership while its guardian is arming.");
        if (capturedRuntimeInvocation) runWithNativeRuntimeInvocation(capturedRuntimeInvocation, settleSession);
        else settleSession();
        if (!sessionCleanup.getCurrentSession().lockFile) {
            const previous = ownership;
            ownership = null;
            sessionPublication.retire();
            ownershipAuthorization = null;
            capturedOwnership = null;
            capturedRuntimeInvocation = null;
            try { detachCleanup(); }
            finally { if (previous) void previous.release().catch(() => undefined); }
        }
    }

    // Setup signal handlers for cleanup
    function setupSignalHandlers(): void {
        detachCleanup();
        const runtimeInvocation = capturedRuntimeInvocation;
        const cleanup = () => {
            if (!acquiringOwnership) {
                const unanswered = sessionPublication.unanswered();
                if (!unanswered) return cleanupSession();
                endedBySignal = true;
                return unanswered.then(cleanupSession);
            }
            acquisitionCancellation ??= new Error("Host session ownership acquisition cancelled by signal.");
            return acquisitionSettled.then((outcome) => {
                const failed = outcome.kind === "failed" && outcome.error !== outcome.cancellation;
                try { cleanupSession(); }
                catch (cleanupError) {
                    if (failed && outcome.kind === "failed") {
                        throw new AggregateError([outcome.error, cleanupError], "Session acquisition and signal cleanup failed.", { cause: outcome.error });
                    }
                    throw cleanupError;
                }
                if (failed && outcome.kind === "failed") throw outcome.error;
            });
        };
        disposeSessionCleanupSignals = events.registerCleanup(() => runtimeInvocation
            ? runWithNativeRuntimeInvocation(runtimeInvocation, cleanup)
            : cleanup());
    }

    return {
        armSessionOwnership,
        acquireHostSessionOwnership,
        confirmSessionOwnership,
        setSession,
        setSessionCleanupEnabled,
        beginSessionStartupInHeldLifecycleLock,
        withdrawSessionStartupInHeldLifecycleLock,
        recordSessionOwnStartInHeldLifecycleLock,
        publishSessionReadyInHeldLifecycleLock,
        setSessionContainerId,
        getCurrentSessionOwnershipReceipt,
        getCurrentSession,
        clearSession,
        createSessionLock,
        removeSessionLock,
        removeSessionLockInHeldLifecycleLock,
        getActiveSessionsForContainer,
        getSessionsHoldingContainer,
        observeActiveSessionsForContainer,
        getSessionLockClaimsForContainer,
        getSessionLockClaimsForProjectFamily,
        getActiveSessionsForProjectFamily,
        hasOtherActiveSessions,
        hasOtherSessionClaims,
        recreateContainerWithoutInterruptingSessions,
        cleanupSession,
        setupSignalHandlers,
    };
}
