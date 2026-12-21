import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { serverDirectory } from "../../server/adapters/state.js";

const address = z.object({port:z.int().min(1).max(65535),path:z.string().regex(/^\/[a-f0-9]{48}$/)});
export type PageAddress = z.infer<typeof address>;
const file = () => join(serverDirectory(),"page.json");

/** An open page finds the next server under the same address. Without this file it gets a new one. */
export function savedAddress(): PageAddress | undefined {
    try {
        const stat = lstatSync(file());
        if (!stat.isFile() || (process.getuid && stat.uid !== process.getuid()) || (process.platform !== "win32" && stat.mode & 0o077)) return undefined;
        return address.parse(JSON.parse(readFileSync(file(),"utf8")));
    } catch { return undefined; }
}
export const saveAddress = (value: PageAddress) => writeJsonFileAtomically(file(),value);
