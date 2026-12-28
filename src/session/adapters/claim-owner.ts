import { join } from "node:path";
import { locksDir } from "../../home-layout.js";
import { internal } from "../domain/session-claims.js";
import { sessionLockOwner } from "../domain/session-lock.js";
import { createNativeSessionClaimObservationStore } from "./session-claim-observation.js";
import { captureNativeSessionOwnership } from "./session-ownership.js";

/** `unread`: its owner should have a name, but that cannot be read. */
export interface ClaimOwner { pid?: number; tool?: string; unread?: true }
/** Whose claim this is, from what every ccc command writes. Changes nothing. */
export function claimOwner(prefix: string, name: string): ClaimOwner {
    const owner: ClaimOwner = {};
    try {
        const receipt = captureNativeSessionOwnership(join(locksDir(),name));
        owner.pid = receipt.ownerPid;
        const found = createNativeSessionClaimObservationStore().read(receipt,{prefix}), tool = found?.observation.binding.toolName;
        if (tool) owner.tool = tool;
        // Only a monitored claim has a file beside it that names the tool. That of a shell of the page has none.
        const {ownershipKind} = sessionLockOwner(Buffer.from(receipt.bytes,"base64").toString("utf8")) ?? {};
        if (!found && ownershipKind === "monitored") owner.unread = true;
    } catch { owner.unread = true; }
    return owner;
}
/** Those of the user. One that cannot be read may be one of them. */
export const userClaims = (prefix: string, names: string[]) => names.filter(name => !internal(claimOwner(prefix,name).tool));
