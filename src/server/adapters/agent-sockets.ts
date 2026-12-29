import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { serverDirectory } from "./state.js";

const ending = ".agents";
/** A server that was killed leaves its sockets behind. */
export async function tidyAgentSockets() {
    await Promise.all(readdirSync(serverDirectory()).filter(name => name.endsWith(ending)).map(name => new Promise<void>(done => {
        const path = join(serverDirectory(),name), socket = connect(path), over = (isDead: boolean) => { socket.destroy(); if (isDead) rmSync(path,{force:true}); done(); };
        socket.once("connect",() => { over(false); }).once("error",(error: NodeJS.ErrnoException) => { over(error.code === "ECONNREFUSED"); }).setTimeout(2000,() => { over(false); });
    })));
}
/** A new private address for the agents of one project. Undefined: a socket cannot have a path of this length. */
export function agentSocket() {
    const path = join(serverDirectory(),randomBytes(6).toString("hex") + ending);
    if (Buffer.byteLength(path) > 103) return undefined;
    mkdirSync(serverDirectory(),{recursive:true,mode:0o700});
    return path;
}
export const agentSocketExists = (path: string) => existsSync(path);
