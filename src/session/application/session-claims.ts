import { CleanupResponsibilityIncomplete, encodeSessionClaim, sessionClaimName, sessionClaimPrefix, sessionLockClaimsForContainer,
    sessionLockClaimsForProjectFamily } from "../domain/session-claims.js";
import { canTransferSessionClaimObligation, currentSessionClaimAuthority, sessionClaimPeerVetoes } from "../domain/session-claim-observation.js";
import type { SessionClaimRuntimeEquality } from "../domain/session-claim-observation.js";
import { isUnfinishedClaim, sessionLockOwner, type SessionLockLiveness, type SessionLockOwner } from "../domain/session-lock.js";
import { withoutProxyLogins } from "../../runtime/domain/proxy-login.js";
import type { NativeRuntimeInvocation } from "../../runtime/ports/index.js";
import type { SessionClaimObservationSnapshot } from "../ports/session-claim-observation.js";
import type { LeftDuty, SessionClaimsPorts, SessionClaimResponsibilityPorts } from "../ports/session-claims.js";
import type { SessionCleanupPeerVetoes, SessionCleanupSettlement } from "../ports/session-cleanup.js";
import type { SessionOwnershipBinding, SessionOwnershipReceipt } from "../ports/session-ownership.js";

/** So long later sessions try again to stop a container that an earlier one left. */
const dutyPatience = 24 * 3600_000;
const incomplete = (detail: string, cause?: unknown) => new CleanupResponsibilityIncomplete(detail, cause);

function sameRuntime(left: NativeRuntimeInvocation, right: NativeRuntimeInvocation): boolean {
    // Both values have passed the native decoder. The absolute executable and
    // closed Docker local transport are replayed with explicit config/host/TLS
    // flags, so selector capture differences do not select a different engine.
    if (left.version !== right.version || left.runtime !== right.runtime || left.executable !== right.executable
        || JSON.stringify(left.transport) !== JSON.stringify(right.transport)) return false;
    return left.runtime === "docker" && left.transport.kind === "docker" && /^(?:unix|npipe):/i.test(left.transport.host)
        || JSON.stringify(withoutProxyLogins(left.selectors)) === JSON.stringify(withoutProxyLogins(right.selectors));
}

interface ObservedClaim {
    name: string;
    content: string | null;
    owner: SessionLockOwner | null;
    receipt: SessionOwnershipReceipt | null;
    snapshot: SessionClaimObservationSnapshot | null;
    parent: SessionLockLiveness;
    guardian: SessionLockLiveness;
}

