import { createSocket } from "node:dgram";
import { networkInterfaces } from "node:os";
import { z } from "zod";
import { usualPort } from "../domain/index.js";

export interface Nearby { id: string; name: string; host: string; port: number }
const question = "ccc computers?", found = z.object({ccc:z.literal(1),id:z.string().regex(/^[a-f0-9]{64}$/),name:z.string().min(1).max(100),port:z.int().min(1).max(65535)});

/** The last address of each network here, to which everybody in it listens. */
const everybody = () => ["255.255.255.255",...Object.values(networkInterfaces()).flat().flatMap(at => {
    if (!at || at.internal || at.family !== "IPv4") return [];
    const mask = at.netmask.split(".").map(Number);
    return [at.address.split(".").map((part,i) => Number(part) | 255 & ~mask[i]).join(".")];
})];
/** Says on request that this computer can be connected. Only while its door is open. The port of the question is always the usual one. */
export function beFound(self: () => {id: string; name: string; port: number}, port = usualPort) {
    const socket = createSocket({type:"udp4",reuseAddr:true});
    // Without it the computer is still found by its address.
    socket.on("error",() => socket.close());
    socket.on("message",(message,from) => {
        // The answer is not much longer than the question, so nobody can use it to flood others.
        if (from.port && message.length >= 100 && message.toString("latin1",0,question.length) === question) socket.send(JSON.stringify({ccc:1,...self()}),from.port,from.address,() => undefined);
    });
    socket.bind(port);
    return () => { try { socket.close(); } catch { /* it is closed */ } };
}
/** Asks the networks of this computer and listens for a moment. */
export const lookAround = (waitMs = 1200, to = everybody, port = usualPort) => new Promise<Nearby[]>(done => {
    const socket = createSocket("udp4"), all = new Map<string,Nearby>();
    const end = () => { clearTimeout(timer); try { socket.close(); } catch { /* it is closed */ } done([...all.values()]); }, timer = setTimeout(end,waitMs);
    socket.on("error",end);
    socket.on("message",(message,from) => {
        let value: unknown;
        try { value = JSON.parse(message.toString("utf8")); } catch { return; }
        const {success,data} = found.safeParse(value);
        if (success && !all.has(data.id)) all.set(data.id,{id:data.id,name:data.name,port:data.port,host:from.address});
    });
    socket.bind(0,() => {
        socket.setBroadcast(true);
        // The rest makes the question as long as an answer.
        const asked = Buffer.from(question.padEnd(250));
        for (const address of new Set(to())) socket.send(asked,port,address,() => undefined);
    });
});
/** The address by which this computer goes out into its network. Nothing is sent: the system only says which one it would take. */
export const ownAddress = () => new Promise<string | undefined>(done => {
    const socket = createSocket("udp4"), others = () => Object.values(networkInterfaces()).flat().find(at => at && !at.internal && at.family === "IPv4")?.address;
    socket.once("error",() => { try { socket.close(); } catch { /* it is closed */ } done(others()); });
    socket.connect(9,"192.0.2.1",() => {
        const {address} = socket.address();
        socket.close();
        done(address === "0.0.0.0" ? others() : address);
    });
});
