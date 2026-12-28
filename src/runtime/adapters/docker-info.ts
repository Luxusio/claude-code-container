import type { NativeRuntimeInvocation } from "../ports/container-runtime-invocation.js";

/** Everything at once: on Windows every further question costs a new process. */
export const dockerInfoCommand = ["info", "--format", "{{json .}}"];

/** What CCC wants to know of the Docker engine and its program. */
export interface DockerInfo { system: string; rootless: boolean; clientVersion?: string }

/** Some versions of Docker print the rest all the same when the engine does not answer, and end without an error. */
export const engineRefused = (printed: unknown) => /"ServerErrors":\s*\[\s*"/.test(String(printed));

/** `undefined`: the engine did not answer. */
export function dockerInfo(printed: unknown): DockerInfo | undefined {
    let info: { ID?: unknown; ServerVersion?: unknown; OperatingSystem?: unknown; SecurityOptions?: unknown; ClientInfo?: { Version?: unknown } | null } | null;
    try { info = JSON.parse(String(printed)) as typeof info; } catch { return undefined; }
    if (!info || !(info.ID || info.ServerVersion || info.OperatingSystem) || engineRefused(printed)) return undefined;
    const clientVersion = /\b\d+\.\d+(?:\.\d+)?/.exec(String(info.ClientInfo?.Version ?? ""))?.[0];
    return {
        system: String(info.OperatingSystem ?? ""),
        rootless: Array.isArray(info.SecurityOptions) && info.SecurityOptions.some(option => String(option).toLowerCase().includes("rootless")),
        ...(clientVersion ? { clientVersion } : {}),
    };
}

const remembered = new WeakMap<NativeRuntimeInvocation, DockerInfo>();
/** Whoever wants to know what kind of engine this is finds the answer here and does not ask again. */
export function rememberDockerInfo(invocation: NativeRuntimeInvocation, printed: unknown): void {
    const info = dockerInfo(printed);
    if (info) remembered.set(invocation, info);
}
export const rememberedDockerInfo = (invocation: NativeRuntimeInvocation) => remembered.get(invocation);
