import { pagesArriveOrSkip } from "./helpers/loopback.js";
import { systemFolders } from "./helpers/programs.js";
import { createDecipheriv, createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PreparedDocker } from "../execution/adapters/docker.js";
import type { Projects } from "../project/application/projects.js";
import { savedAddress, saveAddress } from "../web/adapters/address.js";
import { builtAssets } from "../web/adapters/assets.js";
import { pastedImage } from "../web/presentation/images.js";
import { startPage, type PageRoutes } from "../web/presentation/server.js";

let home: string;
beforeEach(() => { home = realpathSync(mkdtempSync(join(tmpdir(),"ccc-page-"))); vi.stubEnv("HOME",home); vi.stubEnv("USERPROFILE",home); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });
const png = Buffer.from("89504e470d0a1a0a00000000","hex");

function assets() {
    const directory = join(home,"assets");
    mkdirSync(directory,{recursive:true});
    for (const name of ["app.js","app.css","panel-ABC.js","secret.js"]) {
        writeFileSync(join(directory,name),"/*" + name + "*/");
        writeFileSync(join(directory,name + ".gz"),gzipSync("/*" + name + "*/"));
        writeFileSync(join(directory,name + ".br"),brotliCompressSync("/*" + name + "*/"));
    }
    writeFileSync(join(directory,"manifest.json"),JSON.stringify({build:"0123456789abcdef",files:["app.js","app.css","panel-ABC.js"]}));
    return builtAssets(directory);
}

