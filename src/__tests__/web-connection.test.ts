import { mkdirSync, mkdtempSync, openAsBlob, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createConnection, type Change, type Connection } from "../../web/app/connection.js";
import { explain, failedBefore, setOutdated } from "../../web/app/errors.js";
import { builtAssets } from "../web/adapters/assets.js";
import type { PageAddress } from "../web/adapters/address.js";
import { startPage } from "../web/presentation/server.js";

// The connection of the page against the real server, without a browser.
let home: string, sent: string[], place: {host: string; pathname: string; hash: string}, closers: (() => Promise<void>)[], timers: NodeJS.Timeout[];
const native = globalThis.fetch;
beforeEach(() => {
    home = mkdtempSync(join(tmpdir(),"ccc-connection-"));
    mkdirSync(join(home,"assets"));
    for (const name of ["app.js","app.css"]) {
        writeFileSync(join(home,"assets",name),"");
        writeFileSync(join(home,"assets",name + ".gz"),gzipSync(""));
        writeFileSync(join(home,"assets",name + ".br"),brotliCompressSync(""));
    }
    writeFileSync(join(home,"assets/manifest.json"),JSON.stringify({build:"0123456789abcdef",files:["app.js","app.css"]}));
    sent = []; closers = []; timers = [];
    place = {host:"",pathname:"",hash:"#p/1"};
    vi.stubGlobal("location",place);
    vi.stubGlobal("history",{state:null,replaceState:(_state: unknown, _title: string, url: string) => { place.pathname = url.split("#")[0]; }});
    vi.stubGlobal("document",{hidden:false,addEventListener:vi.fn()});
    vi.stubGlobal("window",{addEventListener:vi.fn(),setTimeout:(run: () => void) => { const timer = setTimeout(run,20); timers.push(timer); return timer; }});
    vi.stubGlobal("fetch",(url: string, init: RequestInit) => { sent.push(url); return native("http://" + place.host + url,{...init,headers:{...init.headers as object,Origin:"http://" + place.host}}); });
});
afterEach(async () => { setOutdated(false); timers.forEach(clearTimeout); for (const close of closers) await close(); vi.unstubAllGlobals(); vi.restoreAllMocks(); rmSync(home,{recursive:true,force:true}); });

// fetch notices a closed connection a moment later.
const closing = (server: Server) => { const close = () => new Promise<void>(done => { server.close(() => setTimeout(done,50)); server.closeAllConnections(); }); closers.push(close); return close; };
async function serve(address?: PageAddress, api: () => Promise<{status: number; body: object}> = async () => ({status:200,body:{ok:true}})) {
    const page = await startPage({assets:builtAssets(join(home,"assets")),address});
    page.serve({api});
    return {...page,end:closing(page.server)};
}
async function visit(page: Awaited<ReturnType<typeof serve>>) {
    Object.assign(place,{host:page.origin.slice(7),pathname:new URL(page.url).pathname});
    const connection = createConnection({key:page.address.key,build:"0123456789abcdef"}), changes: Change[] = [];
    connection.onChange(change => changes.push(change));
    await connection.start();
    return {connection,changes};
}
const outcome = (task: Promise<unknown>) => task.then(() => "ok",(error: {code: string}) => error.code);
it("a refusal knows the project it was about, and so does the way out", async () => {
    const {connection} = await visit(await serve(undefined,async () => ({status:409,body:{code:"environment-not-ready",kind:"state",message:"not ready"}})));
    const seen = await Promise.all([{project:"p",checkout:"c",text:"private"},{}].map(params => connection.request("x" as never,params as never).then(() => undefined,error => explain(error)?.next)));
    expect(seen).toEqual([{label:"실행 환경 열기",panel:"environments",scope:{project:"p",checkout:"c"}},{label:"실행 환경 열기",panel:"environments"}]);
});
const eventually = (connection: Connection) => vi.waitFor(() => expect(connection.online()).toBe(true));

