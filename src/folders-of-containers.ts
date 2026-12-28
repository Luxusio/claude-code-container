import { text } from "node:stream/consumers";
import { z } from "zod";
import { getProjectId } from "./utils.js";
import { bindNativeRuntimeInvocation, captureNativeRuntimeInvocation, resolveRuntime, runtimeSpawnSync } from "./container-runtime.js";

const labels = z.record(z.string(),z.string()).nullish().transform(value => value ?? {});
const described = z.array(z.object({Config:z.object({Labels:labels}),
    Mounts:z.array(z.object({Type:z.string(),Source:z.string().default(""),RW:z.boolean()})).nullish().transform(value => value ?? [])}));

/** Docker Desktop names a folder of this computer by its place in the machine of Docker. */
function here(source: string): string {
    const drive = /^\/(?:run\/desktop\/mnt\/host|host_mnt)\/([a-z])(?:\/(.*))?$/i.exec(source);
    if (process.platform === "win32") return drive ? drive[1].toUpperCase() + ":\\" + (drive[2] ?? "").replaceAll("/","\\") : source;
    return process.platform === "darwin" ? source.replace(/^\/host_mnt(?=\/)/,"") : source;
}

/** The containers of CCC that exist now. Undefined: the engine does not answer. */
async function containers(): Promise<z.infer<typeof described> | undefined> {
    let engine: ReturnType<typeof bindNativeRuntimeInvocation>;
    try {
        const runtime = resolveRuntime();
        try { engine = bindNativeRuntimeInvocation(captureNativeRuntimeInvocation(runtime)); } catch { return undefined; }
    } catch { return []; } // Neither Docker nor Podman is installed.
    const ask = async (...args: string[]) => {
        const child = engine.spawn(args,{stdio:["ignore","pipe","ignore"],timeout:10_000,killSignal:"SIGKILL"});
        const ended = new Promise<number | null>((resolve,reject) => { child.once("error",reject); child.once("close",resolve); });
        const [said,status] = await Promise.all([text(child.stdout!),ended]);
        if (status !== 0) throw new Error("The engine did not answer.");
        return said;
    };
    try {
        const ids = (await ask("ps","-aq","--no-trunc","--filter","label=ccc.managed=true")).split(/\s+/).filter(Boolean);
        if (!ids.length) return [];
        return described.parse(JSON.parse(await ask("inspect","--type","container",...ids)));
    } catch { return undefined; }
}
/** The folders of this computer in which they can write. */
export const foldersOfContainers = async (): Promise<string[] | undefined> => (await containers())?.flatMap(({Config,Mounts}) => [
    ...Mounts.flatMap(m => m.Type === "bind" && m.RW && m.Source ? [here(m.Source)] : []),
    // As this computer names it, whatever the engine makes of it.
    ...Config.Labels["ccc.project.path"] ? [Config.Labels["ccc.project.path"]] : []]);

/** Containers have it since the other tools got folders of their own there. Earlier ones write in those of this computer. */
export const ownToolsLabel = "ccc.tools=own";
/** Those without that label, by the project and profile that they were made for. */
export const earlierContainers = async () => (await containers())?.flatMap(({Config:{Labels:own}}) =>
    own["ccc.tools"] === "own" || !own["ccc.project.path"] ? [] : [{project:getProjectId(own["ccc.project.path"]),profile:own["ccc.profile"] || "default"}]);
/** Whether a container without that label may be left, also when the engine does not answer. */
export function hasEarlierContainers(): boolean {
    const count = (...labels: string[]) => {
        const {status,stdout} = runtimeSpawnSync(["ps","-aq",...["ccc.managed=true",...labels].flatMap(label => ["--filter","label=" + label])],{encoding:"utf8",timeout:10_000,killSignal:"SIGKILL"});
        return status === 0 ? String(stdout).split(/\s+/).filter(Boolean).length : undefined;
    };
    const all = count();
    return all === undefined || all !== 0 && all !== count(ownToolsLabel);
}
