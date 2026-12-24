import { isDockerDesktop } from "../../docker.js";
import type { Provider } from "../domain/session.js";
import { containerHooks } from "./claude-link.js";
import { nativeArguments, type AgentPlugins, type Prompt } from "./native.js";

const onHost = "127.0.0.1", inContainer = "host.docker.internal";
export const hostUrl = (port: number) => "http://" + onHost + ":" + port;
/** The coordinator as a CCC container reaches it. */
export function guestUrl(port: number) {
    return process.platform === "linux" && !isDockerDesktop() ? hostUrl(port) : "http://" + inContainer + ":" + port;
}
/** The `Host` of a request to one of the two addresses above. */
export const isCoordinatorHost = (host: string | undefined, port?: number) => [onHost,inContainer].some(name => host === name + ":" + port);
export const agentIdentity = (key: string, url: string) => ({CCC_AGENT_KEY:key,CCC_AGENT_URL:url});

/** Runs the provider through the ordinary CCC command, which owns the container. */
export function containerAgent(entry: string, provider: Provider, port: number, key: string, profile: string, task?: string, prompt?: Prompt, plugins: AgentPlugins = {}) {
    const url = guestUrl(port);
    return {file:process.execPath,args:[...process.execArgv,entry,...nativeArguments(provider,url,task,prompt,[],{...plugins,hooks:containerHooks(provider,profile)})],env:agentIdentity(key,url)};
}
