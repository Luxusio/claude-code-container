import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { rmSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { coordinator, parseCoordinator, type Coordinator, type SavedCoordinator } from "../agent/adapters/server.js";
import { createInboxFeature } from "../inbox/presentation/feature.js";
import { createEvents } from "../server/application/events.js";
import type { Feature, FeatureContext } from "../server/presentation/feature.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// The real inbox of the user and a real coordinator over HTTP, as the prompt hook uses it.
let home: string;
const open: {feature: Feature; host: Coordinator}[] = [], project = randomUUID();
const disk: {saved?: SavedCoordinator; texts: {id: string; text: string}[]} = {texts:[]};
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); disk.saved = undefined; disk.texts = []; });
afterEach(async () => {
    for (const {feature,host} of open.splice(0)) { await feature.stop?.(); host.shutdown(); }
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
async function server() {
    const host = coordinator(() => () => {},20000,{saved:disk.saved,save:value => { disk.saved = parseCoordinator(JSON.parse(JSON.stringify(value))); },resume:() => () => {},
        texts:{read:() => disk.texts,keep:texts => { disk.texts = texts; }}});
    host.server.listen(0,"127.0.0.1");
    await once(host.server,"listening");
    const feature = createInboxFeature({events:createEvents(Date.now,e => { throw e; }),services:{},report:vi.fn(),agents:() => [{project,registry:host.registry}],
        projects:{list:() => []},sessions:{list:async () => { throw new Error("none"); }}} as unknown as FeatureContext);
    await feature.start!();
    const own = {feature,host};
    open.push(own);
    const call = async (name: string, input: object = {}) => { const a = feature.actions![name]; return await a.run(a.input.parse(input) as never) as never; };
    const list = async () => (await call("inboxList") as {notices: {id: string; revision: number; state: string; text?: string}[]}).notices;
    return {host,list,call,
        async answer(text: string) { const row = (await list()).find(n => n.state === "open")!; await call("inboxAnswer",{id:row.id,revision:row.revision,requestId:randomUUID(),text}); return async () => (await list()).find(n => n.id === row.id)!.state; },
        async hook(key: string, path: string, body: object) {
            const response = await fetch("http://127.0.0.1:" + (host.server.address() as {port: number}).port + path,{method:"POST",headers:{Authorization:"Bearer " + key},body:JSON.stringify(body)});
            return await response.json() as {context: string; ids: string[]};
        },
        async end() { open.splice(open.indexOf(own),1); await feature.stop!(); host.detach(); }};
}

it("calls an answer delivered when the CLI confirmed it, not when it was fetched", async () => {
    const s = await server(), agent = s.host.open("claude");
    s.host.registry.attention(agent.id,"input","Which?");
    const state = await s.answer("main");
    const {ids,context} = await s.hook(agent.key,"/inbox",{confirm:true});
    expect(context).toContain("main");
    expect(await state()).toBe("delivering");
    await s.hook(agent.key,"/received",{ids});
    expect(await state()).toBe("delivered");
});

it("says that it does not know, instead of `not read`, when a fetched answer was never confirmed", async () => {
    const first = await server(), a = first.host.open("claude"), b = first.host.open("codex");
    first.host.registry.attention(a.id,"input","Which?");
    const here = await first.answer("main");
    await first.hook(a.key,"/inbox",{confirm:true});
    first.host.close(a.id);
    await vi.waitFor(async () => expect(await here()).toBe("unconfirmed"));

    // The same across a server change. An answer that nobody fetched is simply undelivered.
    const other = first.host.open("claude");
    for (const agent of [b,other]) first.host.registry.attention(agent.id,"input","And " + agent.id + "?");
    const states = [await first.answer("one"),await first.answer("two")];
    await first.hook(b.key,"/inbox",{confirm:true});
    expect(await Promise.all(states.map(s => s()))).toEqual(["delivering","delivering"]);
    await first.end();
    // Both sessions ended while no server ran.
    const host = coordinator(() => () => {},20000,{saved:disk.saved,save:value => { disk.saved = value; },resume:() => () => {},texts:{read:() => disk.texts,keep:t => { disk.texts = t; }}});
    host.server.listen(0,"127.0.0.1"); await once(host.server,"listening");
    host.close(b.id); host.close(other.id); host.detach();
    const second = await server();
    await vi.waitFor(async () => expect((await second.list()).map(n => n.state).sort()).toEqual(["unconfirmed","unconfirmed","undelivered"]));
});

it("offers the choices of an agent and hands its words over as the answer", async () => {
    const s = await server(), agent = s.host.open("claude"), choices = ["파일","데이터베이스"].map(label => ({id:label,label}));
    s.host.registry.attention(agent.id,"input","어디에?",choices);
    const [row] = await s.list() as {id: string; revision: number; choices?: unknown; reply?: boolean}[] as never as {id: string; revision: number; choices: unknown; reply: boolean}[];
    expect([row.choices,row.reply]).toEqual([choices,true]);
    await s.call("inboxAnswer",{id:row.id,revision:row.revision,requestId:randomUUID(),choice:"파일",text:"백업도 해 줘"});
    expect((await s.hook(agent.key,"/inbox",{confirm:true})).context).toContain(JSON.stringify("파일\n백업도 해 줘"));
});
