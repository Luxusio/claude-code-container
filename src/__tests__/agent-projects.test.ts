// Sessions of different projects. Each project has its own coordinator and its own files, so either one can fail or crash alone.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coordinator, type Coordinator, type SavedCoordinator } from "../agent/adapters/server.js";
import { lifetime, maximumFromOne } from "../agent/domain/message.js";
import { AgentError, receives, working } from "../agent/domain/session.js";
import { createMessageFeature } from "../agent/presentation/feature.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { one, planned, walk, type World } from "./helpers/walk.js";

const code = (code: string) => expect.objectContaining({code});

/** Projects of one user with their disks. `boot` is what a new server does after a crash. */
function computer(names: string[]) {
    const all = names.map(name => {
        const disk = {file:"",texts:[] as {id: string; text: string}[],full:false};
        const facts = vi.fn();
        return {name,project:randomUUID(),disk,facts,away:false,host:undefined as unknown as Coordinator};
    });
    type Project = typeof all[number];
    function boot(p: Project) {
        const write = (run: () => void) => { if (p.disk.full) throw new Error("disk full"); run(); };
        p.host = coordinator(() => () => undefined,20000,{
            saved:p.disk.file ? JSON.parse(p.disk.file) as SavedCoordinator : undefined,
            save:state => write(() => { p.disk.file = JSON.stringify(state); }),
            texts:{read:() => structuredClone(p.disk.texts),keep:list => write(() => { p.disk.texts = structuredClone(list); })},
            resume:() => () => undefined,
        },{fact:p.facts,others:() => all.filter(o => o !== p && !o.away && o.host).map(o => ({name:() => o.name,gate:o.host.registry.gate}))});
        vi.spyOn(p.host.server,"address").mockReturnValue({address:"127.0.0.1",family:"IPv4",port:1});
        p.host.save();
    }
    function bootAll() {
        for (const p of all) boot(p);
        for (const p of all) p.host.registry.reconcile();
    }
    bootAll();
    return {all,boot,bootAll};
}
function pair() {
    const made = computer(["shop","api"]), [shop,api] = made.all;
    const a = shop.host.open("claude").id, b = api.host.open("codex").id;
    return {...made,shop,api,a,b,link:(on = true) => { shop.host.registry.link(a,b,on); }};
}

it("lets linked sessions of two projects write to each other, and says where a message comes from", () => {
    const {shop,api,a,b,link} = pair();
    expect(() => shop.host.registry.send(a,b,"x","m0")).toThrow(code("unknown-session"));
    link();
    expect([shop.host.registry.connected(a,b),api.host.registry.connected(b,a)]).toEqual([true,true]);
    expect(shop.host.registry.outside(a)).toEqual([{id:b,project:"api",provider:"codex",phase:"open",mode:"terminal",receives:true,messages:true}]);

    expect(shop.host.registry.send(a,b,"규격이 바뀌었어요","m1")).toEqual({id:"m1",state:"queued"});
    expect(api.disk.texts).toEqual([{id:"m1",text:"규격이 바뀌었어요"}]);
    expect(shop.disk.texts).toEqual([]);
    expect(shop.host.registry.messages(a)).toMatchObject([{id:"m1",from:a,to:b,state:"queued"}]);
    expect(api.host.registry.inbox(b,true).messages).toEqual([{id:"m1",from:a,project:"shop",text:"규격이 바뀌었어요"}]);
    api.host.registry.received(b,["m1"]);
    api.host.registry.report(b,"m1","processed");
    expect(shop.host.registry.messages(a)).toMatchObject([{id:"m1",state:"processed"}]);
    expect(api.host.registry.send(b,a,"고쳤습니다","m2").state).toBe("queued");
    expect(shop.host.registry.inbox(a).messages).toMatchObject([{from:b,project:"api"}]);
});

it("gives a link no more than messages", async () => {
    const {shop,a,b,link} = pair();
    link();
    expect(() => shop.host.registry.result(a,b)).toThrow(code("unknown-session"));
    expect(() => shop.host.registry.cancel(a,b)).toThrow(code("unknown-session"));
    expect(shop.host.registry.list(a).map(s => s.id)).toEqual([a]);
    // Words reach Antigravity in its terminal too.
    const agy = shop.host.open("antigravity").id;
    shop.host.registry.link(agy,b,true);
    expect(shop.host.registry.connected(agy,b)).toBe(true);
    expect([receives({provider:"antigravity",job:true}),receives({provider:"codex",job:true})]).toEqual([false,true]);
    expect(() => shop.host.registry.link(a,randomUUID(),true)).toThrow(code("unknown-session"));
});

