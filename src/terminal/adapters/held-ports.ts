import { once } from "node:events";
import { connect, createServer, type Server } from "node:net";
import { TerminalError } from "../domain/session.js";

/** Whether anything listens there now. */
const answers = (path: string) => new Promise<boolean>(done => {
    const socket = connect(path), finish = (alive: boolean) => { socket.destroy(); done(alive); };
    socket.once("connect",() => { finish(true); }).once("error",() => { finish(false); }).setTimeout(2000,() => { finish(true); });
});

/** Ports of this computer that lead to a private socket of the CCC server. The programs in the terminals know the port for as long as they live.
 *  A container on Linux shares the network of the computer, so while the server is away it could listen there and speak to them as CCC.
 *  The owner of the terminals lives as long as they do, so nobody else gets the port meanwhile. Without a server it only hangs up.
 *  `linger`: how long an agent may keep a connection that the server has ended. `most`: connections of one port at a time. */
export function heldPorts({linger = 10_000, most = 256} = {}) {
    const held = new Map<number,{server: Server; path: string}>();
    return {
        /** Another server that follows the last one leads the same port to its own socket. */
        async hold(path: string, port?: number): Promise<{port: number}> {
            const known = port === undefined ? undefined : held.get(port);
            if (known) {
                // Two projects with the same port, for example from a copied file. The first one keeps it.
                while (known.path !== path) {
                    const last = known.path;
                    if (await answers(last)) throw new TerminalError("conflict","Another project uses this port.");
                    if (known.path === last) known.path = path;
                }
                return {port:port!};
            }
            const server = createServer({allowHalfOpen:true},from => {
                const to = connect({path:mine.path,allowHalfOpen:true}), end = () => { from.destroy(); to.destroy(); };
                from.on("error",end).on("close",() => { to.destroy(); }).pipe(to);
                // The last part of an answer can still be on its way to the agent.
                to.on("error",end).on("close",() => { if (!to.readableEnded) from.destroy(); }).on("end",() => { from.setTimeout(linger,end); }).pipe(from);
            }), mine = {server,path};
            server.maxConnections = most;
            server.listen(port ?? 0,"127.0.0.1");
            try { await once(server,"listening"); }
            catch { throw new TerminalError("conflict","Another program uses this port."); }
            const at = (server.address() as {port: number}).port;
            held.set(at,mine);
            return {port:at};
        },
        /** Whether a server still needs one of them. */
        used:async () => (await Promise.all([...held.values()].map(h => answers(h.path)))).includes(true),
        close() { for (const {server} of held.values()) server.close(); held.clear(); },
    };
}
export type HeldPorts = ReturnType<typeof heldPorts>;
