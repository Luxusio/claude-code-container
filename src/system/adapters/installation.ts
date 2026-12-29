import { execFile } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { windowsPathEntries } from "@ccc/device-lab/program-search.js";
import { basename, delimiter, dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { fileStamp } from "../../file-identity.js";
import type { Installation, Readiness } from "../domain/update.js";

/** The server mostly waits. This takes a fifth less memory, for a slower first run of code that is seldom repeated. */
export const lessMemory = "--optimize-for-size";
/** Starts or asks the server of an installation. Every version keeps this path and its two modes. */
export const serverProcess = (entry: string) => join(dirname(entry),"system","composition","server-process.js");

/** The program that the `ccc` command starts now. On Windows every installation has a folder of its own, and ccc.mjs names the current one,
 *  see scripts/install.js. Elsewhere the path stays the same. */
export function currentEntry(entry: string) {
    const release = dirname(dirname(entry)), releases = dirname(release);
    if (basename(releases) !== "releases" || !basename(release).startsWith("release-")) return entry;
    try {
        const address = /^const entry = (".*");$/m.exec(readFileSync(join(dirname(releases),"ccc.mjs"),"utf8"));
        const current = fileURLToPath(z.string().parse(JSON.parse(address![1])));
        return basename(current) === "index.js" && existsSync(current) ? current : entry;
    } catch { return entry; }
}

/** Reads the files next to the running command. Undefined while they are incomplete. */
export function installation(entry: string): Installation | undefined {
    try {
        const manifest = join(dirname(dirname(entry)),"package.json");
        const {version} = z.object({version:z.string().min(1).max(100)}).parse(JSON.parse(readFileSync(manifest,"utf8")));
        // npm gives every file the same date, so a new file also counts as a change.
        const stamp = [manifest,entry].map(path => fileStamp(statSync(path,{bigint:true}))).join("-");
        return {version,stamp};
    } catch { return undefined; }
}

/** Folders that are there only until the next start of the computer, or for one shell, as fnm makes them. */
const passing = (folder: string) => [process.env.XDG_RUNTIME_DIR,"/run"].some(place => place && !relative(place,folder).startsWith("..") && !isAbsolute(relative(place,folder)))
    || folder.split(/[\\/]/).includes("fnm_multishells");
/** What of PATH a program that starts at the next login can use. */
export const lastingPath = (path: string) => path.split(delimiter).filter(folder => !passing(folder)).join(delimiter);
/** The Node.js that runs this server, by a path that survives its next update if PATH has one. */
export function nodeProgram(path = process.env.PATH ?? "", current = process.execPath) {
    const found = (process.platform === "win32" ? windowsPathEntries(path) : path.split(delimiter)).filter(folder => isAbsolute(folder) && !passing(folder)).map(folder => join(folder,process.platform === "win32" ? "node.exe" : "node")).filter(existsSync);
    const real = existsSync(current) ? realpathSync(current) : undefined;
    return found.find(file => !real || realpathSync(file) === real) ?? (real && passing(dirname(current)) ? real : current);
}

const answer = z.object({release:z.string(),owner:z.enum(["reachable","absent","incompatible","silent"]),state:z.enum(["readable","newer","unreadable"])});
/** Asks the installed version, with its own code, whether it can start and reach the terminals that run now.
 *  macOS examines newly installed programs on their first start, so this can take a while. */
export function readiness(script: string, loader: string[] = []): Promise<Readiness | undefined> {
    return new Promise(done => {
        execFile(nodeProgram(),[...loader,script,"check"],{cwd:homedir(),timeout:45000,killSignal:"SIGKILL",windowsHide:true,maxBuffer:65536},(error,stdout) => {
            if (error) return done(undefined);
            try { done(answer.parse(JSON.parse(stdout.trim().split("\n").pop() ?? ""))); } catch { done(undefined); }
        });
    });
}
