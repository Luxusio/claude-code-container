import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { featureDirectory } from "../../server/adapters/json-store.js";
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
        writeFileSync(fresh,text,{mode:0o600});
        renameSync(fresh,path);
    }
}
/** The extension of Claude Code that takes messages of CCC. A copy, because Claude writes its own files next to what it loads.
 *  `profile`: for a container, which sees nothing new but the folders of its profile. Returns the path that Claude sees. */
export function claudeLink(profile?: string) {
    const folder = profile === undefined ? join(featureDirectory("claude-link"),"ccc-link") : join(getClaudeDir(profile),"ccc-link");
    place("claude-link",folder,files);
    return profile === undefined ? folder : "/home/ccc/.claude/ccc-link";
}
/** Codex in a terminal, started so that CCC can also add messages to its conversation. */
export const linkedCodex = (codex: string, args: readonly string[]) => ({file:process.execPath,args:[source("codex-link/run.mjs"),codex,...args]});
/** The same program for a container. */
export function codexLink(profile: string) {
    place("codex-link",join(getCodexDir(profile),"ccc-link"),["run.mjs"]);
    return "/home/ccc/.codex/ccc-link/run.mjs";
}
