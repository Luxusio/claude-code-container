import { join } from "node:path";
import { z } from "zod";
import { withSharedMutationLockAsync } from "@ccc/device-lab/device-lab-shared-state.js";
import { withRepositoryLock } from "../../git/adapters/lock.js";
import { featureDirectory, jsonStore } from "../../server/adapters/json-store.js";
import type { Records } from "../domain/index.js";
import { RepositoryError } from "../domain/index.js";

const text = z.string().min(1).max(8192);
const identity = z.object({device:text,inode:text,born:text});
export const nativeStore = () => jsonStore<Records>({file:"repositories/records.json",version:2,migrate:content => content,initial:() => ({repositories:[],copies:[],members:{}}),schema:z.object({
    repositories:z.array(z.object({id:z.uuid(),kind:z.enum(["folder","managed"]),name:text,common:text,key:text.optional(),url:text.optional(),defaultBranch:text.optional()})),
    copies:z.array(z.object({id:z.uuid(),request:text,project:z.uuid(),repository:z.uuid(),path:text,branch:text,start:text,base:z.object({ref:text,sha:text}),newBranch:z.boolean(),shared:z.boolean().optional(),
        upstream:text.optional(),state:z.enum(["planned","ready","removing"]),checkout:z.uuid().optional(),earlier:z.array(text).optional(),last:text.optional(),identity:identity.optional(),registration:identity.optional(),at:z.number()})),
    members:z.record(z.string(),z.object({repository:z.uuid(),head:text.optional(),root:text.optional()})),
})});

const waitMs = 35 * 60000;
const busy = () => new RepositoryError("busy","Another CCC process still works on this repository. Try again later.");
export const guard = <T>(common: string, work: () => Promise<T>) => withRepositoryLock(common,work,busy,waitMs);
/** One holder per name on this computer. A lock of a process that ended is taken over. */
export async function exclusive<T>(name: string, work: () => Promise<T>): Promise<T> {
    let started = false;
    try {
        return await withSharedMutationLockAsync(join(featureDirectory("repositories"),name + ".lock"),() => { started = true; return work(); },{waitMs});
    } catch (error) {
        if (!started && (error as {code?: string}).code === "shared-mutation-lock-timeout") throw busy();
        throw error;
    }
}
