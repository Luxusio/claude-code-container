// The session of this process.
import { cliSession as cli } from "./session/composition/host-session.js";
export {
    withContainerLifecycleLock, withProjectFamilyLifecycleLock,
    withProjectFamilyLifecycleLockAsync, withContainerLifecycleLockAsync, withContainerSetupLockAsync,
} from "./session/composition/host-session.js";

export const {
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
} = cli;
