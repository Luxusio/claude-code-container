import { join } from "node:path";
import { z } from "zod";
import { writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { readPrivateJson } from "../../private-json.js";
import { serverDirectory } from "../../server/adapters/state.js";

/** Pages can be open on so many. A computer has no more programs that keep taking the port of CCC. */
export const maxPorts = 4;
const port = z.int().min(1).max(65535);
const address = z.object({ports:z.array(port).min(1).max(maxPorts),key:z.string().regex(/^[a-f0-9]{64}$/),views:port.optional()});
/** Earlier versions take a file with more `ports` for a damaged one. */
const portsOfEarlier = 2;
const stored = address.extend({more:z.array(port).max(maxPorts - portsOfEarlier).optional()})
    .transform(({more = [],ports,...rest}) => ({...rest,ports:[...ports,...more].slice(0,maxPorts)}));
/** What outlives a server: its port, and a key that only pages of these servers know. An open page uses both to
 *  find the next server. The private path is new at every start, because browsers send it by themselves, for example
 *  when a bookmark is opened while another program has the port.
 *  `ports`: the usual one first, then those that had to replace it, the latest first.
 *  `views`: port of the frames for plugins. An open page allows only the one it was loaded with. */
export type PageAddress = z.infer<typeof address>;
const file = () => join(serverDirectory(),"page.json");

export function savedAddress(): PageAddress | undefined {
    try {
        const found = readPrivateJson(file(),65536);
        return found.kind === "value" ? stored.safeParse(found.value).data : undefined;
    } catch { return undefined; } // a new address is always possible
}
export function saveAddress({ports,...rest}: PageAddress) {
    const more = ports.slice(portsOfEarlier);
    writeJsonFileAtomically(file(),{ports:ports.slice(0,portsOfEarlier),...rest,...(more.length ? {more} : {})});
}
