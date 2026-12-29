import { once } from "node:events";
import type { Server } from "node:net";

async function listen<T extends Server>(server: T, host: string, port: number) {
    const ready = once(server,"listening");
    server.listen(port,host);
    await ready;
    return server;
}
/** The same port at both loopback addresses. A browser may take a name below `localhost` for either of them. If another program had one, the user would
 *  see that one. Port 0: any that is free. */
export async function onLoopback<T extends Server>(serve: () => T, port: number): Promise<{port: number; servers: T[]}> {
    const four = await listen(serve(),"127.0.0.1",port), at = (four.address() as {port: number}).port;
    try { return {port:at,servers:[four,await listen(serve(),"::1",at)]}; }
    catch (error) {
        if (["EADDRNOTAVAIL","EAFNOSUPPORT"].includes((error as NodeJS.ErrnoException).code ?? "")) return {port:at,servers:[four]};
        four.close();
        throw error;
    }
}
