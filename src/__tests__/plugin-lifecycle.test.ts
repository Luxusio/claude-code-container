import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { StepContext } from "@ccc/plugin-sdk";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { recordContainerFolders } from "../container-folders.js";
import { allowFolder } from "../folder-access.js";
import { decodePackage, encodePackage, isLeftOut, packageLimit } from "../plugin/adapters/copies.js";
import { stateStore } from "../plugin/adapters/state.js";
import { extendedCommand } from "../plugin/composition/session-command.js";
import { copySample, edit, serverWith, until, writePlugin } from "./helpers/plugins.js";
import { alive, gone, temporaryHome } from "./helpers/terminal-owner.js";

let home: string;
const servers: ReturnType<typeof serverWith>[] = [];
const server = (...args: Parameters<typeof serverWith>) => { const s = serverWith(...args); servers.push(s); return s; };
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); });
afterEach(async () => {
    await Promise.all(servers.splice(0).map(s => s.feature.stop?.()));
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
const context = (more: Partial<StepContext> = {}): StepContext => ({run:"r",step:"s",requestId:"q",settings:{},signal:new AbortController().signal,
    call:async () => { throw new Error("No operation of CCC is expected."); },...more});
/** Reports its process and version, so a test can see which copy answers. */
const reporter = (version: string, more = "") => `
export function activate(context) {
    context.register("steps",{id:"who",title:"Q",effect:"read",input:{},output:{},execute:async p => ({output:await (async () => ({pid:process.pid,version:${JSON.stringify(version)}}))(p)})});
    ${more}
}`;
const who = async (s: ReturnType<typeof serverWith>, id = "test.one") => (await s.ask(id,"who")).value as {pid: number; version: string};

it("the example brings a skill, a view, steps and settings in one plugin, only where it is on, and disabling removes all of it", async () => {
    const s = server(), folder = copySample(join(home,"sample")), project = s.projects.open(home).project.id;
    const first = await s.call("pluginConnect",{path:folder});
    // Nothing runs before the user agreed.
    expect(first.plugins[0]).toMatchObject({id:"notes",state:"review",projects:[],contributions:[],waiting:{permissions:["session.read","session.events"],
        skills:["notes"],servers:[{name:"notes",runs:"node ${PLUGIN_ROOT}/server/main.mjs"}],views:[{title:"메모",place:["panel","widget"]}],provides:["steps","sessionListeners"],
        added:{permissions:["session.read","session.events"],provides:["steps","sessionListeners"],domains:[],main:true,servers:true}}});
    const {revision} = first.plugins[0].waiting!, permissions = ["session.read","session.events"];
    expect(await s.call("pluginApprove",{plugin:"notes",revision,permissions:["session.read"]})).toMatchObject({status:409,code:"changed"});
    await s.call("pluginApprove",{plugin:"notes",revision,permissions});
    const running = await s.find("notes");
    expect(running).toMatchObject({state:"running",active:revision});
    expect(running.contributions.map(c => c.id).sort()).toEqual(["notes/add","notes/ended","notes/sentence"]);

    const sentence = () => s.service.get("steps","notes/sentence")!;
    expect(await sentence().execute({text:"완료"},context())).toEqual({output:{text:"기록: 완료"}});
    await s.call("pluginSettings",{plugin:"notes",values:{prefix:"메모"},secrets:{}});
    expect(await sentence().preview!({text:"완료"},context())).toEqual({text:"메모: 완료"});

    // On in no project yet: no server, no skill, no view, and its own code cannot get around that.
    const plugins = s.context.services.plugins!, add = () => s.service.get("steps","notes/add")!.execute({project,text:"one"},context());
    const place = {provider:"claude",environment:"local",profile:""} as const;
    const views = async () => (await s.call("pluginViews",{project}) as unknown as {views: unknown[]}).views;
    expect([plugins.names(project),await plugins.skills(project,"one",place),await plugins.skillList(project),await views()]).toEqual([[],[],[],[]]);
    await expect(add()).rejects.toMatchObject({code:"plugin-stopped"});
    await s.call("pluginProjects",{plugin:"notes",projects:[project]});
    expect(plugins.names(project)).toEqual(["notes"]);
    expect(await views()).toEqual([{plugin:"notes",id:"board",title:"메모",place:["panel","widget"]}]);
    expect(await plugins.skillList(project)).toEqual([{plugin:"notes",skill:"notes",command:"notes",description:expect.stringContaining("short notes"),callable:true,automatic:true}]);
    const [skills] = await plugins.skills(project,"one",place);
    expect(readFileSync(join(skills,"skills/notes/SKILL.md"),"utf8")).toBe(readFileSync(join(folder,"skills/notes/SKILL.md"),"utf8"));

    // A step writes through the tool of its own server, and a session that ends does so too once the user wants it.
    const notes = async () => {
        const {content} = await s.call("pluginAsk",{project,plugin:"notes",tool:"notes_list",input:{}}) as unknown as {content: {text: string}[]};
        return (JSON.parse(content[0].text) as {notes: {text: string}[]}).notes.map(n => n.text);
    };
    await add();
    expect(await notes()).toEqual(["메모: one"]);
    await s.call("pluginSettings",{plugin:"notes",values:{ends:true,limit:2},secrets:{}});
    s.events.publish({type:"session.ended",project,session:"one"});
    await until(async () => (await notes()).length === 2,"session event");
    await add();
    // `limit` reaches the server as a variable.
    expect(await notes()).toEqual(["메모: 세션이 끝났습니다.","메모: one"]);

    const changed = vi.fn();
    s.service.changed(changed);
    await s.call("pluginEnable",{plugin:"notes",enabled:false});
    expect(await s.find("notes")).toMatchObject({state:"disabled",contributions:[]});
    for (const kind of ["steps","sessionListeners"] as const) expect(s.service.list(kind)).toEqual([]);
    expect(changed).toHaveBeenCalled();
    expect([plugins.names(project),await views()]).toEqual([[],[]]);
    expect(await s.call("pluginAsk",{project,plugin:"notes",tool:"notes_list",input:{}})).toMatchObject({status:409,code:"plugin-stopped",message:"이 플러그인은 꺼져 있습니다. 설정에서 켜세요."});
    await s.call("pluginEnable",{plugin:"notes",enabled:true});
    // Its card says that it is on, so "turn it on" would send the user in a circle.
    await s.call("pluginProjects",{plugin:"notes",projects:[]});
    expect(await s.call("pluginOpen",{project,plugin:"notes",view:"board"})).toMatchObject({status:409,code:"plugin-stopped",message:expect.stringContaining("이 프로젝트에서는 쓰지 않는 플러그인") as string});
    await s.call("pluginProjects",{plugin:"notes",projects:"all"});
    expect(await notes()).toHaveLength(2);

    await s.call("pluginEnable",{plugin:"notes",enabled:false});
    edit(join(folder,"main.mjs"),t => t.replace('+ ": " + input','+ " - " + input'));
    expect(await s.call("pluginReload",{plugin:"notes"})).toMatchObject({status:409,code:"disabled"});
    await s.call("pluginEnable",{plugin:"notes",enabled:true});
    await until(async () => (await sentence().preview!({text:"x"},context()) as {text: string}).text === "메모 - x","change made while off");
    // The notes stay with the next version.
    edit(join(folder,"plugin.json"),t => t.replace('"version": "1.0.0"','"version": "1.1.0"'));
    await until(async () => (await s.find("notes")).versions.some(v => v.version === "1.1.0" && v.ran),"new version");
    expect(await notes()).toHaveLength(2);
    const data = join(home,".ccc/server/plugins/data/personal/notes");
    expect(existsSync(data)).toBe(true);
    await s.call("pluginRemove",{plugin:"notes"});
    expect(await s.list()).toEqual([]);
    for (const gone of [data,skills,join(home,".ccc/server/plugins/copies/notes")]) expect(existsSync(gone),gone).toBe(false);
    expect(existsSync(join(folder,"main.mjs"))).toBe(true);
});

it("keeps a secret private and out of every answer, and removes it with the plugin", async () => {
    const s = server();
    await s.connect(writePlugin(join(home,"one"),reporter("a",`context.register("steps",{id:"has",title:"Has",effect:"read",input:{},output:{},execute:async () => ({output:context.settings.token === "very-secret-value"})});`),
        {settings:[{key:"token",title:"Token",type:"secret"}]}));
    await s.call("pluginSettings",{plugin:"test.one",values:{},secrets:{token:"very-secret-value"}});
    expect(await s.ask("test.one","has")).toEqual({value:true});
    const secrets = join(home,".ccc/server/plugins/secrets.json");
    expect(readFileSync(secrets,"utf8")).toContain("very-secret-value");
    if (process.platform !== "win32") expect(statSync(secrets).mode & 0o077).toBe(0);
    expect(JSON.stringify([await s.list(),await s.call("pluginContributed",{kinds:["settings","steps"]}),s.events.since(0),readFileSync(join(home,".ccc/server/plugins/state.json"),"utf8")])).not.toContain("very-secret-value");
    await s.call("pluginRemove",{plugin:"test.one"});
    expect(readFileSync(secrets,"utf8")).not.toContain("very-secret-value");
});

it("reloads a saved change, keeps the earlier version after a failure, and waits for added permissions", async () => {
    const s = server(), folder = writePlugin(join(home,"one"),reporter("a"));
    await s.connect(folder);
    const a = await who(s);
    writePlugin(folder,reporter("b"),{version:"1.1.0"});
    const b = await until(async () => { const now = await who(s); return now.version === "b" ? now : undefined; },"reload");
    expect(b.pid).not.toBe(a.pid);
    expect(await gone(a.pid)).toBe(true);

    for (const [broken,code] of [["export function activate() { throw new Error('no start') }","activation-failed"],["syntax error (","activation-failed"],
        ["export function activate(c) { c.register('triggers',{id:'x',title:'x',settings:[],output:{},watch() {}}) }","contribution-refused"]]) {
        writePlugin(folder,broken,{version:"1.2.0"});
        await until(async () => (await s.find("test.one")).problem?.code === code,code);
        expect(await who(s)).toEqual(b);
        expect((await s.find("test.one")).state).toBe("running");
        writePlugin(folder,reporter("b"),{version:"1.1.0"});
        await until(async () => !(await s.find("test.one")).problem,"back");
    }
    writePlugin(folder,"let a = 1;\nsyntax error (",{version:"1.2.0"});
    await until(async () => (await s.find("test.one")).problem?.message.startsWith("main.mjs:2 "),"place of the error");
    writeFileSync(join(folder,"plugin.json"),"{");
    await until(async () => (await s.find("test.one")).problem?.code === "manifest-invalid","broken manifest");
    expect(await who(s)).toEqual(b);

    writePlugin(folder,reporter("c"),{version:"2.0.0",permissions:["session.read"]});
    const waiting = await until(async () => (await s.find("test.one")).waiting,"review");
    expect(waiting).toMatchObject({version:"2.0.0",added:{permissions:["session.read"]}});
    expect(await who(s)).toEqual(b);
    // Another save replaces what is waiting. The earlier confirmation no longer fits.
    writePlugin(folder,reporter("d"),{version:"2.0.1",permissions:["session.read"]});
    await until(async () => (await s.find("test.one")).waiting?.version === "2.0.1","newer review");
    expect(await s.call("pluginApprove",{plugin:"test.one",revision:waiting.revision,permissions:["session.read"]})).toMatchObject({status:409});
    const newer = (await s.find("test.one")).waiting!;
    await s.call("pluginApprove",{plugin:"test.one",revision:newer.revision,permissions:["session.read"]});
    expect((await who(s)).version).toBe("d");

    // Returning stays there although the folder holds something newer.
    const old = (await s.find("test.one")).versions.find(v => v.version === "1.1.0")!;
    await s.call("pluginRestore",{plugin:"test.one",revision:old.revision});
    expect((await who(s)).version).toBe("b");
    edit(join(folder,"main.mjs"),t => t + "\n// saved");
    await new Promise(next => setTimeout(next,700));
    expect((await who(s)).version).toBe("b");
    expect((await s.find("test.one")).follow).toBe(false);
    // Asked for by the user. Permissions beyond the restored version are confirmed again, keeping follow: false until approved.
    await s.call("pluginReload",{plugin:"test.one"});
    const pendingReload = await s.find("test.one");
    expect(pendingReload).toMatchObject({follow:false,waiting:{added:{permissions:["session.read"]}}});
    // Declining keeps follow: false so later folder edits do NOT auto-reload.
    await s.call("pluginDecline",{plugin:"test.one",revision:pendingReload.waiting!.revision});
    expect((await s.find("test.one")).follow).toBe(false);
    edit(join(folder,"main.mjs"),t => t + "\n// still ignored");
    await new Promise(next => setTimeout(next,400));
    expect((await who(s)).version).toBe("b");
    // Reloading again and approving restores follow: true.
    await s.call("pluginReload",{plugin:"test.one"});
    const toApprove = (await s.find("test.one")).waiting!;
    await s.call("pluginApprove",{plugin:"test.one",revision:toApprove.revision,permissions:toApprove.permissions});
    expect((await s.find("test.one")).follow).toBe(true);
});

it("asks before it runs a change that a program in a container could have made", async () => {
    const live: {id: string; state: string; refs?: object}[] = [], s = server({},live), folder = writePlugin(join(home,"work/tools/one"),reporter("a"));
    mkdirSync(join(home,"other"));
    const [{checkout:inside},{checkout:other}] = [join(home,"work"),join(home,"other")].map(path => s.projects.open(path));
    const ended = (checkout: string, environment: string) => ({id:checkout + environment,state:"exited",refs:{runtime:"claude",environment,checkouts:[checkout]}});
    live.push(ended(inside.id,"local"),ended(other.id,"docker"));
    await s.connect(folder);
    edit(join(folder,"main.mjs"),() => reporter("b"));
    await until(async () => (await who(s)).version === "b","reload");

    live.push(ended(inside.id,"docker"));
    edit(join(folder,"main.mjs"),() => reporter("c"));
    const waiting = await until(async () => (await s.find("test.one")).waiting,"review");
    expect(waiting.files).toEqual([{path:"main.mjs",change:"changed",doubtful:false}]);
    expect((await who(s)).version).toBe("b");
    // Nor does it run when the user only looks for changes.
    await s.call("pluginReload",{plugin:"test.one"});
    expect((await who(s)).version).toBe("b");
    await s.call("pluginApprove",{plugin:"test.one",revision:waiting.revision,permissions:waiting.permissions});
    expect((await who(s)).version).toBe("c");
});

it("still asks when the session in the container is gone and the server has started again", async () => {
    const live: {id: string; state: string; refs?: object}[] = [];
    let s = server({},live);
    const folder = writePlugin(join(home,"work/one"),reporter("a")), opened = writePlugin(join(home,"apart/two"),reporter("a"),{name:"test.two"});
    mkdirSync(join(home,"other"));
    const [{checkout},{checkout:other}] = [join(home,"work"),join(home,"other")].map(path => s.projects.open(path));
    const inContainer = (id: string, at: string) => ({id,state:"running",refs:{runtime:"claude",environment:"docker",checkouts:[at]}});
    await s.connect(folder); await s.connect(opened);
    const kept = () => (JSON.parse(readFileSync(join(home,".ccc/server/plugins/state.json"),"utf8")) as {content: {plugins: {id: string; contained?: true}[]}}).content.plugins.filter(p => p.contained).map(p => p.id);
    live.push(inContainer("s1",checkout.id));
    s.events.publish({type:"session.started",session:"s1"});
    await until(() => kept().includes("test.one"),"kept for the project");
    expect(kept()).toEqual(["test.one"]);
    // A folder that the user opened for the container of another project.
    live.push(inContainer("s2",other.id));
    allowFolder(other.path,{path:join(home,"apart"),readonly:true,at:1});
    s.events.publish({type:"environment.chosen",project:"x"});
    allowFolder(other.path,{path:join(home,"apart"),at:2});
    s.events.publish({type:"environment.chosen",project:"x"});
    await until(() => kept().length === 2,"kept for the opened folder");
    await s.feature.stop?.();
    live.length = 0;
    for (const path of [folder,opened]) edit(join(path,"main.mjs"),() => reporter("b"));
    s = server({},live);
    await s.feature.start?.();
    for (const id of ["test.one","test.two"]) {
        await until(async () => (await s.find(id)).waiting,"review");
        await s.call("pluginReload",{plugin:id});
        expect((await s.find(id)).waiting).toBeDefined();
        expect((await who(s,id)).version).toBe("a");
    }
});

it("asks also where a container worked while no server ran, in a folder that is no project", async () => {
    let s = server();
    const folder = writePlugin(join(home,"loose/one"),reporter("a")), apart = writePlugin(join(home,"apart/two"),reporter("a"),{name:"test.two"});
    await s.connect(folder); await s.connect(apart);
    await s.feature.stop?.();
    // As `ccc` does it before a container gets a folder.
    recordContainerFolders([join(home,"loose")]);
    for (const path of [folder,apart]) edit(join(path,"main.mjs"),() => reporter("b"));
    s = server();
    await s.feature.start?.();
    await until(async () => (await s.find("test.one")).waiting,"review");
    expect((await who(s,"test.one")).version).toBe("a");
    await until(async () => (await who(s,"test.two")).version === "b","reload of the other one");
});

it("asks where a container that is older than the record can write, or where the engine does not say it", async () => {
    const inside = writePlugin(join(home,"loose/one"),reporter("a")), apart = writePlugin(join(home,"apart/two"),reporter("a"),{name:"test.two"});
    let answer: string[] | undefined;
    const start = () => server({},[],() => Promise.resolve(answer));
    let s = start();
    await s.connect(inside); await s.connect(apart);
    edit(join(apart,"main.mjs"),() => reporter("b"));
    await until(async () => (await s.find("test.two")).waiting,"review without an answer");
    await s.feature.stop?.();
    answer = [join(home,"loose")];
    for (const path of [inside,apart]) edit(join(path,"main.mjs"),() => reporter("c"));
    s = start();
    await s.feature.start?.();
    await until(async () => (await s.find("test.one")).waiting,"review");
    expect((await who(s,"test.one")).version).toBe("a");
});

it("asks once about a plugin of the time before CCC wrote down what containers had", async () => {
    let s = server();
    const folder = writePlugin(join(home,"one"),reporter("a"));
    await s.connect(folder);
    await s.feature.stop?.();
    rmSync(join(home,".ccc/server/containers"),{recursive:true});
    edit(join(folder,"main.mjs"),() => reporter("b"));
    s = server();
    await s.feature.start?.();
    const waiting = await until(async () => (await s.find("test.one")).waiting,"review");
    expect((await who(s,"test.one")).version).toBe("a");
    await s.call("pluginApprove",{plugin:"test.one",revision:waiting.revision,permissions:waiting.permissions});
    edit(join(folder,"main.mjs"),() => reporter("c"));
    await until(async () => (await who(s,"test.one")).version === "c","reload");
});

it("a session keeps hearing the version it started with, also after a restart, and that version ends with it", async () => {
    const log = join(home,"log");
    const listener = (version: string) => reporter(version,`context.register("sessionListeners",{id:"l",events:["session.started","session.ended"],handle(e) {
        return import("node:fs").then(fs => fs.appendFileSync(${JSON.stringify(log)},${JSON.stringify(version)} + " " + e.type + " " + e.session + "\\n")); }});`);
    const change = {provides:["steps","sessionListeners"],permissions:["session.events"]};
    const live = [{id:"s1",state:"running"},{id:"s3",state:"exited"}];
    let s = server({},live);
    s.projects.open(home);
    const folder = writePlugin(join(home,"one"),listener("a"),change);
    await s.connect(folder);
    const a = await who(s);
    for (const session of ["s1","s3"]) s.events.publish({type:"session.started",session});
    await until(() => existsSync(log) && readFileSync(log,"utf8").split("\n").length === 3,"started");
    writePlugin(folder,listener("b"),{...change,version:"2.0.0"});
    await until(async () => (await who(s)).version === "b","reload");
    expect(alive(a.pid)).toBe(true);
    s.events.publish({type:"session.started",session:"s2"});
    await until(() => readFileSync(log,"utf8").includes("b session.started s2"),"new session");
    const b = await who(s);
    await s.feature.stop?.();
    expect(await gone(a.pid) && await gone(b.pid)).toBe(true);
    writePlugin(folder,listener("c"),{...change,version:"3.0.0"});

    s = server({},live);
    await s.feature.start?.();
    // The folder changed while no server ran. Listed at once, although the process is only starting.
    expect(s.service.list("sessionListeners")).toHaveLength(1);
    await until(async () => (await who(s)).version === "c","changed while stopped");
    // s2 and s3 ended while no server ran.
    expect((await s.find("test.one")).inUse).toBe(1);
    s.events.publish({type:"session.ended",session:"s1"});
    await until(() => readFileSync(log,"utf8").includes("a session.ended s1"),"pinned version");
    await until(async () => (await s.find("test.one")).inUse === 0,"release");
});

it("a run can hold and name the exact version of a step", async () => {
    const s = server(), code = (v: string) => reporter(v,`context.register("steps",{id:"s",title:"S",effect:"write",input:{},output:{},execute:async (input,c) => ({output:{version:"${v}",id:c.requestId}})});`);
    const folder = writePlugin(join(home,"one"),code("a"));
    await s.connect(folder);
    const step = s.service.get("steps","test.one/s")!, {revision} = step.plugin;
    s.service.hold("run:1","test.one",revision!);
    writePlugin(folder,code("b"),{version:"2.0.0"});
    await until(async () => (await who(s)).version === "b","reload");
    expect(await s.service.get("steps","test.one/s")!.execute({},context())).toMatchObject({output:{version:"b"}});
    expect(await s.service.get("steps","test.one/s",revision)!.execute({},context())).toEqual({output:{version:"a",id:"q"}});
    for (let i = 0; i < 9; i++) { writePlugin(folder,code("x" + i),{version:"3.0." + i}); await until(async () => (await who(s)).version === "x" + i,"reload " + i); }
    // Old copies are cleaned up, the held one stays.
    const copies = () => readdirSync(join(home,".ccc/server/plugins/copies/test.one"));
    await until(() => copies().length <= 8,"clean-up");
    expect(copies()).toContain(revision);
    s.service.release("run:1");
    await s.call("pluginEnable",{plugin:"test.one",enabled:false});
    expect(s.service.get("steps","test.one/s",revision)).toBeUndefined();
});

it("contains a crash, a flood, an endless loop and an ignored cancellation, and stops restarting after repeated crashes", async () => {
    // Not a shorter ping: that also ends a process that a busy computer only starts slowly.
    const s = server({messages:200}), folder = writePlugin(join(home,"one"),reporter("a",`
        const step = (id,effect,execute) => context.register("steps",{id,title:id,effect,input:{},output:{},execute});
        step("crash","write",() => { setTimeout(() => { throw new Error("boom") },5); return new Promise(() => {}); });
        step("exit","read",() => process.exit(3));
        step("loop","read",() => { for (;;); });
        step("flood","read",() => { const go = () => { for (let i = 0; i < 100; i++) context.call("projects.list").catch(() => {}); setImmediate(go); }; go(); return new Promise(() => {}); });
        step("deaf","write",() => new Promise(() => {}));
        step("huge","read",async () => ({output:"x".repeat(2000000)}));
        step("fails","write",async () => { throw Object.assign(new Error("known"),{code:"refused"}); });`));
    await s.connect(folder);
    const run = (id: string, signal?: AbortSignal) => s.service.get("steps","test.one/" + id)!.execute({},context(signal ? {signal} : {})).then(() => undefined,(error: {code: string; message: string}) => error);
    const other = writePlugin(join(home,"two"),reporter("other"),{name:"test.two"});
    await s.connect(other);
    const calm = await who(s,"test.two");
    // An answered error is an outcome. A lost answer of a write is not.
    expect(await run("fails")).toMatchObject({code:"refused",message:"known"});
    expect(await run("huge")).toMatchObject({code:"plugin-error"});
    let before = await who(s);
    expect(await run("crash")).toMatchObject({code:"unconfirmed"});
    expect(await gone(before.pid)).toBe(true);
    expect((await s.find("test.one")).problem).toMatchObject({code:"crashed",message:expect.stringContaining("boom")});
    // The next use waits for the restart.
    before = await who(s);
    const cancel = new AbortController(), deaf = run("deaf",cancel.signal);
    setTimeout(() => cancel.abort(),100);
    expect(await deaf).toMatchObject({code:"unconfirmed"});
    expect(await gone(before.pid)).toBe(true);
    // Its number is free a moment before the server hears of the end.
    await until(async () => (await s.find("test.one")).problem?.code === "cancel-ignored","the reason");
    expect(await who(s,"test.two")).toEqual(calm);
    await s.call("pluginReload",{plugin:"test.one"});
    await until(async () => (await who(s))?.pid,"restart");
    expect(await run("loop")).toMatchObject({code:"hang"});
    await until(async () => (await s.find("test.one")).problem?.code === "hang","hang");
    await s.call("pluginEnable",{plugin:"test.one",enabled:false});
    await s.call("pluginEnable",{plugin:"test.one",enabled:true});
    expect(await run("flood")).toMatchObject({code:"flood"});
    for (const wait of [1,2]) { await who(s); expect(await run("exit"),"" + wait).toMatchObject({code:"crashed"}); }
    await s.call("pluginReload",{plugin:"test.one"});
    expect(await who(s,"test.two")).toEqual(calm);
});

it("does not take a process that still starts for a hanging one", async () => {
    // Loads much longer than two unanswered signs of life take. Only the time to start is limited.
    const s = server({ping:1000}), folder = writePlugin(join(home,"one"),reporter("a",`for (const end = Date.now() + 2500; Date.now() < end;);`));
    await s.connect(folder);
    expect(await s.find("test.one")).toMatchObject({state:"running"});
    expect((await s.find("test.one")).problem).toBeUndefined();
});

it("starts what the user confirmed again after a start that failed, now and with the next server", async () => {
    const flag = join(home,"fails"), failing = reporter("a").replace("export",`import { existsSync } from "node:fs"; if (existsSync(${JSON.stringify(flag)})) throw new Error("busy");\nexport`);
    const first = server(), folder = writePlugin(join(home,"one"),failing);
    writeFileSync(flag,"");
    await first.call("pluginConnect",{path:folder});
    const {revision,permissions} = (await first.find("test.one")).waiting!;
    expect(await first.call("pluginApprove",{plugin:"test.one",revision,permissions})).toMatchObject({code:"activation-failed"});
    rmSync(flag);
    await until(async () => (await first.find("test.one")).state === "running","another try");
    expect((await first.find("test.one")).problem).toBeUndefined();
    await first.feature.stop?.();
    // The same at the start of a server.
    writeFileSync(flag,"");
    const second = server();
    await second.feature.start?.();
    await until(async () => (await second.find("test.one")).problem?.code === "activation-failed","the failure");
    rmSync(flag);
    await until(async () => (await second.find("test.one")).state === "running","another try");
});

it("keeps a yes when the server ends during the first start", async () => {
    const first = server(), folder = writePlugin(join(home,"one"),reporter("a"));
    await first.call("pluginConnect",{path:folder});
    const {revision} = (await first.find("test.one")).waiting!;
    await first.feature.stop?.();
    // As it was written down before the start.
    stateStore().update(({plugins:[one]}) => { one.versions[0].approved = true; delete one.waiting; });
    const second = server();
    await second.feature.start?.();
    await until(async () => (await second.find("test.one")).state === "running","the confirmed version");
    expect((await second.find("test.one")).active).toBe(revision);
});

it("turns a plugin off after repeated crashes and on again when asked", async () => {
    const s = server(), flag = join(home,"crash");
    const folder = writePlugin(join(home,"one"),reporter("a",`if (require("node:fs").existsSync(${JSON.stringify(flag)})) setTimeout(() => process.exit(9),30);`).replace("export","import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);\nexport"));
    await s.connect(folder);
    const {pid} = await who(s);
    writeFileSync(flag,"");
    process.kill(pid,"SIGKILL");
    await until(async () => (await s.find("test.one")).state === "failed","given up");
    const failed = await s.find("test.one");
    expect(failed).toMatchObject({contributions:[],problem:{code:"crashed",message:expect.stringContaining("종료 코드 9")}});
    rmSync(flag);
    await s.call("pluginEnable",{plugin:"test.one",enabled:true});
    expect(await who(s)).toMatchObject({version:"a"});
    expect(await s.find("test.one")).toMatchObject({state:"running"});
    expect((await s.find("test.one")).problem).toBeUndefined();
});

it("ends a version that never finishes starting, and everything it started itself", async () => {
    const s = server(), pids = join(home,"pids");
    const folder = writePlugin(join(home,"one"),`import { spawn } from "node:child_process"; import { appendFileSync } from "node:fs";
export function activate() { const c = spawn(process.execPath,["-e","setTimeout(() => {},600000)"]); appendFileSync(${JSON.stringify(pids)},process.pid + "\\n" + c.pid + "\\n"); return new Promise(() => {}); }`);
    await expect(s.connect(folder).then(c => c.answer)).resolves.toMatchObject({status:502,code:"activation-timeout"});
    for (const pid of readFileSync(pids,"utf8").trim().split("\n")) expect(await gone(Number(pid))).toBe(true);
    expect(await s.find("test.one")).toMatchObject({state:"failed",contributions:[]});
});

it("refuses to run a changed copy, and an earlier intact version still works", async () => {
    let s = server();
    const folder = writePlugin(join(home,"one"),reporter("a"));
    await s.connect(folder);
    const old = (await s.find("test.one")).active!;
    writePlugin(folder,reporter("b"),{version:"2.0.0"});
    await until(async () => (await who(s)).version === "b","reload");
    const {active} = await s.find("test.one");
    await s.feature.stop?.();
    rmSync(folder,{recursive:true});
    const file = join(home,".ccc/server/plugins/copies/test.one",active!,"main.mjs");
    chmodSync(file,0o600);
    edit(file,t => t + "\n// changed by something else");
    s = server();
    await s.feature.start?.();
    await until(async () => (await s.find("test.one")).problem?.code === "integrity","integrity");
    expect(await s.find("test.one")).toMatchObject({state:"failed",contributions:[]});
    await s.call("pluginRestore",{plugin:"test.one",revision:old});
    expect((await who(s)).version).toBe("a");
});

it("checks each request to the core against the permissions of that version", async () => {
    const s = server(), project = s.projects.open(home).project;
    const raise = vi.fn(() => "notice");
    s.context.services.inbox = {raise,close:vi.fn(),onAnswer:vi.fn()};
    const folder = writePlugin(join(home,"one"),reporter("a",`context.register("steps",{id:"ask",title:"Q",effect:"read",input:{},output:{},execute:async p => ({output:await (async ({operation,input}) => { try { return {value:await context.call(operation,input)}; } catch (e) { return {code:e.code}; } })(p)})});`),
        {permissions:["session.read","notice.write","session.start"]});
    await s.connect(folder);
    const ask = async (operation: string, input?: object) => (await s.ask("test.one","ask",{operation,input})).value;
    expect(await ask("projects.list")).toEqual({code:"permission-denied"});
    expect(await ask("toString")).toEqual({code:"unknown-operation"});
    expect(await ask("sessions.list",{project:project.id})).toEqual({value:[]});
    expect(await ask("sessions.list",{project:randomUUID()})).toEqual({code:"not-found"});
    expect(await ask("sessions.start",{project:project.id,environment:"local",runtime:"shell",requestId:randomUUID(),cwd:"/"})).toEqual({code:"invalid"});
    expect(s.sessions.start).not.toHaveBeenCalled();
    expect(await ask("sessions.start",{project:project.id,environment:"local",runtime:"shell",requestId:randomUUID()})).toEqual({value:{id:"new"}});
    expect(await ask("notices.raise",{key:"k",kind:"completed",title:"끝"})).toEqual({value:{id:"notice"}});
    expect(raise).toHaveBeenCalledWith(expect.objectContaining({key:"plugin:test.one:k",source:{feature:"plugin",id:"test.one"}}));
    // Nothing of the server's own environment reaches the process.
    expect(JSON.stringify(await s.list())).not.toContain("CCC_");
});

it("triggers follow a reload and end when the watcher or the plugin stops", async () => {
    const s = server(), code = (v: string) => reporter(v,`context.register("triggers",{id:"tick",title:"Tick",settings:[],output:{},watch(settings,emit,signal) {
        const timer = setInterval(() => emit({id:"${v}" + Date.now(),data:settings}),20); signal.addEventListener("abort",() => clearInterval(timer)); }});`);
    const folder = writePlugin(join(home,"one"),code("a"),{provides:["steps","triggers"]});
    await s.connect(folder);
    const seen: string[] = [], stop = new AbortController();
    s.service.get("triggers","test.one/tick")!.watch({every:1},event => { seen.push(event.id[0]); expect(event.data).toEqual({every:1}); },stop.signal);
    await until(() => seen.includes("a"),"first event");
    writePlugin(folder,code("b"),{version:"2.0.0",provides:["steps","triggers"]});
    await until(() => seen.includes("b"),"event after reload");
    process.kill((await who(s)).pid,"SIGKILL");
    seen.length = 0;
    await until(() => seen.includes("b"),"event after crash");
    stop.abort();
    seen.length = 0;
    await new Promise(next => setTimeout(next,200));
    expect(seen).toEqual([]);
});

it("a trigger that is registered after the start is watched again after a crash", async () => {
    const s = server(), code = reporter("a",`setTimeout(() => context.register("triggers",{id:"late",title:"Late",settings:[],output:{},watch(settings,emit,signal) {
        const timer = setInterval(() => emit({id:process.pid + "-" + Date.now(),data:{}}),20); signal.addEventListener("abort",() => clearInterval(timer)); }}),400);`);
    await s.connect(writePlugin(join(home,"one"),code,{provides:["steps","triggers"]}));
    const find = () => s.service.get("triggers","test.one/late");
    await until(() => find(),"late registration");
    const seen = new Set<number>(), stop = new AbortController();
    find()!.watch({},event => { seen.add(parseInt(event.id)); },stop.signal);
    const {pid} = await who(s);
    await until(() => seen.has(pid),"event before the crash");
    process.kill(pid,"SIGKILL");
    // The list of the crashed process does not stay.
    await until(() => !find(),"the trigger is not there yet");
    await until(() => find(),"registration after the crash");
    const next = (await who(s)).pid;
    expect(next).not.toBe(pid);
    await until(() => seen.has(next),"event after the crash");
    stop.abort();
    seen.clear();
    await new Promise(done => setTimeout(done,150));
    expect([...seen]).toEqual([]);
});

it("built-in modules use the same registry", async () => {
    const s = server(), handle = vi.fn();
    const remove = s.service.registerBuiltin("ccc.demo","1.0.0",{settings:[{id:"limit",key:"limit",title:"Limit",type:"number",default:3}],sessionListeners:[{id:"demo",events:["session.ended"],handle}]});
    expect(s.service.settings("ccc.demo")).toEqual({limit:3});
    await s.call("pluginSettings",{plugin:"ccc.demo",values:{limit:5},secrets:{}});
    expect(s.service.settings("ccc.demo")).toEqual({limit:5});
    expect(() => s.service.registerBuiltin("ccc.other","1",{sessionListeners:[{id:"demo",events:[],handle}]})).toThrow(/demo/);
    s.events.publish({type:"session.ended",session:"x"});
    await until(() => handle.mock.calls.length === 1,"built-in listener");
    remove();
    s.events.publish({type:"session.ended",session:"x"});
    await new Promise(next => setTimeout(next,20));
    expect(handle).toHaveBeenCalledTimes(1);
    mkdirSync(join(home,"empty"));
    expect(await s.call("pluginConnect",{path:join(home,"empty")})).toMatchObject({status:400,code:"folder-invalid"});
});

it("marks exactly the requests that change nothing, so that an error of CCC there does not say that something may have changed", () => {
    const {actions} = server().feature, reading = Object.entries(actions!).filter(([,a]) => a.reads).map(([name]) => name).sort();
    expect(reading).toEqual(["pluginAsk","pluginAutomations","pluginChoices","pluginContributed","pluginExport","pluginFiles","pluginList","pluginOpen","pluginRead","pluginShare","pluginSkills","pluginViews"]);
});

it("enforces secret validation, preserves setting.required in stateStore v4, counts UTF-8 bytes in packages, ignores case in isLeftOut, and formats missing plugin errors without raw IDs (Batch 9)", async () => {
    const s = server();
    s.service.registerBuiltin("ccc.sec","1.0.0",{settings:[{id:"tok",key:"tok",title:"토큰",type:"secret",required:false}]});
    expect(await s.call("pluginSettings",{plugin:"ccc.sec",values:{},secrets:{tok:""}})).toMatchObject({status:400,code:"invalid"});
    expect(await s.call("pluginSettings",{plugin:"ccc.sec",values:{},secrets:{tok:"a".repeat(8001)}})).toMatchObject({status:400,code:"invalid"});

    // stateStore preserves manifest.settings[].required across persistence.
    const store = stateStore();
    store.update(st => {
        st.plugins.push({id:"req.test",source:{type:"file",name:"r.cccplugin"},enabled:true,projects:"all",follow:true,versions:[{
            revision:"a".repeat(64),at:1,approved:true,ran:true,contributions:[],source:{type:"file",name:"r.cccplugin"},omitted:[],doubtful:[],
            manifest:{name:"req.test",title:"Req",version:"1.0.0",description:"",permissions:[],
                settings:[{key:"tok",title:"토큰",type:"secret",required:false}],provides:[],views:[],state:[],domains:[],skills:[],automations:[],needs:[],servers:{}},
        }]});
    });
    expect(stateStore().read().plugins[0].versions[0].manifest.settings[0].required).toBe(false);

    // isLeftOut matches case-insensitively on Windows paths.
    expect(isLeftOut(".GIT/config")).toBe(true);
    expect(isLeftOut("sub/NODE_MODULES/.BIN/cli")).toBe(true);

    // decodePackage & encodePackage enforce UTF-8 byte length (not UTF-16 code units).
    const utf8OverLimit = "가".repeat(Math.ceil(packageLimit / 3) + 10);
    expect(utf8OverLimit.length).toBeLessThan(packageLimit);
    expect(() => decodePackage(utf8OverLimit)).toThrow(/12MB/);
    const koreanFiles = [
        {path:"payload.bin",bytes:new Uint8Array(9_345_000)},
        ...Array.from({length:500},(_,i) => ({path:"가".repeat(60) + String(i).padStart(4,"0") + ".txt",bytes:new Uint8Array([1])})),
    ];
    // Precondition: UTF-16 code-unit length stays below packageLimit while UTF-8 byte length exceeds packageLimit.
    const roughUtf16 = 123 + Math.ceil(9_345_000 / 3) * 4 + 111 + 500 * 173;
    expect(roughUtf16).toBeLessThan(packageLimit);
    expect(roughUtf16 + 500 * 60 * 2).toBeGreaterThan(packageLimit);
    expect(() => encodePackage(koreanFiles)).toThrow(/12MB/);

    // extendedCommand reports missing runtime/environment without raw <plugin>/<id> and with proper josa.
    const hold = {take:vi.fn()} as never;
    await expect(extendedCommand(undefined,{session:"s",project:"p",checkout:"c",path:home,runtime:"my-plug/agent",environment:"local"},hold))
        .rejects.toThrow("선택한 도구를 제공하는 플러그인이 꺼져 있습니다.");
    await expect(extendedCommand(undefined,{session:"s",project:"p",checkout:"c",path:home,runtime:"shell",environment:"my-plug/env"},hold))
        .rejects.toThrow("선택한 실행 환경을 제공하는 플러그인이 꺼져 있습니다.");
});
