import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { ZodType } from "zod";
import { withSharedMutationLock, writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { featureDirectory, persistentDirectory } from "../../feature-directory.js";
import { readPrivateJson, refusedFile, remembered } from "../../private-json.js";
import { ServerError } from "./errors.js";

export { featureDirectory, persistentDirectory };

/** An earlier CCC refuses a file of a later version, so the last content that it can read is kept beside it. Private like every state file. */
const backup = (file: string, version: number) => file + ".v" + version;
const backupName = /\.json\.v\d+$/;
/** Nobody goes back to an earlier CCC after this time, and what the user deleted since then must not stay for ever. */
export const backupsKeptMs = 30 * 86400000;
/** Call it before a file of an earlier `version` is replaced. If it throws, the file must stay as it is. */
export const keepBackup = (file: string, version: number, value: unknown, options?: {keepLeftovers?: boolean}) => writeJsonFileAtomically(backup(file,version),value,options);
const converted = new Set<string>();
/** The same for a file that is written as a whole, before each writing. Files without a number are of version 1. */
export function keepEarlier(file: string, version: number) {
    // No earlier version writes it while this server runs.
    if (converted.has(file)) return;
    const found = readPrivateJson(file);
    if (found.kind === "value") {
        const earlier = (found.value as {version?: unknown} | null)?.version ?? 1;
        if (typeof earlier === "number" && earlier < version) keepBackup(file,earlier,found.value);
    }
    converted.add(file);
}
/** At every start of the server, also for files that are gone themselves. */
export function removeOldBackups(now: number, report: (error: unknown) => void) {
    const root = persistentDirectory();
    if (!existsSync(root)) return;
    const folders = readdirSync(root,{withFileTypes:true}).filter(e => e.isDirectory()).map(e => join(root,e.name));
    for (const folder of [root,...folders]) try {
        for (const name of readdirSync(folder)) if (backupName.test(name)) {
            const path = join(folder,name);
            if (now - statSync(path).mtimeMs > backupsKeptMs) rmSync(path);
        }
    } catch (error) { report(error); }
}

export interface JsonStoreOptions<T> {
    /** Use `<feature>/<name>.json`. */
    file: string;
    /** Every change of `schema` needs a new one, with a `migrate` that reads the one before. Otherwise an earlier CCC takes the file for
     *  its own and removes what it does not know. The test `state-formats` notices it. */
    version: number;
    schema: ZodType<T>;
    initial(): T;
    /** Its folder holds thousands of files. Taking a lock and replacing a file list their folder, so the locks get a small one of
     *  their own, and the feature itself removes temporary files that a crash left behind. */
    crowded?: boolean;
    /** Turns the content of an older version into the current one. */
    migrate?(content: unknown, version: number): unknown;
    /** The secrets in the content. One that is removed or replaced must not stay in a backup. */
    secrets?(content: T): string[];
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
    /** `earlier`: the file as it is, if an earlier version wrote it. */
    function load(): {content: T; earlier?: {version: number; value: unknown}} {
        const file = path();
        const found = readPrivateJson(file);
        if (found.kind === "missing") return {content:options.initial()};
        const damaged = () => new ServerError("state-unreadable","This saved state is damaged. It was left unchanged: " + file,refusedFile(file));
        if (found.kind !== "value") throw damaged();
        const value = found.value as {version?: unknown; content?: unknown} | null;
        const version = value?.version;
        if (typeof version !== "number") throw damaged();
        if (version > options.version) throw new ServerError("state-newer","This state was written by a newer CCC. Update CCC to use it.");
        const content = version === options.version ? value!.content : options.migrate?.(value!.content,version);
        const parsed = options.schema.safeParse(content);
        if (!parsed.success) throw damaged();
        return {content:parsed.data,...(version < options.version ? {earlier:{version,value}} : {})};
    }
    function removeBackups() { for (let version = 1; version < options.version; version++) rmSync(backup(path(),version),{force:true}); }
    return {
        path,
        read:() => load().content,
        /** The same for who only looks, again and again. Nobody can change what it gives. */
        look:remembered(path,() => load().content),
        /** The file and its backups. */
        remove() {
            rmSync(path(),{force:true});
            removeBackups();
        },
        update<R>(change: (content: T) => R): R {
            const file = path();
            const folder = dirname(options.file) === "." ? "shared" : dirname(options.file);
            featureDirectory(folder);
            const locks = options.crowded ? lockDirectory(folder) : dirname(file);
            return withSharedMutationLock(join(locks,basename(file) + ".lock"),() => {
                const {content,earlier} = load(), writing = {keepLeftovers:options.crowded};
                const before = JSON.stringify(content), secrets = options.secrets?.(content) ?? [];
                const result = change(content);
                if (JSON.stringify(content) === before && existsSync(file)) return result;
                const next = options.schema.parse(content), left = new Set(options.secrets?.(next));
                const revoked = secrets.some(secret => !left.has(secret));
                if (earlier && !revoked) keepBackup(file,earlier.version,earlier.value,writing);
                writeJsonFileAtomically(file,{version:options.version,content:next},writing);
                if (revoked) removeBackups();
                return result;
            },{waitMs:15000,reclaimStale:true});
        },
    };
}
