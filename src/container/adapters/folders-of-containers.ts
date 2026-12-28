import { text } from "node:stream/consumers";
import { z } from "zod";
import { bindNativeRuntimeInvocation, captureNativeRuntimeInvocation, resolveRuntime } from "../../container-runtime.js";

const labels = z.record(z.string(),z.string()).nullish().transform(value => value ?? {});
const described = z.array(z.object({Config:z.object({Labels:labels}),
    Mounts:z.array(z.object({Type:z.string(),Source:z.string().default(""),RW:z.boolean()})).nullish().transform(value => value ?? [])}));

/** Docker Desktop names a folder of this computer by its place in the machine of Docker. */
function here(source: string): string {
    const drive = /^\/(?:run\/desktop\/mnt\/host|host_mnt)\/([a-z])(?:\/(.*))?$/i.exec(source);
    if (process.platform === "win32") return drive ? drive[1].toUpperCase() + ":\\" + (drive[2] ?? "").replaceAll("/","\\") : source;
    return process.platform === "darwin" ? source.replace(/^\/host_mnt(?=\/)/,"") : source;
}

/** The folders of this computer in which the containers of CCC can write that exist now. Undefined: the engine does not answer. */
export async function foldersOfContainers(): Promise<string[] | undefined> {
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
        const found = described.parse(JSON.parse(await ask("inspect","--type","container",...ids)));
        return found.flatMap(({Config,Mounts}) => [...Mounts.flatMap(m => m.Type === "bind" && m.RW && m.Source ? [here(m.Source)] : []),
            // As this computer names it, whatever the engine makes of it.
            ...Config.Labels["ccc.project.path"] ? [Config.Labels["ccc.project.path"]] : []]);
    } catch { return undefined; }
}
