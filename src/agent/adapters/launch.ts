import { isDockerDesktop } from "../../docker.js";
import type { Provider } from "../domain/session.js";
import { nativeArguments, type Prompt } from "./native.js";

export const hostUrl = (port: number) => "http://127.0.0.1:" + port;
/** The coordinator as a CCC container reaches it. */
export function guestUrl(port: number) {
    return process.platform === "linux" && !isDockerDesktop() ? hostUrl(port) : "http://host.docker.internal:" + port;
}
export const agentIdentity = (key: string, url: string) => ({CCC_AGENT_KEY:key,CCC_AGENT_URL:url});

/** Runs the provider through the ordinary CCC command, which owns the container. */
export function containerAgent(entry: string, provider: Provider, port: number, key: string, task?: string, prompt?: Prompt) {
    const url = guestUrl(port);
    return {file:process.execPath,args:[...process.execArgv,entry,...nativeArguments(provider,url,task,prompt)],env:agentIdentity(key,url)};
}
