import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { withSharedMutationLock, writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { cccHome, runDir } from "../../home-layout.js";
import { open, ProjectError, type Registry } from "../domain/registry.js";
import type { Clock, ProjectStore } from "../ports/store.js";
import { nativeFolders } from "./folders.js";

const text = z.string().min(1).max(4096);
const registry = z.object({version:z.literal(1), projects:z.array(z.object({
    id:z.uuid(), name:text, createdAt:z.number(), archived:z.boolean(),
    checkouts:z.array(z.object({id:z.uuid(),path:text,identity:z.object({device:text,inode:text,born:text})})).min(1),
}))});

// Kept outside run/, which may be deleted at any time.
export const projectsFile = () => join(cccHome(),"server","projects.json");

/** Earlier versions left the project path in one coordinator file per project. */
function fromCoordinators(clock: Clock): Registry {
    const result: Registry = {version:1,projects:[]};
    const directory = join(runDir(),"agents");
    if (!existsSync(directory)) return result;
    for (const name of readdirSync(directory).filter(f => /^[a-f0-9]{24}\.json$/.test(f)).sort()) {
        try {
            const path = join(directory,name);
            if (!lstatSync(path).isFile()) continue;
            const {project} = JSON.parse(readFileSync(path,"utf8")) as {project?: unknown};
            if (typeof project === "string") open(result,nativeFolders.canonical(project),nativeFolders.observe,clock.id,clock.now());
        } catch { /* A deleted folder or damaged file is not a project. */ }
    }
    return result;
}

export function nativeProjectStore(clock: Clock, file = projectsFile()): ProjectStore {
    function read(): Registry {
        let source: string;
        try {
            const stat = lstatSync(file);
            if (!stat.isFile() || (process.getuid && stat.uid !== process.getuid()) || (process.platform !== "win32" && (stat.mode & 0o077)))
                throw new ProjectError("state-unreadable","Unsafe project list: " + file);
            source = readFileSync(file,"utf8");
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return fromCoordinators(clock);
            throw error;
        }
        // Refuse rather than guess. The file stays exactly as it is.
        let value: unknown;
        try { value = JSON.parse(source); }
        catch { throw new ProjectError("state-unreadable","The project list is damaged: " + file); }
        const version = (value as {version?: unknown} | null)?.version;
        if (typeof version === "number" && version > 1) throw new ProjectError("state-newer","The project list was written by a newer CCC. Update CCC.");
        const parsed = registry.safeParse(value);
        if (!parsed.success) throw new ProjectError("state-unreadable","The project list is damaged: " + file);
        return parsed.data;
    }
    return {
        read,
        update(operation) {
            const directory = dirname(file);
            mkdirSync(directory,{recursive:true,mode:0o700});
            const stat = lstatSync(directory);
            if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) throw new ProjectError("state-unreadable","Expected a private directory: " + directory);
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
