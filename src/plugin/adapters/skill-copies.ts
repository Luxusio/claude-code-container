import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { featureDirectory } from "../../server/adapters/json-store.js";
import { getClaudeDir, getCodexDir } from "../../utils.js";
import { skillCopy, type Plugin, type SourceFile } from "../domain/index.js";

/** Where a CLI runs and whose login it uses. */
export interface CliPlace { provider: "claude" | "codex"; environment: "local" | "docker"; profile: string }

/** `own`: the folder on this computer. `argument`: what the CLI is told, with the path it sees itself. */
function target({provider,environment,profile}: CliPlace, name: string, revision: string) {
    const isDocker = environment === "docker", part = revision.slice(0,16);
    if (provider === "claude") {
        // A running container sees nothing new but the folder of its profile.
        if (isDocker) return {own:join(getClaudeDir(profile),"ccc-plugins",name,part),argument:"/home/ccc/.claude/ccc-plugins/" + name + "/" + part};
        const own = join(featureDirectory("plugins"),"skills",name,part);
        return {own,argument:own};
    }
    // Codex loads a plugin of its cache for one session if the session says so. Its settings stay as they are, so nothing appears in a Codex
    // outside of CCC. A marketplace for each version keeps the files of a session that still runs.
    const market = "ccc-" + part;
    return {own:join(isDocker ? getCodexDir(profile) : codexHome(),"plugins","cache",market,name,part),argument:name + "@" + market};
}
const codexHome = () => process.env.CODEX_HOME || join(homedir(),".codex");

async function isSame(folder: string, files: readonly SourceFile[]) {
    try {
        const names = (await readdir(folder,{recursive:true,withFileTypes:true})).filter(e => !e.isDirectory());
        if (names.length !== files.length) return false;
        for (const {path,bytes} of files) if (!(await readFile(join(folder,...path.split("/")))).equals(bytes)) return false;
        return true;
    } catch { return false; }
}
/** Puts the skills where the CLI finds them, and returns how to name them to it. */
export async function placeSkills(place: CliPlace, plugin: Plugin, revision: string, files: readonly SourceFile[]): Promise<string> {
    const {own,argument} = target(place,plugin.name,revision), copy = skillCopy(place.provider,plugin,files);
    if (await isSame(own,copy)) return argument;
    const temporary = own + ".new-" + randomUUID();
    try {
        for (const {path,bytes} of copy) {
            const file = join(temporary,...path.split("/"));
            await mkdir(dirname(file),{recursive:true});
            await writeFile(file,bytes);
        }
        await rm(own,{recursive:true,force:true});
        await rename(temporary,own);
    } finally { await rm(temporary,{recursive:true,force:true}); }
    return argument;
}
/** Takes away what `placeSkills` wrote for these versions, in every place it can have written to. */
export async function removeSkills(name: string, revisions: readonly string[], profiles: readonly string[]) {
    for (const revision of revisions) for (const provider of ["claude","codex"] as const) for (const place of [{provider,environment:"local" as const,profile:""},...profiles.map(profile => ({provider,environment:"docker" as const,profile}))]) {
        const {own} = target(place,name,revision);
        // The folder above belongs to this version alone as well, or is empty now.
        await rm(provider === "codex" ? dirname(dirname(own)) : own,{recursive:true,force:true});
    }
}
