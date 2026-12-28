import { getContainerName } from "../../docker.js";
import { bindNativeRuntimeInvocation, type NativeRuntimeInvocation } from "../../container-runtime.js";
import { containerEngine } from "../../server/adapters/containers.js";
import { ServerError } from "../../server/adapters/errors.js";
import { getActiveSessionsForProjectFamily } from "../../session.js";
import { getProjectId } from "../../utils.js";

/** Names of running containers. A stopped or missing engine runs none; one that does not answer is unknown. */
async function runningContainers(): Promise<string[] | undefined> {
    let engine: NativeRuntimeInvocation;
    try { engine = await containerEngine(); } catch (error) { return error instanceof ServerError ? [] : undefined; }
    return new Promise(done => {
        const child = bindNativeRuntimeInvocation(engine).spawn(["ps","--format","{{.Names}}"],{stdio:["ignore","pipe","ignore"],windowsHide:true});
        let text = "";
        const timer = setTimeout(() => { child.kill("SIGKILL"); done(undefined); },8000);
        child.stdout?.on("data",chunk => { text += chunk; });
        child.once("error",() => { clearTimeout(timer); done([]); });
        child.once("close",code => { clearTimeout(timer); done(code === 0 ? text.split(/\r?\n/).filter(Boolean) : []); });
    });
}
/** Sessions of the ccc command and containers of this folder, for every profile. */
export async function outsideUsers(path: string) {
    const name = getContainerName(path);
    const running = await runningContainers();
    return getActiveSessionsForProjectFamily(getProjectId(path)).length + (running ? running.filter(n => n === name || n.startsWith(name + "--p--")).length : 1);
}
