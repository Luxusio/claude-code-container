import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { delimiter, dirname, extname, isAbsolute, join } from "node:path";
import { windowsPathEntries } from "@ccc/device-lab/program-search.js";
import type { Program } from "../../tool/domain/index.js";
import { ServerError } from "./errors.js";

export type { Program } from "../../tool/domain/index.js";
const isWindows = process.platform === "win32";

/** The names under which a shell of this system looks for a program. PATHEXT can also name scripts, which only a shell starts,
 *  and npm puts a script for other shells under the bare name. */
export function namesOf(name: string, env: Record<string,string>, windows: boolean) {
    if (!windows) return [name];
    const endings = (env.PATHEXT || ".COM;.EXE;.BAT;.CMD").toLowerCase().split(";").filter(ending => [".com",".exe",".bat",".cmd"].includes(ending));
    return endings.includes(extname(name).toLowerCase()) ? [name] : endings.map(ending => name + ending);
}
/** npm and pnpm install a command file on Windows that only passes its arguments on to the real program. Windows starts it
 *  through cmd.exe, which would cut a prompt at its first line and carry out parts of it. So CCC starts the real program itself. */
function real(file: string): Program | undefined {
    const [,target] = /"%(?:~dp0|dp0%)\\?([^"%]+)"\s+%\*/.exec(readFileSync(file,"utf8")) ?? [];
    if (!target) return undefined;
    const path = join(dirname(file),...target.split("\\"));
    if (/\.[cm]?js$/i.test(path)) return {file:process.execPath,args:[path]};
    return /\.exe$/i.test(path) ? {file:path,args:[]} : undefined;
}

/** What really runs behind a file. Undefined for a command file that CCC does not know. */
export const behind = (file: string): Program | undefined => /\.(cmd|bat)$/i.test(file) ? real(file) : {file,args:[]};
/** The files with this name in these folders that can run, in their order. */
export function inFolders(name: string, env: Record<string,string>, windows: boolean, folders: string[]) {
    return folders.filter(isAbsolute).flatMap(folder => namesOf(name,env,windows).map(candidate => join(folder,candidate))).filter(path => {
        try {
            accessSync(path,constants.X_OK);
            return statSync(path).isFile();
        } catch { return false; }
    });
}
/** The files with this name in PATH. */
export const inPath = (name: string, env: Record<string,string>, windows: boolean) =>
    inFolders(name,env,windows,windows ? windowsPathEntries(env.PATH ?? "") : (env.PATH ?? "").split(delimiter));
/** Finds a program that a plugin names the way a shell would. The AI tools are found by `src/tool`. */
export function program(name: string, env: Record<string,string>, windows = isWindows): Program {
    const [path] = inPath(name,env,windows);
    if (path === undefined) throw new ServerError("runtime-missing",name + " is not installed on this computer.",{tool:name});
    const found = behind(path);
    if (!found) throw new ServerError("runtime-missing",path + " is a command file that CCC cannot start. Install " + name + " with its own installer or npm.",{tool:name});
    return found;
}
