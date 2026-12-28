import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, extname, isAbsolute, join } from "node:path";
import { ServerError } from "./errors.js";

/** What starts a program. `args` come before those of the caller. */
export interface Program { file: string; args: string[] }
const isWindows = process.platform === "win32";

/** The names under which a shell of this system looks for a program. Windows starts no file without one of these endings,
 *  and npm puts a script for other shells under the bare name. */
function namesOf(name: string, env: Record<string,string>, windows: boolean) {
    if (!windows) return [name];
    const endings = (env.PATHEXT || ".COM;.EXE;.BAT;.CMD").toLowerCase().split(";").filter(Boolean);
    return endings.includes(extname(name).toLowerCase()) ? [name] : endings.map(ending => name + ending);
}
/** npm and pnpm install a command file on Windows that only passes its arguments on to the real program. Windows starts it
 *  through cmd.exe, which would cut a prompt at its first line and carry out parts of it. So CCC starts the real program itself. */
function behind(file: string): Program | undefined {
    const [,target] = /"%(?:~dp0|dp0%)\\?([^"%]+)"\s+%\*/.exec(readFileSync(file,"utf8")) ?? [];
    if (!target) return undefined;
    const path = join(dirname(file),...target.split("\\"));
    if (/\.[cm]?js$/i.test(path)) return {file:process.execPath,args:[path]};
    return /\.exe$/i.test(path) ? {file:path,args:[]} : undefined;
}

/** Finds a program the way a shell would, so a missing CLI is reported before a session exists. */
export function program(name: string, env: Record<string,string>, windows = isWindows): Program {
    // The installers of these CLIs put their command there. A server that ran before, or one that no shell started, does not have it in its PATH.
    // Windows tells the present PATH, see `refreshProgramFolders`.
    const own = windows ? [] : [join(env.HOME || homedir(),".local/bin")];
    for (const directory of [...(env.PATH ?? "").split(windows ? ";" : delimiter),...own]) {
        if (!isAbsolute(directory)) continue;
        for (const candidate of namesOf(name,env,windows)) {
            const path = join(directory,candidate);
            try {
                accessSync(path,constants.X_OK);
                if (!statSync(path).isFile()) continue;
            } catch { continue; }
            if (!windows || !/\.(cmd|bat)$/i.test(path)) return {file:path,args:[]};
            const real = behind(path);
            if (real) return real;
            throw new ServerError("runtime-missing",path + " is a command file that CCC cannot start. Install " + name + " with its own installer or npm.",{tool:name});
        }
    }
    throw new ServerError("runtime-missing",name + " is not installed on this computer.",{tool:name});
}
