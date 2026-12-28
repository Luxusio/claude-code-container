import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { hostProgram } from "@ccc/device-lab/program-search.js";
import { getContainerName } from "../../docker.js";
import { bindNativeRuntimeInvocation, type NativeRuntimeInvocation } from "../../container-runtime.js";
import { containerEngine } from "../../server/adapters/containers.js";
import { getActiveSessionsForProjectFamily } from "../../session.js";
import { getProjectId } from "../../utils.js";

type Listing = {names: string[]} | {missing: true} | undefined;
/** A stopped engine is not reachable, and runs nothing. One that this user may not use, or that Windows does not share with this
 *  Linux, holds nothing of theirs either. Everything else that goes wrong says nothing about its containers. */
const isStopped = (problem: string) => /permission denied while trying to connect to the docker|could not be found in this WSL|cannot connect to the docker daemon|is the docker daemon running|failed to connect to the docker api|error during connect|docker desktop is not running|connection refused|unable to connect to podman/i.test(problem);
const list = (args: string[], start: (args: string[], options: SpawnOptions) => ChildProcess) => new Promise<Listing>(done => {
    const child = start(["ps",...args,"--format","{{.Names}}"],{stdio:["ignore","pipe","pipe"],windowsHide:true});
    let text = "", problem = "";
    const timer = setTimeout(() => { child.kill("SIGKILL"); done(undefined); },8000);
    child.stdout?.on("data",chunk => { text += chunk; });
    child.stderr?.on("data",chunk => { problem = (problem + chunk).slice(-4000); });
    child.once("error",error => { clearTimeout(timer); done((error as NodeJS.ErrnoException).code === "ENOENT" ? {missing:true} : undefined); });
    child.once("close",code => { clearTimeout(timer); done(code === 0 ? {names:text.split(/\r?\n/).filter(Boolean)} : isStopped(problem + text) ? {names:[]} : undefined); });
});
/** The answers of the engine that CCC uses, or of each one if it cannot tell which. */
async function listAll(args: string[], findEngine: typeof containerEngine) {
    let engine: NativeRuntimeInvocation | undefined;
    try { engine = await findEngine(); } catch { /* None was found, or one did not answer in time. Each is asked below. */ }
    return await Promise.all(engine ? [list(args,bindNativeRuntimeInvocation(engine).spawn)]
        : ["docker","podman"].map(program => list(args,(args,options) => spawn(hostProgram(program),args,options))));
}
const names = (found: Listing[]) => found.flatMap(one => one && "names" in one ? one.names : []);
/** Names of running containers. A stopped or missing engine runs none; one that does not answer is unknown. */
export async function runningContainers(findEngine = containerEngine): Promise<string[] | undefined> {
    const found = await listAll([],findEngine);
    return found.some(one => one === undefined) ? undefined : names(found);
}
/** The one of the standard profile and those of the others. */
const belongsTo = (path: string) => {
    const own = getContainerName(path);
    return (name: string) => name === own || name.startsWith(own + "--p--");
};
/** Containers of these folders that stand still, for every profile. An engine that does not answer names none. */
export async function stoppedContainers(paths: string[], findEngine = containerEngine) {
    const found = names(await listAll(["-a","--filter","status=exited","--filter","status=created"],findEngine)).sort();
    return new Map(paths.map(path => [path,found.filter(belongsTo(path))] as const).filter(([,own]) => own.length));
}
/** Sessions of the ccc command and containers of this folder, for every profile. `unknown`: no session, but the engine does not answer. */
export async function outsideUsers(path: string, findEngine = containerEngine): Promise<number | "unknown"> {
    const running = await runningContainers(findEngine);
    const users = getActiveSessionsForProjectFamily(getProjectId(path)).length + (running ?? []).filter(belongsTo(path)).length;
    return running || users ? users : "unknown" as const;
}
