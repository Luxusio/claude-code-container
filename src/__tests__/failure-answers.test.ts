import { spawnSync } from "node:child_process";
import { chmodSync, closeSync, existsSync, openSync, rmSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import type { Projects } from "../project/application/projects.js";
import { createEvents } from "../server/application/events.js";
import type { Sessions } from "../server/composition/sessions.js";
import { failed, placesOf } from "../failure/adapters/incidents.js";
import { ContainerEngineUnavailableError } from "../runtime/domain/container-runtime.js";
import { PluginError } from "../plugin/domain/index.js";
import { ServerError } from "../server/adapters/errors.js";
import { sessionApi } from "../server/presentation/api.js";
import { action, reading, typed, type Feature } from "../server/presentation/feature.js";
import type { OwnerClient } from "../terminal/adapters/owner-client.js";
import { builtAssets } from "../web/adapters/assets.js";
import { pastedImage } from "../web/presentation/images.js";
import { startPage } from "../web/presentation/server.js";

const secret = "ghp_VerySecretToken1234567890";
let printed: string[];
beforeEach(() => {
    printed = [];
    vi.spyOn(console,"error").mockImplementation((...parts: unknown[]) => { printed.push(parts.join(" ")); });
});
afterEach(() => { vi.restoreAllMocks(); });

const projects = {list:() => [],look:async () => undefined,resolve:() => { throw new TypeError("no " + secret); }} as unknown as Projects;
function api(actions: Feature["actions"]) {
    return sessionApi({projects,owner:{} as OwnerClient,sessions:{} as Sessions,events:createEvents(Date.now,() => undefined),features:[{actions}],
        changed:async () => undefined});
}

it("calls an exception that nobody expected an error of CCC, and not a mistake of the user", async () => {
    const call = api({brokenSave:action(z.strictObject({token:z.string()}),({token}) => { throw new TypeError("Cannot read " + token); })});
    const {status,body} = await call({action:"brokenSave",token:secret});
    expect(status).toBe(500);
    expect(body).toMatchObject({code:"internal",kind:"defect",incident:expect.stringMatching(/^\d{4}-\d{4}$/)});
    expect(printed).toHaveLength(1);
    expect(printed[0]).toContain((body as {incident: string}).incident);
    expect(printed[0]).toContain("brokenSave");
    expect(printed[0]).toContain("TypeError");
    expect(JSON.stringify(body) + printed[0]).not.toContain(secret);
});

it("answers the same way when the image route or the page server itself breaks", async () => {
    const sessions = {list:async () => { throw new Error("broken " + secret); }} as unknown as Sessions;
    const image = await pastedImage(projects,sessions)("p","s",Buffer.from(secret));
    expect(image).toMatchObject({status:500,body:{code:"internal",kind:"defect",incident:expect.any(String)}});

    const home = mkdtempSync(join(tmpdir(),"ccc-failure-"));
    mkdirSync(join(home,"assets"));
    for (const name of ["app.js","app.css"]) {
        writeFileSync(join(home,"assets",name),"");
        writeFileSync(join(home,"assets",name + ".gz"),gzipSync(""));
        writeFileSync(join(home,"assets",name + ".br"),brotliCompressSync(""));
    }
    writeFileSync(join(home,"assets/manifest.json"),JSON.stringify({build:"0123456789abcdef",files:["app.js","app.css"]}));
    const page = await startPage({assets:builtAssets(join(home,"assets"))});
    page.serve({api:async () => { throw new Error(secret); }});
    const post = (body: string) => fetch(page.url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:page.origin},body});
    try {
        const broken = await post("{}");
        expect([broken.status,await broken.json()]).toEqual([500,expect.objectContaining({code:"internal",kind:"defect",incident:expect.any(String)})]);
        const unreadable = await post("not json " + secret);
        expect([unreadable.status,await unreadable.json()]).toEqual([500,expect.objectContaining({code:"bad-request",kind:"defect"})]);
    } finally {
        page.server.closeAllConnections();
        await new Promise<void>(done => { page.server.close(() => done()); });
        rmSync(home,{recursive:true,force:true});
    }
    expect(printed).toHaveLength(3);
    expect(printed.join("\n")).not.toContain(secret);
});

