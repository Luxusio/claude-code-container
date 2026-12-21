// CLI compatibility facade. Embedded callers supply their own cancellation scope.
import { cliSession as cli } from "./session/composition/host-session.js";
export {
    createHostSession, withContainerLifecycleLock, withProjectFamilyLifecycleLock,
    withProjectFamilyLifecycleLockAsync, withContainerLifecycleLockAsync, withContainerSetupLockAsync,
} from "./session/composition/host-session.js";

export const {
    armSessionOwnership,
    acquireHostSessionOwnership,
    confirmSessionOwnership,
    setSession,
    setSessionCleanupEnabled,
    beginSessionStartupInHeldLifecycleLock,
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
    observeActiveSessionsForContainer,
    getSessionLockClaimsForContainer,
    getSessionLockClaimsForProjectFamily,
    getActiveSessionsForProjectFamily,
    getActiveSessionsForProject,
    hasOtherActiveSessions,
    hasOtherSessionClaims,
    recreateContainerWithoutInterruptingSessions,
    cleanupSession,
    setupSignalHandlers,
} = cli;