it("follows the next server to its new path, without telling it to anyone in between", async () => {
    const first = await serve();
    const {connection,changes} = await visit(first);
    expect(await connection.request("x")).toEqual({ok:true});
    const old = place.pathname;
    await first.end();
    const seen: string[] = [];
    const stranger = createServer((req,res) => { seen.push(req.method + " " + req.url); res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({sealed:"AAAA".repeat(20),proof:"x"})); });
    const leave = closing(stranger);
    await new Promise<void>(done => stranger.listen(first.port,"127.0.0.1",done));
    // No request was open and some time went by, so nobody has told the page. It asks before it sends anything.
    const now = performance.now();
    vi.spyOn(performance,"now").mockImplementation(() => now + 5000);
    expect(await outcome(connection.request("secret"))).toBe("offline");
    expect(await outcome(connection.reachable())).toBe("offline");
    await vi.waitFor(() => expect(changes.at(-1)).toMatchObject({online:false,missing:true}));
    expect(new Set(seen)).toEqual(new Set(["POST /probe"]));
    await leave();
    const next = await serve(first.address);
    await connection.start();
    await eventually(connection);
    expect(changes.at(-1)).toEqual({online:true,replaced:true,outdated:false,missing:false});
    expect(place.pathname).toBe(new URL(next.url).pathname);
    expect(place.pathname).not.toBe(old);
    expect(await connection.request("x")).toEqual({ok:true});
});

it("notices a server that was replaced between two requests, and never says that an unread refusal was a lost answer", async () => {
    const first = await serve();
    const {connection,changes} = await visit(first);
    await first.end();
    await serve(first.address);
    expect(await outcome(connection.request("x"))).toBe("offline"); // not processed
    await eventually(connection);
    expect(changes.at(-1)?.replaced).toBe(true);
    expect(await outcome(connection.request("x"))).toBe("ok");
    const before = sent.length;
    expect(await outcome(connection.image("p","s",new Blob([new Uint8Array(20 * 1024 * 1024 + 1)])))).toBe("image-large");
    expect(sent.length).toBe(before);
    vi.stubGlobal("fetch",async () => new Response(null,{status:409}));
    expect(await outcome(connection.request("x"))).toBe("invalid");
    expect(connection.online()).toBe(true);
    vi.stubGlobal("fetch",async () => new Response("{",{status:200}));
    expect(await outcome(connection.request("x"))).toBe("unconfirmed");
});

it("finds the next server from a page that nobody sees, when that page asks for something", async () => {
    const first = await serve();
    const {connection,changes} = await visit(first);
    (document as {hidden: boolean}).hidden = true;
    await first.end();
    expect(await outcome(connection.request("x"))).not.toBe("ok");
    expect(await outcome(connection.request("x"))).toBe("offline");
    await serve(first.address);
    expect(await outcome(connection.request("x"))).toBe("ok");
    expect(changes.at(-1)).toMatchObject({online:true,replaced:true});
});

it("finds the server again for a hidden page that still asks", async () => {
    const first = await serve();
    const {connection} = await visit(first);
    vi.stubGlobal("document",{...document,hidden:true});
    await first.end();
    expect(await outcome(connection.request("x"))).toBe("unconfirmed");
    expect(await outcome(connection.request("x")),"nobody answers").toBe("offline");
    await serve(first.address);
    expect(await outcome(connection.request("x"))).toBe("ok");
});

it("asks for the server once more before it refuses what the user just sent", async () => {
    const first = await serve(), {connection} = await visit(first);
    // The next look by itself is still some time away.
    vi.stubGlobal("window",{addEventListener:vi.fn(),setTimeout:() => 0});
    await first.end();
    expect(await outcome(connection.request("x"))).toBe("unconfirmed");
    expect(await outcome(connection.request("x"))).toBe("offline");
    await serve(first.address);
    expect(await outcome(connection.request("x"))).toBe("ok");
});

