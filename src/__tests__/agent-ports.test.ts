// Real owner of the terminals and the real server for agents in a temporary HOME.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { connect, createServer as createSocketServer, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { coordinator, type Coordinator, type SavedCoordinator } from "../agent/adapters/server.js";
import { agentPorts } from "../server/composition/agent-ports.js";
import { serverDirectory } from "../server/adapters/state.js";
import { heldPorts } from "../terminal/adapters/held-ports.js";
import { ownerClient } from "../terminal/adapters/owner-client.js";
import { localShell } from "../terminal/adapters/shell.js";
import { alive, gone, launcher, ownerPid, stopOwner, temporaryHome, type OwnerConnection } from "./helpers/terminal-owner.js";

const local = it.skipIf(process.platform === "win32");
let home: string, owner: OwnerConnection, open: Coordinator[];
beforeEach(() => {
    home = temporaryHome(); open = [];
    vi.stubEnv("HOME",home); vi.stubEnv("SHELL","/bin/sh"); vi.stubEnv("ENV","");
    owner = ownerClient({launcher});
});
afterEach(async () => {
    for (const each of open) each.detach();
    owner.close(); await stopOwner(home);
    vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true});
});
/** What an agent gets that sends its key there. */
const ask = (port: number, key: string, path = "/conversation", data: object = {id:randomUUID()}) => new Promise<{status?: number; body: string} | undefined>(done => {
    request({port,host:"127.0.0.1",path,method:"POST",headers:{Authorization:"Bearer " + key}},res => {
        let body = ""; res.setEncoding("utf8").on("data",part => { body += part; }).on("end",() => { done({status:res.statusCode,body}); });
    }).on("error",() => { done(undefined); }).end(JSON.stringify(data));
});
async function serve(saved?: SavedCoordinator, taken = vi.fn()) {
    const state = {saved}, ports = agentPorts(owner,true);
    const agents = coordinator(() => () => undefined,undefined,{saved,resume:() => () => undefined,save:value => { state.saved = structuredClone(value); }});
    open.push(agents);
    const address = await ports.listen(agents,saved?.port,taken);
    agents.save();
    return {agents,ports,address,state,taken,end() { agents.detach(); }};
}
/** Whether another program can listen where the agents ask. */
async function canTake(port: number) {
    const other = createServer().listen(port,"127.0.0.1");
    try { await once(other,"listening"); return true; } catch { return false; } finally { other.close(); }
}

local("keeps the port that agents know from everybody else while the server is away, and leads it to the next server", async () => {
    const first = await serve(), {id,key} = first.agents.open("claude"), {port} = first.address;
    await owner.call("start",{project:"a",client:randomUUID(),size:{cols:80,rows:24},label:"Shell",command:localShell(home),refs:{checkouts:["c"],cwdRef:"c",environment:"local",profile:"default",runtime:"shell"}},true);
    expect(await ask(port,key)).toMatchObject({status:200}); expect(first.state.saved?.port).toBe(port);
    first.end();
    expect(await canTake(port)).toBe(false); expect(await ask(port,key)).toBeUndefined();
    const next = await serve(first.state.saved);
    expect(next.address.port).toBe(port); expect(next.taken).not.toHaveBeenCalled(); expect(await ask(port,key)).toMatchObject({status:200});
    expect(next.agents.registry.saved().map(s => s.id)).toEqual([id]);
    // A long answer arrives whole.
    expect((await ask(port,next.agents.admin,"/list"))?.body).toContain(id);
},60000);

local("lets the owner go once neither a terminal nor a server needs it, and holds the port anew when the owner has ended", async () => {
    const first = await serve(), {key} = first.agents.open("claude"), {port} = first.address, pid = ownerPid(home)!, all = [{coordinator:first.agents,address:first.address,moved:vi.fn()}];
    await new Promise(done => setTimeout(done,8000)); expect(alive(pid)).toBe(true);
    process.kill(pid,"SIGKILL"); await gone(pid); expect(await ask(port,key)).toBeUndefined();
    // The first look only sees that it is gone.
    await first.ports.renew(all); expect(await ask(port,key)).toBeUndefined();
    await first.ports.renew(all); expect(await ask(port,key)).toMatchObject({status:200}); expect(all[0].moved).not.toHaveBeenCalled();
    const next = ownerPid(home)!; first.end(); expect(await gone(next,20000)).toBe(true);
},60000);

local("tells agents apart from a port that is taken, and removes what a killed server left", async () => {
    const other = createServer().listen(0,"127.0.0.1"); await once(other,"listening");
    const {port} = other.address() as AddressInfo, dead = join(home,".ccc/server/state");
    try {
        const one = await serve(); one.end();
        writeFileSync(join(dead,"plain.json"),"{}");
        const two = await serve({...one.state.saved!,port});
        expect(two.taken).toHaveBeenCalledOnce(); expect(two.address.port).not.toBe(port);
        const {key} = two.agents.open("codex"); expect(await ask(two.address.port,key)).toMatchObject({status:200});
        expect(existsSync(join(serverDirectory(),"plain.json"))).toBe(true);
        expect(readdirSync(serverDirectory()).filter(name => name.endsWith(".agents"))).toHaveLength(1);
    } finally { other.close(); }
},60000);

