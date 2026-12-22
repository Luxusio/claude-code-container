import { chmodSync, existsSync, lstatSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { ZodType } from "zod";
import { withSharedMutationLock, writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { cccHome } from "../../home-layout.js";
import { readPrivateJson } from "../../private-json.js";
import { ServerError } from "./errors.js";

export const persistentDirectory = () => join(cccHome(),"server");
/** Private folder of one feature that survives the deletion of run/. */
export function featureDirectory(name: string) {
    if (!/^[a-z][a-z-]{0,40}$/.test(name)) throw new Error("Invalid state name.");
    const directory = join(persistentDirectory(),name);
    for (const path of [persistentDirectory(),directory]) {
        mkdirSync(path,{recursive:true,mode:0o700});
        const stat = lstatSync(path);
        if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid()))
            throw new ServerError("state-unreadable","Expected a private directory: " + path,{file:path});
        if (process.platform !== "win32") chmodSync(path,0o700);
    }
    return directory;
}

export interface JsonStoreOptions<T> {
    /** Use `<feature>/<name>.json`. */
    file: string;
    version: number;
    schema: ZodType<T>;
    initial(): T;
    /** Its folder holds thousands of files. Taking a lock and replacing a file list their folder, so the locks get a small one of
     *  their own, and the feature itself removes temporary files that a crash left behind. */
    crowded?: boolean;
    /** Turns the content of an older version into the current one. */
    migrate?(content: unknown, version: number): unknown;
}
/** Folder of the locks of a crowded folder. */
export const lockDirectory = (name: string) => {
    const directory = join(featureDirectory(name),"locks");
    mkdirSync(directory,{recursive:true,mode:0o700});
    return directory;
};
/** Versioned state with an exclusive read-modify-write. Damaged or newer files are refused and kept. */
export function jsonStore<T>(options: JsonStoreOptions<T>) {
    const path = () => join(persistentDirectory(),options.file);
    function read(): T {
        const file = path();
        const found = readPrivateJson(file);
        if (found.kind === "missing") return options.initial();
        const damaged = () => new ServerError("state-unreadable","This saved state is damaged. It was left unchanged: " + file,{file});
        if (found.kind !== "value") throw damaged();
        const value = found.value as {version?: unknown; content?: unknown} | null;
        const version = value?.version;
        if (typeof version !== "number") throw damaged();
        if (version > options.version) throw new ServerError("state-newer","This state was written by a newer CCC. Update CCC to use it.");
        const content = version === options.version ? value!.content : options.migrate?.(value!.content,version);
        const parsed = options.schema.safeParse(content);
        if (!parsed.success) throw damaged();
        return parsed.data;
    }
    return {
        read,
        update<R>(change: (content: T) => R): R {
            const file = path();
            const folder = dirname(options.file) === "." ? "shared" : dirname(options.file);
            featureDirectory(folder);
            const locks = options.crowded ? lockDirectory(folder) : dirname(file);
            return withSharedMutationLock(join(locks,basename(file) + ".lock"),() => {
                const content = read();
                const before = JSON.stringify(content);
                const result = change(content);
                if (JSON.stringify(content) !== before || !existsSync(file)) writeJsonFileAtomically(file,{version:options.version,content:options.schema.parse(content)},{keepLeftovers:options.crowded});
                return result;
            },{waitMs:15000,reclaimStale:true});
        },
    };
}
export type JsonStore<T> = ReturnType<typeof jsonStore<T>>;