it("says that nobody answers when the line stands still without breaking, and keeps what was sent on its way", async () => {
    vi.useFakeTimers({toFake:["setTimeout","clearTimeout","performance"]});
    try {
        const {connection,changes} = await visit(await serve()), through = globalThis.fetch;
        let flow!: () => void, isStill = true;
        const flows = new Promise<void>(done => { flow = () => { isStill = false; done(); }; });
        const probes = () => sent.filter(url => url === "/probe").length;
        vi.stubGlobal("fetch",async (url: string, init: RequestInit) => {
            if (!isStill) return through(url,init);
            sent.push(url);
            // The limit of a probe counts in real time, which stands still here.
            if (url === "/probe") throw new TypeError("no answer");
            await flows;
            return through(url,init);
        });
        const said = connection.request("talkSay" as never,{project:"p"} as never), known = probes();
        await vi.advanceTimersByTimeAsync(3000);
        expect(connection.online()).toBe(true);
        await vi.advanceTimersByTimeAsync(1500);
        expect(probes()).toBeGreaterThan(known);
        expect(changes.at(-1)?.online).toBe(false);
        flow();
        expect(await said).toEqual({ok:true});
    } finally { vi.useRealTimers(); }
});

it("does not take its own six slow requests, which leave a browser no connection for the question, for a server that is away", async () => {
    vi.useFakeTimers({toFake:["setTimeout","clearTimeout","performance"]});
    try {
        const {connection,changes} = await visit(await serve()), through = globalThis.fetch, news = changes.length;
        let answer!: () => void, probes = 0, waits = true;
        const answers = new Promise<void>(done => { answer = () => { waits = false; done(); }; });
        vi.stubGlobal("fetch",async (url: string, init: RequestInit) => {
            if (url === "/probe" && waits) {
                probes++;
                await new Promise(done => setTimeout(done,4000));
                throw new DOMException("too late","TimeoutError");
            }
            await answers;
            return through(url,init);
        });
        const slow = Array.from({length:6},() => connection.request("x"));
        await vi.advanceTimersByTimeAsync(8500);
        expect(probes).toBeGreaterThan(0);
        expect([connection.online(),changes.length]).toEqual([true,news]);
        // A part of the page that is loaded meanwhile waits like them.
        const found = connection.reachable();
        answer();
        await vi.advanceTimersByTimeAsync(4000);
        await found;
        expect(await Promise.all(slow)).toHaveLength(6);
        expect(changes.length).toBe(news);
    } finally { vi.useRealTimers(); }
});

it("takes no request that is meant to wait for a line that stands still", async () => {
    vi.useFakeTimers({toFake:["setTimeout","clearTimeout","performance"]});
    try {
        let answer!: () => void;
        const waits = new Promise<void>(done => { answer = done; });
        const {connection,changes} = await visit(await serve(undefined,async () => { await waits; return {status:200,body:{ok:true}}; }));
        const known = sent.length, news = changes.length, asked = connection.request("eventList" as never,{after:0,wait:25000} as never);
        await vi.advanceTimersByTimeAsync(25000);
        expect(sent.slice(known).filter(url => url === "/probe")).toEqual([]);
        answer();
        expect(await asked).toEqual({ok:true});
        expect(changes.length).toBe(news);
    } finally { vi.useRealTimers(); }
});

it("leaves connections of the browser free, however many windows wait for news", async () => {
    let answer!: () => void;
    const news = new Promise<void>(done => { answer = done; }), asked: {action: string; wait?: number}[] = [];
    const page = await serve(undefined,(async (body: {action: string; wait?: number}) => { asked.push(body); if (body.wait) await news; return {status:200,body:{ok:true}}; }) as never);
    // Each window has its own connection, and the browser lets all of them share six.
    const windows = await Promise.all([visit(page),visit(page),visit(page)]), all = windows.flatMap(({connection}) => ["eventList","talkRead","talkRead"].map(action => connection.request(action as never,{wait:15000} as never)));
    await vi.waitFor(() => { expect(asked).toHaveLength(9); },3000);
    expect([asked.filter(a => a.wait).length,asked.filter(a => a.wait === 0).length]).toEqual([3,6]);
    // A terminal shows every key when its answer comes, so it never has to do without.
    const typed = windows[0].connection.request("sessionRead" as never,{wait:5000} as never); await vi.waitFor(() => { expect(asked).toHaveLength(10); },500); expect(asked.at(-1)).toMatchObject({action:"sessionRead",wait:5000}); all.push(typed);
    answer(); await Promise.all(all);
    await windows[2].connection.request("talkRead" as never,{wait:15000} as never);
    expect(asked.at(-1)).toMatchObject({wait:15000});
});

