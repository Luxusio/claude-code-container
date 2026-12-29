import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { withSharedMutationLock, writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { cccHome, runDir } from "../../home-layout.js";
import { readPrivateJson, refusedFile, remembered } from "../../private-json.js";
import { open, ProjectError, type Registry } from "../domain/registry.js";
import type { ProjectStore } from "../ports/store.js";
import { nativeFolders } from "./folders.js";

const text = z.string().min(1).max(4096);
export const registry = z.object({version:z.literal(1), projects:z.array(z.object({
    id:z.uuid(), name:text, createdAt:z.number(), archived:z.boolean(), loose:z.literal(true).optional(), trusted:z.literal(true).optional(),
    checkouts:z.array(z.object({id:z.uuid(),path:text,identity:z.object({device:text,inode:text,born:text}),earlier:z.array(text).optional()})).min(1),
}))});

// Kept outside run/, which may be deleted at any time.
export const projectsFile = () => join(cccHome(),"server","projects.json");

/** The same text always gives the same ID (UUID version 8, made from a hash). */
function idOf(text: string) {
    const hash = createHash("sha256").update("ccc project\0" + text).digest("hex");
    return [hash.slice(0,8),hash.slice(8,12),"8" + hash.slice(13,16),"8" + hash.slice(17,20),hash.slice(20,32)].join("-");
}
/** Earlier versions left the project path in one coordinator file per project. Every reading gives the same IDs and dates,
 *  because this is not stored before the first change and the IDs are used in the meantime. */
function fromCoordinators(): Registry {
    const result: Registry = {version:1,projects:[]};
    const directory = join(runDir(),"agents");
    if (!existsSync(directory)) return result;
    for (const name of readdirSync(directory).filter(f => /^[a-f0-9]{24}\.json$/.test(f)).sort()) {
        try {
            const path = join(directory,name);
            const stat = lstatSync(path);
            if (!stat.isFile()) continue;
            const {project} = JSON.parse(readFileSync(path,"utf8")) as {project?: unknown};
            if (typeof project !== "string") continue;
            const folder = nativeFolders.canonical(project);
            let made = 0;
            open(result,folder,nativeFolders.observe,() => idOf(made++ + "\0" + folder.path),Math.floor(stat.mtimeMs));
        } catch { /* A deleted folder or damaged file is not a project. */ }
    }
    return result;
}

export function nativeProjectStore(file = projectsFile()): ProjectStore {
    function read(): Registry {
        const found = readPrivateJson(file);
        if (found.kind === "missing") return fromCoordinators();
        // Refuse rather than guess. The file stays exactly as it is.
        if (found.kind === "unsafe") throw new ProjectError("state-unreadable","Unsafe project list: " + file,refusedFile(file));
        if (found.kind !== "value") throw new ProjectError("state-unreadable","The project list is damaged: " + file,{file});
        const {value} = found;
        const version = (value as {version?: unknown} | null)?.version;
        if (typeof version === "number" && version > 1) throw new ProjectError("state-newer","The project list was written by a newer CCC. Update CCC.");
        const parsed = registry.safeParse(value);
        if (!parsed.success) throw new ProjectError("state-unreadable","The project list is damaged: " + file,{file});
        return parsed.data;
    }
    return {
        read:remembered(() => file,read),
        update(operation) {
            const directory = dirname(file);
            mkdirSync(directory,{recursive:true,mode:0o700});
            const stat = lstatSync(directory);
            if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid()))
                throw new ProjectError("state-unreadable","Expected a private directory: " + directory,refusedFile(directory));
            if (process.platform !== "win32") chmodSync(directory,0o700);
            return withSharedMutationLock(file + ".lock",() => {
                const value = read();
                const before = JSON.stringify(value);
                const result = operation(value);
                if (JSON.stringify(value) !== before || !existsSync(file)) writeJsonFileAtomically(file,value);
                return result;
            },{waitMs:15000,reclaimStale:true});
        },
    };
}
