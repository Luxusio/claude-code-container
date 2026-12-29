import { signOfLifeMs } from "./door.js";
import type { Duplex } from "node:stream";
import type { Address, Overview } from "../domain/index.js";
import type { Identity } from "./certificate.js";
import { lookAround } from "./nearby.js";
import { ask, connectPort, NotReached, ProvenAgent, reach, send, type Sent } from "./reach.js";
import { identityOf } from "./certificate.js";
import type { SavedHost, SavedLeaving } from "./records.js";

export interface HostPorts { /** What this computer is known by there. */ own: Identity; saved(): Pick<SavedHost,"id" | "machine" | "address"> | undefined; /** It was found at another address. */ moved(address: Address): void; look?: typeof lookAround }
const sameAddress = (a: Address, b: Address) => a.host === b.host && a.port === b.port;

/** A computer that this one may use, wherever it is now. */
export function connectHost({own,saved,moved,look = lookAround}: HostPorts) {
    const agent = new ProvenAgent(async () => {
        const host = saved();
        if (!host) throw new NotReached("removed");
        return (await reach(host.address,own,host.id)).socket;
    });
    /** First where it was, then by its name, then by asking the network. Only its key says that it is the same one. */
    async function find(signal: AbortSignal) {
        const host = saved();
        if (!host) throw new NotReached("removed");
        const tried: Address[] = [];
        async function at(address: Address) {
            if (tried.some(t => sameAddress(t,address))) return false;
            tried.push(address);
            try { (await reach(address,own,host!.id,signal)).socket.destroy(); }
            catch (error) { if (error instanceof NotReached) return false; throw error; }
            if (!sameAddress(address,host!.address)) moved(address);
            return true;
        }
        if (await at(host.address)) return;
        if (host.machine && await at({host:host.machine,port:host.address.port})) return;
        const near = signal.aborted ? undefined : (await look()).find(n => n.id === host.id);
        if (near && await at({host:near.host,port:near.port})) return;
        throw new NotReached("away");
    }
    let found = false;
    /** To programs there. */
    const programs = new Set<Duplex>();
    function drop() { agent.drop(); for (const way of programs) way.destroy(); }
    return {
        async overview(known: string, wait: boolean, signal: AbortSignal) {
            if (!found) {
                await find(signal);
                // It was lost or moved. What still seems to be connected leads nowhere.
                drop();
            }
            found = true;
            try {
                const {status,body} = await ask<{mark: string; overview: Overview; code?: string}>(agent,"/overview",{known,wait},{signal,timeout:signOfLifeMs * 3});
                if (status === 403) return "refused" as const;
                if (status !== 200) throw new NotReached("answer");
                return body;
            } catch (error) {
                found = false;
                if (!signal.aborted) drop();
                throw error;
            }
        },
        async path() {
            const {status,body} = await ask<{path?: string}>(agent,"/open",{},{timeout:10_000});
            if (status !== 200 || !/^\/[a-f0-9]{48}$/.test(body.path ?? "")) throw new NotReached("answer");
            return body.path!;
        },
        /** Not one of the connections of its page, because those are used again. */
        async port(port: number) {
            const host = saved();
            if (!host) throw new NotReached("removed");
            const way = await connectPort((await reach(host.address,own,host.id)).socket,port);
            if (way) { programs.add(way); way.once("close",() => programs.delete(way)); }
            return way;
        },
        /** Gives up the right to use it, wherever it is now. */
        async leave(signal: AbortSignal) {
            await find(signal);
            const {status} = await ask(agent,"/leave",{},{signal,timeout:3000});
            // It has forgotten this one already.
            if (status !== 200 && status !== 403) throw new NotReached("answer");
        },
        send:(what: Sent) => send(agent,what),
        close() { agent.destroy(); drop(); },
    };
}
export type Host = ReturnType<typeof connectHost>;
/** Tells a computer once that this one will not come any more. It fails while that one is away. */
export async function leaveHost({host:id,machine,address,key,certificate}: SavedLeaving, signal: AbortSignal, look?: typeof lookAround) {
    const at = {id,machine,address}, host = connectHost({own:identityOf(key,certificate),saved:() => at,moved(address) { at.address = address; },look});
    try { await host.leave(signal); } finally { host.close(); }
}
