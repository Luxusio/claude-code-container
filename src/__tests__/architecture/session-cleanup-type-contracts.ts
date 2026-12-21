import { createSessionCleanup } from "../../session/application/session-cleanup.js";
import type { SessionCleanupOutcome, SessionCleanupPeerVetoes, SessionCleanupPorts, SessionCleanupSettlement } from "../../session/ports/session-cleanup.js";

const noPeers: SessionCleanupPeerVetoes = {
    sharedDeviceCleanupBlocked: false, exactContainerStopBlocked: false, responsibilityTransferred: false,
};
const completed: SessionCleanupSettlement = {
    containerId: "a".repeat(64), cleanupEnabled: true, containerStopped: true, responsibilityTransferred: false,
};

const ports: SessionCleanupPorts = {
    projectId: () => "project-id",
    withLifecycleLock: <T>(_prefix: string, operation: () => T): T => operation(),
    peerVetoes: (_prefix, _ownPath, pinnedId) => { const id: string | null = pinnedId; void id; return noPeers; },
    removeClaim: () => undefined,
    cleanupDevices: () => ({ stopped: 2, skipped: 1, failed: 0 }),
    reportDeviceCleanupFailure: () => undefined,
    stopContainer: readContainerId => { const id: string | null = readContainerId(); void id; return undefined; },
};
const app = createSessionCleanup(ports);
app.setSession("own.lock", "/project");
app.setSession("own.lock", "/project", "", "");
app.setSessionContainerId("opaque-id");
app.setSessionContainerId(null);
app.setSessionCleanupEnabled(false);
app.setSessionCleanupEnabled(true);
// @ts-expect-error shutdown authorization requires an explicit boolean
app.setSessionCleanupEnabled("true");
const snapshot: { lockFile: string | null; projectPath: string | null; profile?: string; toolName: string | null } = app.getCurrentSession();
const cleanup: SessionCleanupOutcome = app.cleanupSession();
const heldCleanup: SessionCleanupOutcome = app.cleanupSessionInHeldLifecycleLock();
const clear: void = app.clearSession();
const projectId: string = ports.projectId("/project");
const vetoes: SessionCleanupPeerVetoes = ports.peerVetoes("project-id", "own.lock", "a".repeat(64));
const removed: undefined = ports.removeClaim("own.lock", completed);
const devices: { stopped: number; skipped: number; failed: number } = ports.cleanupDevices("/project", 5000, "work");
const reported: undefined = ports.reportDeviceCleanupFailure({ kind: "reported-failures", failedDevices: 1 });
ports.reportDeviceCleanupFailure({ kind: "exception", error: new Error("native failure") });
const stopped: undefined = ports.stopContainer(() => null);
const lockedNumber: number = ports.withLifecycleLock("project-id", () => 42);
// The synchronous generic implementation preserves T, including a callback that returns a promise.
const lockedPromise: Promise<number> = ports.withLifecycleLock("project-id", async () => 42);
void [snapshot, cleanup, heldCleanup, clear, projectId, vetoes, removed, devices, reported, stopped, lockedNumber, lockedPromise];

type RequiredNames = "projectId" | "withLifecycleLock" | "peerVetoes" | "removeClaim"
    | "cleanupDevices" | "reportDeviceCleanupFailure" | "stopContainer";
type Assert<T extends true> = T;
type AllRequired = Assert<{
    [K in RequiredNames]: {} extends Pick<SessionCleanupPorts, K> ? false : true
}[RequiredNames] extends true ? true : false>;
const allRequired: AllRequired = true;
void allRequired;

// @ts-expect-error There are no ambient or default effects.
createSessionCleanup();
// @ts-expect-error Explicit ports cannot be absent.
createSessionCleanup(undefined);
// @ts-expect-error Cleanup no longer accepts an early-release ownership mode.
createSessionCleanup(ports, "ended-owner");
// @ts-expect-error Project identity must be callable.
createSessionCleanup({ ...ports, projectId: "project-id" });
// @ts-expect-error Lifecycle lock must be callable.
createSessionCleanup({ ...ports, withLifecycleLock: false });
// @ts-expect-error Peer veto observation must be callable.
createSessionCleanup({ ...ports, peerVetoes: false });
// @ts-expect-error Removal must be callable.
createSessionCleanup({ ...ports, removeClaim: undefined });
// @ts-expect-error Device cleanup must be callable.
createSessionCleanup({ ...ports, cleanupDevices: null });
// @ts-expect-error Reporter must be callable.
createSessionCleanup({ ...ports, reportDeviceCleanupFailure: {} });
// @ts-expect-error Stop must be callable.
createSessionCleanup({ ...ports, stopContainer: "stop" });

