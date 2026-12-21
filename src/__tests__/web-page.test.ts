import { createHmac, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PreparedDocker } from "../execution/adapters/docker.js";
import type { Projects } from "../project/application/projects.js";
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
    for (const name of ["app.js","app.css","panel-ABC.js","secret.js"]) { writeFileSync(join(directory,name),"/*" + name + "*/"); writeFileSync(join(directory,name + ".gz"),gzipSync("/*" + name + "*/")); }
    writeFileSync(join(directory,"manifest.json"),JSON.stringify({build:"0123456789abcdef",files:["app.js","app.css","panel-ABC.js"]}));
    return builtAssets(directory);
}

it("serves one private address: known files, own origin, strict policy", async () => {
    const page = await startPage({assets:assets()});
    const api = vi.fn(async () => ({status:200,body:{ok:true}})), outside = vi.fn(async (_req: IncomingMessage, res: ServerResponse) => { res.writeHead(204).end(); });
    const image = vi.fn(async () => ({status:200,body:{path:"/x.png"}}));
    const post = (path: string, headers: Record<string,string> = {}, body: BodyInit = "{\"action\":\"x\"}") =>
        fetch(page.origin + path,{method:"POST",headers:{Origin:page.origin,"Content-Type":"application/json",...headers},body});
    const {path} = page.address;
    try {
        expect((await post(path + "/api")).status).toBe(404); // not ready yet
        page.serve({api,image,outside} satisfies PageRoutes);
        expect((await fetch(page.origin)).status).toBe(404);
        const html = await fetch(page.url), policy = html.headers.get("content-security-policy")!;
        for (const rule of ["default-src 'none'","frame-ancestors 'none'","base-uri 'none'","form-action 'none'","frame-src data:;","'strict-dynamic'"]) expect(policy).toContain(rule);
        expect(policy).not.toMatch(/script-src[^;]*unsafe/);
        const nonce = /'nonce-(\w+)'/.exec(policy)![1], text = await html.text();
        expect(text).toContain(`nonce="${nonce}"`);
        expect(text.match(/<script/g)).toHaveLength(1);
        expect((await fetch(page.url)).headers.get("content-security-policy")).not.toContain(nonce);
        expect((await fetch(page.url,{headers:{Origin:"https://example.com"}})).status).toBe(404);

        expect(await (await fetch(page.url + "/panel-ABC.js")).text()).toBe("/*panel-ABC.js*/");
        for (const name of ["secret.js","manifest.json","app.js.gz","..%2fmanifest.json","../assets/secret.js",""]) expect((await fetch(page.url + "/" + name)).status,name).toBe(404);
        expect((await fetch(page.origin + "/app.js")).status).toBe(404);

        for (const target of [path + "/api",path + "/image/p/s"]) {
            expect((await post(target,{Origin:"https://example.com"})).status).toBe(403);
            expect((await post(target,{"Content-Type":"text/plain"})).status).toBe(403);
        }
        // A foreign host name that resolves to this computer.
        const rebound = await new Promise(done => request(page.url + "/api",{method:"POST",headers:{Host:"evil.test",Origin:page.origin}},res => { res.resume(); done(res.statusCode); }).end("{}"));
        expect(rebound).toBe(404);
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
        expect((await post(path + "/api",{},"not json")).status).toBe(409);
        expect(await (await post(path + "/image/p/s",{"Content-Type":"image/png"},png)).json()).toEqual({path:"/x.png"});
        expect(image).toHaveBeenCalledWith("p","s",png);
    } finally { page.server.close(); page.server.closeAllConnections(); }
});

it("keeps serving its own page after an update replaced the files", async () => {
    const page = await startPage({assets:assets()});
    try {
        rmSync(join(home,"assets"),{recursive:true});
        for (const encoding of ["gzip","identity"]) for (const name of ["app.js","app.css","panel-ABC.js"])
            expect(await (await fetch(page.url + "/" + name,{headers:{"Accept-Encoding":encoding}})).text()).toBe("/*" + name + "*/");
    } finally { page.server.close(); page.server.closeAllConnections(); }
    expect(() => builtAssets(join(home,"assets"))).toThrow();
});

it("proves itself to an open page, keeps the address for the next server, and changes both parts if the port is taken", async () => {
    const first = await startPage({assets:assets()});
    first.serve({api:async () => ({status:200,body:{}})});
    const challenge = "ab".repeat(32);
    const probe = async (page: typeof first, value: unknown = challenge) => fetch(page.origin + "/probe",{method:"POST",headers:{Origin:page.origin,"Content-Type":"application/json"},body:JSON.stringify({challenge:value})});
    const proof = createHmac("sha256",first.address.path).update(challenge).digest("hex");
    const before = await (await probe(first)).json();
    expect(before).toMatchObject({proof,build:"0123456789abcdef"});
    expect(JSON.stringify(before)).not.toContain(first.address.path);
    expect((await probe(first,"short")).status).toBe(400);
    // The port is still in use, so its private path is not reused elsewhere either.
    const other = await startPage({assets:assets(),address:first.address});
    expect(other.address.port).not.toBe(first.address.port);
    expect(other.address.path).not.toBe(first.address.path);
    other.server.close();
    await new Promise(done => { first.server.close(done); first.server.closeAllConnections(); });
    await new Promise(done => setTimeout(done,50)); // fetch notices the closed connection
    const next = await startPage({assets:assets(),address:first.address});
    next.serve({api:async () => ({status:200,body:{}})});
    expect(next.url).toBe(first.url);
    const after = await (await probe(next)).json();
    expect(after.proof).toBe(proof);
    expect(after.instance).not.toBe(before.instance);
    next.server.close(); next.server.closeAllConnections();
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
    vi.stubEnv("PATH",home + ":/usr/bin:/bin"); vi.stubEnv("CCC_RUNTIME","docker");
    const deliver = pastedImage(projects,sessions as never,() => ({invocation:captureNativeRuntimeInvocation("docker"),containerId:"a".repeat(64),cwd:"/project"}) as PreparedDocker);
    const path = (r: {body: unknown}) => (r.body as {path: string}).path;

    const one = await deliver(project,local,png);
    expect(path(one)).toMatch(/\.ccc\/server\/images\/[a-f0-9-]{36}\.png$/);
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
