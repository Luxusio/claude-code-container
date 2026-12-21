import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { expect, it, vi } from "vitest";
import { coordinator, parseCoordinator, type SavedCoordinator } from "../agent/adapters/server.js";
import { envelope } from "../agent/adapters/rpc.js";
import { createRegistry } from "../agent/application/registry.js";
import type { SavedMessages } from "../agent/application/messages.js";
import { lifetime, maximumRecords } from "../agent/domain/message.js";
import type { SavedSession } from "../agent/domain/session.js";
import type { AgentHost } from "../agent/ports/host.js";

function setup(more: Partial<AgentHost> = {}, saved: SavedSession[] = [], earlier?: SavedMessages) {
    const clock = {now:1000}, finish: ((ok: boolean | undefined, result: string) => void)[] = [];
    const disk = {texts:[] as {id: string; text: string}[]};
    const host = {id:randomUUID,now:() => clock.now,notify:vi.fn(),launch:vi.fn((...args: Parameters<AgentHost["launch"]>) => { finish.push(args[3]); return vi.fn(); }),
        keep:vi.fn((texts: typeof disk.texts) => { disk.texts = texts; }),changed:vi.fn(),fact:vi.fn(),...more};
    return {registry:createRegistry(host,saved,earlier),host,clock,finish,disk};
}
const code = (code: string) => expect.objectContaining({code});

it("keeps a text only while it waits, and stores the state before it deletes the text", () => {
    const order: string[] = [];
    const {registry,disk,clock} = setup({changed:() => order.push("state"),keep:texts => { order.push("texts " + texts.length); disk.texts = texts; }});
    const a = registry.open("claude",undefined,"local"), b = registry.open("codex",undefined,"local");
    registry.link(a,b,true);
    order.length = 0;
    expect(registry.send(a,b,"안녕","m1")).toEqual({id:"m1",state:"queued"});
    expect(order).toEqual(["texts 1","state"]);
    order.length = 0;
    registry.inbox(b);
    expect(order).toEqual(["state","texts 0"]);
    expect(JSON.stringify(registry.savedMessages())).not.toContain("안녕");

    registry.send(a,b,"늦음","m2");
    clock.now += lifetime + 1;
    expect(registry.list().find(s => s.id === b)).toMatchObject({queued:0,retrieved:1});
    expect(registry.messages(a).at(-1)).toMatchObject({state:"undeliverable",reason:"expired"});
    expect(disk.texts).toEqual([]);
    expect(registry.send(a,b,"늦음","m2").state).toBe("queued");
    expect(registry.messages(a)).toHaveLength(2);
});

it("does not claim a message that could not be stored", () => {
    const {registry,host} = setup();
    const a = registry.open("claude");
    host.keep.mockImplementation(() => { throw new Error("disk full"); });
    expect(() => registry.send(undefined,a,"x","m1")).toThrow(code("unavailable"));
    expect(registry.messages()).toEqual([]);
    expect(host.notify).not.toHaveBeenCalled();
    host.keep.mockImplementation(() => undefined);
    expect(registry.send(undefined,a,"x","m1").state).toBe("queued");
});

it("bounds the queue and forgets only finished messages", () => {
    const {registry} = setup();
    const a = registry.open("claude"), b = registry.open("codex");
    registry.send(undefined,b,"waits","first");
    for (let i = 0; i < maximumRecords + 20; i++) { registry.send(undefined,a,"x","n" + i); registry.inbox(a); }
    expect(registry.messages()).toHaveLength(maximumRecords);
    expect(registry.messages()[0]).toMatchObject({id:"first",state:"queued"});
    for (let i = 0; i < 32; i++) registry.send(undefined,a,"x");
    expect(() => registry.send(undefined,a,"x")).toThrow(code("inbox-full"));
    for (const id of ["","a b","x".repeat(129)]) expect(() => registry.send(undefined,b,"x",id)).toThrow(code("invalid"));
});

it("believes only the receiver about processing", () => {
    const {registry} = setup();
    const a = registry.open("claude"), b = registry.open("codex");
    registry.link(a,b,true);
    registry.send(a,b,"x","m1");
    expect(() => registry.report(b,"m1","processed")).toThrow(code("conflict"));
    expect(registry.inbox(b,true)).toEqual([{id:"m1",from:a,text:"x"}]);
    registry.received(a,["m1"]); // not the receiver
    expect(registry.messages(b)[0].state).toBe("queued");
    expect(registry.inbox(b,true)).toEqual([{id:"m1",from:a,text:"x",repeated:true}]);
    registry.received(b,["m1"]);
    expect(registry.messages(b)[0].state).toBe("received");
    expect(() => registry.report(a,"m1","processed")).toThrow(code("invalid"));
    expect(registry.report(b,"m1","processed").state).toBe("processed");
    expect(() => registry.report(b,"m1","failed")).toThrow(code("conflict"));
});