// @ts-expect-error Project identity must return synchronously.
createSessionCleanup({ ...ports, projectId: async () => "project-id" });
// @ts-expect-error Generic lifecycle implementation must return T, not Promise<T>.
createSessionCleanup({ ...ports, withLifecycleLock: async <T>(_prefix: string, operation: () => T) => operation() });
// @ts-expect-error Peer authority must return synchronous independent vetoes.
createSessionCleanup({ ...ports, peerVetoes: async () => noPeers });
// @ts-expect-error A coupled boolean cannot represent independent cleanup vetoes.
createSessionCleanup({ ...ports, peerVetoes: () => false });
// @ts-expect-error A transfer decision is required alongside both vetoes.
createSessionCleanup({ ...ports, peerVetoes: () => ({ sharedDeviceCleanupBlocked: true, exactContainerStopBlocked: true }) });
// @ts-expect-error Peer inspection receives the pinned exact ID, not an eager nonnullable guess.
createSessionCleanup({ ...ports, peerVetoes: (_prefix: string, _own: string, _id: number) => noPeers });
// @ts-expect-error Explicit undefined effect return rejects asynchronous removal.
createSessionCleanup({ ...ports, removeClaim: async () => undefined });
// @ts-expect-error Device facts must be synchronous.
createSessionCleanup({ ...ports, cleanupDevices: async () => ({ stopped: 0, skipped: 0, failed: 0 }) });
// @ts-expect-error Discarded device reports cannot establish observed counts.
createSessionCleanup({ ...ports, cleanupDevices: () => undefined });
// @ts-expect-error Explicit undefined effect return rejects asynchronous reporting.
createSessionCleanup({ ...ports, reportDeviceCleanupFailure: async () => undefined });
// @ts-expect-error Explicit undefined effect return rejects asynchronous stop.
createSessionCleanup({ ...ports, stopContainer: async () => undefined });

const voidEffect = (): void => {};
// @ts-expect-error Undefined removal results do not accept permissive void effects.
createSessionCleanup({ ...ports, removeClaim: voidEffect });
// @ts-expect-error Device facts do not accept permissive void effects.
createSessionCleanup({ ...ports, cleanupDevices: voidEffect });
// @ts-expect-error Undefined reporter results do not accept permissive void effects.
createSessionCleanup({ ...ports, reportDeviceCleanupFailure: voidEffect });
// @ts-expect-error Undefined stop results do not accept permissive void effects.
createSessionCleanup({ ...ports, stopContainer: voidEffect });
// @ts-expect-error Stop receives a lazy reader, not an eager ID string.
createSessionCleanup({ ...ports, stopContainer: (_id: string | null) => undefined });
// @ts-expect-error The reader cannot return an asynchronous ID.
ports.stopContainer(async () => "id");
// @ts-expect-error Retirement requires explicit completed or transferred responsibility evidence.
ports.removeClaim("own.lock");
// @ts-expect-error A stop flag alone is not a qualified settlement.
ports.removeClaim("own.lock", { containerStopped: true });
// @ts-expect-error Retirement cannot substitute string truthiness for a cleanup grant.
ports.removeClaim("own.lock", { ...completed, cleanupEnabled: "true" });
// @ts-expect-error Transfer is an explicit boolean, never a callback result promise.
ports.removeClaim("own.lock", { ...completed, responsibilityTransferred: Promise.resolve(true) });
// @ts-expect-error The container ID is intentionally absent from the public snapshot.
const exposedId = app.getCurrentSession().containerId;
// @ts-expect-error Cleanup is synchronous.
const asynchronousCleanup: Promise<void> = app.cleanupSession();
// @ts-expect-error Held cleanup is synchronous under the caller's guard.
const asynchronousHeldCleanup: Promise<void> = app.cleanupSessionInHeldLifecycleLock();
// @ts-expect-error Application cleanup returns finite facts rather than an undefined result.
const discardedCleanup: undefined = app.cleanupSession();
// @ts-expect-error Held application cleanup also returns finite facts.
const discardedHeldCleanup: void = app.cleanupSessionInHeldLifecycleLock();
// @ts-expect-error Device cleanup must include all three counts.
createSessionCleanup({ ...ports, cleanupDevices: () => ({ failed: 1 }) });
// @ts-expect-error Ordinary reports contain a bounded failure count rather than an arbitrary reason.
ports.reportDeviceCleanupFailure({ kind: "reported-failures", reason: "private native reason" });
// @ts-expect-error Reporter reasons form a closed tagged union.
ports.reportDeviceCleanupFailure({ kind: "unknown", error: new Error("native failure") });
// @ts-expect-error Unknown progress must not pretend to have observed counts.
const inventedCounts: SessionCleanupOutcome = { kind: "settled", claim: "retired", devices: { kind: "indeterminate", reason: "device-cleanup-threw", failed: 0 }, container: { kind: "stopped" } };
// @ts-expect-error Arbitrary device reasons cannot enter the outcome.
const arbitraryReason: SessionCleanupOutcome = { kind: "settled", claim: "retired", devices: { kind: "skipped", reason: "native private reason" }, container: { kind: "not-required" } };
const observed: SessionCleanupOutcome = { kind: "settled", claim: "retired", devices: { kind: "observed", stopped: 2, skipped: 1, failed: 1 }, container: { kind: "stopped" } };
const transferred: SessionCleanupOutcome = { kind: "settled", claim: "retired", devices: { kind: "skipped", reason: "peer-veto" }, container: { kind: "transferred" } };
const disabled: SessionCleanupOutcome = { kind: "settled", claim: "retired", devices: { kind: "skipped", reason: "cleanup-disabled" }, container: { kind: "not-required" } };
const indeterminate: SessionCleanupOutcome = { kind: "settled", claim: "retired", devices: { kind: "indeterminate", reason: "device-cleanup-threw" }, container: { kind: "stopped" } };
const inactive: SessionCleanupOutcome = { kind: "no-active-session" };
void [exposedId, asynchronousCleanup, asynchronousHeldCleanup, discardedCleanup, discardedHeldCleanup, inventedCounts, arbitraryReason, observed, transferred, disabled, indeterminate, inactive];