it("withdraws what waits in both projects when the user removes the link from either side", () => {
    const {shop,api,a,b,link} = pair();
    link();
    shop.host.registry.send(a,b,"x","m1");
    api.host.registry.send(b,a,"y","m2");
    api.host.registry.link(b,a,false);
    for (const [p,id] of [[shop,a],[api,b]] as const) {
        expect(p.host.registry.messages(id).map(m => [m.id,m.state,m.reason]).sort()).toEqual([["m1","undeliverable","unlinked"],["m2","undeliverable","unlinked"]]);
        expect(p.host.registry.inbox(id).messages).toEqual([]);
        expect(p.disk.texts).toEqual([]);
        expect(p.host.registry.outside(id)).toEqual([]);
    }
    expect(() => shop.host.registry.send(a,b,"x","m3")).toThrow(code("unknown-session"));
});

it("keeps links and waiting messages when the server is replaced", () => {
    const {shop,api,a,b,link,bootAll} = pair();
    link();
    shop.host.registry.send(a,b,"기다림","m1");
    bootAll();
    expect(shop.host.registry.send(a,b,"기다림","m1")).toEqual({id:"m1",state:"queued"});
    expect(api.host.registry.inbox(b).messages).toEqual([{id:"m1",from:a,project:"shop",text:"기다림"}]);
    expect(shop.host.registry.connected(a,b)).toBe(true);
});

it("ends a link with either session, but still delivers what an ended one had sent", () => {
    const {shop,api,a,b,link,bootAll} = pair();
    link();
    shop.host.registry.send(a,b,"마지막","m1");
    api.host.registry.send(b,a,"못 읽음","m2");
    shop.host.close(a);
    expect(api.host.registry.list().find(s => s.id === b)!.peers).toEqual([]);
    expect(api.host.registry.messages(b).find(m => m.id === "m2")).toMatchObject({state:"undeliverable",reason:"ended"});
    bootAll();
    expect(api.host.registry.inbox(b).messages).toMatchObject([{id:"m1",text:"마지막"}]);
});

it("refuses an ID that was used in another project, and counts what waits there", () => {
    const {shop,api,a,b,link} = pair(), near = shop.host.open("codex").id;
    link();
    shop.host.registry.link(a,near,true);
    shop.host.registry.send(a,near,"x","m1");
    expect(() => shop.host.registry.send(a,b,"x","m1")).toThrow(code("conflict"));
    shop.host.registry.send(a,b,"x","m2");
    expect(() => shop.host.registry.send(a,near,"x","m2")).toThrow(code("conflict"));
    // Eight full messages are all that one session may have waiting anywhere.
    const long = "가".repeat(8192);
    shop.host.registry.inbox(near); api.host.registry.inbox(b);
    for (let i = 0; i < 4; i++) { shop.host.registry.send(a,near,long,"n" + i); shop.host.registry.send(a,b,long,"f" + i); }
    for (const to of [near,b]) expect(() => shop.host.registry.send(a,to,"x")).toThrow(code("inbox-full"));
    // The user has room of their own.
    expect(api.host.registry.send(undefined,b,"x").state).toBe("queued");
    api.host.registry.inbox(b);
    for (let i = 0; i < maximumFromOne; i++) shop.host.registry.send(a,b,"x");
    expect(() => shop.host.registry.send(a,b,"x")).toThrow(code("inbox-full"));
});

it("makes a link in both projects or in none", () => {
    for (const broken of [0,1]) {
        const {all,shop,api,a,b,link,bootAll} = pair();
        all[broken].disk.full = true;
        expect(link).toThrow(code("unavailable"));
        expect([shop.host.registry.connected(a,b),api.host.registry.connected(b,a)]).toEqual([false,false]);
        all[broken].disk.full = false;
        bootAll();
        for (const p of all) for (const s of p.host.registry.list()) expect(s.peers).toEqual([]);
    }
});

it("takes a link back at once although one project cannot store it, also after a crash", () => {
    for (const broken of [0,1]) {
        const {all,shop,api,a,b,link,bootAll} = pair();
        link();
        shop.host.registry.send(a,b,"x","m1");
        api.host.registry.send(b,a,"y","m2");
        all[broken].disk.full = true;
        expect(() => link(false)).toThrow(code("not-saved"));
        expect(shop.host.registry.connected(a,b)).toBe(false);
        all[broken].disk.full = false;
        bootAll();
        expect(shop.host.registry.connected(a,b),"one side is enough to end it").toBe(false);
        expect([shop.host.registry.inbox(a).messages,api.host.registry.inbox(b).messages],"nothing waits behind the removed link").toEqual([[],[]]);
    }
});