it("serves one private address: known files, own origin, strict policy", async context => {
    await pagesArriveOrSkip(context);
    const page = await startPage({assets:assets()});
    const api = vi.fn(async () => ({status:200,body:{ok:true}})), outside = vi.fn(async (_req: IncomingMessage, res: ServerResponse) => { res.writeHead(204).end(); });
    const image = vi.fn(async () => ({status:200,body:{path:"/x.png"}}));
    const post = (path: string, headers: Record<string,string> = {}, body: BodyInit = "{\"action\":\"x\"}") =>
        fetch(page.origin + path,{method:"POST",headers:{Origin:page.origin,"Content-Type":"application/json",...headers},body});
    const path = new URL(page.url).pathname;
    try {
        expect((await post(path + "/api")).status).toBe(404); // not ready yet
        page.serve({api,image,outside} satisfies PageRoutes);
        // Without a path nobody learns the link, only how the user gets it.
        const root = await fetch(page.origin), hint = await root.text();
        expect(root.status).toBe(404);
        expect(hint).toMatch(/[가-힣].*ccc agent serve/s);
        for (const secret of [path,page.address.key]) expect(hint + JSON.stringify([...root.headers])).not.toContain(secret);
        expect((await fetch(page.origin,{headers:{Origin:"https://example.com"}})).status).toBe(404);
        const html = await fetch(page.url), policy = html.headers.get("content-security-policy")!;
        for (const rule of ["default-src 'none'","frame-ancestors 'none'","base-uri 'none'","form-action 'none'","frame-src data: http://127.0.0.1:","'strict-dynamic'"]) expect(policy).toContain(rule);
        expect(policy).not.toMatch(/script-src[^;]*unsafe/);
        const nonce = /'nonce-(\w+)'/.exec(policy)![1], text = await html.text();
        expect(text.match(/<script/g)).toHaveLength(3);
        expect(text.match(new RegExp(`<script [^>]*nonce="${nonce}"`,"g"))).toHaveLength(3);
        // The browser compares every program file with these, also those that are loaded later.
        const digest = (name: string) => "sha256-" + createHash("sha256").update("/*" + name + "*/").digest("base64");
        expect(JSON.parse(/<script type="importmap"[^>]*>(.*?)<\/script>/.exec(text)![1])).toEqual({integrity:{"/assets/app.js":digest("app.js"),"/assets/panel-ABC.js":digest("panel-ABC.js")}});
        for (const name of ["app.js","app.css"]) expect(text).toContain(`"/assets/${name}" integrity="${digest(name)}"`);
        // Loading a part of the page must not tell the private path.
        expect(text).not.toContain(path);
        expect((await fetch(page.url)).headers.get("content-security-policy")).not.toContain(nonce);
        expect((await fetch(page.url,{headers:{Origin:"https://example.com"}})).status).toBe(404);

        expect(await (await fetch(page.origin + "/assets/panel-ABC.js")).text()).toBe("/*panel-ABC.js*/");
        for (const name of ["secret.js","manifest.json","app.js.gz","..%2fmanifest.json","../assets/secret.js",""]) expect((await fetch(page.origin + "/assets/" + name)).status,name).toBe(404);
        // An update of CCC on disk does not reach pages of this server.
        writeFileSync(join(home,"assets/app.js"),"new"); writeFileSync(join(home,"assets/app.js.gz"),gzipSync("new"));
        expect(await (await fetch(page.origin + "/assets/app.js")).text()).toBe("/*app.js*/");
        expect((await fetch(page.origin + "/app.js")).status).toBe(404);

        for (const target of [path + "/api",path + "/image/p/s"]) {
            expect((await post(target,{Origin:"https://example.com"})).status).toBe(403);
            expect((await post(target,{"Content-Type":"text/plain"})).status).toBe(403);
        }
        // A foreign host name that resolves to this computer.
        const rebound = await new Promise(done => request(page.url + "/api",{method:"POST",headers:{Host:"evil.test",Origin:page.origin}},res => { res.resume(); done(res.statusCode); }).end("{}"));
        expect(rebound).toBe(404);
        // Another name or port of the same server, as after `ssh -L`: a person learns what to do, and nobody learns the link.
        const elsewhere = (url: string, headers = {}) => new Promise<{status?: number; text: string; headers: string}>(done => request(page.origin + url,{headers:{Host:"localhost:9000",...headers}},res => {
            let text = "";
            res.setEncoding("utf8").on("data",(d: string) => { text += d; }).on("end",() => done({status:res.statusCode,text,headers:JSON.stringify(res.headers)}));
        }).end());
        for (const url of ["/",path]) {
            const told = await elsewhere(url);
            expect(told.status).toBe(404);
            expect(told.text).toMatch(new RegExp(`[가-힣].*ssh -N -L ${page.port}:127\\.0\\.0\\.1:${page.port} `,"s"));
            for (const secret of [path,page.address.key,"<script"]) expect(told.text + told.headers).not.toContain(secret);
        }
        for (const answer of [await elsewhere("/assets/app.js"),await elsewhere(path,{Origin:"https://example.com"})]) expect(answer).toMatchObject({status:404,text:""});
        expect(api).not.toHaveBeenCalled();
        expect(image).not.toHaveBeenCalled();
        expect(await (await post(path + "/api")).json()).toEqual({ok:true});
        expect((await post(path)).status).toBe(404);
        // Webhooks and other commands of CCC never come from a page.
        for (const target of ["/control","/hooks/rule/x"]) {
            expect((await post(target)).status).toBe(403);
            expect((await fetch(page.origin + target,{method:"POST",body:"x"})).status).toBe(204);
        }
        expect(outside).toHaveBeenCalledTimes(2);
        expect((await post(path + "/api",{},"not json")).status).toBe(500);
        expect(await (await post(path + "/image/p/s",{"Content-Type":"image/png"},png)).json()).toEqual({path:"/x.png"});
        expect(image).toHaveBeenCalledWith("p","s",png);
    } finally { page.server.close(); page.server.closeAllConnections(); }
});

