// Real owner of the terminals and the real server for agents in a temporary HOME.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { coordinator, type Coordinator, type SavedCoordinator } from "../agent/adapters/server.js";
import { agentPorts } from "../server/composition/agent-ports.js";
import { serverDirectory } from "../server/adapters/state.js";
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

it("listens itself where the owner is of an earlier version", async () => {
    const agents = coordinator(() => () => undefined); open.push(agents);
    const ports = agentPorts({call:(async () => { throw Object.assign(new Error("x"),{code:"bad-request"}); }) as never},true);
    const address = await ports.listen(agents,undefined,vi.fn()); expect(address.path).toBeUndefined();
    expect(agents.server.address()).toMatchObject({port:address.port,address:"127.0.0.1"});
});