it("never lets a child do more than its parent, nor leave the container unasked", async () => {
    const terminal = vi.fn(async () => randomUUID());
    const {registry,finish} = setup({terminal});
    const root = registry.open("claude",undefined,"docker");
    expect(() => registry.spawn(root,"codex","x",{environment:"local"})).toThrow(code("not-permitted"));
    const own = registry.list().find(s => s.id === root)!.create!;
    registry.permit(root,{...own,environments:["docker","local"],runtimes:["codex"]});
    const child = registry.spawn(root,"codex","x",{environment:"local"});
    expect(registry.list().find(s => s.id === child)).toMatchObject({environment:"local",create:{depth:2,runtimes:["codex"],environments:["local"]}});
    registry.permit(child,{...own,enabled:true,environments:["local","docker"]});
    registry.permit(root,{...own,runtimes:["codex"],environments:["docker"]});
    expect(registry.list().find(s => s.id === child)!.create).toMatchObject({runtimes:["codex"],environments:["docker"],depth:2});
    // A shell is only known by its ID. Its children are the first generation all the same.
    const orphan = registry.open("codex",randomUUID(),"local");
    expect(registry.list().find(s => s.id === orphan)!.create).toMatchObject({depth:2,environments:["local"]});
    await expect(registry.adopt(root,{provider:"antigravity",task:"x",mode:"terminal"})).rejects.toThrow(code("unsupported"));
    expect(terminal).not.toHaveBeenCalled();

    // The same end, reported twice across a server change, is one message.
    finish[0](true,"ok");
    expect(registry.inbox(root).map(m => m.id)).toEqual(["ended:" + child]);
    const next = setup({resume:() => vi.fn()},registry.saved().map(s => s.id === child ? {...s,phase:"running" as const} : s),{records:registry.savedMessages(),texts:[]});
    const resumed = vi.fn();
    const again = setup({resume:(_id,_provider,done) => { done(true,"ok"); return resumed; }},registry.saved().map(s => s.id === child ? {...s,phase:"running" as const} : s),{records:registry.savedMessages(),texts:[]});
    expect(next.registry.inbox(root)).toEqual([]);
    expect(again.registry.inbox(root)).toEqual([]);
});

it("counts terminals that are still opening, once", async () => {
    const waiting: (() => void)[] = [];
    const setupResult = setup({terminal:request => new Promise(done => { waiting.push(() => {
        const id = setupResult.registry.open(request.provider,request.parent,"local",request.requestId);
        done(id);
    }); })});
    const {registry} = setupResult;
    const root = registry.open("claude",undefined,"local"), ask = {provider:"codex",task:"x",mode:"terminal" as const};
    const request = randomUUID();
    const opened = [registry.delegate(root,{...ask,request}),registry.delegate(root,{...ask,request}),registry.delegate(root,ask)];
    await vi.waitFor(() => expect(waiting).toHaveLength(2));
    waiting[0]();
    opened.push(registry.delegate(root,ask));
    await expect(registry.delegate(root,ask)).rejects.toThrow(code("not-permitted"));
    await vi.waitFor(() => expect(waiting).toHaveLength(3));
    waiting[1](); waiting[2]();
    const ids = await Promise.all(opened);
    expect(ids[1]).toBe(ids[0]);
    expect(new Set(ids).size).toBe(3);
    expect(await registry.delegate(root,{...ask,request})).toBe(ids[0]);
    await expect(registry.delegate(root,{...ask,task:"y",request})).rejects.toThrow(code("conflict"));
});

it("records the answer of the user before the agent gets it, also after a server change", () => {
    const first = setup();
    const a = first.registry.open("claude");
    const question = first.registry.attention(a,"input","어느 쪽?");
    const failing = vi.fn(() => { throw new Error("not stored"); });
    first.registry.respond(question,"왼쪽",failing);
    expect(first.registry.inbox(a,true)).toEqual([]);
    const next = setup({},first.registry.saved(),{records:first.registry.savedMessages(),texts:first.disk.texts});
    const picked = vi.fn();
    next.registry.restore([{id:question,session:a,kind:"input",text:"",at:1}]);
    next.registry.respond(question,"왼쪽",picked);
    expect(next.registry.inbox(a)).toEqual([{id:question,from:"operator",text:"왼쪽"}]);
    expect(picked).toHaveBeenCalledOnce();
});

it("reads the state of an earlier version and rings the bell of an external terminal", async () => {
    const id = randomUUID(), parent = randomUUID(), base = {phase:"open" as const,retrieved:0,peers:[]};
    const old = {port:1,keys:[],external:{},sessions:[{id,parent,provider:"codex",...base,lost:1},{id:parent,provider:"claude",...base}]};
    const saved = parseCoordinator(JSON.parse(JSON.stringify(old)));
    let written: SavedCoordinator | undefined;
    const host = coordinator(() => () => {},20000,{saved,save:value => { written = value; },resume:() => () => {},texts:{read:() => [],keep:vi.fn()}});
    host.server.listen(0,"127.0.0.1");
    await once(host.server,"listening");
    try {
        const url = "http://127.0.0.1:" + (host.server.address() as {port: number}).port;
        const post = (path: string, key: string, body: object = {}) => fetch(url + path,{method:"POST",headers:{Authorization:"Bearer " + key},body:JSON.stringify(body)});
        // Parent and child of the earlier version may write to each other, as before.
        expect(host.registry.send(id,parent,"x").state).toBe("queued");
        const terminal = await (await post("/open",host.admin,{provider:"claude"})).json() as {id: string; key: string};
        const reader = (await post("/notify",terminal.key)).body!.getReader();
        await reader.read();
        const message = {jsonrpc:"2.0",id:"1",method:"SendMessage",params:{message:envelope(terminal.id,"x","m1")}};
        expect(await (await post("/a2a",host.admin,message)).json()).toMatchObject({result:{messageId:"m1"}});
        expect(Buffer.from((await reader.read()).value!).toString()).toBe("data: inbox\n\n");
        await post("/a2a",host.admin,message);
        await reader.cancel();
        expect(host.registry.list().find(s => s.id === terminal.id)).toMatchObject({queued:1,environment:"docker"});
        // A hook of an agent that was started before the update takes everything at once.
        expect(await (await post("/inbox",terminal.key)).json()).toMatchObject([{id:"m1"}]);
        expect(written!.messages.find(m => m.id === "m1")!.state).toBe("received");
        expect((await post("/received",host.admin,{ids:[]})).status).toBe(403);
    } finally { host.shutdown(); }
});