it("says that a project is away, and lets the user remove the link meanwhile", () => {
    const {shop,api,a,b,link} = pair();
    link();
    api.away = true;
    expect(() => shop.host.registry.send(a,b,"x","m1")).toThrow(code("unavailable"));
    expect(shop.host.registry.connected(a,b)).toBe(false);
    link(false);
    api.away = false;
    expect(api.host.registry.connected(b,a)).toBe(false);
    api.host.registry.reconcile();
    expect(api.host.registry.list()[0].peers).toEqual([]);
});

it("offers the page the sessions of other projects, and never the main agent", async () => {
    const {all,shop,api,a,b} = pair(), main = api.host.open("claude").id, agy = api.host.open("antigravity").id;
    const context = {services:{delegation:{registry:(id: string) => all.find(p => p.project === id)?.host.registry},assistant:{is:async (id: string) => id === main}},
        agents:() => all.map(p => ({project:p.project,registry:p.host.registry})),
        sessions:{list:async (id: string) => ({sessions:all.find(p => p.project === id)!.host.registry.list().map(s => ({id:s.id,refs:{runtime:s.provider}}))})}} as unknown as FeatureContext;
    const {messageList,messageLink} = createMessageFeature(context).actions as unknown as Record<string,{run(input: object): Promise<{elsewhere: object[]}>}>;
    const elsewhere = async () => (await messageList.run({project:shop.project,session:a})).elsewhere;
    expect(await elsewhere()).toEqual([{project:api.project,id:b,receives:true,linked:false},{project:api.project,id:agy,receives:true,linked:false}]);
    await messageLink.run({project:shop.project,session:a,other:b,enabled:true});
    expect(await elsewhere()).toEqual([{project:api.project,id:b,receives:true,linked:true},{project:api.project,id:agy,receives:true,linked:false}]);
    await expect(messageLink.run({project:shop.project,session:a,other:main,enabled:true})).rejects.toThrow(code("no-channel"));
    all[1].away = true;
    context.agents = () => [{project:shop.project,registry:shop.host.registry}];
    const alone = createMessageFeature(context).actions as unknown as typeof context & {messageList: {run(input: object): Promise<{elsewhere: object[]}>}};
    expect((await alone.messageList.run({project:shop.project,session:a})).elsewhere).toEqual([{id:b,receives:false,linked:true}]);
});

it("offers all this to an agent through its own tools", async () => {
    const {all,shop,a,b,link} = pair();
    vi.restoreAllMocks();
    link();
    try {
        const urls = new Map<string,string>();
        for (const p of all) {
            p.host.server.listen(0,"127.0.0.1");
            await once(p.host.server,"listening");
            urls.set(p.name,"http://127.0.0.1:" + (p.host.server.address() as {port: number}).port);
        }
        // Keys of its own, because those of `pair` are not known here.
        const {id,key} = shop.host.open("claude");
        shop.host.registry.link(id,b,true);
        const tool = async (name: string, args: object) => {
            const response = await fetch(urls.get("shop") + "/mcp",{method:"POST",headers:{Authorization:"Bearer " + key,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},
                body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})});
            const {result} = await response.json() as {result: {isError?: boolean; content: {text: string}[]}};
            return result.isError ? result.content[0].text : JSON.parse(result.content[0].text);
        };
        expect((await tool("list_child_agents",{})).sessions.find((s: {id: string}) => s.id === b)).toMatchObject({project:"api",messages:true});
        await tool("send_agent_message",{id:b,message:"안녕",message_id:"t1"});
        expect(await tool("get_message_states",{})).toMatchObject([{id:"t1",to:b,state:"queued"}]);
        expect(await tool("get_agent_result",{id:b})).toContain("Unknown session");
        shop.host.registry.link(a,b,false);
        expect(all[1].host.registry.inbox(b).messages,"another link is not touched").toMatchObject([{id:"t1",project:"shop"}]);
    } finally { for (const p of all) p.host.shutdown(); }
});

