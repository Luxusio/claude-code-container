import { randomInt, randomUUID } from "node:crypto";
import { createServer, request } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createConnection, createServer as createTcp, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { connect as tlsConnect, createServer as createTls } from "node:tls";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newIdentity, type Identity } from "../computer/adapters/certificate.js";
import { beFound, lookAround, type Nearby } from "../computer/adapters/nearby.js";
import { proofOf, slowKey } from "../computer/adapters/proof.js";
import { ask, connectPort, NotReached, ProvenAgent, reach, send } from "../computer/adapters/reach.js";
import { openPort } from "../computer/adapters/ports.js";
import { openTunnel } from "../computer/adapters/tunnel.js";
import { noComputers, type Computers, type SavedLeaving } from "../computer/adapters/records.js";
import { createPairing } from "../computer/application/index.js";
import { placeOf } from "../computer/application/pairing.js";
import { localPage, nameOfPage, nameOfPrograms } from "../computer/domain/index.js";
import { askedName } from "../computer/adapters/asked-name.js";
import { readAddress, readCode, shownCode, type Overview } from "../computer/domain/index.js";
import { createEvents } from "../server/application/events.js";
import { createComputerFeature } from "../server/composition/computers.js";
import { computerKeys, computerStore, identityStore } from "../server/composition/computer-store.js";
import { sessionApi } from "../server/presentation/api.js";
import { action, type Feature, type FeatureContext } from "../server/presentation/feature.js";
import { startPage } from "../web/presentation/server.js";
import { z } from "zod";
import { pagesArriveOrSkip } from "./helpers/loopback.js";