export function createSessionClaims(ports: SessionClaimsPorts) {
    for (const name of ["ensureDirectory", "listEntries", "claimPath", "claimName", "readClaim", "writeClaim",
        "removeClaim", "createId", "currentPid", "startToken", "observeOwners", "classify", "withLifecycleLock"] as const) {
        if (typeof ports?.[name] !== "function") throw new TypeError(`Session claims requires a callable ${name} port.`);
    }

    function responsibility(): SessionClaimResponsibilityPorts {
        if (!ports.responsibility) throw incomplete("Qualified claim recovery is unavailable.");
        return ports.responsibility;
    }

    function getSessionLockClaimsForContainer(prefix: string): string[] {
        ports.ensureDirectory();
        return sessionLockClaimsForContainer(ports.listEntries(), prefix);
    }

    function getSessionLockClaimsForProjectFamily(projectId: string): string[] {
        ports.ensureDirectory();
        return sessionLockClaimsForProjectFamily(ports.listEntries(), projectId);
    }

    function observeClaims(prefix: string, names = getSessionLockClaimsForContainer(prefix), includeResponsibility = true): ObservedClaim[] {
        const qualified = ports.responsibility;
        const claims = names.map(name => {
            let content: string | null = null;
            let receipt: SessionOwnershipReceipt | null = null;
            let snapshot: SessionClaimObservationSnapshot | null = null;
            try {
                if (qualified) ({ content, receipt } = qualified.captureClaim(name));
                else content = ports.readClaim(name);
            } catch { /* Unreadable and replaced records remain protective. */ }
            const owner = content === null ? null : sessionLockOwner(content);
            if (includeResponsibility && qualified && receipt && owner?.ownershipKind === "monitored") {
                try { snapshot = qualified.observationStore.read(receipt, { prefix }); }
                catch { /* Historical sidecars do not establish parent liveness. */ }
            }
            return { name, content, owner, receipt, snapshot, parent: "unknown" as SessionLockLiveness,
                guardian: "unknown" as SessionLockLiveness };
        });
        const owners = ports.observeOwners(claims.flatMap(item => [
            ...(item.owner ? [item.owner.pid] : []),
            ...(item.snapshot ? [item.snapshot.observation.guardian.pid] : []),
        ]));
        for (const item of claims) {
            try {
                if (item.content !== null && item.owner) item.parent = ports.classify(item.content, owners);
                if (item.snapshot) {
                    const guardian = item.snapshot.observation.guardian;
                    item.guardian = ports.classify(encodeSessionClaim(guardian.pid, guardian.startToken), owners);
                }
            } catch { /* Unknown liveness grants no retirement authority. */ }
        }
        return claims;
    }

    /** Before the record of an ended session goes. Without it nobody knows this duty, and the guardian of that session does nothing any more. */
    function noteDutyInHeldLifecycleLock(prefix: string, receipt: SessionOwnershipReceipt): void {
        let snapshot: SessionClaimObservationSnapshot | null = null;
        try { snapshot = responsibility().observationStore.read(receipt, { prefix }); }
        catch { /* Damaged history proves no duty. */ }
        const authority = snapshot && currentSessionClaimAuthority(snapshot.observation);
        if (authority) leaveDutyInHeldLifecycleLock(snapshot!, authority.containerId);
    }

    /** The duties of earlier sessions without the one for this container. */
    function otherDuties(prefix: string, containerId: string, runtimeInvocation: NativeRuntimeInvocation): LeftDuty[] {
        return responsibility().leftDuties.read(prefix).filter(duty => duty.containerId !== containerId || !sameRuntime(duty.runtimeInvocation, runtimeInvocation));
    }

    function leaveDutyInHeldLifecycleLock({ observation, runtimeInvocation }: SessionClaimObservationSnapshot, containerId: string): void {
        const { prefix, projectPath, profile } = observation.binding;
        responsibility().leftDuties.write(prefix, [...otherDuties(prefix, containerId, runtimeInvocation),
            { containerId, runtimeInvocation, projectPath, ...(profile === undefined ? {} : { profile }) }]);
    }

    function pruneStaleClaimsInHeldLifecycleLock(prefix: string, ownPath?: string): CleanupResponsibilityIncomplete[] {
        const native = responsibility();
        const failures: CleanupResponsibilityIncomplete[] = [];
        for (const item of observeClaims(prefix, undefined, false)) {
            if (item.receipt === null) {
                try { if (isUnfinishedClaim(ports.readClaim(item.name))) native.retireUnfinishedClaim(item.name); }
                catch { /* Unreadable records remain protective. */ }
            }
            if (item.receipt?.path === ownPath || item.parent !== "stale" || !item.owner || !item.receipt) continue;
            try {
                // A disk record is only a hint. Capture its current main file and
                // recheck the process generation immediately before exact removal.
                // Neither old sidecars nor a still-running guardian keep a dead
                // parent's session alive, and reconciliation never stops a container.
                const current = native.captureClaim(item.name);
                const owner = sessionLockOwner(current.content);
                if (!owner || JSON.stringify(current.receipt) !== JSON.stringify(item.receipt)) continue;
                const owners = ports.observeOwners([owner.pid]);
                if (ports.classify(current.content, owners) !== "stale" || !native.matchesClaim(current.receipt)) continue;
                noteDutyInHeldLifecycleLock(prefix, current.receipt);
                if (native.retireStaleClaim) native.retireStaleClaim(current.receipt);
                else native.retireClaim(current.receipt);
            } catch (error) {
                // Another participant may have completed this exact retirement.
                // Preserve real I/O failures and any replacement still at the name.
                if (getSessionLockClaimsForContainer(prefix).includes(item.name)) {
                    failures.push(incomplete(`${JSON.stringify(item.name.slice(0, 180))}: stale session record removal failed`, error));
                }
            }
        }
        return failures;
    }

    function observedActive(names: string[], prefix?: string): string[] {
        // Queries are read-only. A positively dead parent is never a live
        // session; malformed records and unobservable generations stay protective.
        return observeClaims(prefix ?? "", names, false).filter(item => item.parent !== "stale").map(item => item.name);
    }

    function getActiveSessionsForContainer(prefix: string, _currentLockFile?: string): string[] {
        return observedActive(getSessionLockClaimsForContainer(prefix), prefix);
    }

    /** Without the sessions that only wait: they hold no container, and find whatever is there once the locks are free. `currentLockFile`
     *  always counts. Outside the lifecycle lock a session may be about to start one: then this is only a hint. */
    function getSessionsHoldingContainer(prefix: string, currentLockFile: string): string[] {
        return observeClaims(prefix).filter(item => item.parent !== "stale"
            && (item.name === ports.claimName(currentLockFile) || !item.snapshot || !noObligation(item.snapshot))).map(item => item.name);
    }

    function getActiveSessionsForProjectFamily(projectId: string): string[] {
        return observedActive(getSessionLockClaimsForProjectFamily(projectId));
    }

    function hasOtherActiveSessions(prefix: string, currentLockFile: string): boolean {
        return getActiveSessionsForContainer(prefix).some(name => name !== ports.claimName(currentLockFile));
    }

    function hasOtherSessionClaims(prefix: string, currentLockFile: string): boolean {
        return getSessionLockClaimsForContainer(prefix).some(name => name !== ports.claimName(currentLockFile));
    }

    function noObligation(snapshot: SessionClaimObservationSnapshot): boolean {
        const observation = snapshot.observation;
        const acknowledged = observation.lastAcknowledged;
        if (observation.pending !== null || observation.ownStarted !== null) return false;
        if (acknowledged === null) return true;
        return observation.registration === "ready"
            && acknowledged.generation === observation.generation && !acknowledged.cleanupEnabled;
    }

    function qualifiedSnapshot(receipt: SessionOwnershipReceipt, binding: SessionOwnershipBinding,
        runtimeInvocation?: NativeRuntimeInvocation): SessionClaimObservationSnapshot {
        const native = responsibility();
        if (!native.matchesClaim(receipt)) throw incomplete("The captured main claim is absent or replaced.");
        const prefix = sessionClaimPrefix(native.projectId(binding.projectPath), binding.profile);
        const snapshot = native.observationStore.read(receipt, { ...binding, prefix });
        if (!snapshot || (runtimeInvocation && !sameRuntime(snapshot.runtimeInvocation, runtimeInvocation))) {
            throw incomplete("The captured cleanup observation or runtime is unavailable or different.");
        }
        return snapshot;
    }

    function transferRecipient(own: ObservedClaim, claims: ObservedClaim[], pinnedId: string,
        runtimeInvocation: NativeRuntimeInvocation): { snapshot: SessionClaimObservationSnapshot; preparing: boolean } | null {
        const source = own.snapshot;
        if (!source || currentSessionClaimAuthority(source.observation)?.containerId !== pinnedId
            || !sameRuntime(source.runtimeInvocation, runtimeInvocation)) return null;
        const sameCapturedRuntime = qualifiedRuntimeEquality(claims.flatMap(peer => peer.snapshot ? [peer.snapshot] : []));
        const others = claims.filter(peer => peer !== own && peer.snapshot);
        for (const preparing of [false, true]) {
            const continuing = others.find(peer => (preparing || sameRuntime(peer.snapshot!.runtimeInvocation, runtimeInvocation))
                && canTransferSessionClaimObligation(source.observation, peer.snapshot!.observation, sameCapturedRuntime, preparing)
                && (peer.parent === "active" || !preparing && peer.guardian === "active"));
            if (continuing) return { snapshot: continuing.snapshot!, preparing };
        }
        return null;
    }

    function qualifiedRuntimeEquality(snapshots: readonly SessionClaimObservationSnapshot[]): SessionClaimRuntimeEquality {
        const native = responsibility();
        return (from, to) => {
            const source = snapshots.find(snapshot => snapshot.observation === from);
            const target = snapshots.find(snapshot => snapshot.observation === to);
            return !!source && !!target && native.observationStore.matches(source) && native.observationStore.matches(target)
                && sameRuntime(source.runtimeInvocation, target.runtimeInvocation);
        };
    }

    function peerVetoesInHeldLifecycleLock(prefix: string, ownPath: string, pinnedId: string | null,
        runtimeInvocation: NativeRuntimeInvocation): SessionCleanupPeerVetoes {
        return observePeersInHeldLifecycleLock(prefix, ownPath, pinnedId, runtimeInvocation).vetoes;
    }

    /** `preparing`: the one that goes on cannot stop the container yet. */
    function observePeersInHeldLifecycleLock(prefix: string, ownPath: string, pinnedId: string | null,
        runtimeInvocation: NativeRuntimeInvocation): { vetoes: SessionCleanupPeerVetoes; preparing: boolean } {
        const native = responsibility();
        if (pruneStaleClaimsInHeldLifecycleLock(prefix, ownPath).length) {
            return { vetoes: { sharedDeviceCleanupBlocked: true, exactContainerStopBlocked: true, responsibilityTransferred: false }, preparing: false };
        }
        const claims = observeClaims(prefix);
        const own = claims.find(item => item.receipt?.path === ownPath);
        if (!own?.snapshot || !native.observationStore.matches(own.snapshot)
            || !sameRuntime(own.snapshot.runtimeInvocation, runtimeInvocation)
            || currentSessionClaimAuthority(own.snapshot.observation)?.containerId !== pinnedId) {
            return { vetoes: { sharedDeviceCleanupBlocked: true, exactContainerStopBlocked: true, responsibilityTransferred: false }, preparing: false };
        }
        const peers = claims.filter(item => item.name !== ports.claimName(ownPath));
        const qualifiedPeers = peers.map(peer => peer.snapshot && native.observationStore.matches(peer.snapshot)
            ? peer.snapshot.observation : null);
        const vetoes = sessionClaimPeerVetoes(pinnedId, qualifiedPeers);
        const recipient = own && pinnedId ? transferRecipient(own, claims, pinnedId, runtimeInvocation) : null;
        const responsibilityTransferred = !!recipient && !!own?.snapshot
            && native.observationStore.matches(own.snapshot) && native.observationStore.matches(recipient.snapshot);
        return { vetoes: { ...vetoes, responsibilityTransferred }, preparing: !!recipient?.preparing };
    }

    function retireSnapshot(snapshot: SessionClaimObservationSnapshot): void {
        const native = responsibility();
        native.observationStore.assertCurrent(snapshot);
        native.retireClaim(snapshot.receipt);
        // Main retirement is irreversible. Auxiliary cleanup must never make an
        // already completed stop/retirement look retryable or delete a successor.
        try { native.observationStore.retire(snapshot); } catch { /* Only exact obsolete sidecars remain. */ }
    }

    function retireOwnedClaimInHeldLifecycleLock(receipt: SessionOwnershipReceipt, binding: SessionOwnershipBinding,
        runtimeInvocation: NativeRuntimeInvocation, settlement: SessionCleanupSettlement): void {
        const snapshot = qualifiedSnapshot(receipt, binding, runtimeInvocation);
        const authority = currentSessionClaimAuthority(snapshot.observation);
        if (authority) {
            const { prefix } = snapshot.observation.binding;
            const peers = !settlement.containerStopped && settlement.responsibilityTransferred
                ? observePeersInHeldLifecycleLock(prefix, receipt.path, authority.containerId, runtimeInvocation) : null;
            if (!settlement.cleanupEnabled || settlement.containerId !== authority.containerId
                || (!settlement.containerStopped && !peers?.vetoes.responsibilityTransferred)) {
                throw incomplete("The current exact cleanup responsibility has neither completed nor transferred.");
            }
            if (peers?.preparing) leaveDutyInHeldLifecycleLock(snapshot, authority.containerId);
            else if (settlement.containerStopped) {
                const others = otherDuties(prefix, authority.containerId, runtimeInvocation), { leftDuties } = responsibility();
                if (others.length < leftDuties.read(prefix).length) leftDuties.write(prefix, others);
            }
        } else if (!noObligation(snapshot) || settlement.containerStopped || settlement.responsibilityTransferred) {
            throw incomplete("Pending or uncertain cleanup responsibility cannot be retired.");
        }
        retireSnapshot(snapshot);
    }

    function retainRecoveryFailure(snapshot: SessionClaimObservationSnapshot, cause: unknown): Error {
        const native = responsibility();
        try {
            native.observationStore.assertCurrent(snapshot);
            native.observationStore.update(snapshot, { ...snapshot.observation,
                recovery: { status: "recovery-needed", diagnostic: "session-cleanup-failed" } });
        } catch (publicationFailure) {
            return incomplete("Cleanup failed and its recovery diagnostic could not be published.",
                new AggregateError([cause, publicationFailure], "Session cleanup and recovery publication failed."));
        }
        return incomplete("Cleanup failed; its captured responsibility remains available for recovery.", cause);
    }

    function settleSnapshot(snapshot: SessionClaimObservationSnapshot): void {
        if (!currentSessionClaimAuthority(snapshot.observation)) {
            if (!noObligation(snapshot)) throw retainRecoveryFailure(snapshot,
                incomplete("A pending request or startup intent does not prove shutdown authority."));
            retireSnapshot(snapshot);
            return;
        }
        try {
            responsibility().observationStore.assertCurrent(snapshot);
            responsibility().cleanup(snapshot);
            if (responsibility().matchesClaim(snapshot.receipt)) {
                throw incomplete("Cleanup returned without retiring the captured claim.");
            }
        } catch (error) {
            // A successfully retired main claim is a completion boundary, even
            // if an outer callback subsequently fails.
            if (!responsibility().matchesClaim(snapshot.receipt)) throw error;
            throw retainRecoveryFailure(snapshot, error);
        }
    }

    function settleCapturedResponsibilityInHeldLifecycleLock(binding: SessionOwnershipBinding,
        receipt: SessionOwnershipReceipt, runtimeInvocation?: NativeRuntimeInvocation): void {
        settleSnapshot(qualifiedSnapshot(receipt, binding, runtimeInvocation));
    }

    /** After a session has ended or did not start: does what earlier ones left, unless a session still runs. What fails stays for the
     *  next one for a while. It is no failure of the session that ends now, and an engine that is gone may never answer again. */
    function settleLeftDutiesInHeldLifecycleLock(prefix: string): void {
        const { leftDuties } = responsibility(), duties = leftDuties.read(prefix);
        if (!duties.length || getActiveSessionsForContainer(prefix).length) return;
        for (const duty of duties) {
            let kept: LeftDuty[] = [];
            try { leftDuties.settle(duty); }
            catch (error) {
                const now = leftDuties.now(), failedSince = Math.min(duty.failedSince ?? now, now), givenUp = now - failedSince >= dutyPatience;
                if (!givenUp) kept = [{ ...duty, failedSince }];
                leftDuties.reportFailure(duty, error, givenUp);
            }
            leftDuties.write(prefix, [...otherDuties(prefix, duty.containerId, duty.runtimeInvocation), ...kept]);
        }
    }

    function settleLeftDuties(prefix: string): void {
        if (responsibility().leftDuties.read(prefix).length) ports.withLifecycleLock(prefix, () => settleLeftDutiesInHeldLifecycleLock(prefix));
    }

    function reconcileSessionClaimsInHeldLifecycleLock(prefix: string, ownPath?: string): { claims: string[]; error?: Error } {
        let failures: CleanupResponsibilityIncomplete[];
        try { failures = pruneStaleClaimsInHeldLifecycleLock(prefix, ownPath); }
        catch (error) { failures = [incomplete("Session process state could not be observed; existing records were preserved.", error)]; }
        // Always rescan after mutations. Existing live or unknown records retain
        // their ordinary peer protection; stale cleanup history is not admission.
        const claims = getSessionLockClaimsForContainer(prefix);
        return failures.length ? { claims, error: incomplete(
            `Stale session reset remains incomplete: ${failures.slice(0, 8).map(error => error.detail).join("; ")}`
            + `${failures.length > 8 ? "; additional records omitted" : ""}.`,
            new AggregateError(failures, "Stale session reset failed.")) } : { claims };
    }

    function recoverPredecessorsInHeldLifecycleLock(prefix: string, ownPath?: string): string[] {
        const result = reconcileSessionClaimsInHeldLifecycleLock(prefix, ownPath);
        if (result.error) throw result.error;
        return result.claims;
    }

    function createSessionLock(projectId: string, profile?: string): string {
        return ports.withLifecycleLock(sessionClaimPrefix(projectId, profile), () =>
            createSessionLockInHeldLifecycleLock(projectId, profile));
    }

    function createSessionLockInHeldLifecycleLock(projectId: string, profile?: string): string {
        ports.ensureDirectory();
        const prefix = sessionClaimPrefix(projectId, profile);
        const path = ports.claimPath(sessionClaimName(prefix, ports.createId()));
        if (ports.responsibility) recoverPredecessorsInHeldLifecycleLock(prefix);
        const token = ports.startToken(ports.currentPid());
        ports.writeClaim(path, encodeSessionClaim(ports.currentPid(), token, "direct"));
        return path;
    }

    function reserveSessionLockInHeldLifecycleLock(projectId: string, profile?: string): string {
        ports.ensureDirectory();
        const path = ports.claimPath(sessionClaimName(sessionClaimPrefix(projectId, profile), ports.createId()));
        const token = ports.startToken(ports.currentPid());
        ports.writeClaim(path, encodeSessionClaim(ports.currentPid(), token, "monitored"));
        return path;
    }

    function reconcileForeignClaimsInHeldLifecycleLock(prefix: string, ownPath: string): boolean {
        return recoverPredecessorsInHeldLifecycleLock(prefix, ownPath).some(name => name !== ports.claimName(ownPath));
    }

    function recreateContainerWithoutInterruptingSessions(prefix: string, ownPath: string, recreate: () => void,
        replacementAllowed: () => boolean = () => true): boolean {
        return ports.withLifecycleLock(prefix, () => {
            if (!replacementAllowed()) return false;
            if (reconcileForeignClaimsInHeldLifecycleLock(prefix, ownPath)) return false;
            recreate();
            return true;
        });
    }

    return { createSessionLock, createSessionLockInHeldLifecycleLock, reserveSessionLockInHeldLifecycleLock, getSessionLockClaimsForContainer,
        getSessionLockClaimsForProjectFamily, getActiveSessionsForContainer,
        getSessionsHoldingContainer,
        observeActiveSessionsForContainer: getActiveSessionsForContainer, getActiveSessionsForProjectFamily,
        hasOtherActiveSessions, hasOtherSessionClaims,
        reconcileForeignClaimsInHeldLifecycleLock,
        recreateContainerWithoutInterruptingSessions, recoverPredecessorsInHeldLifecycleLock, reconcileSessionClaimsInHeldLifecycleLock,
        settleLeftDuties, settleLeftDutiesInHeldLifecycleLock,
        peerVetoesInHeldLifecycleLock, retireOwnedClaimInHeldLifecycleLock,
        settleCapturedResponsibilityInHeldLifecycleLock };
}