it("answers every kind with its status and logs only what is no mistake of the user", async () => {
    const refusing = (code: string) => action(z.strictObject({}),() => { throw new ServerError(code,"Text " + secret,{hint:1}); });
    const call = api({a:refusing("folder-invalid"),b:refusing("changed"),c:refusing("remote-unreachable"),d:refusing("unconfirmed")});
    const answers = await Promise.all(["a","b","c","d"].map(name => call({action:name})));
    expect(answers.map(({status,body}) => [status,(body as {kind: string}).kind])).toEqual([[400,"input"],[409,"state"],[502,"outside"],[504,"unsure"]]);
    // Clients that know only code, message and details keep working.
    expect(answers[1].body).toEqual({code:"changed",kind:"state",message:"Text " + secret,details:{hint:1}});
    expect(printed.map(line => line.split(" ").slice(1).join(" ").trim())).toEqual(["c remote-unreachable","d unconfirmed"]);
});

it("takes a request that the page built wrongly for a defect, and names only fields of the schema", async () => {
    const run = vi.fn(), call = api({typed:action(z.strictObject({title:z.string().max(3)}),run)});
    const wrong = [{action:"typed",title:secret},{action:"typed",title:"x",[secret]:1},{wrong:secret},secret];
    for (const request of wrong) expect(await call(request)).toMatchObject({status:500,body:{code:"bad-request",kind:"defect",incident:expect.any(String)}});
    // Nothing had begun.
    expect(run).not.toHaveBeenCalled();
    expect(JSON.stringify(await call(wrong[0]))).not.toContain("uncertain");
    expect(printed[0]).toContain("typed bad-request title:too_big");
    expect(printed.join("\n")).not.toContain(secret);
});

it("does not take a page that an update left open for a fault of CCC, and writes nothing down", async () => {
    const run = vi.fn(), call = api({typed:action(z.strictObject({title:z.string().max(3)}),run)}), other = {status:409,body:{code:"page-other",kind:"state",message:expect.stringContaining("새로고침")}};
    // No page of this version asks for that, whatever the page says of itself.
    expect(await call({action:secret})).toEqual(other);
    expect(await call({action:"typed",title:secret},false,true)).toEqual(other);
    expect(run).not.toHaveBeenCalled();
    expect(printed).toEqual([]);
});

it("tells the user about a name they typed, and does not call that an error of CCC", async () => {
    const id = "3f0e8f4e-3f0c-4a5e-9f53-0d8f4c1f1a11";
    const call = sessionApi({projects:{list:() => [{id}],look:async () => undefined} as unknown as Projects,owner:{} as OwnerClient,sessions:{} as Sessions,
        events:createEvents(Date.now,() => undefined),changed:async () => undefined});
    for (const name of [" ","x".repeat(201)]) expect(await call({action:"projectRename",project:id,name})).toMatchObject({status:400,
        body:{code:"invalid",kind:"input",message:expect.stringContaining("200자"),details:{field:"name"}}});
});

it("says after a defect whether something may have changed", async () => {
    const broken = () => { throw new Error("x"); };
    const call = api({look:reading(z.strictObject({}),broken),save:action(z.strictObject({}),broken)});
    expect((await call({action:"look"})).body).not.toHaveProperty("uncertain");
    expect((await call({action:"save"})).body).toHaveProperty("uncertain",true);
});

it("writes places in CCC to the log, but no message, no foreign path and no text that looks like a place", () => {
    const cause = new RangeError(secret), error = new TypeError("first\n    at " + secret + " (/home/me/" + secret + ".js:1:1)\nlast",{cause});
    const lines: string[] = [];
    const ports = {now:() => new Date(0),number:() => "1234-5678",log:(line: string) => { lines.push(line); }};
    expect(failed(error,{action:"gitRun",changes:true},ports)).toMatchObject({status:500,body:{incident:"1234-5678",uncertain:true}});
    expect(lines[0]).toMatch(/^Incident 1234-5678 1970-01-01T00:00:00.000Z gitRun internal\n {2}TypeError\n[\s\S]*caused by RangeError\n/);
    expect(lines[0]).toContain("__tests__/failure-answers.test.ts:");
    expect(lines[0]).not.toMatch(/node_modules|\/home|\/Users/);
    expect(lines[0]).not.toContain(secret);
    error.stack = "TypeError: other\n    at " + secret + " (/etc/" + secret + ":1:1)";
    expect(placesOf(error)).toEqual([]);
    expect(placesOf(secret)).toEqual([]);
});

