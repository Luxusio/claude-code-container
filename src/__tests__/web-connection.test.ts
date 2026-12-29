import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createConnection, type Change, type Connection } from "../../web/app/connection.js";
import { explain } from "../../web/app/errors.js";
import { builtAssets } from "../web/adapters/assets.js";
import type { PageAddress } from "../web/adapters/address.js";
import { startPage } from "../web/presentation/server.js";

// The connection of the page against the real server, without a browser.
let home: string, sent: string[], place: {host: string; pathname: string; hash: string}, closers: (() => Promise<void>)[], connections: Connection[], timers: NodeJS.Timeout[];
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
    sent = []; closers = []; connections = []; timers = [];
    place = {host:"",pathname:"",hash:"#p/1"};
    vi.stubGlobal("location",place);
    vi.stubGlobal("history",{state:null,replaceState:(_state: unknown, _title: string, url: string) => { place.pathname = url.split("#")[0]; }});
    vi.stubGlobal("document",{hidden:false,addEventListener:vi.fn()});
    vi.stubGlobal("window",{addEventListener:vi.fn(),setTimeout:(run: () => void) => { const timer = setTimeout(run,20); timers.push(timer); return timer; }});
    vi.stubGlobal("fetch",(url: string, init: RequestInit) => { sent.push(url); return native("http://" + place.host + url,{...init,headers:{...init.headers as object,Origin:"http://" + place.host}}); });
});
afterEach(async () => { for (const c of connections) c.stop(); for (const close of closers) await close(); timers.forEach(clearTimeout); vi.unstubAllGlobals(); vi.restoreAllMocks(); rmSync(home,{recursive:true,force:true}); });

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
    connections.push(connection);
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
    // It names the request, so that the text of its feature is found.
    await expect(connection.request("secret")).rejects.toMatchObject({code:"offline",action:"secret"});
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

it("says when a limit ends, if the server knows it", async () => {
    const {connection} = await visit(await serve());
    const refused = (details: object) => vi.stubGlobal("fetch",async () => Response.json({code:"account-limit",message:"reached",...details},{status:409}));
    refused({details:{retryAt:new Date(2026,0,2,15,30).getTime()}});
    await expect(connection.request("x")).rejects.toThrow(/1월 2일.*(3:30|15:30)/);
    refused({});
    await expect(connection.request("x")).rejects.toThrow(/^(?!.*(undefined|Invalid|초기화:)).*한도/);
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

it("calls a lost answer to a reading offline, keeps writes unconfirmed, and keeps the scope on both", async () => {
    const page = await startPage({assets:builtAssets(join(home,"assets"))});
    page.serve({api:async () => ({status:200,body:{ok:true}}),reads:["fileRead"]});
    const end = closing(page.server);
    const {connection} = await visit({...page,end});
    await end();
    await expect(connection.request("fileRead" as never,{project:"p",checkout:"c"} as never))
        .rejects.toMatchObject({code:"offline",kind:"outside",action:"fileRead",about:{project:"p",checkout:"c"}});
    const second = await startPage({assets:builtAssets(join(home,"assets")),address:page.address});
    second.serve({api:async () => ({status:200,body:{ok:true}}),reads:["fileRead"]});
    const endSecond = closing(second.server);
    await connection.start();
    await eventually(connection);
    await endSecond();
    await expect(connection.request("fileWrite" as never,{project:"p",checkout:"c"} as never))
        .rejects.toMatchObject({code:"unconfirmed",kind:"unsure",action:"fileWrite",about:{project:"p",checkout:"c"}});
    const third = await startPage({assets:builtAssets(join(home,"assets")),address:page.address});
    third.serve({api:async () => ({status:200,body:{ok:true}}),reads:["fileRead"]});
    const endThird = closing(third.server);
    await connection.start();
    await eventually(connection);
    await endThird();
    const now = performance.now();
    vi.spyOn(performance,"now").mockImplementation(() => now + 5000);
    await expect(connection.request("fileWrite" as never,{project:"p",checkout:"c"} as never))
        .rejects.toMatchObject({code:"offline",kind:"outside",action:"fileWrite",about:{project:"p",checkout:"c"}});
});

it("updates the list of readings on every probe, also when a server replaces it or sends none", async () => {
    const breakApi = () => vi.stubGlobal("fetch",(url: string, init: RequestInit) => {
        if (url === "/probe") return native("http://" + place.host + url,{...init,headers:{...init.headers as object,Origin:"http://" + place.host}});
        return Promise.resolve(new Response("{",{status:200}));
    });
    const first = await startPage({assets:builtAssets(join(home,"assets"))});
    first.serve({api:async () => ({status:200,body:{ok:true}}),reads:["readA"]});
    const endFirst = closing(first.server);
    const {connection} = await visit({...first,end:endFirst});
    expect(connection.isRead("readA")).toBe(true);
    expect(connection.isRead("readB")).toBe(false);
    breakApi();
    const readErr = await connection.request("readA" as never).catch(e => e);
    expect(readErr).toMatchObject({code:"offline",kind:"outside",details:{read:true}});
    expect(explain(readErr)?.text).toContain("내용을 새로 읽지 못했습니다");
    await expect(connection.request("readB" as never)).rejects.toMatchObject({code:"unconfirmed",kind:"unsure"});
    await endFirst();
    const second = await startPage({assets:builtAssets(join(home,"assets")),address:first.address});
    second.serve({api:async () => ({status:200,body:{ok:true}}),reads:["readB"]});
    const endSecond = closing(second.server);
    await connection.start();
    await eventually(connection);
    expect(connection.isRead("readB")).toBe(true);
    expect(connection.isRead("readA")).toBe(false);
    await expect(connection.request("readB" as never)).rejects.toMatchObject({code:"offline",kind:"outside"});
    await expect(connection.request("readA" as never)).rejects.toMatchObject({code:"unconfirmed",kind:"unsure"});
    await endSecond();
    const third = await startPage({assets:builtAssets(join(home,"assets")),address:first.address});
    third.serve({api:async () => ({status:200,body:{ok:true}})});
    closing(third.server);
    await connection.start();
    await eventually(connection);
    expect(connection.isRead("readB")).toBe(false);
    await expect(connection.request("readB" as never)).rejects.toMatchObject({code:"unconfirmed",kind:"unsure"});
});
