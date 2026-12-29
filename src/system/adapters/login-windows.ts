import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { featureDirectory } from "../../server/adapters/json-store.js";
import type { LoginItem } from "../ports/system.js";
import { lessMemory, nodeProgram, serverProcess } from "./installation.js";

const run = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run", approved = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run";
/** All programs of the user share these names. */
const name = "claude-code-container.server";
const starter = () => join(featureDirectory("system"),"login.mjs");

/** What starts now and after every update. An installation of ccc.mjs gets a new folder with each version, and only ccc.mjs knows the current one. */
function program(entry: string): [file: string, ...args: string[]] {
    const releases = dirname(dirname(dirname(entry))), launcher = join(dirname(releases),"ccc.mjs");
    return basename(releases) === "releases" && existsSync(launcher) ? [launcher,"agent","serve"] : [serverProcess(entry),"serve"];
}
/** The desktop app has a folder for each of its builds, beside each other, and removes those of earlier ones. */
const buildsOf = (entry: string) => { const builds = dirname(dirname(dirname(dirname(entry)))); return basename(builds) === "runtime" ? builds : undefined; };
/** Windows starts it in a folder of its own, which must not become a project. */
function script(node: string, [file,...args]: [string,...string[]]) {
    return "// " + JSON.stringify({node,file}) + `
import { homedir } from "node:os";
process.chdir(homedir());
process.argv.splice(1,process.argv.length,${[file,...args].map(a => JSON.stringify(a)).join(",")});
await import(${JSON.stringify(pathToFileURL(file).href)});
`;
}

/** Windows starts every value of this key when the user logs in, with the variables of the user. A task of the Task Scheduler would show a window.
 *  `reg`: its program, only for tests. Nothing starts or ends now. */
export function registryLogin(entry: string, {reg,environment = process.env}: {reg?: (args: string[]) => Promise<string | undefined>; environment?: NodeJS.ProcessEnv} = {}): LoginItem {
    const system = join(environment.SystemRoot ?? "C:\\Windows","System32");
    /** Undefined: it says that there is no such value. */
    const ask = reg ?? ((args: string[]) => new Promise<string | undefined>((done,fail) => {
        execFile(join(system,"reg.exe"),args,{timeout:5000,windowsHide:true},(error,stdout) => error ? error.code === 1 ? done(undefined) : fail(error) : done(stdout));
    }));
    const must = async (args: string[]) => { if (await ask(args) === undefined) throw new Error("Windows did not save the start at login."); };
    function saved() {
        try { return JSON.parse(readFileSync(starter(),"utf8").split("\n",1)[0].slice(3)) as {node: string; file: string}; }
        catch { return undefined; }
    }
    async function save() {
        const node = nodeProgram(environment.PATH ?? environment.Path), next = starter() + "." + process.pid;
        mkdirSync(dirname(next),{recursive:true,mode:0o700});
        writeFileSync(next,script(node,program(entry)),{mode:0o600,flush:true});
        // Without conhost a window of the terminal would stay open for as long as the server runs.
        await must(["add",run,"/v",name,"/t","REG_SZ","/d",`"${join(system,"conhost.exe")}" --headless "${node}" ${lessMemory} "${starter()}"`,"/f"]);
        // Last, because `renew` sees by this file whether everything is up to date.
        renameSync(next,starter());
    }
    return {
        async renew() {
            const builds = buildsOf(entry), {file} = saved() ?? {}, way = builds && file && relative(builds,file);
            if (!way || way.startsWith("..") || file === program(entry)[0] || await ask(["query",run,"/v",name]) === undefined) return;
            // A choice of the user in the settings of Windows stays.
            await save();
        },
        async state() {
            if (await ask(["query",run,"/v",name]) === undefined) return "off";
            const own = saved();
            if (own?.file !== program(entry)[0]) return "other";
            // The first byte is odd once the user has switched it off in the Task Manager or the settings.
            const [,first] = /REG_BINARY\s+([0-9A-F]{2})/i.exec(await ask(["query",approved,"/v",name]) ?? "") ?? [];
            if (first && parseInt(first,16) % 2) return "blocked";
            return existsSync(own.node) ? "on" : "stale";
        },
        async set(on) {
            if (!on) {
                await ask(["delete",run,"/v",name,"/f"]);
                return rmSync(starter(),{force:true});
            }
            await save();
            await ask(["delete",approved,"/v",name,"/f"]);
        },
    };
}
