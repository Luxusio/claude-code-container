import { CccError } from "../../failure/domain/index.js";
import { sessionClaimPrefix } from "../domain/session-claims.js";
import { wayOn } from "../domain/unusable-container.js";
import type { SessionAcquisitionCheckpoint, SessionAcquisitionPorts, SessionAcquisitionRequest, SessionAcquisitionResult } from "../ports/session-acquisition.js";

export function createSessionAcquisition(ports: SessionAcquisitionPorts) {
    for (const name of [
        "withLifecycleLock", "recoverPredecessors", "reserve", "initializeCapture", "inspectExisting",
        "arm", "acknowledge", "reconcileForeign", "rollback",
    ] as const) {
        if (typeof ports?.[name] !== "function") {
            throw new TypeError(`Session acquisition requires a callable ${name} port.`);
        }
    }

    async function run(request: SessionAcquisitionRequest, checkCancelled: SessionAcquisitionCheckpoint = () => {}): Promise<SessionAcquisitionResult> {
        const prefix = sessionClaimPrefix(request.projectId, request.profile);
        return ports.withLifecycleLock(prefix, async () => {
            checkCancelled();
            await ports.recoverPredecessors(prefix);
            checkCancelled();
            const lockFile = ports.reserve(request.projectId, request.profile);
            try {
                await ports.initializeCapture(request, lockFile);
                checkCancelled();
                const inspection = await ports.inspectExisting(request);
                checkCancelled();
                if (!inspection.known) {
                    const advice = wayOn(inspection.reason, inspection.runtime, `ccc-${prefix}`);
                    if (advice) throw new CccError("container", advice);
                    throw new Error(`Existing session container ownership could not be inspected (${inspection.reason ?? "unavailable"}; runtime: ${inspection.runtime}). The existing container was preserved.`);
                }
                await ports.arm();
                checkCancelled();
                if (inspection.containerId !== null) {
                    await ports.acknowledge(inspection.containerId, inspection.runtime);
                    checkCancelled();
                }
                ports.reconcileForeign(prefix, lockFile);
                return {
                    lockFile, existingId: inspection.containerId,
                    ...(inspection.requiresLiveVerification ? { requiresLiveVerification: true as const } : {}),
                };
            } catch (error) {
                // Acquisition has not started a container or enabled cleanup.
                // Its own reservation can be retired without touching a peer.
                try { await ports.rollback(lockFile); }
                catch (rollbackError) {
                    throw new AggregateError([error, rollbackError], "Session acquisition and rollback failed.", { cause: error });
                }
                throw error;
            }
        });
    }

    return { run };
}
