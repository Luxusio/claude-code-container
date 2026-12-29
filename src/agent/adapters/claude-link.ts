import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readBelow, replaceBelow } from "@ccc/safe-files";
import { featureDirectory } from "../../server/adapters/json-store.js";
import type { Provider } from "../domain/session.js";
import { hookFiles, hooksIn, unixHooks } from "./hook-command.js";
import { ownToolFolder } from "../../home-layout.js";
import { getClaudeDir, getCodexDir } from "../../utils.js";

const files = [".claude-plugin/plugin.json","hooks/hooks.json","hooks/register.ts"];
const source = (path: string) => fileURLToPath(new URL("../../../scripts/" + path,import.meta.url));
/** Whether the file has this content. One that cannot be read is written again. */
function has(root: string, path: string, wanted: Buffer) {
    try { return readBelow(root,path,wanted.length).equals(wanted); } catch { return false; }
}
/** `root`: a folder of CCC, or one of a profile, in which a container can put links. `folder`: below it. */
function place(from: string, root: string, folder: string, names: string[]) {
    mkdirSync(root,{recursive:true,mode:0o700});
    for (const file of names) {
        const content = readFileSync(join(source(from),file)), path = folder + "/" + file;
        // A session that starts at the same moment never reads half a file.
        if (!has(root,path,content)) replaceBelow(root,path,content,{mode:0o600,folders:0o700,flush:true});
    }
}
/** Every content gets its own folder, so running sessions keep the files they started with. Returns its name. */
function placeVersion(from: string, root: string, folder: string, names: string[]) {
    const hash = createHash("sha256");
    for (const file of names) hash.update(file + "\0").update(readFileSync(join(source(from),file))).update("\0");
    const version = hash.digest("hex").slice(0,16);
    place(from,root,folder + "/" + version,names);
    return version;
}
/** Files that a container reads. Docker Desktop shows a replaced file up to half a minute later in there, but a new one at once.
 *  So a session after an update of CCC never starts with the earlier files. */
const placeForContainer = (from: string, home: string, inside: string, names: string[]) =>
    inside + "/ccc-link/" + placeVersion(from,home,"ccc-link",names);
/** The extension of Claude Code that takes messages of CCC. A copy, because Claude writes its own files next to what it loads.
 *  `profile`: for a container, which sees nothing new but the folders of its profile. Returns the path that Claude sees. */
export function claudeLink(profile?: string) {
    if (profile !== undefined) return placeForContainer("claude-link",getClaudeDir(profile),"/home/ccc/.claude",files);
    const root = featureDirectory("claude-link");
    place("claude-link",root,"ccc-link",files);
    return join(root,"ccc-link");
}
/** Codex in a terminal, started so that CCC can also add messages to its conversation. */
export const linkedCodex = (codex: string, args: readonly string[]) => ({file:process.execPath,args:[source("codex-link/run.mjs"),codex,...args]});
/** The same program for a container. */
export function codexLink(profile: string) {
    return placeForContainer("codex-link",getCodexDir(profile),"/home/ccc/.codex",["run.mjs"]) + "/run.mjs";
}
const pluginFiles = ["link.mjs","package.json"];
/** The plugin with which OpenCode takes messages of CCC and says what it does. Its version 2 only takes a folder. `profile`: for a container. */
export function opencodeLink(profile?: string) {
    if (profile !== undefined) return placeForContainer("opencode-link",ownToolFolder(".config/opencode",profile),"/home/ccc/.config/opencode",pluginFiles);
    const root = featureDirectory("claude-link");
    return join(root,"opencode-link",placeVersion("opencode-link",root,"opencode-link",pluginFiles));
}
/** The hooks of a session on this computer. A copy, because the session outlives an update of CCC. */
export function localHooks() {
    const root = featureDirectory("claude-link");
    return hooksIn(join(root,"hooks",placeVersion("agent-hooks",root,"hooks",hookFiles)));
}
/** The same for a container, which has its own Node.js. */
export function containerHooks(provider: Provider, profile: string) {
    const [home,inside] = provider === "antigravity" ? [ownToolFolder(".gemini",profile),"/home/ccc/.gemini"] : provider === "codex" ? [getCodexDir(profile),"/home/ccc/.codex"] : [getClaudeDir(profile),"/home/ccc/.claude"];
    return unixHooks(placeForContainer("agent-hooks",home,inside,hookFiles));
}
