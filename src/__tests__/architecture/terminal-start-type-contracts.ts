import type { OwnerClient } from "../../terminal/adapters/owner-client.js";
import type { OwnerRequests } from "../../terminal/adapters/protocol.js";

// Compiled by tsconfig.architecture.json, never run. Only `openTerminal` may send a start, because it settles what the start has taken.
export async function direct(owner: OwnerClient, request: OwnerRequests["start"]) {
    // @ts-expect-error "start" is no request that others can send.
    await owner.call("start",request,true);
    await owner.call("list",{project:request.project});
}
