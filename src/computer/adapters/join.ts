import type { Duplex } from "node:stream";

/** Makes one connection of two. Each direction ends by itself, and what was sent before the end still arrives. If one of them breaks, so does the other. */
export function join(one: Duplex, other: Duplex) {
    for (const [from,to] of [[one,other],[other,one]]) {
        from.pipe(to);
        from.once("close",() => { if (!from.readableEnded || !from.writableFinished) to.destroy(); });
    }
}