let home: string;
const open: (() => Promise<unknown>)[] = [];
beforeEach(() => { home = realpathSync(mkdtempSync(join(tmpdir(),"ccc-computers-"))); vi.stubEnv("HOME",home); vi.stubEnv("USERPROFILE",home); });
afterEach(async () => {
    await Promise.all(open.splice(0).map(close => close()));
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
/** Not one that the system hands out: on Windows the one after it can belong to a page of this test, on loopback only, and the door still gets it. */
const freePort = async (): Promise<number> => {
    const port = 20000 + randomInt(8000), server = createTcp();
    const free = await new Promise<boolean>(done => { server.once("error",() => done(false)); server.listen(port,() => done(true)); });
    if (!free) return freePort();
    await new Promise(done => server.close(done));
    return port;
};
const assets = {build:"0123456789abcdef",integrity:new Map(),has:() => false} as never;

interface Row { id: string; name: string; state: string; activity?: {state: string}; completed?: boolean }
/** One CCC, with its page, its door and its own memory. Everything else of it is made up. */
async function computer(name: string, port?: number, around: () => Nearby[] = () => []) {
    const page = await startPage({assets}), events = createEvents(Date.now,error => { throw error; }), identity = newIdentity(), at = new Map<string,Identity>();
    let leaving: SavedLeaving[] = [];
    let saved: Computers = {...noComputers(),name,port:port ?? await freePort()};
    let awake = false;
    const store = {read:() => structuredClone(saved),look:() => saved,update<R>(change: (content: Computers) => R) { const next = structuredClone(saved), result = change(next); saved = next; return result; }};
    const project = {id:randomUUID(),name:name + "-api",archived:false,checkouts:[{id:randomUUID(),path:join(home,name),state:"ready" as const}]}, sessions: Row[] = [], reported: unknown[] = [];
    const projects = {shown:() => [project],list:() => [project],look:async () => undefined};
    const context = {events,projects,sessions:{list:async () => ({sessions})},origin:() => page.origin,origins:() => page.origins,report:(error: unknown) => reported.push(error)} as unknown as FeatureContext;
    const feature = createComputerFeature({page,look:async () => around(),nearby:false,awake:{set:on => { awake = on; }},kept:{store,keys:{own:() => identity,at:host => at.get(host),keep(host,one) { at.set(host,one); },
        leave(host,where) { const own = at.get(host); at.delete(host); if (own) leaving = [...leaving,{key:own.key,certificate:own.certificate,host,address:where.address,since:Date.now()}]; },
        leaving:() => leaving,left(key) { leaving = leaving.filter(l => l.key !== key); }}}})(context);
    const typed: unknown[] = [], other: Feature = {actions:{testType:action(z.strictObject({text:z.string()}),({text}) => { typed.push(text); return {got:text}; })}};
    const api = sessionApi({projects,sessions:context.sessions,events,features:[feature,other],changed:async () => undefined} as never);
    const outside = vi.fn(async (_req: unknown, res: {writeHead(status: number): {end(): void}}) => { res.writeHead(200).end(); });
    page.serve({api:(asked,from) => api(asked,from !== undefined),outside:outside as never});
    await feature.start?.();
    const run = async <T = Record<string,unknown>>(name: string, params: object = {}) => {
        const {status,body} = await api({action:name,...params});
        if (status !== 200) throw Object.assign(new Error((body as {message: string}).message),body);
        return body as T;
    };
    let ended = false;
    const end = async () => { if (ended) return; ended = true; await feature.stop?.(); await Promise.all([page.close(),page.views.close()]); };
    open.push(end);
    return {start:async () => { await feature.start?.(); },stop:async () => { await feature.stop?.(); },awake:() => awake,at,leaving:() => leaving,page,events,identity,run,sessions,typed,project,reported,outside,end,port:() => saved.port,saved:() => saved};
}
type Computer = Awaited<ReturnType<typeof computer>>;
interface Shown { state: string; name: string; projects: Overview["projects"] }
const shown = async (c: Computer) => (await c.run<{computers: (Shown & {id: string})[]}>("computerList")).computers;
const guests = async (c: Computer) => (await c.run<{guests: {id: string; name: string; connected: boolean}[]}>("computerState")).guests;
const allow = async (c: Computer) => { await c.run("computerAllow",{on:true}); return (await c.run<{code: string}>("computerCode")).code; };
async function connected() {
    const strong = await computer("strong"), weak = await computer("weak"), code = await allow(strong);
    const {id} = await weak.run<{id: string}>("computerConnect",{address:"127.0.0.1:" + strong.port(),code});
    await vi.waitFor(async () => expect((await shown(weak))[0].state).toBe("connected"),5000);
    return {strong,weak,id};
}
/** `fetch` sets some of these headers itself. Not every system knows the names below `localhost`. Browsers do. */
const raw = (url: string, options: {method?: string; headers?: Record<string,string>; body?: string} = {}) => new Promise<{status: number; body: string; headers: Record<string,unknown>}>((done,fail) => {
    const {hostname,host} = new URL(url), out = request(url,{method:options.method ?? "GET",headers:{Host:host,...options.headers},agent:false,...(hostname.endsWith(".localhost") ? {hostname:"127.0.0.1"} : {})},answer => {
        let body = "";
        answer.setEncoding("utf8").on("data",(part: string) => { body += part; }).on("end",() => done({status:answer.statusCode!,body,headers:answer.headers}));
    });
    out.on("error",fail);
    out.end(options.body);
});

const visit = (url: string, host = new URL(url).host) => raw(url,{headers:{Host:host}});

it("reads what a user types as code and address",() => {
    expect(readCode(" k7qf 9mxa")).toBe("K7QF9MXA");
    expect(readCode(shownCode("K7QF9MXA"))).toBe("K7QF9MXA");
    for (const wrong of ["","K7QF9MX","K7QF9MXAA","K7QF9MX0"]) expect(readCode(wrong)).toBeUndefined();
    expect(readAddress(" 10.20.3.15 ")).toEqual({host:"10.20.3.15",port:28620});
    expect(readAddress("dev-pc.local:4000")).toEqual({host:"dev-pc.local",port:4000});
    expect(readAddress("[fe80::1%eth0]:4000")).toEqual({host:"fe80::1%eth0",port:4000});
    expect(readAddress("fe80::1")).toEqual({host:"fe80::1",port:28620});
    for (const wrong of ["","a b","http://x","x:0","x:70000","user@x","a/b","10.1.0","10,1,0,10","10.1.0.300","10.1.0.1.2"]) expect(readAddress(wrong),wrong).toBeUndefined();
});
it("ends a code after its time and after one use, but not because somebody else tries",async () => {
    let now = 0;
    const pairing = createPairing({now:() => now,pick:below => now % below,check:async (code,_,proof) => proof === code ? "yes" : undefined});
    expect([await pairing.enter("x","anything","1"),pairing.over()]).toEqual([undefined,0]);
    const {code,number} = pairing.code();
    expect(pairing.code().code).toBe(code);
    expect(await pairing.enter("x","wrong","1")).toEqual({});
    expect(pairing.over()).toBe(number - 1);
    expect(await pairing.enter("x",code,"1")).toEqual({answer:"yes"});
    // The page takes it away by that.
    expect(pairing.over()).toBe(number);
    expect(await pairing.enter("x",code,"1")).toBeUndefined();
    const next = pairing.code().code;
    now = 600_000;
    expect(await pairing.enter("x",next,"1")).toBeUndefined();
    // After a new start of CCC the page can still show an earlier code.
    const later = createPairing({now:() => now,pick:() => 0,check:async () => undefined});
    expect(later.over()).toBeGreaterThanOrEqual(number);
});
it("gives everybody the same chance to try a code, however many tries somebody sends",async () => {
    let go = () => { /* set below */ }, checks = 0;
    const begun = new Promise<void>(done => { go = done; });
    const pairing = createPairing({now:() => 0,pick:randomInt,async check(code,_,proof) { checks++; await begun; return proof === code ? "yes" : undefined; }});
    const {code} = pairing.code();
    const flood = Array.from({length:200},(_,n) => pairing.enter("x","wrong","10.0.0." + n)), same = Array.from({length:20},() => pairing.enter("x","wrong","2001:db8:1:2::" + randomInt(9)));
    // The one that came last waits like all others, and one place has only a few of the places.
    const user = pairing.enter("y",code,"192.168.0.2");
    go();
    const all = await Promise.all([...flood,...same]);
    expect(all.filter(a => a === "busy").length).toBeGreaterThanOrEqual(200 + 20 - 65);
    expect(checks).toBeLessThanOrEqual(65);
    expect(await user).toEqual({answer:"yes"});
    expect([placeOf("::ffff:10.1.2.3"),placeOf("10.1.2.3")]).toEqual(["10.1.2.3","10.1.2.3"]);
    expect(placeOf("2001:db8:1:2:3:4:5:6")).toBe(placeOf("2001:db8:1:2::9"));
    expect(placeOf("fe80::1%eth0")).toBe(placeOf("fe80:0::2"));
    expect(placeOf("2001:db8:1:3::9")).not.toBe(placeOf("2001:db8:1:2::9"));
});
it("does not use up a code for somebody who no longer waits",async () => {
    let go = () => { /* set below */ }, asked = false;
    const begun = new Promise<void>(done => { go = done; }), pairing = createPairing({now:() => 0,pick:() => 0,async check(code,_,proof) { asked = true; await begun; return proof === code ? "yes" : undefined; }});
    const {code} = pairing.code(), [first,second] = [new AbortController(),new AbortController()];
    const checked = pairing.enter("x",code,"1",first.signal), waits = pairing.enter("x",code,"2",second.signal);
    await vi.waitFor(() => expect(asked).toBe(true));
    first.abort();
    second.abort();
    expect(await waits).toBe("busy");
    go();
    expect(await checked).toEqual({});
    expect(await pairing.enter("x",code,"1")).toEqual({answer:"yes"});
});
it("shows the page of another computer after its code was entered, with the same rights as there",async context => {
    await pagesArriveOrSkip(context);
    const {strong,weak,id} = await connected();
    expect(id).toBe(strong.identity.id);
    expect(await shown(weak)).toMatchObject([{name:"strong",projects:[{id:strong.project.id,name:"strong-api"}]}]);
    await vi.waitFor(async () => expect(await guests(strong)).toMatchObject([{id:weak.at.get(id)!.id,name:"weak",connected:true}]));
    expect([strong.awake(),weak.awake()]).toEqual([true,false]);
    // The code was for one computer.
    const third = await computer("third");
    await expect(third.run("computerConnect",{address:"127.0.0.1:" + strong.port(),code:"K7QF-9MXA"})).rejects.toMatchObject({code:"pair-code"});

    const {origin,url} = await weak.run<{origin: string; url: string}>("computerOpen",{id}), path = new URL(url).pathname, host = origin.slice(7);
    expect(origin).toMatch(new RegExp("^http://" + nameOfPage(id) + ":\\d+$"));
    // At an address of this computer it would get what the browser keeps for the programs here.
    expect((await raw(origin,{headers:{Host:"127.0.0.1:" + new URL(origin).port}})).status).toBe(404);
    expect(origin).not.toBe(strong.page.origin);
    const html = await raw(url), policy = String(html.headers["content-security-policy"]);
    expect(html.status).toBe(200);
    expect(policy).toContain("frame-ancestors " + weak.page.origin + ";");
    expect(html.body).toContain(`data-within="${weak.page.origin}"`);
    const views = /data-views="([^"]+)"/.exec(html.body)![1];
    expect(policy).toContain("frame-src data: " + views + ";");
    const view = await raw(views + "/view");
    expect(view.status).toBe(200);
    expect(view.headers["content-security-policy"]).toContain("frame-ancestors " + origin + " " + weak.page.origin);

    const post = (value: object, headers: Record<string,string> = {}, to = path + "/api") => raw(origin + to,{method:"POST",headers:{Origin:origin,"Content-Type":"application/json",...headers},body:JSON.stringify(value)});
    expect(JSON.parse((await post({action:"testType",text:"한글"})).body)).toEqual({got:"한글"});
    expect(strong.typed).toEqual(["한글"]);
    // Another site, another name for this computer, and a program that says it is somewhere else.
    expect((await post({action:"testType",text:"x"},{Origin:"https://example.com"})).status).toBe(403);
    expect((await post({action:"testType",text:"x"},{Host:"example.com"})).status).toBe(404);
    expect((await post({action:"testType",text:"x"},{"ccc-page":"http://127.0.0.1:1"})).status).toBe(200);
    expect(strong.typed).toEqual(["한글","x"]);
    // Programs of that computer only.
    for (const to of ["/control","/hooks/slack/x"]) expect((await raw(origin + to,{method:"POST",headers:{Host:host}})).status,to).toBe(403);
    expect(strong.outside).not.toHaveBeenCalled();
    // Whom it lets in is decided in front of it.
    for (const name of ["computerCode","computerState"]) expect(JSON.parse((await post({action:name})).body)).toMatchObject({code:"only-there"});
});
it("tells what happens there, and that it is away, and finds it again",async context => {
    await pagesArriveOrSkip(context);
    const {strong,weak,id} = await connected(), news: string[] = [];
    weak.events.subscribe(({type}) => { news.push(type); });
    strong.sessions.push({id:randomUUID(),name:"s",state:"running",activity:{state:"working"}});
    strong.events.publish({type:"agent.activity"});
    await vi.waitFor(async () => expect((await shown(weak))[0].projects[0].mark).toBe("working"),5000);
    expect(news).toContain("computer.changed");
    await strong.run("computerAllow",{on:false});
    await vi.waitFor(async () => expect((await shown(weak))[0]).toMatchObject({state:"away",projects:[{name:"strong-api"}]}),5000);
    await expect(weak.run("computerOpen",{id})).rejects.toMatchObject({code:"computer-away"});
    await strong.run("computerAllow",{on:true});
    await vi.waitFor(async () => expect((await shown(weak))[0].state).toBe("connected"),8000);
},20_000);
it("cuts what is open at once when a computer is removed",async context => {
    await pagesArriveOrSkip(context);
    const {strong,weak,id} = await connected(), {url} = await weak.run<{url: string}>("computerOpen",{id});
    await vi.waitFor(async () => expect((await guests(strong))[0].connected).toBe(true));
    await strong.run("computerDismiss",{id:weak.at.get(id)!.id});
    expect(await guests(strong)).toEqual([]);
    await vi.waitFor(async () => expect((await shown(weak))[0].state).toBe("removed"),5000);
    const answer = await raw(url).catch(() => ({status:0,body:""}));
    expect(answer.status).not.toBe(200);
    // The other way round: it is gone there too, also when it has been connected for long.
    const code = await allow(strong);
    await weak.run("computerConnect",{address:"127.0.0.1:" + strong.port(),code});
    await vi.waitFor(async () => expect((await shown(weak))[0].state).toBe("connected"),5000);
    await new Promise(done => setTimeout(done,1200));
    // One that leaves ends no code: that is meant for another one.
    const next = await allow(strong);
    await weak.run("computerRemove",{id});
    await vi.waitFor(async () => expect(await guests(strong)).toEqual([]));
    expect(await shown(weak)).toEqual([]);
    await weak.run("computerConnect",{address:"127.0.0.1:" + strong.port(),code:next});
},20_000);
it("is forgotten by a computer that was away when it was given up, as soon as that one is back",async context => {
    await pagesArriveOrSkip(context);
    const {strong,weak,id} = await connected(), address = "127.0.0.1:" + strong.port(), away = async () => {
        await strong.run("computerAllow",{on:false});
        await vi.waitFor(async () => expect((await shown(weak))[0].state).toBe("away"),5000);
    };
    await away();
    await weak.run("computerRemove",{id});
    expect([await shown(weak),weak.at.size,weak.leaving().length,(await guests(strong)).length]).toEqual([[],0,1,1]);
    await strong.run("computerAllow",{on:true});
    await vi.waitFor(async () => expect([await guests(strong),weak.leaving()]).toEqual([[],[]]),8000);
    // Connected again, it stands there once, and what is said late is not about the new connection.
    await weak.run("computerConnect",{address,code:await allow(strong)});
    await vi.waitFor(async () => expect((await shown(weak))[0].state).toBe("connected"),5000);
    await away();
    await weak.run("computerRemove",{id});
    await weak.run("computerConnect",{address,code:await allow(strong)});
    await vi.waitFor(async () => expect([(await guests(strong)).length,weak.leaving()]).toEqual([1,[]]),8000);
    await vi.waitFor(async () => expect((await shown(weak))[0]).toMatchObject({state:"connected",projects:[{name:"strong-api"}]}),5000);
},40_000);
it("connects a computer by the name that it shows, and says when an address cannot be one",async context => {
    await pagesArriveOrSkip(context);
    let around: Nearby[] = [];
    const strong = await computer("회사 컴퓨터"), weak = await computer("weak",undefined,() => around), code = await allow(strong), at = {id:strong.identity.id,name:"회사 컴퓨터",host:"127.0.0.1",port:strong.port()};
    for (const address of ["10.1.0.300","회사 컴퓨터"]) await expect(weak.run("computerConnect",{address,code}),address).rejects.toMatchObject({code:"invalid",details:{field:"address"}});
    around = [at,{...at,id:"b".repeat(64)}];
    await expect(weak.run("computerConnect",{address:"회사 컴퓨터",code})).rejects.toThrow("여러 대");
    around = [at];
    await weak.run("computerConnect",{address:" 회사 컴퓨터 ",code});
    await vi.waitFor(async () => expect((await shown(weak))[0]).toMatchObject({state:"connected",name:"회사 컴퓨터"}),5000);
},20_000);
it("still knows the projects of a computer that is away when CCC starts",async context => {
    await pagesArriveOrSkip(context);
    const {strong,weak} = await connected();
    await strong.end();
    await vi.waitFor(async () => expect((await shown(weak))[0].state).toBe("away"),5000);
    expect(weak.saved().hosts[0].projects).toEqual([{id:strong.project.id,name:"strong-api"}]);
    await weak.stop();
    await weak.start();
    expect((await shown(weak))[0].projects).toEqual([{id:strong.project.id,name:"strong-api"}]);
},20_000);
it("lets nobody in without the code, whoever stands in between",async context => {
    await pagesArriveOrSkip(context);
    const strong = await computer("strong"), stranger = newIdentity(), code = await allow(strong), address = {host:"127.0.0.1",port:strong.port()};
    const {socket} = await reach(address,stranger,strong.identity.id), agent = new ProvenAgent(async () => socket);
    expect((await ask(agent,"/overview",{},{timeout:3000})).status).toBe(403);
    // It saw the proof of the user's computer and passes it on with its own key.
    const weak = newIdentity(), key = await slowKey(readCode(code)!,{guest:weak.id,host:strong.identity.id}), stolen = proofOf("guest",key,{guest:weak.id,host:strong.identity.id});
    const again = new ProvenAgent(async () => (await reach(address,stranger)).socket);
    expect((await ask(again,"/pair",{name:"x",proof:stolen},{timeout:3000})).body).toEqual({code:"code-wrong"});
    again.destroy();
    // Without a certificate there is nobody to let in.
    const closed = await new Promise(done => { const bare = tlsConnect({...address,rejectUnauthorized:false}); bare.on("error",() => undefined); bare.on("close",() => done(true)); });
    expect(closed).toBe(true);
    // A computer that does not know the code cannot pass for the one that shows it.
    const user = await computer("user"), {createDoor} = await import("../computer/adapters/door.js"), never = () => { throw new Error("Not asked."); };
    const false_ = createDoor({identity:stranger,allowed:() => false,enter:async () => ({answer:"0".repeat(64)}),self:() => ({name:"strong",machine:"x"}),overview:never,own:() => [],path:never,page:never,view:never,left:never,changed:() => undefined,report:() => undefined});
    const port = await false_.open(0);
    open.push(false_.close);
    await expect(user.run("computerConnect",{address:"127.0.0.1:" + port,code})).rejects.toMatchObject({code:"pair-code"});
    expect(await shown(user)).toEqual([]);
    expect(strong.reported).toEqual([]);
});
it("follows a computer to another port, and never takes another computer for it",async context => {
    await pagesArriveOrSkip(context);
    const own = newIdentity(), stands = await computer("stands");
    await stands.run("computerAllow",{on:true});
    await expect(reach({host:"127.0.0.1",port:stands.port()},own,"0".repeat(64))).rejects.toThrow("other");
    // Another program has the port that was used last.
    const taken = createServer(), port = await freePort();
    await new Promise<void>(done => taken.listen(port,done));
    open.push(() => new Promise(done => taken.close(done)));
    const moved = await computer("moved",port);
    await moved.run("computerAllow",{on:true});
    expect(moved.port()).toBeGreaterThan(port);
    await expect(moved.run("computerConnect",{address:"127.0.0.1:" + moved.port(),code:"K7QF-9MXA"})).rejects.toMatchObject({code:"computer-itself"});
});
it("is found in the network only while its door is open",async () => {
    const port = await freePort(), id = "a".repeat(64), hide = beFound(() => ({id,name:"개발 PC",port:4000}),port), ask = () => lookAround(300,() => ["127.0.0.1"],port);
    await vi.waitFor(async () => expect(await ask()).toEqual([{id,name:"개발 PC",port:4000,host:"127.0.0.1"}]),3000);
    hide();
    expect(await ask()).toEqual([]);
});