it("does not take a page that goes away while it sends for a defect", async context => {
    await pagesArriveOrSkip(context);
    const page = await startPage({assets:assets()}), path = new URL(page.url).pathname, log = vi.spyOn(console,"error").mockImplementation(() => undefined);
    const keep = vi.fn(async () => ({status:200,body:{}}));
    page.serve({api:keep,image:keep,file:keep});
    try {
        for (const [target,type] of [["/image/p/s","image/png"],["/file/p/a.txt","application/octet-stream"],["/api","application/json"]]) {
            const arrived = new Promise<IncomingMessage>(done => { page.server.once("request",done); });
            const sending = request(page.origin + path + target,{method:"POST",headers:{Origin:page.origin,"Content-Type":type,"Content-Length":"1000"}});
            sending.on("error",() => undefined);
            sending.write("{");
            const req = await arrived, ended = new Promise(done => { req.once("close",done); });
            sending.destroy();
            await ended;
            await new Promise(done => setTimeout(done,20));
        }
        expect(log).not.toHaveBeenCalled();
        expect(keep).not.toHaveBeenCalled();
        // A lost connection behind the page is still written down.
        page.serve({api:keep,file:async () => { throw Object.assign(new Error("lost"),{code:"ECONNRESET"}); }});
        expect((await fetch(page.origin + path + "/file/p/a.txt",{method:"POST",headers:{Origin:page.origin,"Content-Type":"application/octet-stream"},body:"x"})).status).toBe(500);
        expect(log).toHaveBeenCalledWith(expect.stringContaining("internal"));
    } finally { log.mockRestore(); page.server.close(); page.server.closeAllConnections(); }
});

it("packs the page and its files as the browser asks for it", async context => {
    await pagesArriveOrSkip(context);
    const page = await startPage({assets:assets()});
    try {
        for (const [asked,used] of [["gzip, deflate, br, zstd","br"],["gzip, deflate","gzip"],["identity",null]] as const)
            for (const address of [page.url,page.origin + "/assets/app.js"]) {
                const answer = await fetch(address,{headers:{"Accept-Encoding":asked}});
                expect(answer.headers.get("content-encoding")).toBe(used);
                expect(await answer.text()).toMatch(/^<!doctype html>|^\/\*app\.js\*\/$/);
            }
    } finally { page.server.close(); page.server.closeAllConnections(); }
});

it("keeps serving its own page after an update replaced the files", async () => {
    const page = await startPage({assets:assets()});
    try {
        rmSync(join(home,"assets"),{recursive:true});
        for (const encoding of ["br","gzip","identity"]) for (const name of ["app.js","app.css","panel-ABC.js"])
            expect(await (await fetch(page.origin + "/assets/" + name,{headers:{"Accept-Encoding":encoding}})).text()).toBe("/*" + name + "*/");
    } finally { page.server.close(); page.server.closeAllConnections(); }
    expect(() => builtAssets(join(home,"assets"))).toThrow();
});

const stopped = async (page: {close(): Promise<void>}) => { await page.close(); await new Promise(done => setTimeout(done,50)); };
const ready = async (options: Parameters<typeof startPage>[0] = {}) => { const page = await startPage({assets:assets(),...options}); page.serve({api:async () => ({status:200,body:{}})}); return page; };

it("refuses a question that is none without a word in the log",async () => {
    const page = await ready(), log = vi.spyOn(console,"error").mockImplementation(() => undefined);
    try {
        for (const body of ["","{","null","5"]) expect((await fetch(page.origin + "/probe",{method:"POST",headers:{Origin:page.origin,"Content-Type":"application/json"},body})).status).toBe(400);
        expect(log).not.toHaveBeenCalled();
    } finally { log.mockRestore(); await stopped(page); }
});