it("knows a full disk and a busy lock, and that the failure of a plugin is not one of CCC", () => {
    const answer = (error: unknown) => failed(error,{action:"x"}).body;
    expect(answer(Object.assign(new Error(secret),{code:"ENOSPC"}))).toMatchObject({code:"disk",kind:"outside",message:expect.not.stringContaining(secret)});
    expect(printed[0]).toMatch(/ x disk ENOSPC$/);
    expect(answer(Object.assign(new Error("x"),{code:"shared-mutation-lock-timeout"}))).toMatchObject({code:"busy",kind:"state"});
    expect(answer(new PluginError("their-own","x"))).toMatchObject({code:"their-own",kind:"outside"});
    expect(answer(new PluginError("internal","x"))).toMatchObject({kind:"outside"});
    expect(answer(new PluginError("unconfirmed","x"))).toMatchObject({kind:"unsure"});
});

it("names an engine that does not answer, and what to do, when a session starts in a container", () => {
    const {status,body} = failed(new ContainerEngineUnavailableError("docker does not answer. Start Docker, then try again."),{action:"sessions.start",changes:true});
    expect(status).toBe(502);
    expect(body).toMatchObject({code:"engine-unavailable",message:"docker does not answer. Start Docker, then try again."});
});

it("calls a folder that the user may not change no error of CCC", () => {
    const home = mkdtempSync(join(tmpdir(),"ccc-failure-"));
    const caught = (run: () => unknown) => { try { run(); } catch (error) { return failed(error,{action:"fileWrite",changes:true}); } };
    try {
        mkdirSync(join(home,"closed"),{mode:0o555});
        // Windows closes a file so, not a folder.
        if (process.platform === "win32") { writeFileSync(join(home,"closed/a"),""); chmodSync(join(home,"closed/a"),0o444); }
        const answer = caught(() => writeFileSync(join(home,"closed/a"),"x"));
        expect(answer).toMatchObject({status:502,body:{code:"disk",kind:"outside"}});
        expect(answer!.body).not.toHaveProperty("uncertain");
        expect(JSON.stringify(answer) + printed.join()).not.toContain(home);
    } finally { rmSync(home,{recursive:true,force:true}); }
    // A process or port that is refused says nothing about a file.
    for (const more of [{syscall:"kill"},{syscall:"spawn git",path:"git"},{syscall:"listen",address:"127.0.0.1"}])
        expect(failed(Object.assign(new Error("x"),{code:"EACCES"},more),{action:"x"}).body.kind).toBe("defect");
});

it("tells a mistake in a field that the user fills in, however deep it lies, from a request that is wrong otherwise", async () => {
    const name = typed(z.string().trim().min(1).max(5),"다섯 자까지 쓸 수 있습니다."), run = vi.fn();
    const call = api({save:action(z.strictObject({change:z.discriminatedUnion("kind",
        [z.strictObject({kind:z.literal("add"),name,note:name.optional()})])}),run)});
    const ask = (change: unknown) => call({action:"save",change});
    expect(await ask({kind:"add",name:" x "})).toMatchObject({status:200});
    expect(run).toHaveBeenCalledWith({change:{kind:"add",name:"x"}});
    expect(await ask({kind:"add",name:secret})).toEqual({status:400,body:{code:"invalid",kind:"input",message:"다섯 자까지 쓸 수 있습니다."}});
    expect(await ask({kind:"add",name:"x",note:""})).toMatchObject({status:400});
    expect(printed).toEqual([]);
    for (const wrong of [{kind:"add"},{kind:"add",name:5},{kind:"add",name:"",more:1},
        {kind:"other",name:""}]) expect(await ask(wrong)).toMatchObject({status:500,body:{code:"bad-request"}});
    expect(printed.join("\n")).not.toContain(secret);
});

// Only Linux has a file that is always full.
it.skipIf(!existsSync("/dev/full"))("writes about a fault once although the log has no room, and not about each line that failed", () => {
    const full = openSync("/dev/full","w"), own = JSON.stringify(new URL("../failure/adapters/incidents.ts",import.meta.url).href);
    try {
        const {stdout,status} = spawnSync(process.execPath,["--import",import.meta.resolve("tsx"),"--input-type=module","-e",`
            import { outliveFaults } from ${own};
            outliveFaults();
            let faults = 0; process.on("uncaughtException",() => { faults++; });
            const say = setInterval(() => console.error("a line"),20);
            setTimeout(() => { throw new Error("one fault"); },50);
            setTimeout(() => { clearInterval(say); console.log(faults); process.exit(); },500);`],{stdio:["ignore","pipe",full],encoding:"utf8",timeout:30_000});
        expect([stdout.trim(),status]).toEqual(["1",0]);
    } finally { closeSync(full); }
});