it("opens at the weak computer what a program shows only on the strong one",async () => {
    const {strong,weak,id} = await connected(), said: string[] = [];
    const app = createServer((req,res) => { said.push(req.headers.host ?? ""); res.end("made by an AI"); });
    await new Promise<void>(done => app.listen(0,"127.0.0.1",done));
    open.push(() => new Promise(done => { app.close(done); app.closeAllConnections(); }));
    const {port} = app.address() as AddressInfo, at = "http://localhost:" + port + "/a?b=1#c";
    const {url} = await weak.run<{url: string}>("computerPort",{id,url:at});
    // On one computer the same port is taken, so another one leads there.
    const {hostname,port:here} = new URL(url);
    expect(url).toBe("http://" + nameOfPrograms(id) + ":" + here + "/a?b=1#c");
    expect(here).not.toBe(String(port));
    expect(await visit(url)).toMatchObject({status:200,body:"made by an AI"});
    expect(said).toEqual([hostname + ":" + here]);
    // Under a name of this computer it would get what the browser keeps for the programs here.
    for (const other of ["localhost:" + here,"127.0.0.1:" + here,"x." + hostname]) expect(await visit(url,other),other).toMatchObject({status:421,body:expect.stringContaining(hostname) as string});
    expect(said).toHaveLength(1);
    expect(await weak.run("computerPort",{id,url:at})).toMatchObject({url});
    await expect(weak.run("computerPort",{id,url:"http://localhost:" + await freePort()})).rejects.toMatchObject({code:"computer-refused"});
    // Its own page is reached only through the door.
    await expect(weak.run("computerPort",{id,url:strong.page.origin})).rejects.toMatchObject({code:"computer-refused"});
    await expect(weak.run("computerPort",{id,url:"http://example.com/"})).rejects.toMatchObject({code:"url-invalid"});
    const [guest] = await guests(strong);
    await strong.run("computerDismiss",{id:guest.id});
    await expect(visit(url)).rejects.toThrow();
});

