import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { featureDirectory } from "../../server/adapters/json-store.js";
import type { Provider } from "../domain/session.js";
import { hookCommand, hookFiles } from "./hook-command.js";
import { getClaudeDir, getCodexDir } from "../../utils.js";

const files = [".claude-plugin/plugin.json","hooks/hooks.json","hooks/register.ts"];
const read = (path: string) => { try { return readFileSync(path,"utf8"); } catch { return undefined; } };
const source = (path: string) => fileURLToPath(new URL("../../../scripts/" + path,import.meta.url));
function place(from: string, folder: string, names: string[]) {
    for (const file of names) {
        const text = readFileSync(join(source(from),file),"utf8"), path = join(folder,file);
        if (read(path) === text) continue;
        mkdirSync(dirname(path),{recursive:true,mode:0o700});
        // A session that starts at the same moment never reads half a file.
        const fresh = path + ".new-" + randomUUID();
        writeFileSync(fresh,text,{mode:0o600,flush:true});
        renameSync(fresh,path);
    }
}
/** Every content gets its own folder, so running sessions keep the files they started with. Returns its name. */
function placeVersion(from: string, folder: string, names: string[]) {
    const hash = createHash("sha256");
    for (const file of names) hash.update(file + "\0").update(readFileSync(join(source(from),file))).update("\0");
    const version = hash.digest("hex").slice(0,16);
    place(from,join(folder,version),names);
    return version;
}
/** Files that a container reads. Docker Desktop shows a replaced file up to half a minute later in there, but a new one at once.
 *  So a session after an update of CCC never starts with the earlier files. */
const placeForContainer = (from: string, home: string, inside: string, names: string[]) =>
    inside + "/ccc-link/" + placeVersion(from,join(home,"ccc-link"),names);
/** The extension of Claude Code that takes messages of CCC. A copy, because Claude writes its own files next to what it loads.
 *  `profile`: for a container, which sees nothing new but the folders of its profile. Returns the path that Claude sees. */
export function claudeLink(profile?: string) {
    if (profile !== undefined) return placeForContainer("claude-link",getClaudeDir(profile),"/home/ccc/.claude",files);
    const folder = join(featureDirectory("claude-link"),"ccc-link");
    place("claude-link",folder,files);
    return folder;
}
/** Codex in a terminal, started so that CCC can also add messages to its conversation. */
export const linkedCodex = (codex: string, args: readonly string[]) => ({file:process.execPath,args:[source("codex-link/run.mjs"),codex,...args]});
/** The same program for a container. */
export function codexLink(profile: string) {
    return placeForContainer("codex-link",getCodexDir(profile),"/home/ccc/.codex",["run.mjs"]) + "/run.mjs";
}
/** The hooks of a session on this computer. A copy, because the session outlives an update of CCC. */
export function localHooks() {
    const folder = join(featureDirectory("claude-link"),"hooks");
    return hookCommand(join(folder,placeVersion("agent-hooks",folder,hookFiles)),process.execPath);
}
/** The same for a container, which has its own Node.js. */
export function containerHooks(provider: Provider, profile: string) {
    const [home,inside] = provider === "codex" ? [getCodexDir(profile),"/home/ccc/.codex"] : [getClaudeDir(profile),"/home/ccc/.claude"];
    return hookCommand(placeForContainer("agent-hooks",home,inside,hookFiles));
}
