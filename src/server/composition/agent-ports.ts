import { once } from "node:events";
import type { Coordinator } from "../../agent/adapters/server.js";
import type { OwnerClient } from "../../terminal/adapters/owner-client.js";
import { agentSocket, tidyAgentSockets } from "../adapters/agent-sockets.js";

/** How long a server start waits for a terminal owner that does not come up. */
const patience = 15_000;

/** Where agents reach the coordinator of a project. `by`: the terminal owner that holds the port, and leads it to `path`. */
export interface AgentPort { port: number; path?: string; by?: string }

/** Agents know one port for as long as they run. Containers on Linux share the network of the computer. There the owner of the terminals
 *  holds the port, because it lives as long as the agents of the computer (src/terminal/adapters/held-ports.ts). */
export function agentPorts(owner: Pick<OwnerClient,"call">, isShared = process.platform === "linux") {
    let tidied: Promise<void> | undefined;
    /** Undefined: the owner is of an earlier version, or there is none. */
    async function hold(path: string, port?: number) {
        let limit: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([owner.call("hold",{path,...(port === undefined ? {} : {port})},true),
                new Promise<undefined>(done => { limit = setTimeout(() => { done(undefined); },patience); })]);
        } catch (error) {
            if ((error as {code?: unknown}).code === "conflict") throw error;
            return undefined;
        } finally { clearTimeout(limit); }
    }
    /** `known`: the port that running agents know. */
    async function listen({server,behind}: Coordinator, known: number | undefined, taken: () => void): Promise<AgentPort> {
        const at = async (to: number) => { server.listen(to,"127.0.0.1"); await once(server,"listening"); return (server.address() as {port: number}).port; };
        if (isShared) {
            const path = agentSocket();
            if (path !== undefined) {
                await (tidied ??= tidyAgentSockets());
                const found = await hold(path,known).catch(() => { taken(); return hold(path); }).catch(() => undefined);
                if (found) {
                    server.listen(path);
                    await once(server,"listening");
                    behind(found.port);
                    return {port:found.port,path,by:found.owner};
                }
            }
        }
        if (known === undefined) return {port:await at(0)};
        return {port:await at(known).catch(() => { taken(); return at(0); })};
    }
    let absent = 0;
    return {
        listen,
        /** Asked every few seconds: the owner may have ended, and with it all agents of the computer. Those in containers still use the port. */
        async renew(all: readonly {coordinator: Coordinator; address: AgentPort; moved(): void}[]) {
            const lost = all.filter(({address}) => address.path !== undefined);
            if (!lost.length) return;
            const now = await owner.call("hello",{}).then(({id}) => id,(error: unknown) => {
                if ((error as {code?: unknown}).code === "owner-absent") return undefined;
                throw error;
            });
            // An update waits for the owner to be gone, so another one is not started at once.
            absent = now === undefined ? absent + 1 : 0;
            if (now === undefined && absent < 2) return;
            for (const {coordinator,address,moved} of lost) {
                if (address.by === now) continue;
                const found = await hold(address.path!,address.port).catch(() => hold(address.path!)).catch(() => undefined);
                if (!found) continue;
                address.by = found.owner;
                if (found.port === address.port) continue;
                address.port = found.port;
                coordinator.behind(found.port);
                moved();
            }
        },
    };
}