const allowedPort = (c: Computer) => ({host:"127.0.0.1",port:c.port()});
it("ends everything with the door, also a connection that has not said yet who it is",async () => {
    const strong = await computer("strong"), code = await allow(strong), {port} = allowedPort(strong);
    const early = createConnection({host:"127.0.0.1",port}), ended = new Promise(done => early.once("close",done));
    early.on("error",() => undefined);
    await new Promise(done => early.once("connect",done));
    const weak = await computer("weak"), {id} = await weak.run<{id: string}>("computerConnect",{address:"127.0.0.1:" + port,code});
    const paired = (await reach(allowedPort(strong),weak.at.get(id)!)).socket, cut = new Promise(done => paired.once("close",done));
    paired.on("error",() => undefined);
    const before = Date.now();
    await strong.run("computerAllow",{on:false});
    await Promise.all([ended,cut]);
    expect(Date.now() - before).toBeLessThan(2000);
    // On and off at once: the last one counts.
    await Promise.all([strong.run("computerAllow",{on:true}),strong.run("computerAllow",{on:false})]);
    await expect(reach(allowedPort(strong),newIdentity())).rejects.toThrow();
});
it("does not keep a refused stranger",async () => {
    const strong = await computer("strong");
    await allow(strong);
    const {socket} = await reach(allowedPort(strong),newIdentity()), said: string[] = [];
    socket.on("data",(part: Buffer) => { said.push(part.toString()); });
    socket.allowHalfOpen = true;
    socket.write("CONNECT localhost:80 HTTP/1.1\r\nHost: ccc\r\n\r\n");
    await vi.waitFor(() => { expect(said.join("")).toContain("403"); expect(socket.readableEnded || socket.destroyed).toBe(true); });
    socket.destroy();
    // What is no text of a proof is a wrong one, and no failure of CCC.
    const agent = new ProvenAgent(async () => (await reach(allowedPort(strong),newIdentity())).socket);
    expect((await ask(agent,"/pair",{name:"x",proof:"한".repeat(64)},{timeout:3000})).body).toEqual({code:"code-wrong"});
    agent.destroy();
    expect(strong.reported).toEqual([]);
});
it("has a new key after each connecting, so a copy of an earlier one opens nothing",async context => {
    await pagesArriveOrSkip(context);
    const {strong,weak,id} = await connected(), copied = weak.at.get(id)!;
    const again = async () => { await weak.run("computerConnect",{address:"127.0.0.1:" + strong.port(),code:(await strong.run<{code: string}>("computerCode")).code}); };
    await new Promise(done => setTimeout(done,1200));
    await again();
    expect(weak.at.get(id)!.id).not.toBe(copied.id);
    await vi.waitFor(async () => expect((await guests(strong)).map(g => g.id)).toEqual([weak.at.get(id)!.id]));
    // A code that somebody has seen before the removal lets nobody in after it.
    const seen = (await strong.run<{code: string}>("computerCode")).code;
    await strong.run("computerDismiss",{id:weak.at.get(id)!.id});
    await expect(weak.run("computerConnect",{address:"127.0.0.1:" + strong.port(),code:seen})).rejects.toMatchObject({code:"pair-code"});
    await again();
    const agent = new ProvenAgent(async () => (await reach(allowedPort(strong),copied)).socket);
    expect((await ask(agent,"/overview",{},{timeout:3000})).status).toBe(403);
    agent.destroy();
    await weak.run("computerRemove",{id});
    expect(weak.at.size).toBe(0);
},20_000);
it("notices a connection that has died without a word, and uses none of it any more",async context => {
    await pagesArriveOrSkip(context);
    const strong = await computer("strong"), weak = await computer("weak"), code = await allow(strong), pairs: [Socket,Socket][] = [];
    let silent = false;
    // The way between them. Silent: it takes everything and passes nothing on, as after the sleep of a computer.
    const way = createTcp(near => {
        const far = createConnection({host:"127.0.0.1",port:strong.port()});
        for (const end of [near,far]) end.on("error",() => undefined);
        if (silent) near.resume(); else near.pipe(far).pipe(near);
        near.once("close",() => far.destroy());
        pairs.push([near,far]);
    });
    await new Promise<void>(done => way.listen(0,"127.0.0.1",done));
    open.push(async () => { for (const pair of pairs) for (const end of pair) end.destroy(); way.close(); });
    const {id} = await weak.run<{id: string}>("computerConnect",{address:"127.0.0.1:" + (way.address() as AddressInfo).port,code});
    const state = async () => (await shown(weak))[0].state;
    await vi.waitFor(async () => expect(await state()).toBe("connected"),5000);
    const {url} = await weak.run<{url: string}>("computerOpen",{id});
    expect((await raw(url)).status).toBe(200);
    await new Promise(done => setTimeout(done,500));
    silent = true;
    for (const [near,far] of pairs) { near.unpipe(far); far.unpipe(near); near.resume(); far.resume(); }
    const waits = raw(url).then(() => "answered",() => "lost"), before = Date.now();
    await vi.waitFor(async () => expect(await state()).toBe("away"),{timeout:12_000,interval:50});
    expect(await waits).toBe("lost");
    silent = false;
    await vi.waitFor(async () => expect(await state()).toBe("connected"),{timeout:12_000,interval:50});
    expect((await raw(url)).status).toBe(200);
    expect(Date.now() - before).toBeLessThan(25_000);
},40_000);
it("passes an end on as an end, and gives a port back",async () => {
    const {weak,id} = await connected(), later = createTcp({allowHalfOpen:true},socket => {
        let text = "";
        socket.on("data",(part: Buffer) => { text += part.toString(); }).on("end",() => { setTimeout(() => { socket.end("got " + text + "x".repeat(300_000)); },50); }).on("error",() => undefined);
    });
    await new Promise<void>(done => later.listen(0,"127.0.0.1",done));
    open.push(() => new Promise(done => later.close(done)));
    const {port} = later.address() as AddressInfo, url = "http://localhost:" + port, here = Number(new URL((await weak.run<{url: string}>("computerPort",{id,url})).url).port);
    const sent = "GET / HTTP/1.1\r\nHost: " + nameOfPrograms(id) + "\r\n\r\nall", said = await new Promise<string>(done => {
        const socket = createConnection({host:"127.0.0.1",port:here,allowHalfOpen:true});
        let text = "";
        socket.on("data",(part: Buffer) => { text += part.toString(); }).on("end",() => done(text));
        socket.end(sent);
    });
    expect([said.slice(0,4 + sent.length),said.length]).toEqual(["got " + sent,300_004 + sent.length]);
    const ports = async () => (await weak.run<{hosts: {ports: object[]}[]}>("computerState")).hosts[0].ports;
    expect(await ports()).toEqual([{there:port,here}]);
    await weak.run("computerPortClose",{id,port});
    expect(await ports()).toEqual([]);
    await expect(fetch("http://127.0.0.1:" + here)).rejects.toThrow();
    // Removed while it is being opened: nothing stays.
    const opening = weak.run<{url: string}>("computerPort",{id,url}).catch(() => undefined);
    await weak.run("computerRemove",{id});
    const left = await opening;
    if (left) await expect(visit(left.url)).rejects.toThrow();
    // Cut on its way it is a computer that is gone, and no failure of CCC.
    const cutter = createTcp(socket => { socket.on("error",() => undefined).once("data",() => socket.destroy()); });
    await new Promise<void>(done => cutter.listen(0,"127.0.0.1",done));
    open.push(() => new Promise(done => cutter.close(done)));
    const socket = createConnection({host:"127.0.0.1",port:(cutter.address() as AddressInfo).port});
    await expect(connectPort(socket,80)).rejects.toBeInstanceOf(NotReached);
});
it("gives a port back that nobody uses, and leaves one alone that a program here has",async () => {
    const taken = createTcp(), port = await freePort();
    await new Promise<void>(done => taken.listen(port,"127.0.0.1",done));
    open.push(() => new Promise(done => taken.close(done)));
    let closed = 0;
    const opened = await openPort("ccc-x.localhost",port,async () => { throw new Error("Not asked."); },() => { closed++; },100);
    expect(opened.port).not.toBe(port);
    await vi.waitFor(() => expect(closed).toBe(1));
    await expect(fetch("http://127.0.0.1:" + opened.port)).rejects.toThrow();
});
it("knows by which name somebody comes, also through TLS",async () => {
    const {key,certificate} = newIdentity(), name = "ccc-x.localhost", far = createTls({key,cert:certificate},socket => { socket.on("error",() => undefined).end("inside"); });
    await new Promise<void>(done => far.listen(0,"127.0.0.1",done));
    const opened = await openPort(name,await freePort(),async () => { const socket = createConnection({host:"127.0.0.1",port:(far.address() as AddressInfo).port}); await once(socket,"connect"); return socket; },() => undefined);
    open.push(() => new Promise(done => far.close(done)),async () => opened.close());
    const at = (servername: string) => new Promise<string>(done => {
        const socket = tlsConnect({host:"127.0.0.1",port:opened.port,servername,rejectUnauthorized:false});
        let text = "";
        socket.on("data",(part: Buffer) => { text += part.toString(); }).on("error",() => done("refused")).on("close",() => done(text || "refused"));
    });
    expect([await at(name),await at("localhost")]).toEqual(["inside","refused"]);
    const http = (text: string) => askedName(Buffer.from(text));
    expect(http("GET / HTTP/1.1\r\nHost: LocalHost:3000\r\n")).toBe("more");
    expect(http("GET / HTTP/1.1\r\nhost: LocalHost:3000\r\n\r\n")).toEqual({name:"localhost"});
    // Nothing that a page can choose counts as the name.
    for (const text of ["GET /?Host: ccc-x.localhost HTTP/1.1\r\nA: b\r\n\r\n","GET / HTTP/1.1\r\nHost: a\r\nHost: b\r\n\r\n","\0\0"]) expect(http(text),text).toEqual({});
});
it("takes only pages of the computer itself for its programs",() => {
    for (const wrong of ["","x://localhost:3000","https://example.com","http://localhost:0","http://localhost.example.com"]) expect(localPage(wrong),wrong).toBeUndefined();
    expect(localPage("http://[::1]:3000/a?b#c")?.at("x.localhost",1)).toBe("http://x.localhost:1/a?b#c");
    expect(localPage("https://app.localhost/")?.port).toBe(443);
});
it("reads an answer that came while this computer slept",async () => {
    const there = spawn(process.execPath,["-e",`require("http").createServer((q,s)=>setTimeout(()=>s.end("{}"),+q.url.slice(1))).listen(0,"127.0.0.1",function(){console.log(this.address().port)})`],{stdio:["ignore","pipe","inherit"]});
    open.push(async () => { there.kill(); });
    const [first] = await once(there.stdout,"data") as [Buffer], port = Number(first.toString());
    const agent = new ProvenAgent(async () => { const socket = createConnection({host:"127.0.0.1",port}); await once(socket,"connect"); return socket; });
    open.push(async () => { agent.destroy(); });
    expect((await ask(agent,"/0",{},{timeout:3000})).status).toBe(200);
    const answer = ask(agent,"/200",{},{timeout:400});
    await new Promise(done => setTimeout(done,50));
    // Nothing of this process runs meanwhile.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1500);
    expect((await answer).status).toBe(200);
    await expect(ask(agent,"/5000",{},{timeout:300})).rejects.toThrow("time");
    const late = new ProvenAgent(async () => { const socket = createConnection({host:"127.0.0.1",port}); await once(socket,"connect"); made.push(socket); return socket; }), made: Socket[] = [];
    const asked = send(late,{method:"GET",path:"/0"}).then(() => "answered",() => "ended");
    late.destroy();
    expect(await asked).toBe("ended");
    await vi.waitFor(() => expect(made.map(s => s.destroyed)).toEqual([true]));
});
it("keeps cookies and the key of the page on their own side",async context => {
    await pagesArriveOrSkip(context);
    const {strong,weak,id} = await connected(), {origin,url} = await weak.run<{origin: string; url: string}>("computerOpen",{id});
    let got: unknown = "none";
    const keyOf = async (at: string) => /data-key="([a-f0-9]{64})"/.exec((await raw(at)).body)![1], [here,there] = [await keyOf(url),await keyOf(strong.page.url)];
    expect(here).not.toBe(there);
    const tunnel = await openTunnel({name:"ccc-x.localhost",ports:{},around:() => [origin],send:async what => { got = what.headers; throw new Error("enough"); }});
    open.push(tunnel.close);
    await raw(tunnel.origin + "/",{headers:{Cookie:"own=1"}}).catch(() => undefined);
    expect(got).toMatchObject({"ccc-for":"page"});
    expect(got).not.toHaveProperty("cookie");
    // Every program at 127.0.0.1 can set some, and all of them come here.
    const many = {Cookie:Array.from({length:60},(_,n) => "c" + n + "=" + "x".repeat(3900)).join("; ")};
    expect((await raw(url,{headers:many})).status).toBe(200);
    expect((await raw(weak.page.url,{headers:many})).status).toBe(200);
});
it("keeps its connections when it reads what an earlier version saved, and a key only until the other computer has forgotten it",() => {
    const {key,certificate} = newIdentity(), host = "a".repeat(64), address = {host:"10.0.0.2",port:28620}, write = (path: string, content: unknown) => {
        mkdirSync(dirname(path),{recursive:true,mode:0o700});
        writeFileSync(path,JSON.stringify({version:1,content}),{mode:0o600});
    };
    const file = identityStore().path();
    write(file,{own:{key,certificate},at:{[host]:{key,certificate}}});
    write(computerStore().path(),{...noComputers(),hosts:[{id:host,name:"strong",address,since:1}]});
    expect(computerStore().read().hosts).toEqual([{id:host,name:"strong",address,since:1}]);
    const keys = computerKeys();
    expect([keys.at(host)?.key,keys.leaving()]).toEqual([key,[]]);
    keys.leave(host,{address});
    expect([keys.at(host),keys.leaving()]).toEqual([undefined,[expect.objectContaining({key,certificate,host,address})]]);
    keys.left(key);
    expect(keys.leaving()).toEqual([]);
    expect(JSON.parse(readFileSync(file,"utf8"))).toMatchObject({version:2,content:{at:{},leaving:[]}});
});
