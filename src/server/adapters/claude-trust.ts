import { lstatSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { CccError } from "../../failure/domain/index.js";
import { isOwnDirectory, readLink } from "../../git/adapters/files.js";
import { realPath, sameSpelling } from "../../real-path.js";

/** Where Claude on this computer notes what the user answered about a folder. An earlier version wrote the first one, and it still counts where it is. */
const records = () => process.env.CLAUDE_CONFIG_DIR ? [join(process.env.CLAUDE_CONFIG_DIR,".config.json"),join(process.env.CLAUDE_CONFIG_DIR,".claude.json")]
    : [join(homedir(),".claude",".config.json"),join(homedir(),".claude.json")];
function answered(): Map<string,boolean> {
    for (const file of records()) {
        let projects: unknown;
        try { projects = (JSON.parse(readFileSync(file,"utf8")) as {projects?: unknown}).projects; }
        catch (error) { if ((error as {code?: unknown}).code === "ENOENT") continue; return new Map(); }
        return new Map(Object.entries(projects ?? {}).map(([path,noted]) => [path,(noted as {hasTrustDialogAccepted?: unknown} | null)?.hasTrustDialogAccepted === true]));
    }
    return new Map();
}
/** Whether the user has told Claude that they trust this folder: for itself, for one above it up to its repository, or for the repository that it is a working tree of.
 *  Claude Code 2.1.358 asks in exactly the other cases. */
export function isTrustedByClaude(folder: string) {
    const known = answered(), own = (() => { try { return realPath(folder); } catch { return folder; } })();
    const isNoted = (path: string) => known.get(path.replaceAll("\\","/")) === true || known.get(path) === true
        || process.platform === "win32" && [...known].some(([noted,is]) => is && sameSpelling(noted,path));
    for (let path = own, last = ""; path !== last; last = path, path = dirname(path)) {
        if (isNoted(path)) return true;
        const entry = join(path,".git");
        try { if (!statSync(entry,{throwIfNoEntry:false})) continue; } catch { return false; }
        // The answer for its working trees stands at the main folder, and without one at the repository itself.
        const link = readLink(path);
        return lstatSync(entry).isFile() && link.kind === "worktree" && isOwnDirectory(link.directory,link.common) && isNoted(basename(link.common) === ".git" ? dirname(link.common) : link.common);
    }
    return false;
}
/** Claude asks about a new folder only in a terminal. A run without one starts where the user has answered. */
export function checkTrustedByClaude(folder: string) {
    if (isTrustedByClaude(folder)) return;
    const isHome = (() => { try { return sameSpelling(realPath(homedir()),realPath(folder)); } catch { return false; } })();
    // What the user answers about their home folder counts for that one session only.
    if (isHome) throw new CccError("home-untrusted","Claude does not remember that the home folder is trusted. Work in a folder of its own.");
    throw new CccError("folder-untrusted","Claude has not been told yet whether this folder is trusted. Open Claude there in a terminal once and answer its question.");
}
