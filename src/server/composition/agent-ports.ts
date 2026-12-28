import { once } from "node:events";
import type { Coordinator } from "../../agent/adapters/server.js";
import type { OwnerClient } from "../../terminal/adapters/owner-client.js";
import { agentSocket, agentSocketExists, tidyAgentSockets } from "../adapters/agent-sockets.js";

/** How long a server start waits for a terminal owner that does not come up. */
const patience = 15_000;
/** So long the other projects of a server start do without an owner that did not answer the first one. */
const silence = 30_000;
/** No owner that this server can speak to will ever hold a port. */
const never = new Set<unknown>(["bad-request","owner-not-started","owner-incompatible","restart-needed"]);
const codeOf = (error: unknown) => (error as {code?: unknown} | undefined)?.code;

/** Where agents reach the coordinator of a project. `by`: the terminal owner that holds the port, and leads it to `path`.
 *  A `path` without it: the owner did not say yet whether it does. */
export interface AgentPort { port: number; path?: string; by?: string }

/** Agents know one port for as long as they run. Containers on Linux share the network of the computer. There the owner of the terminals
 *  holds the port, because it lives as long as the agents of the computer (src/terminal/adapters/held-ports.ts). */
export function agentPorts(owner: Pick<OwnerClient,"call">, isShared = process.platform === "linux") {
    let tidied: Promise<void> | undefined;
    let silentUntil = 0, closed = false;
    async function hold(path: string, port?: number) {
        let limit: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([owner.call("hold",{path,...(port === undefined ? {} : {port})},true),
                new Promise<never>((_,fail) => { limit = setTimeout(() => { fail(new Error("The terminal owner does not answer.")); },patience); })]);
        } finally { clearTimeout(limit); }
    }
    /** The port that agents know, or a new one if somebody else has it. */
    const holdOrMove = (path: string, port: number | undefined, taken?: () => void) => hold(path,port).catch((error: unknown) => {
        if (port === undefined || codeOf(error) !== "conflict") throw error;
        taken?.();
        return hold(path);
    });
    async function listenOn(server: Coordinator["server"], path: string) { server.listen(path); await once(server,"listening"); }
    /** Without the owner. The port is lost to somebody else only if this server cannot have it. */
    async function listenItself({server}: Coordinator, known: number | undefined, taken: () => void): Promise<number> {
        const at = async (to: number) => { server.listen(to,"127.0.0.1"); await once(server,"listening"); return (server.address() as {port: number}).port; };
        return known === undefined ? at(0) : at(known).catch(() => { taken(); return at(0); });
    }
    /** `known`: the port that running agents know. */
    async function listen(coordinator: Coordinator, known: number | undefined, taken: () => void): Promise<AgentPort> {
        const path = isShared ? agentSocket() : undefined;
        let wanted = known, alone = false;
        if (path !== undefined) {
            await (tidied ??= tidyAgentSockets());
            const found = Date.now() < silentUntil ? undefined : await holdOrMove(path,known,() => { wanted = undefined; taken(); }).catch((error: unknown) => {
                alone = never.has(codeOf(error));
                if (!alone) silentUntil = Date.now() + silence;
                return undefined;
            });
            // An owner that is only slow may still hold the port. Another one would cut off every running agent, so `renew` asks again.
            const port = found?.port ?? (alone ? undefined : wanted);
            if (port !== undefined) {
                await listenOn(coordinator.server,path);
                coordinator.behind(port);
                return {port,path,...(found && {by:found.owner})};
            }
        }
        return {port:await listenItself(coordinator,wanted,taken)};
    }
    let absent = 0;
    return {
        listen,
        /** Asked every few seconds: the owner may have ended, and with it all agents of the computer. Those in containers still use the port. */
        async renew(all: readonly {coordinator: Coordinator; address: AgentPort; moved(): void}[]) {
            const lost = all.filter(({address}) => address.path !== undefined);
            if (!lost.length) return;
            const now = await owner.call("hello",{}).then(({id}) => id,(error: unknown) => {
                if (codeOf(error) === "owner-absent") return undefined;
                throw error;
            });
            // An update waits for the owner to be gone, so another one is not started at once.
            absent = now === undefined ? absent + 1 : 0;
            if (now === undefined && absent < 2) return;
            for (const {coordinator,address,moved} of lost) {
                if (closed) return;
                if (!agentSocketExists(address.path!)) {
                    // Somebody deleted the socket. Nothing reaches this server there any more.
                    const path = agentSocket();
                    if (path === undefined) continue;
                    coordinator.server.close();
                    address.path = path;
                    address.by = undefined;
                    await listenOn(coordinator.server,path);
                }
                if (address.by === now && now !== undefined) continue;
                let port: number;
                try {
                    const found = await holdOrMove(address.path!,address.port);
                    address.by = found.owner;
                    port = found.port;
                } catch (error) {
                    if (!never.has(codeOf(error)) || closed) continue;
                    // Nobody will lead the port to the socket.
                    coordinator.server.close();
                    address.path = address.by = undefined;
                    port = await listenItself(coordinator,address.port,() => undefined);
                }
                if (closed || port === address.port) continue;
                address.port = port;
                coordinator.behind(port);
                moved();
            }
        },
        /** The server ends. Its successor gets the ports. */
        close() { closed = true; },
    };
}