it("gives every server a new private path, and only a page with the key learns it, for its own port and question", async () => {
    const first = await ready(), challenge = "ab".repeat(32);
    const ask = async (origin: string, value: unknown = challenge) => fetch(origin + "/probe",{method:"POST",headers:{Origin:origin,"Content-Type":"application/json"},body:JSON.stringify({challenge:value})});
    const unseal = (sealed: string, about: string, key = first.address.key) => {
        const bytes = Buffer.from(sealed,"base64"), open = createDecipheriv("aes-256-gcm",Buffer.from(key,"hex"),bytes.subarray(0,12)).setAAD(Buffer.from(about)).setAuthTag(bytes.subarray(-16));
        return JSON.parse(Buffer.concat([open.update(bytes.subarray(12,-16)),open.final()]).toString()) as {path: string; instance: string; build: string};
    };
    expect((await ask(first.origin,"short")).status).toBe(400);
    const before = await (await ask(first.origin)).json(), host = first.origin.slice(7);
    expect(Object.keys(before)).toEqual(["sealed"]);
    const known = unseal(before.sealed,challenge + " " + host);
    expect(known).toMatchObject({path:new URL(first.url).pathname,build:"0123456789abcdef"});
    for (const [about,key] of [["cd".repeat(32) + " " + host],[challenge + " 127.0.0.1:1"],[challenge + " " + host,"0".repeat(64)]]) expect(() => unseal(before.sealed,about,key)).toThrow();
    expect(JSON.stringify(first.address)).not.toContain(known.path);

    // While the port was free, a browser sent the old path to whoever took it. That must be worth nothing.
    await stopped(first);
    const next = await ready({address:first.address});
    expect(next.port).toBe(first.port);
    expect(next.url).not.toBe(first.url);
    const old = await fetch(next.origin + known.path);
    expect(old.status).toBe(404);
    expect(await old.text()).toMatch(/이전 링크로는.*ccc agent serve/s);
    expect((await fetch(next.origin + known.path + "/api",{method:"POST",headers:{Origin:next.origin,"Content-Type":"application/json"},body:"{}"})).status).toBe(404);
    const found = unseal((await (await ask(next.origin)).json()).sealed,challenge + " " + host);
    expect(next.origin + found.path).toBe(next.url);
    expect(found.instance).not.toBe(known.instance);
    await stopped(next);
});

it("serves the pages of every port that an earlier server had to use", async () => {
    const usual = await ready(), second = await ready({address:usual.address}), third = await ready({address:second.address});
    // The second one is open still, so the third needs one more.
    expect(third.address.ports).toEqual([usual.port,third.port,second.port]);
    for (const page of [usual,second,third]) await stopped(page);
    const back = await ready({address:third.address});
    expect(back.origins).toEqual([usual.origin,third.origin,second.origin]);
    for (const origin of back.origins) expect((await fetch(origin + new URL(back.url).pathname)).status).toBe(200);
    await stopped(back);
    const many = [back.port,1,2,3];
    const last = await ready({address:{...third.address,ports:many}});
    expect(last.address.ports).toHaveLength(4);
    await stopped(last);
});

it("uses another port while the usual one is taken, and returns to it", async () => {
    const usual = await ready(), other = await ready({address:usual.address});
    expect(other.port).not.toBe(usual.port);
    expect(other.address).toEqual({ports:[usual.port,other.port],key:usual.address.key,views:other.views.port});
    await stopped(other);
    const again = await ready({address:other.address});
    expect(again.port).toBe(other.port);
    await stopped(again); await stopped(usual);
    const back = await ready({address:again.address});
    expect(back.port).toBe(usual.port);
    // Pages that were opened meanwhile look for it where they came from, and are pages like all others.
    const origin = other.origin, page = await fetch(origin + new URL(back.url).pathname);
    expect([page.status,back.address.ports]).toEqual([200,[usual.port,other.port]]);
    const api = (from: string) => fetch(origin + new URL(back.url).pathname + "/api",{method:"POST",headers:{Origin:from,"Content-Type":"application/json"},body:"{}"});
    expect([(await api(origin)).status,(await api(back.origin)).status]).toEqual([200,403]);
    expect((await fetch(back.views.address({}))).headers.get("content-security-policy")).toContain("frame-ancestors " + back.origin + " " + origin);
    await stopped(back);
    await expect(fetch(origin)).rejects.toThrow();
    // Somebody else has that one now. It stays known.
    const taken = createServer().listen(other.port,"127.0.0.1");
    await once(taken,"listening");
    const alone = await ready({address:back.address});
    expect([alone.port,alone.address.ports]).toEqual([usual.port,back.address.ports]);
    await stopped(alone);
    taken.close();
    // Only a private file is believed.
    mkdirSync(join(home,".ccc/server/state"),{recursive:true,mode:0o700});
    saveAddress(back.address);
    expect(savedAddress()).toEqual(back.address);
    const file = join(home,".ccc/server/state/page.json"), many = {...back.address,ports:[1,2,3,4]};
    saveAddress(many);
    expect(savedAddress()).toEqual(many);
    // An earlier version reads the first two.
    expect(JSON.parse(readFileSync(file,"utf8")).ports).toEqual([1,2]);
    if (process.platform === "win32") return;
    chmodSync(file,0o644);
    expect(savedAddress()).toBeUndefined();
});

