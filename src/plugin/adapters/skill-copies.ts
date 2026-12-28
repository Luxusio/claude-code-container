import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createBelow, readIn, readTree, removeBelow, renameBelow, UnsafeFile, within } from "@ccc/safe-files";
import { featureDirectory } from "../../server/adapters/json-store.js";
import { getClaudeDir, getCodexDir } from "../../utils.js";
import { skillCopy, type Plugin, type SourceFile } from "../domain/index.js";

/** Where a CLI runs and whose login it uses. */
export interface CliPlace { provider: "claude" | "codex"; environment: "local" | "docker"; profile: string }

/** `root`: the folder on this computer that the user or CCC chose. A container can write what is below it. `below`: the place of the copy in there. `argument`: what the CLI is told, with the path it sees itself. */
function target({provider,environment,profile}: CliPlace, name: string, revision: string) {
    const isDocker = environment === "docker", part = revision.slice(0,16);
    if (provider === "claude") {
        // A running container sees nothing new but the folder of its profile.
        if (isDocker) return {root:getClaudeDir(profile),below:["ccc-plugins",name,part].join("/"),argument:"/home/ccc/.claude/ccc-plugins/" + name + "/" + part};
        const root = featureDirectory("plugins"), below = ["skills",name,part].join("/");
        return {root,below,argument:join(root,below)};
    }
    // Codex loads a plugin of its cache for one session if the session says so. Its settings stay as they are, so nothing appears in a Codex
    // outside of CCC. A marketplace for each version keeps the files of a session that still runs.
    const market = "ccc-" + part;
    // On this computer the user may have put the cache elsewhere with a link.
    return {root:isDocker ? getCodexDir(profile) : join(codexHome(),"plugins","cache"),below:[...(isDocker ? ["plugins","cache"] : []),market,name,part].join("/"),argument:name + "@" + market};
}
const codexHome = () => process.env.CODEX_HOME || join(homedir(),".codex");

async function isSame(root: string, below: string, files: readonly SourceFile[]) {
    const wanted = new Map(files.map(({path,bytes}) => [below + "/" + path,bytes]));
    try {
        await readTree(root,below,({path,kind}) => {
            if (kind === "folder") return 0;
            const bytes = wanted.get(path);
            if (!bytes) throw new Error("One more: " + path);
            return bytes.length;
        },(path,found) => {
            if (!found.equals(wanted.get(path)!)) throw new Error("Another content: " + path);
            wanted.delete(path);
        });
        if (wanted.size) return false;
        // An earlier CCC wrote all of them without the right to execute.
        const {path,bytes} = files[0], slash = (below + "/" + path).lastIndexOf("/");
        return process.platform === "win32" || within(root,(below + "/" + path).slice(0,slash),held => (readIn(held,(below + "/" + path).slice(slash + 1),bytes.length).mode & 0o100) !== 0);
    } catch { return false; }
}
/** One after another for each folder. Two sessions that start together would replace the copy of each other. */
const placing = new Map<string,Promise<unknown>>();
/** Puts the skills where the CLI finds them, and returns how to name them to it. */
export function placeSkills(...copy: Parameters<typeof place>): Promise<string> {
    const [{provider,environment,profile},{name},revision] = copy, key = JSON.stringify([provider,environment,profile,name,revision]);
    const placed = (placing.get(key) ?? Promise.resolve()).catch(() => undefined).then(() => place(...copy));
    placing.set(key,placed);
    void placed.catch(() => undefined).finally(() => { if (placing.get(key) === placed) placing.delete(key); });
    return placed;
}
async function place(cli: CliPlace, plugin: Plugin, revision: string, files: readonly SourceFile[]): Promise<string> {
    const {root,below,argument} = target(cli,plugin.name,revision), copy = skillCopy(cli.provider,plugin,files);
    if (await isSame(root,below,copy)) return argument;
    mkdirSync(root,{recursive:true});
    const temporary = below + ".new-" + randomUUID();
    try {
        for (const {path,bytes} of copy) createBelow(root,temporary + "/" + path,bytes,{mode:0o777}); // a skill may tell the agent to run one of them
        removeBelow(root,below);
        renameBelow(root,temporary,below.slice(below.lastIndexOf("/") + 1));
    } catch (error) {
        // Another CCC may have put the same copy there meanwhile.
        if (!await isSame(root,below,copy)) throw error;
    } finally { removeBelow(root,temporary); }
    return argument;
}
/** Takes away what `placeSkills` wrote for these versions, in every place it can have written to. */
export async function removeSkills(name: string, revisions: readonly string[], profiles: readonly string[]) {
    for (const revision of revisions) for (const provider of ["claude","codex"] as const) for (const place of [{provider,environment:"local" as const,profile:""},...profiles.map(profile => ({provider,environment:"docker" as const,profile}))]) {
        const {root,below} = target(place,name,revision);
        // The folder above belongs to this version alone as well, or is empty now.
        try { removeBelow(root,provider === "codex" ? below.split("/").slice(0,-2).join("/") : below); }
        catch (error) { if (!(error instanceof UnsafeFile)) throw error; } // a link stands there, and CCC writes nothing through one
    }
}