local("keeps the port that agents know when the owner is silent at the start, and is reached there once the owner answers", async () => {
    const first = await serve(), {key} = first.agents.open("claude"), {port} = first.address, pid = ownerPid(home)!;
    first.end(); owner.close(); owner = ownerClient({launcher});
    process.kill(pid,"SIGSTOP");
    let next: Awaited<ReturnType<typeof serve>>;
    try { next = await serve(first.state.saved); } finally { process.kill(pid,"SIGCONT"); }
    expect(next.address.port).toBe(port); expect(next.state.saved?.port).toBe(port); expect(next.taken).not.toHaveBeenCalled();
    const moved = vi.fn();
    await next.ports.renew([{coordinator:next.agents,address:next.address,moved}]);
    expect(await ask(port,key)).toMatchObject({status:200}); expect(moved).not.toHaveBeenCalled();
},60000);

local("is reached again after its socket was deleted", async () => {
    const one = await serve(), {key} = one.agents.open("claude"), {port} = one.address, moved = vi.fn();
    rmSync(serverDirectory(),{recursive:true}); expect(await ask(port,key)).toBeUndefined();
    await one.ports.renew([{coordinator:one.agents,address:one.address,moved}]);
    expect(await ask(port,key)).toMatchObject({status:200}); expect(moved).not.toHaveBeenCalled();
    // A server that ends does not come back.
    one.ports.close(); one.end(); await one.ports.renew([{coordinator:one.agents,address:one.address,moved}]);
    expect(one.agents.server.listening).toBe(false);
},60000);

it("asks a silent owner once, not again for each project", async () => {
    const call = vi.fn(async () => { throw Object.assign(new Error("x"),{code:"owner-unresponsive"}); }), ports = agentPorts({call:call as never},true);
    vi.stubEnv("HOME",home);
    for (const known of [undefined,undefined,undefined]) { const agents = coordinator(() => () => undefined); open.push(agents); expect((await ports.listen(agents,known,vi.fn())).port).toBeGreaterThan(0); }
    expect(call).toHaveBeenCalledOnce();
});

// Only Linux asks the owner. The addresses of agents there are files, which Windows has no sockets at.
local("listens itself on the known port when the owner that was silent turns out to be of an earlier version", async () => {
    vi.stubEnv("HOME",home);
    const free = createServer().listen(0,"127.0.0.1"); await once(free,"listening"); const {port} = free.address() as AddressInfo; free.close(); await once(free,"close");
    let code = "owner-unresponsive";
    const call = async (method: string) => { if (method === "hello") return {id:"o"}; throw Object.assign(new Error("x"),{code}); };
    const agents = coordinator(() => () => undefined), ports = agentPorts({call:call as never},true), moved = vi.fn(); open.push(agents);
    const address = await ports.listen(agents,port,vi.fn()), all = [{coordinator:agents,address,moved}];
    expect(address).toMatchObject({port,path:expect.any(String)});
    await ports.renew(all); expect(address.path).toBeDefined();
    code = "bad-request"; await ports.renew(all);
    expect(address.path).toBeUndefined(); expect(agents.server.address()).toMatchObject({port}); expect(moved).not.toHaveBeenCalled();
});

/** A server on a socket that does this with each connection. */
async function behindSocket(name: string, each: (socket: Socket) => void) {
    const path = join(home,name), server = createSocketServer({allowHalfOpen:true},socket => { socket.on("error",() => undefined); each(socket); }).listen(path);
    await once(server,"listening");
    return {path,server};
}
local("refuses a port that still leads to another server, and gives it to the one that follows", async () => {
    const ports = heldPorts(), one = await behindSocket("one",s => s.end("one")), two = await behindSocket("two",s => s.end("two"));
    try {
        const {port} = await ports.hold(one.path);
        expect(await ports.hold(one.path,port)).toEqual({port});
        await expect(ports.hold(two.path,port)).rejects.toMatchObject({code:"conflict"});
        one.server.close(); await once(one.server,"close");
        expect(await ports.hold(two.path,port)).toEqual({port});
        const client = connect(port,"127.0.0.1"); client.setEncoding("utf8"); expect(await once(client,"data")).toEqual(["two"]); client.destroy();
    } finally { ports.close(); one.server.close(); two.server.close(); }
});

local("lets go of agents that never hang up, after they got the whole answer, and limits how many there are", async () => {
    const answer = "x".repeat(3_000_000), ports = heldPorts({linger:300,most:3}), {path,server} = await behindSocket("one",s => { s.once("data",() => s.end(answer)); });
    const clients: Socket[] = [];
    async function client(port: number) { const c = connect({port,host:"127.0.0.1",allowHalfOpen:true}); c.on("error",() => undefined); clients.push(c); await once(c,"connect"); return c; }
    try {
        const {port} = await ports.hold(path), all = [await client(port),await client(port),await client(port)];
        await once((await client(port)).resume(),"end"); // hung up at once
        for (const c of all) {
            let got = 0; c.on("data",(part: Buffer) => { got += part.length; }); c.write("?");
            await once(c,"end"); expect(got).toBe(answer.length);
        }
        await vi.waitFor(async () => { const c = await client(port); c.write("?"); await once(c,"data",{signal:AbortSignal.timeout(200)}); },{timeout:5000});
    } finally { for (const c of clients) c.destroy(); ports.close(); server.close(); }
});

it("listens itself where the owner is of an earlier version", async () => {
    const agents = coordinator(() => () => undefined); open.push(agents);
    const ports = agentPorts({call:(async () => { throw Object.assign(new Error("x"),{code:"bad-request"}); }) as never},true);
    const address = await ports.listen(agents,undefined,vi.fn()); expect(address.path).toBeUndefined();
    expect(agents.server.address()).toMatchObject({port:address.port,address:"127.0.0.1"});
});