it("says that a file cannot be read, and does not take that for a server that is away", async () => {
    const {connection,changes} = await visit(await serve()), path = join(home,"gone.txt"), before = sent.length;
    writeFileSync(path,"gone soon");
    const file = await openAsBlob(path), known = changes.length;
    rmSync(path);
    const refusals = await Promise.all([connection.file("p","gone.txt",file),connection.image("p","s",file)].map(task => task.then(() => undefined,error => [error.code,explain(error)?.text])));
    expect(refusals).toEqual([["attachment-unreadable",expect.stringContaining("폴더라면")],["image-unreadable",expect.stringContaining("다시 넣으세요")]]);
    expect([connection.online(),changes.length,sent.length]).toEqual([true,known,before]);
});

it("says when a limit ends, if the server knows it", async () => {
    const {connection} = await visit(await serve());
    const refused = (details: object) => vi.stubGlobal("fetch",async () => Response.json({code:"account-limit",message:"reached",...details},{status:409}));
    refused({details:{retryAt:new Date(2026,0,2,15,30).getTime()}});
    await expect(connection.request("x")).rejects.toThrow(/1월 2일.*(3:30|15:30)/);
    refused({});
    await expect(connection.request("x")).rejects.toThrow(/^(?!.*(undefined|Invalid|초기화:)).*한도/);
});

it("a page that an update or going back left open says so, and the server hears that it is of another version", async () => {
    const asked: (boolean | undefined)[] = [], reload = {label:"페이지 새로고침",panel:"reload"};
    let refused = "page-other";
    const page = await startPage({assets:builtAssets(join(home,"assets"))});
    page.serve({api:async (_request,_from,other) => { asked.push(other); return refused ? {status:409,body:{code:refused,kind:refused === "bad-request" ? "defect" : "state",message:"x",incident:"1"}} : {status:200,body:{}}; }});
    closing(page.server);
    const visitAs = async (build: string) => {
        Object.assign(place,{host:page.origin.slice(7),pathname:new URL(page.url).pathname});
        const connection = createConnection({key:page.address.key,build});
        await connection.start();
        return () => connection.request("x" as never).then(() => undefined,(error: unknown) => explain(error));
    };
    const ask = await visitAs("fedcba9876543210"), shown = {kind:"state",text:expect.stringMatching(/버전이 서로 다릅니다.*새로고침하세요.*그대로 남습니다/),next:reload,reload:true};
    expect(await ask()).toMatchObject(shown);
    // An earlier server does not know that code, and calls it a fault of its own.
    refused = "bad-request";
    const earlier = await ask();
    expect(earlier).toMatchObject(shown);
    expect(earlier).not.toHaveProperty("incident");
    refused = "";
    await (await visitAs("0123456789abcdef"))();
    expect(asked).toEqual([true,true,false]);
    // For a page of the same version it is one.
    refused = "bad-request";
    expect(await (await visitAs("0123456789abcdef"))()).toMatchObject({kind:"defect",incident:"1"});
    // The page that comes next is not told to load itself again.
    expect(failedBefore({failed:"x " + earlier!.text,next:earlier!.next})).toBe("페이지를 새로고침하기 전에 보내지 못했습니다.");
    expect(failedBefore({failed:"x"})).toBe("x");
});

it("knows how much had happened before it read anything", async () => {
    let events = 7;
    const page = await startPage({assets:builtAssets(join(home,"assets"))});
    page.serve({api:async () => ({status:200,body:{}}),happened:() => events});
    closing(page.server);
    const {connection} = await visit({...page,end:async () => undefined});
    expect(connection.happened()).toBe(7);
    events = 9;
    await connection.reachable();
    // What came later is still to be told.
    expect(connection.happened()).toBe(7);
});