it("names a size limit instead of closing the connection", async () => {
    const page = await ready(), image = vi.fn();
    page.serve({api:async () => { throw new Error("broken"); },image});
    const post = (path: string, type: string, body: BodyInit) => fetch(page.url + path,{method:"POST",headers:{Origin:page.origin,"Content-Type":type},body});
    const large = await post("/image/p/s","image/png",Buffer.alloc(20 * 1024 * 1024 + 1));
    expect([large.status,(await large.json()).code]).toEqual([413,"image-large"]);
    expect(image).not.toHaveBeenCalled();
    const failed = await post("/api","application/json","{}");
    expect([failed.status,(await failed.json()).code]).toEqual([500,"internal"]);
    await stopped(page);
});

it("keeps pasted images private and hands them to the environment of the session", async () => {
    const project = randomUUID(), local = randomUUID(), docker = randomUUID(), job = randomUUID();
    const session = (id: string, environment: string, mode = "pty") => ({id,source:"ccc",mode,state:"running",refs:{environment,profile:"default",cwdRef:"c"}});
    const sessions = {list:async (id: string) => ({sessions:id === project ? [session(local,"local"),session(docker,"docker"),session(job,"local","pipe")] : []})};
    const projects = {resolve:() => ({checkout:{path:home}})} as unknown as Projects;
    // Stands in for the docker CLI. It runs the received script on this computer.
    const cli = join(home,"docker"), box = join(home,"box");
    writeFileSync(cli,`#!/bin/sh
case "$*" in *"context inspect"*) echo '{"Name":"default","Endpoints":{"docker":{"Host":"unix:///none"}}}'; exit;; esac
[ -e ${home}/broken ] && exit 1
while [ "$1" != exec ]; do shift; done
echo "$@" > ${home}/argv
script=$(printf '%s' "$6" | sed 's#/tmp/ccc-images#${box}#')
exec /bin/sh -c "$script" "$7" "$8"
`);
    chmodSync(cli,0o755);
    const {captureNativeRuntimeInvocation} = await import("../container-runtime.js");
    vi.stubEnv("PATH",home + systemFolders); vi.stubEnv("CCC_RUNTIME","docker");
    const deliver = pastedImage(projects,sessions as never,async () => ({invocation:captureNativeRuntimeInvocation("docker"),containerId:"a".repeat(64),cwd:"/project"}) as PreparedDocker);
    const path = (r: {body: unknown}) => (r.body as {path: string}).path;

    const one = await deliver(project,local,png);
    expect(path(one).replaceAll("\\","/")).toMatch(/\.ccc\/server\/images\/[a-f0-9-]{36}\.png$/);
    expect(readFileSync(path(one))).toEqual(png);
    if (process.platform !== "win32") expect(statSync(path(one)).mode & 0o777).toBe(0o600);
    expect((await deliver(project,local,Buffer.from("<svg onload=x>"))).body).toMatchObject({code:"image-type"});
    expect((await deliver(randomUUID(),local,png)).body).toMatchObject({code:"not-found"});
    expect((await deliver(project,job,png)).body).toMatchObject({code:"not-found"});
    if (process.platform === "win32") return;
    const two = await deliver(project,docker,png);
    expect(path(two)).toMatch(/^\/tmp\/ccc-images\/[a-f0-9-]{36}\.png$/);
    expect(readFileSync(join(box,path(two).split("/").pop()!))).toEqual(png);
    expect(readFileSync(join(home,"argv"),"utf8")).toContain("exec -i " + "a".repeat(64) + " /bin/sh -c");
    writeFileSync(join(home,"broken"),"");
    expect((await deliver(project,docker,png)).body).toMatchObject({code:"image-undelivered"});
    expect(existsSync(box)).toBe(true);
});
