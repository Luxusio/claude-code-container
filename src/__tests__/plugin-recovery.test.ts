import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StepContext } from "@ccc/plugin-sdk";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { copies } from "../plugin/adapters/copies.js";
import { readRepository } from "../plugin/adapters/git-source.js";
import { pluginHost } from "../plugin/adapters/host.js";
import { defaultLimits } from "../plugin/adapters/process.js";
import { extendedCommand } from "../plugin/composition/session-command.js";
import { nativeProjects } from "../project/composition/native.js";
import { ServerError } from "../server/adapters/errors.js";
import { createSessions } from "../server/composition/sessions.js";
import { requests } from "../terminal/adapters/protocol.js";
import { serverWith, until, writePlugin } from "./helpers/plugins.js";
import { gitServer } from "./helpers/git-http.js";
import { alive, gone, temporaryHome } from "./helpers/terminal-owner.js";

let home: string;
const cleanup: (() => unknown)[] = [];
type Server = ReturnType<typeof serverWith>;
const server = (...args: Parameters<typeof serverWith>) => { const s = serverWith(...args); cleanup.push(() => s.feature.stop?.()); return s; };
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); vi.stubEnv("GIT_CONFIG_NOSYSTEM","1"); vi.stubEnv("GIT_CONFIG_GLOBAL","/dev/null"); });
afterEach(async () => {
    for (const end of cleanup.splice(0).reverse()) await end();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
const pause = (milliseconds: number) => new Promise(next => setTimeout(next,milliseconds));
const context = (more: Partial<StepContext> = {}): StepContext => ({run:"r",step:"s",requestId:"q",settings:{},signal:new AbortController().signal,
    call:async () => { throw new Error("No operation of CCC is expected."); },...more});
/** Code of a plugin whose start waits for this file, so that a test decides how long the start takes. */
const untilExists = (file: string) => `return (async () => { while (!fs.existsSync(${JSON.stringify(file)})) await new Promise(ok => setTimeout(ok,20)); })();`;
const code = (body: string, version = "a") => `import * as fs from "node:fs";
export function activate(context) {
    context.register("steps",{id:"who",title:"Q",effect:"read",input:{},output:{},execute:async p => ({output:await (async () => ({pid:process.pid,version:${JSON.stringify(version)},settings:{...context.settings}}))(p)})});
    ${body}
}`;
const query = async (s: Server, name: string, plugin = "test.one") => (await s.ask(plugin,name)).value;
const who = async (s: Server, plugin?: string) => await query(s,"who",plugin) as {pid: number; version: string; settings: Record<string,unknown>};
const step = (id: string, effect: string, execute: string) => `context.register("steps",{id:"${id}",title:"${id}",effect:"${effect}",input:{},output:{},execute:${execute}});`;
const run = (s: Server, id: string, input: unknown = {}) => s.service.get("steps","test.one/" + id)!.execute(input,context()).then(value => value as object,(error: {code: string; message: string}) => error);
/** Open folder watches of this process. A closed one disappears a moment later. */
const watching = () => (process as unknown as {getActiveResourcesInfo(): string[]}).getActiveResourcesInfo().filter(name => name === "FSEventWrap").length;
const logged = (file: string) => existsSync(file) ? readFileSync(file,"utf8").split("\n").filter(Boolean) : [];

it("a stored value is used only for the kind of setting it was saved for", async () => {
    const s = server(), folder = join(home,"one");
    const declare = (token: string, mode: object) => ({settings:[{key:"token",title:"Token",type:token},{key:"mode",title:"Mode",...mode}]});
    await s.connect(writePlugin(folder,code(""),declare("secret",{type:"choice",choices:["fast","slow"],default:"fast"})));
    const save = (values: object, secrets: object = {}) => s.call("pluginSettings",{plugin:"test.one",values,secrets});
    await save({mode:"slow"},{token:"stored-secret"});
    expect((await who(s)).settings).toEqual({mode:"slow",token:"stored-secret"});

    writePlugin(folder,code("","b"),{...declare("text",{type:"choice",choices:["fast","safe"],default:"safe"}),version:"2.0.0"});
    await until(async () => (await who(s)).version === "b","reload");
    expect(JSON.stringify(await s.list())).not.toContain("stored-secret");
    expect((await who(s)).settings).toEqual({mode:"safe"});
    expect((await s.find("test.one")).settings).toMatchObject([{key:"token",type:"text"},{key:"mode",value:"safe"}]);

    // The other way round: text that became a secret is not reported as saved, and saving or clearing removes the readable copy.
    await save({token:"typed-as-text"});
    writePlugin(folder,code("","c"),{...declare("secret",{type:"number"}),version:"3.0.0"});
    await until(async () => (await who(s)).version === "c","second reload");
    expect((await who(s)).settings).toEqual({token:"stored-secret"});
    await save({},{token:null});
    expect((await s.find("test.one")).settings).toMatchObject([{key:"token",saved:false},{key:"mode"}]);
    expect(readFileSync(join(home,".ccc/server/plugins/state.json"),"utf8")).not.toContain("typed-as-text");
});

it("hides a secret in the output also after it was replaced", async () => {
    const s = server(), folder = writePlugin(join(home,"one"),code(`context.onSettings(() => console.log("connecting with " + context.settings.token));`),
        {settings:[{key:"token",title:"Token",type:"secret"}]});
    await s.connect(folder);
    const lines = async () => (await s.find("test.one")).output.split("\n").filter(Boolean);
    for (const [token,count] of [["first-token-aaaa",1],["second-token-bbbb",2],[null,3]] as const) {
        const before = (await lines()).length;
        await s.call("pluginSettings",{plugin:"test.one",values:{},secrets:{token}});
        await until(async () => (await lines()).length > before,"output " + count);
        expect((await lines()).join()).not.toMatch(/token-/);
    }
});

it("a slow listener hears its cancellation and ends neither the process nor a running step", async () => {
    const s = server({event:200,grace:200}), log = join(home,"log"), note = (text: string) => `fs.appendFileSync(${JSON.stringify(log)},${text} + "\\n")`;
    const folder = writePlugin(join(home,"one"),code(`
        context.register("sessionListeners",{id:"polite",events:["session.started"],handle:(event,signal) => new Promise((ok,no) => signal.addEventListener("abort",() => { ${note('"aborted " + event.session')}; no(new Error("stopped")); }))});
        context.register("sessionListeners",{id:"deaf",events:["session.ended"],handle:event => { ${note('"heard " + event.session')}; return new Promise(() => {}); }});
        ${step("long","write",`() => new Promise(ok => setTimeout(() => ok({output:"finished"}),1500))`)}
        context.register("runtimes",{id:"r",title:"R",command:async (place,signal) => ({argv:[String(signal instanceof AbortSignal)]})});
        context.register("environments",{id:"e",title:"E",command:async (place,inner,signal) => ({argv:[String(signal instanceof AbortSignal)]})});`),
        {provides:["steps","sessionListeners","runtimes","environments"],permissions:["session.events","session.provide"]});
    await s.connect(folder);
    const {pid} = await who(s), long = run(s,"long");
    for (const session of ["one","two"]) s.events.publish({type:"session.ended",session});
    s.events.publish({type:"session.started",session:"three"});
    await until(() => logged(log).includes("aborted three"),"cancellation");
    expect(logged(log)).toEqual(["heard one","heard two","aborted three"]);
    expect((await s.find("test.one")).problem).toMatchObject({code:"timeout"});
    expect(await long).toEqual({output:"finished"});
    expect((await who(s)).pid).toBe(pid);
    const place = {project:"p",checkout:"c",path:home}, {signal} = new AbortController();
    expect(await s.service.get("runtimes","test.one/r")!.command(place,signal)).toEqual({argv:["true"]});
    expect(await s.service.get("environments","test.one/e")!.command(place,{argv:["x"]},signal)).toEqual({argv:["true"]});
});

it("survives an error with an unusable code, and hears the next event", async () => {
    const s = server(), log = join(home,"log");
    const folder = writePlugin(join(home,"one"),code(`
        context.register("sessionListeners",{id:"l",events:["session.ended"],handle(event) { fs.appendFileSync(${JSON.stringify(log)},event.session + "\\n"); throw Object.assign(new Error("boom " + event.session),{code:event.session === "one" ? "" : 7}); }});`),
        {provides:["steps","sessionListeners"],permissions:["session.events"]});
    await s.connect(folder);
    for (const session of ["one","two"]) s.events.publish({type:"session.ended",session});
    await until(async () => (await s.find("test.one")).problem?.message.includes("boom two"),"both failures");
    expect(logged(log)).toEqual(["one","two"]);
    expect(await s.find("test.one")).toMatchObject({state:"running",problem:{code:"plugin-error"}});
});

it("only a plugin with a permission of a later CCC does not start", async () => {
    const first = server(), state = join(home,".ccc/server/plugins/state.json");
    for (const name of ["test.one","test.two"]) await first.connect(writePlugin(join(home,name),code(""),{name}));
    await first.feature.stop!();
    // As a later CCC with the same API leaves it.
    const manifest = JSON.parse(readFileSync(join(home,"test.two/plugin.json"),"utf8"));
    Object.values(manifest.extensions as Record<string,{permissions: string[]}>)[0].permissions = ["moon.read"];
    const revision = await copies.save("test.two",[{path:"main.mjs",bytes:readFileSync(join(home,"test.two/main.mjs"))},{path:"plugin.json",bytes:Buffer.from(JSON.stringify(manifest))}]);
    const saved = JSON.parse(readFileSync(state,"utf8")), two = saved.content.plugins.find((p: {id: string}) => p.id === "test.two");
    Object.assign(two,{follow:false,active:revision});
    Object.assign(two.versions[0],{revision,manifest:{...two.versions[0].manifest,permissions:["moon.read"]}});
    writeFileSync(state,JSON.stringify(saved));
    const s = server({restart:[]});
    await s.feature.start!();
    await until(async () => (await s.find("test.two")).problem,"the reason");
    expect(await s.find("test.two")).toMatchObject({problem:{code:"incompatible",message:expect.stringContaining("moon.read")}});
    expect((await who(s)).version).toBe("a");
    expect(await s.ask("test.two","who")).not.toHaveProperty("value");
});

it("a full failure to store a problem is reported and does not end the server", async () => {
    const s = server(), state = join(home,".ccc/server/plugins/state.json");
    const folder = writePlugin(join(home,"one"),code(`context.register("sessionListeners",{id:"l",events:["session.ended"],async handle() { await new Promise(ok => setTimeout(ok,300)); throw new Error("late"); }});`),
        {provides:["steps","sessionListeners"],permissions:["session.events"]});
    await s.connect(folder);
    s.events.publish({type:"session.ended",session:"one"});
    const saved = readFileSync(state);
    writeFileSync(state,"{");
    await until(() => s.report.mock.calls.length > 0,"report");
    writeFileSync(state,saved);
    expect((await who(s)).version).toBe("a");
});

it("stopping ends every process and folder watch while the state cannot be read", async () => {
    const s = server(), folder = writePlugin(join(home,"one"),code(`fs.appendFileSync(${JSON.stringify(join(home,"log"))},"start\\n");`) + `
export function deactivate() { fs.appendFileSync(${JSON.stringify(join(home,"log"))},"end\\n"); }`);
    const heard = vi.fn(), remove = s.service.registerBuiltin("ccc.demo","1.0.0",{sessionListeners:[{id:"demo",events:["session.ended"],handle:heard}]});
    await s.connect(folder);
    const {pid} = await who(s);
    writeFileSync(join(home,".ccc/server/plugins/state.json"),"{");
    s.events.publish({type:"session.ended",session:"one"});
    await until(() => heard.mock.calls.length > 0,"built-in listener");
    remove();
    await s.feature.stop!();
    expect(alive(pid)).toBe(false);
    expect(logged(join(home,"log"))).toEqual(["start","end"]);
    await until(() => watching() === 0,"no folder watch");
});

it("work under way when the server stops starts no process and no folder watch", async () => {
    const first = server(), folder = join(home,"one"), log = join(home,"log"), {save} = copies;
    await first.connect(writePlugin(folder,code("")));
    await first.feature.stop!();
    // The same content only follows the folder again. New content would start a process.
    for (const change of [() => undefined,() => writePlugin(folder,code(`fs.appendFileSync(${JSON.stringify(log)},"b\\n");`,"b"),{version:"2.0.0"})]) {
        const s = server();
        await s.feature.start!();
        await until(async () => (await s.find("test.one")).state === "running","start");
        let stopped = false;
        const stub = vi.spyOn(copies,"save").mockImplementation(async (...args) => { const revision = await save(...args); await s.feature.stop!(); stopped = true; return revision; });
        try { change(); await s.call("pluginReload",{plugin:"test.one"}); await until(() => stopped,"stop"); }
        finally { stub.mockRestore(); }
        await pause(500);
        expect(logged(log)).toEqual([]);
        await until(() => watching() === 0,"no folder watch",3000);
    }
});

it("a late registration and the last crash do not end the server while the state cannot be read", async () => {
    const s = server({restart:[]}), state = join(home,".ccc/server/plugins/state.json");
    await s.connect(writePlugin(join(home,"one"),code(`context.register("steps",{id:"later",title:"Q",effect:"read",input:{},output:{},execute:async p => ({output:await (async () => {
        setTimeout(() => context.register("steps",{id:"extra",title:"Extra",effect:"read",input:{},output:{},execute:async () => ({output:"here"})}),400); setTimeout(() => process.exit(9),1500); })(p)})});`)));
    const saved = readFileSync(state,"utf8"), ids = () => s.service.list("steps").map(q => q.id), extra = "test.one/extra";
    await query(s,"later");
    // Written by a newer CCC, for example.
    writeFileSync(state,saved.replace(/"version":\s*\d+/,'"version":99'));
    await until(() => ids().includes(extra),"late registration");
    // It is offered, but a step needs its settings, and those are in the state.
    expect(await s.ask("test.one","extra")).toMatchObject({code:"state-newer"});
    await until(() => ids().length === 0,"end after the last crash");
    expect(s.report).toHaveBeenCalledWith(expect.objectContaining({code:"state-newer"}));
    writeFileSync(state,saved);
    expect(await s.find("test.one")).toMatchObject({state:"failed",contributions:[]});
});

it("a new version that cannot be recorded leaves the earlier one in place", async () => {
    const s = server(), folder = join(home,"one"), state = join(home,".ccc/server/plugins/state.json"), log = join(home,"log");
    await s.connect(writePlugin(folder,code("")));
    const {pid} = await who(s);
    writePlugin(folder,code(`fs.appendFileSync(${JSON.stringify(log)},"b\\n"); return new Promise(ok => setTimeout(ok,700));`,"b"),{version:"2.0.0"});
    await until(() => logged(log).length > 0,"second version starts");
    const saved = readFileSync(state);
    writeFileSync(state,"{");
    await until(() => s.report.mock.calls.length > 0,"report");
    writeFileSync(state,saved);
    expect(await who(s)).toMatchObject({pid,version:"a"});
});

it("a new version that cannot be recorded brings back what the earlier one offers by then", async () => {
    const s = server({restart:[]}), folder = join(home,"one"), state = join(home,".ccc/server/plugins/state.json"), log = join(home,"log"), go = join(home,"go");
    const names = () => s.service.list("steps").map(q => q.id.split("/")[1]).sort();
    const next = code(`fs.appendFileSync(${JSON.stringify(log)},"b\\n"); ${untilExists(go)}`,"b");
    await s.connect(writePlugin(folder,code(`
        context.register("steps",{id:"more",title:"Q",effect:"read",input:{},output:{},execute:async p => ({output:await (async () => context.register("steps",{id:"extra",title:"Extra",effect:"read",input:{},output:{},execute:async () => ({output:"here"})}))(p)})});
        context.register("steps",{id:"die",title:"Q",effect:"read",input:{},output:{},execute:async p => ({output:await (async () => { setTimeout(() => process.exit(9),50); })(p)})});`)));
    const attempt = async (during: () => Promise<unknown>) => {
        const reports = s.report.mock.calls.length;
        rmSync(log,{force:true});
        rmSync(go,{force:true});
        const done = s.call("pluginReload",{plugin:"test.one"});
        await until(() => logged(log).length > 0,"next version starts");
        await during();
        const saved = readFileSync(state);
        writeFileSync(state,"{");
        writeFileSync(go,"");
        await done;
        expect(s.report.mock.calls.length).toBeGreaterThan(reports);
        writeFileSync(state,saved);
    };
    writePlugin(folder,next,{version:"2.0.0"});
    await attempt(async () => { await query(s,"more"); await until(() => names().includes("extra"),"late registration"); });
    expect(names()).toEqual(["die","extra","more","who"]);
    expect(await query(s,"extra")).toBe("here");
    // It ended for good meanwhile, so nothing of it may come back.
    await attempt(async () => { await query(s,"die"); await until(() => names().length === 0,"last crash"); });
    expect(names()).toEqual([]);
});

it("a change of the folder does not undo a return that is still starting", async () => {
    const s = server(), folder = join(home,"one"), go = join(home,"go"), log = join(home,"log");
    writeFileSync(go,"");
    await s.connect(writePlugin(folder,code(`fs.appendFileSync(${JSON.stringify(log)},"a\\n"); ${untilExists(go)}`,"a")));
    const first = (await s.find("test.one")).active!;
    writePlugin(folder,code("","b"),{version:"2.0.0"});
    await until(async () => (await who(s)).version === "b","second");
    rmSync(go);
    const back = s.call("pluginRestore",{plugin:"test.one",revision:first});
    await until(() => logged(log).length === 2,"start of the first version");
    writePlugin(folder,code("","c"),{version:"3.0.0"});
    // Long enough for a look at the folder while the first version still starts.
    await pause(500);
    writeFileSync(go,"");
    expect(await back).toMatchObject({status:200});
    await pause(1500);
    expect(await s.find("test.one")).toMatchObject({active:first,follow:false,state:"running"});
    expect((await who(s)).version).toBe("a");
    // Asked for by the user, the folder counts again.
    await s.call("pluginReload",{plugin:"test.one"});
    expect((await who(s)).version).toBe("c");
});

it("work that finished without a usable answer is unconfirmed, never a plain failure", async () => {
    const s = server(), log = join(home,"log");
    const done = (id: string, result: string) => ["read","write"].map(effect => step(id + "-" + effect,effect,`async () => { fs.appendFileSync(${JSON.stringify(log)},"done\\n"); return {output:${result}}; }`)).join("");
    await s.connect(writePlugin(join(home,"one"),code(done("large",'"x".repeat(1100000)') + done("odd","1n")
        + `context.register("gitActions",{id:"g",title:"G",target:"checkout",effect:"write",run:async () => ({text:"x".repeat(1100000)})});`),{provides:["steps","gitActions"]}));
    expect(await run(s,"large-write")).toMatchObject({code:"unconfirmed",message:expect.stringContaining("1MB")});
    expect(await run(s,"odd-write")).toMatchObject({code:"unconfirmed"});
    expect(logged(log)).toHaveLength(2);
    // Reading again does no harm.
    expect(await run(s,"large-read")).toMatchObject({code:"plugin-error"});
    const target = {project:"p",checkout:"c",path:home,commits:[],requestId:"q"};
    await expect(s.service.get("gitActions","test.one/g")!.run(target,new AbortController().signal)).rejects.toMatchObject({code:"unconfirmed"});
});

it("a write that finished without an answer is a success", async () => {
    const s = server(), log = join(home,"log"), results = {nothing:"undefined",none:"null",empty:"{}",number:"{text:5}",word:'"ok"',text:'{text:"그대로"}'};
    const act = (id: string, result: string) => `async () => { fs.appendFileSync(${JSON.stringify(log)},"${id}\\n"); return ${result}; }`;
    await s.connect(writePlugin(join(home,"one"),code(Object.entries(results).map(([id,result]) => step(id,"write",act(id,result))
        + `context.register("gitActions",{id:"${id}",title:"${id}",target:"checkout",effect:"write",run:${act(id,result)}});`).join("")),{provides:["steps","gitActions"]}));
    execFileSync("git",["init","-q",join(home,"repo")]);
    const {project} = await s.projects.open(join(home,"repo"));
    for (const id of Object.keys(results)) {
        expect(await s.call("pluginGitAction",{project:project.id,checkout:project.checkouts[0].id,name:"test.one/" + id,commits:[],requestId:randomUUID()}),id).toMatchObject({status:200,text:id === "text" ? "그대로" : "완료했습니다."});
        // The engine of the automation looks into this object.
        expect(await run(s,id),id).toEqual(["empty","number","text"].includes(id) ? expect.any(Object) : {});
    }
    expect(logged(log)).toHaveLength(12);
});

it("a version sees settings by its own definitions from its first start on", async () => {
    const s = server(), folder = join(home,"one");
    const main = (version: string) => code(`const starting = {...context.settings};
        context.register("steps",{id:"starting",title:"Q",effect:"read",input:{},output:{},execute:async () => ({output:starting})});`,version);
    const declare = (limit: string, token: string, fallback?: number) => ({settings:[{key:"limit",title:"Limit",type:limit,...(fallback ? {default:fallback} : {})},{key:"token",title:"Token",type:token}]});
    await s.connect(writePlugin(folder,main("a"),declare("text","secret")));
    await s.call("pluginSettings",{plugin:"test.one",values:{limit:"abc"},secrets:{token:"stored-secret"}});
    expect(await s.call("pluginSettings",{plugin:"test.one",values:{limit:"x".repeat(8001)},secrets:{}})).toMatchObject({code:"setting-invalid",message:expect.stringContaining("8000자까지")});
    writePlugin(folder,main("b"),{...declare("number","text",7),version:"2.0.0"});
    await until(async () => (await who(s)).version === "b","number");
    expect(await query(s,"starting")).toEqual({limit:7});
    writePlugin(folder,main("c"),{...declare("text","secret"),version:"3.0.0"});
    await until(async () => (await who(s)).version === "c","text again");
    expect(await query(s,"starting")).toEqual({limit:"abc",token:"stored-secret"});
});

it("settings of earlier versions give way when the space for settings ends", async () => {
    const s = server(), folder = join(home,"one"), long = "x".repeat(8000);
    const declare = (prefix: string) => ({settings:[...Array.from({length:20},(_,i) => ({key:prefix + i,title:"T",type:"text"})),{key:prefix + "-key",title:"K",type:"secret"}]});
    const save = (prefix: string) => s.call("pluginSettings",{plugin:"test.one",values:Object.fromEntries(Array.from({length:20},(_,i) => [prefix + i,long])),secrets:{[prefix + "-key"]:prefix + "-secret"}});
    await s.connect(writePlugin(folder,code("","a"),declare("a")));
    expect(await save("a")).toMatchObject({status:200});
    writePlugin(folder,code("","b"),{...declare("b"),version:"2.0.0"});
    await until(async () => (await who(s)).version === "b","second");
    expect(await save("b")).toMatchObject({status:200});
    expect(Object.keys((await who(s)).settings)).toHaveLength(21);
    const saved = (name: string) => (JSON.parse(readFileSync(join(home,".ccc/server/plugins",name),"utf8")) as {content: {settings: Record<string,object>; "test.one": object}}).content;
    expect(Object.keys(saved("state.json").settings["test.one"]).every(key => key.startsWith("b"))).toBe(true);
    expect(saved("secrets.json")["test.one"]).toEqual({"b-key":"b-secret"});
});

it("returning, then approving the newest version follows the folder again", async () => {
    const s = server(), folder = join(home,"one");
    await s.connect(writePlugin(folder,code("","a")));
    const first = (await s.find("test.one")).active!;
    writePlugin(folder,code("","b"),{version:"2.0.0"});
    await until(async () => (await who(s)).version === "b","second");
    writePlugin(folder,code("","c"),{version:"3.0.0",permissions:["session.read"]});
    const waiting = await until(async () => (await s.find("test.one")).waiting,"review");
    await s.call("pluginRestore",{plugin:"test.one",revision:first});
    expect(await s.find("test.one")).toMatchObject({follow:false,active:first});
    await s.call("pluginApprove",{plugin:"test.one",revision:waiting.revision,permissions:["session.read"]});
    expect(await s.find("test.one")).toMatchObject({follow:true,active:waiting.revision});
    writePlugin(folder,code("","d"),{version:"4.0.0",permissions:["session.read"]});
    await until(async () => (await who(s)).version === "d","followed again");
});

it("a declined version is not offered again after a restart, only when asked for", async () => {
    let s = server();
    const folder = join(home,"one");
    await s.connect(writePlugin(folder,code("","a")));
    writePlugin(folder,code("","b"),{version:"2.0.0",permissions:["session.read"]});
    const {revision} = await until(async () => (await s.find("test.one")).waiting,"review");
    await s.call("pluginDecline",{plugin:"test.one",revision});
    await s.feature.stop?.();
    s = server();
    await s.feature.start?.();
    await until(async () => (await who(s))?.version === "a","start");
    await pause(1000);
    expect((await s.find("test.one")).waiting).toBeUndefined();
    await s.call("pluginReload",{plugin:"test.one"});
    expect((await s.find("test.one")).waiting).toMatchObject({revision});
});

it("the error of a missing folder ends when the same folder is back", async () => {
    const s = server(), folder = join(home,"one"), text = join(folder,"plugin.json");
    await s.connect(writePlugin(folder,code("")));
    const {pid} = await who(s), content = readFileSync(text);
    for (const [away,back] of [[() => rmSync(text),() => writeFileSync(text,content)],[() => renameSync(folder,folder + "-away"),() => renameSync(folder + "-away",folder)]]) {
        away();
        await until(async () => (await s.find("test.one")).problem?.code === "folder-invalid","missing");
        back();
        await until(async () => !(await s.find("test.one")).problem,"back");
    }
    expect((await who(s)).pid).toBe(pid);
    // Content that failed keeps its own reason.
    writePlugin(folder,"broken(",{version:"2.0.0"});
    await until(async () => (await s.find("test.one")).problem?.code === "activation-failed","broken");
    renameSync(folder,folder + "-away");
    await until(async () => (await s.find("test.one")).problem?.code === "folder-invalid","missing again");
    renameSync(folder + "-away",folder);
    await until(async () => (await s.find("test.one")).problem?.code === "activation-failed","still broken");
});

it("files written by relative path stay apart from the copy, across a crash, a restart and versions", async () => {
    let s = server();
    const folder = join(home,"one"), write = `fs.appendFileSync("starts.txt","${"x"}\\n"); context.register("steps",{id:"starts",title:"Q",effect:"read",input:{},output:{},execute:async p => ({output:await (async () => fs.readFileSync("starts.txt","utf8").length / 2)(p)})});`;
    await s.connect(writePlugin(folder,code(write)));
    const {pid} = await who(s);
    process.kill(pid,"SIGKILL");
    await until(async () => await query(s,"starts") === 2,"restart after a crash");
    await s.call("pluginEnable",{plugin:"test.one",enabled:false});
    expect(await s.call("pluginEnable",{plugin:"test.one",enabled:true})).toMatchObject({status:200});
    writePlugin(folder,code(write,"b"),{version:"2.0.0"});
    await until(async () => (await who(s)).version === "b","reload");
    await s.feature.stop?.();
    s = server();
    await s.feature.start?.();
    await until(async () => await query(s,"starts") === 5,"restart of the server");
    expect(await s.find("test.one")).toMatchObject({state:"running"});
    const data = join(home,".ccc/server/plugins/main/test.one");
    if (process.platform !== "win32") expect(statSync(data).mode & 0o077).toBe(0);
    await s.call("pluginRemove",{plugin:"test.one"});
    expect(existsSync(data)).toBe(false);
});

/** A process that speaks the protocol itself, so that the order of its messages is exact. */
function rawHost(script: string) {
    const quiet = {contributions:vi.fn(),problem:vi.fn(),gaveUp:vi.fn(),idle:vi.fn()};
    const host = pluginHost({directory:home,data:home,main:"main.mjs",definitions:[],id:"test.raw",version:"1.0.0",settings:{values:{},secrets:{}},secrets:() => [],prepare:async () => undefined,admit:items => items,
        failure:error => error as {code: string; message: string},report:vi.fn(),
        call:async () => null,events:quiet,limits:{...defaultLimits,grace:200},
        launcher:{command:process.execPath,args:["-e",`const pipe = new (require("node:net").Socket)({fd:3}); pipe.on("error",() => {}); pipe.on("close",() => process.exit()); pipe.resume();
            const line = (t,ids) => JSON.stringify({t,contributions:ids.map(id => ({kind:"steps",id,data:{title:id,effect:"read",input:{},output:{}},methods:["execute"]}))}) + "\\n"; ${script}`]}});
    cleanup.push(() => host.stop());
    return {host,events:quiet};
}
it("keeps what was registered between the end of the start and the next step of the server", async () => {
    const {host} = rawHost(`pipe.write(line("ready",["first"]) + line("contributions",["first","second"]));`);
    expect((await host.start()).map(i => i.id)).toEqual(["first","second"]);
});
it("ends a process that announces changes without pause", async () => {
    const {host,events} = rawHost(`pipe.write(line("ready",[])); setInterval(() => { for (let i = 0; i < 20; i++) pipe.write(line("contributions",["q" + i])); },20);`);
    host.resident(false);
    await host.start();
    await until(() => events.problem.mock.calls.some(([code]) => code === "flood"),"flood");
    expect(events.contributions.mock.calls.length).toBeLessThanOrEqual(defaultLimits.changes);
});

it("a plugin that keeps registering and removing something does not slow the server down", async () => {
    const s = server(), change = {provides:["steps"]};
    await s.connect(writePlugin(join(home,"one"),code(`let off; const flip = () => { if (off) { off(); off = undefined; } else off = context.register("steps",{id:"flip",title:"Q",effect:"read",input:{},output:{},execute:async p => ({output:await (async () => 1)(p)})}); setTimeout(flip,1); }; flip();`),change));
    await s.connect(writePlugin(join(home,"two"),code(""),{...change,name:"test.two"}));
    const from = s.events.since(0).sequence, started = Date.now();
    for (let answers = 0; answers < 100 || Date.now() < started + 3000; answers++) {
        expect(await s.ask("test.two","who")).toMatchObject({value:{version:"a"}});
        await pause(5);
    }
    // It changes hundreds of times in a second. Only a few of them may become work for the server and for every open page.
    expect(s.events.since(0).sequence - from).toBeLessThanOrEqual(20 * Math.ceil((Date.now() - started) / 3000));
});

it("does not start again for waiting events after it gave up", async () => {
    const s = server({restart:[50,50,50]}), log = join(home,"log");
    const folder = writePlugin(join(home,"one"),code(`fs.appendFileSync(${JSON.stringify(log)},"start " + process.pid + "\\n");
        context.register("sessionListeners",{id:"l",events:["session.ended"],handle(event) { if (Number(event.session) < 12) process.exit(9); }});`),{provides:["steps","sessionListeners"],permissions:["session.events"]});
    await s.connect(folder);
    for (let i = 0; i < 15; i++) s.events.publish({type:"session.ended",session:String(i)});
    await until(async () => (await s.find("test.one")).state === "failed","given up");
    await pause(1500);
    const starts = logged(log);
    expect(starts).toHaveLength(4);
    for (const line of starts) expect(alive(Number(line.split(" ")[1]))).toBe(false);
    expect(await s.call("pluginEnable",{plugin:"test.one",enabled:true})).toMatchObject({status:200});
    expect(await who(s)).toMatchObject({version:"a"});
});

it("a source that does not answer never blocks turning off, and its late answer changes nothing", async () => {
    const root = join(home,"repos"), work = join(home,"work");
    writePlugin(work,code(""));
    const git = (...args: string[]) => execFileSync("git",["-C",work,"-c","user.name=T","-c","user.email=t@t.test",...args],{stdio:"pipe"});
    git("init","-q","-b","main"); git("add","."); git("commit","-qm","one");
    mkdirSync(root);
    execFileSync("git",["clone","-q","--bare",work,join(root,"ext.git")],{stdio:"pipe"});
    const upstream = await gitServer(root);
    cleanup.push(upstream.close);
    // The company server in front of it can stop answering while it still accepts connections.
    let silent = false;
    const sockets = new Set<Socket>();
    const { connect } = await import("node:net");
    const front = createServer(socket => {
        sockets.add(socket);
        socket.on("error",() => undefined);
        if (silent) return;
        const back = connect(Number(new URL(upstream.url).port),"127.0.0.1");
        back.on("error",() => socket.destroy());
        socket.pipe(back).pipe(socket);
    }).listen(0,"127.0.0.1");
    await new Promise(next => front.once("listening",next));
    cleanup.push(() => { for (const socket of sockets) socket.destroy(); front.close(); });
    const s = server(), url = "http://127.0.0.1:" + (front.address() as {port: number}).port + "/ext.git";
    const added = (await s.call("pluginInstallGit",{url,requestId:randomUUID()})).plugins[0];
    await s.call("pluginApprove",{plugin:"test.one",revision:added.waiting!.revision,permissions:[]});
    silent = true;
    const connections = sockets.size, reload = s.call("pluginReload",{plugin:"test.one"});
    await until(() => sockets.size > connections,"request");
    // Turning it off ends the update. The Git server never answers, so nothing else could.
    expect(await s.call("pluginEnable",{plugin:"test.one",enabled:false})).toMatchObject({status:200});
    expect(await reload).toMatchObject({status:409,code:"cancelled"});
    const now = await s.find("test.one");
    expect(now.state).toBe("disabled");
    expect(now.problem).toBeUndefined();
    silent = false;
    await s.call("pluginEnable",{plugin:"test.one",enabled:true});
    expect(await s.call("pluginReload",{plugin:"test.one"})).toMatchObject({status:200});
});

it("stops a download that is larger than any plugin may be", async () => {
    const root = join(home,"repos"), work = join(home,"work");
    writePlugin(work,code(""));
    writeFileSync(join(work,"big.bin"),randomBytes(150 * 1024 * 1024));
    const git = (...args: string[]) => execFileSync("git",["-C",work,"-c","user.name=T","-c","user.email=t@t.test","-c","core.compression=0",...args],{stdio:"pipe"});
    git("init","-q","-b","main"); git("add","."); git("commit","-qm","big");
    mkdirSync(root);
    execFileSync("git",["clone","-q","--bare","--no-local",work,join(root,"ext.git")],{stdio:"pipe"});
    const upstream = await gitServer(root);
    cleanup.push(upstream.close);
    const own = join(home,"tmp");
    mkdirSync(own);
    for (const name of ["TMPDIR","TEMP","TMP"]) vi.stubEnv(name,own);
    expect(tmpdir()).toBe(own);
    const total = (folder: string): number => { try { return readdirSync(folder,{withFileTypes:true}).reduce((sum,e) => sum + (e.isDirectory() ? total(join(folder,e.name)) : statSync(join(folder,e.name),{throwIfNoEntry:false})?.size ?? 0),0); } catch { return 0; } };
    let most = 0;
    const timer = setInterval(() => { most = Math.max(most,total(own)); },10);
    const answer = await server().call("pluginInstallGit",{url:upstream.url + "/ext.git",requestId:randomUUID()});
    clearInterval(timer);
    expect(answer).toMatchObject({status:400,code:"package-too-large"});
    expect(most).toBeLessThan(120 * 1024 * 1024);
    expect(readdirSync(own)).toEqual([]);
});

it("refuses one input that is too large and nothing else", async () => {
    const s = server(), folder = writePlugin(join(home,"one"),code(step("long","write",`() => new Promise(ok => setTimeout(() => ok({output:"finished"}),800))`) + step("size","write","async input => ({output:input.text.length})")
        + step("ask","read",`() => context.call("projects.list").then(v => ({output:v.length}),e => ({output:e.code}))`)),{permissions:["project.read"]});
    await s.connect(folder);
    const {pid} = await who(s), long = run(s,"long");
    // Three bytes each, so the number of characters alone looks harmless.
    expect(await run(s,"size",{text:"가".repeat(400000)})).toMatchObject({code:"too-large"});
    expect(await run(s,"size",{text:"가".repeat(300000)})).toEqual({output:300000});
    expect(await long).toEqual({output:"finished"});
    const list = vi.spyOn(s.projects,"list").mockReturnValue([{id:"p",name:"x".repeat(2000000),checkouts:[]}] as never);
    expect(await run(s,"ask")).toEqual({output:"too-large"});
    list.mockRestore();
    expect((await who(s)).pid).toBe(pid);
    expect((await s.find("test.one")).problem).toBeUndefined();
});

it("skips an event with an unusable ID and names the limit", async () => {
    const s = server(), folder = writePlugin(join(home,"one"),code(`context.register("triggers",{id:"t",title:"T",settings:[],output:{},watch(settings,emit) {
        for (const id of ["https://a.test/" + "가".repeat(400),"","good"]) emit({id,data:1}); }});
        context.register("steps",{id:"call",title:"Q",effect:"read",input:{},output:{},execute:async p => ({output:await (() => context.call("x".repeat(500)).catch(e => e.message))(p)})});`),{provides:["steps","triggers"]});
    await s.connect(folder);
    const {pid} = await who(s), seen: string[] = [], stop = new AbortController();
    s.service.get("triggers","test.one/t")!.watch({},event => { seen.push(event.id); throw new Error("consumer"); },stop.signal);
    await until(() => seen.length > 0,"usable event");
    stop.abort();
    expect(seen).toEqual(["good"]);
    expect(s.report).toHaveBeenCalledWith(expect.objectContaining({message:"consumer"}));
    expect(await query(s,"call")).toContain("100자");
    expect(await s.find("test.one")).toMatchObject({state:"running",problem:{message:expect.stringContaining("300자")}});
    expect((await who(s)).pid).toBe(pid);
});

it("nothing starts a plugin that is being removed", async () => {
    const s = server(), log = join(home,"log");
    const folder = writePlugin(join(home,"one"),code(`fs.appendFileSync(${JSON.stringify(log)},process.pid + "\\n"); ${step("s","read","async () => ({output:1})")}`) + "\nexport const deactivate = () => new Promise(ok => setTimeout(ok,800));");
    await s.connect(folder);
    const {revision} = s.service.get("steps","test.one/s")!.plugin;
    const removal = s.call("pluginRemove",{plugin:"test.one"});
    await pause(200);
    await s.service.get("steps","test.one/s",revision)?.execute({},context()).catch(() => undefined);
    await removal;
    expect(await s.list()).toEqual([]);
    for (const pid of logged(log)) expect(await gone(Number(pid))).toBe(true);
    expect(logged(log)).toHaveLength(1);
});

it("a built-in module keeps its ID when an installed plugin already uses it", async () => {
    let s = server();
    const change = {name:"jira",settings:[{key:"mine",title:"Mine",type:"text",default:"external"}]};
    await s.connect(writePlugin(join(home,"one"),code(""),change));
    await s.feature.stop?.();
    s = server();
    const tracker = {id:"jira",title:"Jira",settings:[],search:async () => [],get:async () => { throw new Error("none"); }};
    s.service.registerBuiltin("jira","1.0.0",{issueTrackers:[tracker],settings:[{id:"limit",key:"limit",title:"Limit",type:"number",default:3}]});
    await s.feature.start?.();
    await pause(500);
    const same = async () => {
        expect(s.service.list("issueTrackers").map(t => t.id)).toEqual(["jira"]);
        expect(s.service.settings("jira")).toEqual({limit:3});
    };
    await same();
    expect(await s.find("jira")).toMatchObject({state:"failed",contributions:[],settings:[],problem:{code:"duplicate"}});
    await s.call("pluginEnable",{plugin:"jira",enabled:false});
    expect(await s.call("pluginEnable",{plugin:"jira",enabled:true})).toMatchObject({status:400,code:"duplicate"});
    await same();
    await s.call("pluginRemove",{plugin:"jira"});
    await same();
    expect(await s.list()).toEqual([]);
});

it("starts sessions with a first input, several folders and its own runtime", async () => {
    const s = server(), project = s.projects.open(home).project, more = randomUUID();
    const folder = writePlugin(join(home,"one"),code(`context.register("steps",{id:"start",title:"S",effect:"write",input:{},output:{},execute:async input => { try { return {output:await context.call("sessions.start",input)}; } catch (e) { return {output:e.code}; } }});`),{permissions:["session.start"]});
    await s.connect(folder);
    const base = {project:project.id,environment:"local",requestId:randomUUID()};
    const claude = {...base,runtime:"claude",prompt:"/talos:develop A-1",checkouts:[more]}, own = {...base,runtime:"test.one/repl",environment:"test.one/box"};
    for (const request of [claude,own]) {
        expect(await run(s,"start",request)).toEqual({output:{id:"new"}});
        expect(s.sessions.start).toHaveBeenLastCalledWith(expect.objectContaining(request === claude ? {...claude,prompt:{text:claude.prompt,mode:"terminal"}} : request));
    }
    for (const wrong of [{...claude,prompt:" "},{...claude,checkouts:["/etc"]},{...own,runtime:"../x"},{...claude,folder:"/"}]) expect(await run(s,"start",wrong)).toEqual({output:"invalid"});
});

it("names a session after the runtime of the plugin", async () => {
    const s = server(), projects = nativeProjects(), {project} = projects.open(home);
    await s.connect(writePlugin(join(home,"one"),code(`context.register("runtimes",{id:"psql",title:"DB 콘솔",command:async () => ({argv:["/bin/sh"]})});`),{provides:["steps","runtimes"],permissions:["session.provide"]}));
    const call = vi.fn(async (_name: string, input: unknown) => _name === "list" ? {sessions:[]} : requests.start.parse(input));
    const sessions = createSessions({projects,owner:{call} as never,entry:"/x",hosted:() => undefined,host:async () => { throw new Error("no agents here"); },extended:(request,hold) => extendedCommand(s.service,request,hold)});
    expect(await sessions.start({project:project.id,environment:"local",runtime:"test.one/psql",origin:"user",client:randomUUID(),cols:80,rows:24,requestId:randomUUID()})).toMatchObject({label:"DB 콘솔"});
});

it("reports a full disk and an error in CCC under their own names, and only failures of the plugin as such", async () => {
    const printed = vi.spyOn(console,"error").mockImplementation(() => undefined);
    cleanup.push(() => vi.restoreAllMocks());
    const s = server(), folder = join(home,"one"), id = "test.one";
    const {plugins:[{waiting}]} = await s.call("pluginConnect",{path:writePlugin(folder,code(""))});
    const approve = () => s.call("pluginApprove",{plugin:id,revision:waiting!.revision,permissions:waiting!.permissions});
    vi.spyOn(copies,"prepareData").mockRejectedValueOnce(new TypeError("Cannot read /home/me/x"));
    expect(await approve()).toMatchObject({status:500,code:"internal",kind:"defect",incident:expect.any(String)});
    expect(printed.mock.calls.join("\n")).toContain("TypeError");
    expect((await s.find(id)).problem).toMatchObject({code:"internal",message:expect.stringContaining("CCC 내부 오류")});
    expect(JSON.stringify(await s.list())).not.toContain("/home/me");

    await s.call("pluginEnable",{plugin:id,enabled:true});
    expect((await s.find(id)).state).toBe("running");
    const save = vi.spyOn(copies,"save"), full = () => Object.assign(new Error("ENOSPC: no space left on device, write '/home/me/x'"),{code:"ENOSPC"});
    // The folder is not followed meanwhile, so only this request reads it.
    save.mockRejectedValue(full());
    writePlugin(folder,code("","b"),{version:"2.0.0"});
    expect(await s.call("pluginReload",{plugin:id})).toMatchObject({status:502,code:"disk",kind:"outside"});
    expect((await s.find(id)).problem).toMatchObject({code:"disk",message:expect.stringContaining("남은 공간")});
    expect(JSON.stringify(await s.list())).not.toContain("/home/me");
    expect((await who(s)).version).toBe("a");
    save.mockRestore();

    writePlugin(folder,"export function activate() { throw new Error('mine'); }",{version:"3.0.0"});
    expect(await s.call("pluginReload",{plugin:id})).toMatchObject({status:502,kind:"outside",message:expect.stringContaining("mine")});
});

/** Runs, but its folder is not followed, so only a request reads it. */
async function connected(s: Server, folder: string) {
    await s.connect(writePlugin(folder,code("")));
    const active = (await s.find("test.one")).active!;
    expect(await s.call("pluginRestore",{plugin:"test.one",revision:active})).toMatchObject({status:200});
    return {active};
}
// Windows closes no folder by its mode.
it.skipIf(process.platform === "win32")("takes a closed folder of CCC for no failure of the plugin, and a closed folder of the plugin for one, both without a path", async () => {
    vi.spyOn(console,"error").mockImplementation(() => undefined);
    cleanup.push(() => vi.restoreAllMocks());
    const s = server(), folder = join(home,"one"), id = "test.one", {active} = await connected(s,folder);
    const all = join(home,".ccc/server/plugins/copies"), change = (version: string) => writePlugin(folder,code("",version),{version});
    const reload = () => s.call("pluginReload",{plugin:id});
    for (const [closed,version] of [[all,"2.0.0"],[join(all,id),"3.0.0"]]) {
        change(version);
        chmodSync(closed,0o500);
        try {
            const answer = await reload();
            expect(answer).toMatchObject({status:502,code:"disk",kind:"outside"});
            const {problem} = await s.find(id);
            expect(problem).toMatchObject({code:"disk",message:expect.stringContaining("권한")});
            expect(JSON.stringify([answer,problem])).not.toContain(home);
        } finally { chmodSync(closed,0o700); }
    }
    // Any other error of the file system in the folder of CCC is a defect with a number.
    const lost = Object.assign(new Error("ENOENT: no such file, rename '" + home + "/x'"),{code:"ENOENT",syscall:"rename",path:home + "/x"});
    const save = vi.spyOn(copies,"save").mockRejectedValue(lost);
    change("4.0.0");
    expect(await reload()).toMatchObject({status:500,code:"internal",kind:"defect",incident:expect.any(String)});
    expect((await s.find(id)).problem).toMatchObject({code:"internal"});
    save.mockRestore();

    // The same error while the folder of the plugin is read.
    const part = join(folder,"lib");
    mkdirSync(part);
    chmodSync(part,0);
    try {
        const answer = await reload();
        expect(answer).toMatchObject({status:400,code:"folder-unreadable",message:expect.stringMatching(/\(EACCES\): lib\./)});
        expect(answer.message).not.toContain(home);
        expect((await s.find(id)).problem).toMatchObject({code:"folder-unreadable",message:answer.message});
    } finally { chmodSync(part,0o700); }
    expect((await s.find(id)).versions.some(v => v.revision === active)).toBe(true);
});

it.skipIf(process.platform === "win32")("does not call a copy changed that it cannot read, and blames no plugin for a start that CCC could not prepare", async () => {
    vi.spyOn(console,"error").mockImplementation(() => undefined);
    cleanup.push(() => vi.restoreAllMocks());
    const s = server(), id = "test.one", {active} = await connected(s,join(home,"one")), copy = copies.directory(id,active);
    await s.call("pluginEnable",{plugin:id,enabled:false});
    chmodSync(copy,0);
    try { expect(await s.call("pluginEnable",{plugin:id,enabled:true})).toMatchObject({status:502,code:"disk"}); }
    finally { chmodSync(copy,0o700); }
    rmSync(join(copy,"main.mjs"));
    expect(await s.call("pluginEnable",{plugin:id,enabled:true})).toMatchObject({code:"integrity"});
});

it("shows damaged, closed or newer secrets of CCC in Korean and without a path on the card", async () => {
    vi.spyOn(console,"error").mockImplementation(() => undefined);
    cleanup.push(() => vi.restoreAllMocks());
    const s = server(), id = "test.one", file = join(home,".ccc/server/plugins/secrets.json");
    await connected(s,join(home,"one"));
    const enable = (enabled: boolean) => s.call("pluginEnable",{plugin:id,enabled});
    const cases: [string,number,string,string][] = [["{",0o600,"state-unreadable","읽을 수 없습니다"],
        ["{}",0,"state-unreadable","읽을 수 없습니다"],
        ['{"version":99,"content":{}}',0o600,"state-newer","업데이트"]];
    for (const [text,mode,known,shown] of cases) {
        await enable(false);
        rmSync(file,{force:true});
        writeFileSync(file,text,{mode:0o600});
        chmodSync(file,mode);
        expect(await enable(true)).toMatchObject({code:known});
        rmSync(file,{force:true});
        const {problem} = await s.find(id);
        expect(problem).toMatchObject({code:known,message:expect.stringContaining(shown)});
        expect(JSON.stringify(problem)).not.toContain(home);
    }
});
it("gives a plugin no path of a state of CCC that cannot be read, and other refusals as they are", async () => {
    const s = server(), {project} = s.projects.open(home);
    const {id} = await s.connect(writePlugin(join(home,"one"),
        code(`context.register("steps",{id:"ask",title:"Q",effect:"read",input:{},output:{},execute:async p => ({output:await (async () => { try { return await context.call("sessions.list",{project:${JSON.stringify(project.id)}}); }
            catch (error) { return {code:error.code,message:error.message}; } })(p)})});`),{permissions:["session.read"]}));
    const list = vi.spyOn(s.sessions,"list");
    list.mockRejectedValueOnce(new ServerError("state-unreadable","Damaged: " + home + "/x",{file:home + "/x"}));
    expect(await query(s,"ask",id)).toEqual({code:"state-unreadable",message:expect.stringContaining("읽을 수 없습니다")});
    list.mockRejectedValueOnce(new ServerError("unsupported","Not here."));
    expect(await query(s,"ask",id)).toEqual({code:"unsupported",message:"Not here."});
});

// Windows has no such limit for a process.
it.skipIf(process.platform === "win32")("survives a start for which the system has no file descriptor left, and names that cause", () => {
    const at = (path: string) => JSON.stringify(new URL(path,import.meta.url).href);
    const script = `import { openSync } from "node:fs";
        const {pluginHost} = await import(${at("../plugin/adapters/host.ts")}), {defaultLimits} = await import(${at("../plugin/adapters/process.ts")});
        const none = () => undefined;
        const host = pluginHost({directory:"/",data:"/",main:"main.mjs",definitions:[],id:"test.raw",version:"1.0.0",settings:{values:{},secrets:{}},secrets:() => [],
            prepare:async () => undefined,admit:items => items,call:async () => null,failure:none,report:none,events:{},limits:defaultLimits});
        try { for (;;) openSync("/dev/null"); } catch {}
        const code = await host.start().then(() => "started",error => error.code);
        await new Promise(next => setTimeout(next,100));
        process.stdout.write("still here: " + code);`;
    const file = join(home,"full.mts");
    writeFileSync(file,script);
    const ended = spawnSync("/bin/sh",["-c",'ulimit -n 256; exec "$@"',"sh",process.execPath,"--import",import.meta.resolve("tsx"),file],
        {encoding:"utf8",cwd:fileURLToPath(new URL("../..",import.meta.url))});
    expect(ended).toMatchObject({status:0,stdout:"still here: EMFILE"});
});

it("tells a program that the system could not begin from one that crashed, also for a use and an event", async () => {
    const cause = Object.assign(new Error("EMFILE: too many open files, open '/home/me/x'"),{code:"EMFILE",syscall:"open"}), report = vi.fn();
    const problem = vi.fn(), base = {directory:home,data:home,main:"main.mjs",definitions:[],id:"test.raw",version:"1.0.0",settings:{values:{},secrets:{}},secrets:() => [],
        admit:(items: never[]) => items,call:async () => null,limits:defaultLimits,failure:() => ({code:"internal",message:"CCC"}),report,
        events:{contributions:vi.fn(),problem,gaveUp:vi.fn(),idle:vi.fn()}};
    const missing = pluginHost({...base,prepare:async () => undefined,launcher:{command:join(home,"none"),args:[]}} as never);
    await expect(missing.start()).rejects.toMatchObject({code:"ENOENT",syscall:expect.stringContaining("spawn")});
    const host = pluginHost({...base,prepare:async () => { throw cause; }} as never);
    cleanup.push(() => host.stop());
    await expect(host.invoke({kind:"steps",id:"a",method:"execute",args:[],write:true})).rejects.toBe(cause);
    // Its caller tells about it.
    expect(report).not.toHaveBeenCalled();
    host.deliver("l",{});
    await until(() => report.mock.calls.length,"report");
    expect(report).toHaveBeenCalledExactlyOnceWith(cause);
    expect(JSON.stringify(problem.mock.calls)).not.toMatch(/EMFILE|home/);
});

// Windows keeps a folder in which a program runs.
it.skipIf(process.platform === "win32")("does not say that Git is missing when only the temporary folder of CCC is", async () => {
    const bin = join(home,"git-bin");
    mkdirSync(bin);
    writeFileSync(join(bin,"git"),"#!/bin/sh\n/bin/rm -rf \"$PWD\"\n",{mode:0o700});
    vi.stubEnv("PATH",bin);
    await expect(readRepository("https://git.example/x.git")).rejects.toMatchObject({code:"ENOENT"});
    rmSync(join(bin,"git"));
    await expect(readRepository("https://git.example/x.git")).rejects.toMatchObject({code:"git-missing",message:expect.stringContaining("Git을 설치")});
});
