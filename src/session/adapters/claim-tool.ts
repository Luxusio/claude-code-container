import { join } from "node:path";
import { locksDir } from "../../home-layout.js";
import { createNativeSessionClaimObservationStore } from "./session-claim-observation.js";
import { captureNativeSessionOwnership } from "./session-ownership.js";

/** The tool that this claim was made for. Undefined if it names none or cannot be read. */
export function claimTool(prefix: string, name: string): string | undefined {
    try {
        return createNativeSessionClaimObservationStore().read(captureNativeSessionOwnership(join(locksDir(), name)), { prefix })?.observation.binding.toolName;
    } catch { return undefined; }
}
