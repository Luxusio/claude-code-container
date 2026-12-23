import { join } from "node:path";
import { z } from "zod";
import { writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { readPrivateJson } from "../../private-json.js";
import { serverDirectory } from "../../server/adapters/state.js";

const address = z.object({ports:z.array(z.int().min(1).max(65535)).min(1).max(2),key:z.string().regex(/^[a-f0-9]{64}$/),views:z.int().min(1).max(65535).optional()});
/** What outlives a server: its port, and a key that only pages of these servers know. An open page uses both to
 *  find the next server. The private path is new at every start, because browsers send it by themselves, for example
 *  when a bookmark is opened while another program has the port.
 *  `ports`: the usual one first, then the one that had to replace it.
 *  `views`: port of the frames for plugins. An open page allows only the one it was loaded with. */
export type PageAddress = z.infer<typeof address>;
const file = () => join(serverDirectory(),"page.json");

export function savedAddress(): PageAddress | undefined {
    try {
        const found = readPrivateJson(file(),65536);
        return found.kind === "value" ? address.safeParse(found.value).data : undefined;
    } catch { return undefined; } // a new address is always possible
}
export const saveAddress = (value: PageAddress) => writeJsonFileAtomically(file(),value);