describe("in any order of events", () => {
    beforeEach(() => { vi.useFakeTimers({toFake:["Date","setTimeout","setInterval","clearTimeout","clearInterval"]}); });
    afterEach(() => { vi.useRealTimers(); });

    function world(): World {
        vi.clearAllTimers();
        vi.setSystemTime(0);
        const {all,bootAll} = computer(["one","two","three"]);
        const known = () => all.flatMap(p => p.host.registry.list().map(s => ({p,s})));
        const at = (id: string) => all.find(p => p.host.registry.gate.session(id))!;
        const ids = () => known().slice(-7).map(k => k.s.id);
        const short = (id: string) => at(id).name + "/" + id.slice(0,4);
        const connected = (a: string, b: string) => at(a).host.registry.connected(a,b);
        const calm = () => all.every(p => !p.disk.full);
        const key = (a: string, b: string) => [a,b].sort().join();
        /** Links whose making or removal was confirmed to the user. */
        const agreed = new Map<string,boolean>();
        const sent = new Map<string,{from: string; to: string; text: string}>(), read = new Set<string>(), ended = new Set<string>();
        let count = 0;
        /** The timers of the server that crashed. This also resets the clock. */
        function crash() {
            const now = Date.now();
            vi.clearAllTimers();
            vi.setSystemTime(now);
            bootAll();
        }
        const steps: World["steps"] = [
            draw => { const p = one(draw,all)!, provider = one(draw,["claude","codex"] as const)!; return ["open in " + p.name,() => { p.host.open(provider); }]; },
            draw => {
                const a = one(draw,ids()), b = one(draw,ids()), on = draw(4) > 0;
                return a && b && a !== b ? [(on ? "link " : "unlink ") + short(a) + " " + short(b),() => {
                    const before = connected(a,b);
                    let stored = false;
                    try { at(a).host.registry.link(a,b,on); stored = true; }
                    catch (error) { if (!(error instanceof AgentError) || !["unavailable","not-saved"].includes(error.code)) throw error; }
                    expect(connected(a,b),"a link is there if both sides are stored, and gone at once").toBe(on && (stored || before));
                    if (stored) agreed.set(key(a,b),on); else agreed.delete(key(a,b));
                }] : undefined;
            },
            draw => {
                const from = one(draw,ids()), to = from && one(draw,ids().filter(id => id !== from && connected(from,id))), id = "m" + ++count;
                return from && to ? ["send " + id + " from " + short(from) + " to " + short(to),() => {
                    const answer = at(from).host.registry.send(from,to,"text " + id,id);
                    sent.set(id,{from,to,text:"text " + id});
                    expect(at(from).host.registry.send(from,to,"text " + id,id),"a repeated message is the same one").toEqual(answer);
                }] : undefined;
            },
            draw => {
                const id = one(draw,ids());
                return id ? ["read " + short(id),() => {
                    for (const m of at(id).host.registry.inbox(id).messages) {
                        expect(read.has(m.id),"a message that was read is not delivered again").toBe(false);
                        if (!at(id).disk.full) read.add(m.id);
                        const {from,to,text} = sent.get(m.id)!;
                        expect([m.from,id,m.text,m.project]).toEqual([from,to,text,at(from) === at(to) ? undefined : at(from).name]);
                    }
                }] : undefined;
            },
            draw => { const id = one(draw,ids()); return id ? ["close " + short(id),() => {
                // Its end counts, also if a crash comes before it is stored.
                for (const link of agreed.keys()) if (link.includes(id)) agreed.delete(link);
                ended.add(id);
                at(id).host.close(id);
            }] : undefined; },
            draw => { const p = one(draw,all)!; return ["disk of " + p.name + (p.disk.full ? " is free" : " is full"),() => { p.disk.full = !p.disk.full; }]; },
            () => calm() ? ["crash",crash] : ["crash with a full disk",() => { agreed.clear(); read.clear(); crash(); }],
            () => ["some seconds",() => { vi.advanceTimersByTime(5000); }],
            draw => draw(4) || !calm() ? undefined : ["four days",() => {
                vi.advanceTimersByTime(lifetime + 24 * 60 * 60 * 1000);
                for (const p of all) expect(p.disk.texts,"no text outlives its time").toEqual([]);
            }],
        ];
        function check() {
            const list = known(), state = new Map(list.map(({s}) => [s.id,s]));
            for (const {s} of list) for (const peer of s.peers!) {
                expect(state.get(peer)?.peers,"both sides name each other").toContain(s.id);
                expect(working(s) && working(state.get(peer)!),"only open sessions are linked").toBe(true);
            }
            for (const [link,on] of agreed) {
                const [a,b] = link.split(",");
                if (working(state.get(a)!) && working(state.get(b)!)) expect(connected(a,b),"what the user was told about a link stays true").toBe(on);
            }
            for (const [id,{from,to}] of sent) {
                const found = all.flatMap(p => p.host.registry.messages()).filter(m => m.id === id);
                expect(found.length,"a message is in one project only").toBeLessThanOrEqual(1);
                if (found[0]?.state === "queued") expect(working(state.get(to)!) && (connected(from,to) || ended.has(from) || !calm()),"nothing waits behind a closed way").toBe(true);
                if (found[0]) expect(at(from).host.registry.messages(from).map(m => m.id),"its sender sees it").toContain(id);
            }
        }
        return {steps,check,refused:error => error instanceof AgentError};
    }
    it("keeps every promise between projects",async () => { await walk(world,planned(200)); },600000);
});
