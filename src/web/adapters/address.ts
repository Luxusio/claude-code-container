import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { serverDirectory } from "../../server/adapters/state.js";

const address = z.object({ports:z.array(z.int().min(1).max(65535)).min(1).max(2),key:z.string().regex(/^[a-f0-9]{64}$/)});
/** What outlives a server: its port, and a key that only pages of these servers know. An open page uses both to
 *  find the next server. The private path is new at every start, because browsers send it by themselves, for example
 *  when a bookmark is opened while another program has the port.
 *  `ports`: the usual one first, then the one that had to replace it. */
export type PageAddress = z.infer<typeof address>;
const file = () => join(serverDirectory(),"page.json");

export function savedAddress(): PageAddress | undefined {
    try {
        const stat = lstatSync(file());
        if (!stat.isFile() || (process.getuid && stat.uid !== process.getuid()) || (process.platform !== "win32" && stat.mode & 0o077)) return undefined;
        return address.parse(JSON.parse(readFileSync(file(),"utf8")));
    } catch { return undefined; }
}
export const saveAddress = (value: PageAddress) => writeJsonFileAtomically(file(),value);
