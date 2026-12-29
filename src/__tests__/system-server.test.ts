// Real terminal owner, shells and processes in a temporary HOME. The installed version's answer is a stand-in here;
// scripts/real-tests/system-install.mjs asks real installations.
import { randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import type { Action, FeatureContext } from "../server/presentation/feature.js";
import type { InboxService, NewNotice } from "../server/presentation/services.js";
import { installation, nodeProgram } from "../system/adapters/installation.js";
import type { Readiness } from "../system/domain/update.js";
import { systemFeature } from "../system/presentation/feature.js";
import { ownerClient, ownerWorks } from "../terminal/adapters/owner-client.js";
import { localShell } from "../terminal/adapters/shell.js";
import { gone, launcher, ownerPid, stopOwner, temporaryHome, type OwnerConnection } from "./helpers/terminal-owner.js";
import { startsManyProcesses } from "./helpers/limits.js";

startsManyProcesses();

const local = it.skipIf(process.platform === "win32");
let home: string, owner: OwnerConnection;
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    vi.stubEnv("SHELL","/bin/sh");
    vi.stubEnv("ENV","");
    owner = ownerClient({launcher});
});
afterEach(async () => {
    owner.close();
    await stopOwner(home);
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
const client = randomUUID();
const shell = (project: string, checkout: string) => owner.call("start",{project,client,size:{cols:80,rows:24},label:"Shell",command:localShell(home),
    refs:{checkouts:[checkout],cwdRef:checkout,environment:"local",profile:"default",runtime:"shell"}},true);
function install(version: string) {
    mkdirSync(join(home,"app/dist"),{recursive:true});
    for (const [name,text] of [["package.json",JSON.stringify({version})],["dist/index.js","// " + version]]) {
        rmSync(join(home,"app",name),{force:true});
        writeFileSync(join(home,"app",name),text);
    }
    return join(home,"app/dist/index.js");
}

local("the owner ends on request only when it holds no running session",async () => {
    const session = await shell("p","c"), pid = ownerPid(home)!;
    expect(await owner.call("hello",{})).toMatchObject({protocol:1,pid,release:expect.any(String)});
    await expect(owner.call("retire",{})).rejects.toMatchObject({code:"busy"});
    await owner.call("stop",{project:"p",id:session.id,client});
    await owner.call("retire",{});
    expect(await gone(pid)).toBe(true);
    // Its successor starts as usual.
    await shell("p","c");
    expect(ownerPid(home)).not.toBe(pid);
});

local("shows the server, announces an update and holds it for the session that blocks it",async () => {
    const entry = install("1.0.0"), projects = nativeProjects(), {project,checkout} = projects.open(home);
    let ready: Readiness | undefined = {release:"2.0.0",owner:"incompatible",state:"readable"};
    const replace = vi.fn(), raised: NewNotice[] = [], closed: string[] = [], answers: Parameters<InboxService["onAnswer"]>[1][] = [];
    const events = createEvents(Date.now,vi.fn());
    const inbox: InboxService = {raise:notice => { raised.push(notice); return "n"; },close:key => { closed.push(key); },onAnswer:(_feature,handle) => { answers.push(handle); }};
    const hidden = new Set<string>();
    const names = new Map<string,string>();
    const context = {projects,owner,sessions:{isClosed:(_project: string, id: string) => hidden.has(id),names:() => names},events,operations:nativeOperations(),services:{inbox},origin:() => "",report:vi.fn(),
        server:{id:randomUUID(),release:"1.0.0",startedAt:Date.now(),entry,replace,end:vi.fn()}} as unknown as FeatureContext;
    const login = {state:async () => "off" as const,set:vi.fn(async () => undefined)};
    const feature = systemFeature({login,ready:async () => ready,every:30})(context);
    const ask = (name: string, input: object = {}) => { const {input:schema,run} = (feature.actions as Record<string,Action>)[name]; return run(schema.parse(input) as never) as Promise<never>; };
    await feature.start?.();
    try {
        expect(closed).toEqual(["system-update"]);
        expect(await ask("systemState")).toMatchObject({release:"1.0.0",owner:{state:"absent"},sessions:[],login:"off"});
        const session = await shell(project.id,checkout.id);
        install("2.0.0");
        await vi.waitFor(() => expect(raised).toHaveLength(1));
        expect(events.since(0).events.map(e => [e.type,e.data])).toEqual([["system.update",{version:"2.0.0"}]]);
        const live = [{id:session.id,project:project.id,projectName:project.name,title:"Shell 1"}];
        expect(await ask("systemState")).toMatchObject({release:"1.0.0",update:{version:"2.0.0"},owner:{state:"running"},sessions:live});
        // Called as in the list of the page.
        names.set(session.id,"메뉴판 만들기");
        expect(await ask("systemState")).toMatchObject({sessions:[{...live[0],title:"메뉴판 만들기"}]});
        names.clear();
        // One that the user has just closed needs no decision any more.
        hidden.add(session.id);
        expect(await ask("systemState")).toMatchObject({owner:{state:"running"},sessions:[]});
        hidden.clear();
        const requestId = randomUUID();
        for (let i = 0; i < 2; i++) await expect(ask("systemRestart",{requestId})).rejects.toMatchObject({code:"held"});
        await expect(ask("systemRestart",{requestId:randomUUID()})).rejects.toMatchObject({details:{reason:"sessions",sessions:live}});
        // Answering the notice asks the same question and explains itself in the Inbox.
        await answers[0]({notice:"n",id:"a",choice:"restart"},() => undefined);
        expect(raised[1]).toMatchObject({key:"system-update",choices:[{id:"restart"}]});
        expect(raised[1].text).toContain("- " + project.name + " · Shell 1");
        ready = {release:"1.0.0",owner:"reachable",state:"newer"};
        await expect(ask("systemRestart",{requestId:randomUUID()})).rejects.toMatchObject({details:{reason:"state-newer"}});
        ready = {release:"2.0.0",owner:"reachable",state:"readable"};
        const id = randomUUID();
        await Promise.all([ask("systemRestart",{requestId:id}),ask("systemRestart",{requestId:id})]);
        await ask("systemRestart",{requestId:id});
        await vi.waitFor(() => expect(replace).toHaveBeenCalled());
        expect(replace).toHaveBeenCalledTimes(1);
        await ask("systemLogin",{on:true});
        expect(login.set).toHaveBeenCalledWith(true);
        expect((await owner.call("list",{project:project.id})).sessions[0].state).toBe("running");
    } finally { await feature.stop?.(); }
});

local("reads a changed installation and finds Node.js by a path that outlives its update",() => {
    const entry = install("1.0.0"), before = installation(entry);
    install("1.0.0");
    expect(installation(entry)).toMatchObject({version:"1.0.0"});
    expect(installation(entry)).not.toEqual(before);
    writeFileSync(join(home,"app/package.json"),"{");
    expect(installation(entry)).toBeUndefined();
    mkdirSync(join(home,"bin"));
    symlinkSync(process.execPath,join(home,"bin/node"));
    expect(nodeProgram("relative:/none:" + join(home,"bin"))).toBe(join(home,"bin/node"));
    expect(nodeProgram("/none")).toBe(process.execPath);
    // fnm gives every shell a folder that is gone after the next start of the computer.
    const shell = join(home,"fnm_multishells/1_2/bin");
    mkdirSync(shell,{recursive:true});
    symlinkSync(process.execPath,join(shell,"node"));
    expect(nodeProgram(shell)).toBe(process.execPath);
    // The program this server was started with is gone.
    expect(nodeProgram(join(home,"bin"),join(home,"removed/node"))).toBe(join(home,"bin/node"));
});

local("the first process starts each successor and passes one stop on",async () => {
    const server = join(home,"server.mjs"), log = join(home,"log");
    writeFileSync(server,`import fs from "node:fs";
const [mode,parent] = process.argv.slice(2), log = ${JSON.stringify(log)};
process.on("SIGTERM",() => { fs.appendFileSync(log,"stopped\\n"); process.exit(0); });
fs.appendFileSync(log,mode + (Number(parent) === process.ppid) + "\\n");
if (fs.readFileSync(log,"utf8").split("\\n").length < 4) process.exit(75);
setInterval(() => {},1000);
`);
    const supervisor = new URL("../system/adapters/supervisor.ts",import.meta.url).href;
    const first = spawn(process.execPath,["--import",import.meta.resolve("tsx"),"--input-type=module","-e",
        `import {superviseServers} from ${JSON.stringify(supervisor)};process.exit(await superviseServers(${JSON.stringify(server)}));`],{stdio:"ignore"});
    await vi.waitFor(() => expect(readFileSync(log,"utf8")).toBe("servetrue\n".repeat(3)));
    first.kill("SIGTERM");
    expect((await once(first,"exit"))[0]).toBe(0);
    expect(readFileSync(log,"utf8")).toContain("stopped");
});

local("withdraws the notice when the running version is put back",async () => {
    const entry = install("1.0.0"), folder = join(home,"app"), {stamp} = installation(entry)!;
    const raised: NewNotice[] = [], closed: string[] = [], events = createEvents(Date.now,vi.fn());
    const inbox: InboxService = {raise:notice => { raised.push(notice); return "n"; },close:key => { closed.push(key); },onAnswer:() => {}};
    const feature = systemFeature({ready:async () => undefined,every:30})({projects:nativeProjects(),owner,events,operations:nativeOperations(),services:{inbox},origin:() => "",report:vi.fn(),
        server:{id:randomUUID(),release:"1.0.0",startedAt:Date.now(),entry,replace:vi.fn(),end:vi.fn()}} as unknown as FeatureContext);
    await feature.start?.();
    try {
        // An installer sets the folder aside and moves it back when it fails.
        renameSync(folder,folder + ".old");
        install("2.0.0");
        await vi.waitFor(() => expect(raised).toHaveLength(1));
        expect(closed).toHaveLength(1);
        rmSync(folder,{recursive:true});
        renameSync(folder + ".old",folder);
        expect(installation(entry)!.stamp).toBe(stamp);
        await vi.waitFor(() => expect(closed).toEqual(["system-update","system-update"]));
        expect(events.since(0).events.map(e => e.type)).toEqual(["system.update","system.update"]);
    } finally { await feature.stop?.(); }
});

local("announces an update on the page although the Inbox refuses",async () => {
    const entry = install("1.0.0"), events = createEvents(Date.now,vi.fn()), report = vi.fn();
    const refuse = () => { throw new Error("full"); };
    const feature = systemFeature({ready:async () => undefined,every:30})({projects:nativeProjects(),owner,events,operations:nativeOperations(),services:{inbox:{raise:refuse,close:refuse,onAnswer:() => {}}},
        origin:() => "",report,server:{id:randomUUID(),release:"1.0.0",startedAt:Date.now(),entry,replace:vi.fn(),end:vi.fn()}} as unknown as FeatureContext);
    await feature.start?.();
    try {
        install("2.0.0");
        await vi.waitFor(() => expect(events.since(0).events).toHaveLength(1));
        await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(2));
    } finally { await feature.stop?.(); }
});

local("an owner started from replaced files asks for a restart, one with open terminals does not",async () => {
    // The real owner with another protocol, as after an update that changed it.
    const other = join(home,"other.mjs"), {command,args} = launcher;
    writeFileSync(other,`import {ServerResponse} from "node:http";
const {end} = ServerResponse.prototype;
ServerResponse.prototype.end = function(text) { return end.call(this,String(text).replace('"protocol":1','"protocol":99')); };
await import(${JSON.stringify(pathToFileURL(args.at(-1)!).href)});`);
    const updated = ownerClient({launcher:{command,args:[...args.slice(0,-1),other]}});
    const start = () => updated.call("start",{project:"p",client,size:{cols:80,rows:24},label:"Shell",command:localShell(home),
        refs:{checkouts:["c"],cwdRef:"c",environment:"local",profile:"default",runtime:"shell"}},true);
    try {
        await expect(start()).rejects.toMatchObject({code:"restart-needed"});
        await expect(start()).rejects.toMatchObject({code:"restart-needed"});
        // Another server only knows that it cannot use this owner.
        await expect(owner.call("hello",{})).rejects.toMatchObject({code:"owner-incompatible"});
    } finally { updated.close(); }
});

local("checks that an owner can really open a terminal",async () => {
    expect(await ownerWorks(launcher)).toBe(true);
    expect(existsSync(join(home,".ccc"))).toBe(false);
    mkdirSync(join(home,".ccc/server"),{recursive:true});
    // The folder for temporary files that a server was started with may be gone. The loader of this test needs one, so only the owner sees it.
    const lost = "data:text/javascript,process.env.TMPDIR=" + encodeURIComponent(JSON.stringify(join(home,"removed")));
    expect(await ownerWorks({command:launcher.command,args:[...launcher.args.slice(0,-1),"--import",lost,launcher.args.at(-1)!]})).toBe(true);
    expect(readdirSync(join(home,".ccc/server"))).toEqual([]);
    expect(await ownerWorks({command:launcher.command,args:[join(home,"missing.js")]})).toBe(false);
});

const alone = (command: string, args: string[]) => ownerClient({launcher:{command,args}});
const begin = (client: OwnerConnection) => client.call("start",{project:"p",client:randomUUID(),size:{cols:80,rows:24},label:"Shell",command:localShell(home),
    refs:{checkouts:["c"],cwdRef:"c",environment:"local",profile:"default",runtime:"shell"}},true);
local("an owner that took long to load still waits for its first request",async () => {
    // macOS examines a newly installed library when it is loaded first. Here only the clock moves on.
    const slow = join(home,"slow.mjs"), {command,args} = launcher;
    writeFileSync(slow,`const {dlopen} = process, {now} = Date;
process.dlopen = function(...given) { Date.now = () => now() + 7000; return dlopen.apply(this,given); };`);
    const child = spawn(command,["--import",slow,...args],{stdio:"ignore"});
    try {
        await vi.waitFor(() => expect(ownerPid(home)).toBe(child.pid),{interval:5});
        await new Promise(next => setTimeout(next,2500));
        expect(child.exitCode).toBeNull();
    } finally { child.kill("SIGTERM"); }
});

local("starts the owner again if its process ended without one, but not forever",async () => {
    const once = join(home,"once.mjs"), tries = join(home,"tries"), {command,args} = launcher;
    writeFileSync(once,`import {appendFileSync,readFileSync} from "node:fs";
appendFileSync(${JSON.stringify(tries)},"x");
if (readFileSync(${JSON.stringify(tries)},"utf8").length < 2) process.exit(0);
await import(${JSON.stringify(pathToFileURL(args.at(-1)!).href)});`);
    const client = alone(command,[...args.slice(0,-1),once]);
    try { expect(await begin(client)).toMatchObject({state:"running"}); } finally { client.close(); }
    await stopOwner(home);
    writeFileSync(once,`import {appendFileSync} from "node:fs"; appendFileSync(${JSON.stringify(tries)},"x"); process.exit(1);`);
    writeFileSync(tries,"");
    const broken = alone(command,[once]);
    try { await expect(begin(broken)).rejects.toMatchObject({code:"owner-not-started"}); } finally { broken.close(); }
    expect(readFileSync(tries,"utf8")).toBe("xxx");
    // An installer replaced the program meanwhile, or has just removed it.
    const program = readFileSync(once), replaced = alone(command,[once]);
    try {
        rmSync(once);
        await expect(begin(replaced)).rejects.toMatchObject({code:"restart-needed"});
        writeFileSync(once,program);
        writeFileSync(once + ".new",program);
        renameSync(once + ".new",once);
        await expect(begin(replaced)).rejects.toMatchObject({code:"restart-needed"});
        expect(readFileSync(tries,"utf8")).toBe("xxxxxx");
    } finally { replaced.close(); }
    // Node.js was updated and its old folder removed.
    const removed = alone(join(home,"removed/node"),[once]);
    try { await expect(begin(removed)).rejects.toMatchObject({code:"restart-needed"}); } finally { removed.close(); }
});

it.runIf(process.platform === "linux")("says that the terminal library is missing if npm did not compile it, and works once it did",async () => {
    const library = join(home,"node-pty"), from = dirname(dirname(createRequire(import.meta.url).resolve("node-pty"))), use = join(home,"use.mjs"), {command,args} = launcher;
    for (const part of ["package.json","lib"]) cpSync(join(from,part),join(library,part),{recursive:true});
    writeFileSync(use,`import Module from "node:module";
const {_resolveFilename} = Module;
Module._resolveFilename = function(name,...rest) { return _resolveFilename.call(this,name.replace(/^node-pty(?=\\/|$)/,${JSON.stringify(library)}),...rest); };`);
    const client = alone(command,["--import",use,...args]), file = join(home,".ccc/server/pty/owner.log");
    try {
        await expect(begin(client)).rejects.toMatchObject({code:"owner-library-missing",details:{file}});
        expect(readFileSync(file,"utf8")).toContain("npm install -g --allow-scripts=node-pty claude-code-container");
        // The same server goes on after the repair.
        cpSync(join(from,"build/Release"),join(library,"build/Release"),{recursive:true});
        expect(await begin(client)).toMatchObject({state:"running"});
    } finally { client.close(); }
});

it.runIf(process.platform === "darwin")("a running owner opens terminals although an update replaced or moved the program of node-pty",async () => {
    // Only this owner gets the copy of node-pty that the test damages.
    const library = join(home,"node-pty"), from = dirname(dirname(createRequire(import.meta.url).resolve("node-pty"))), use = join(home,"use.mjs"), {command,args} = launcher;
    for (const part of ["package.json","lib","prebuilds/darwin-" + process.arch,"build/Release"]) if (existsSync(join(from,part))) cpSync(join(from,part),join(library,part),{recursive:true});
    writeFileSync(use,`import Module from "node:module";
const {_resolveFilename} = Module;
Module._resolveFilename = function(name,...rest) { return _resolveFilename.call(this,name.replace(/^node-pty(?=\\/|$)/,${JSON.stringify(library)}),...rest); };`);
    const helper = [join(library,"build/Release/spawn-helper"),join(library,"prebuilds/darwin-" + process.arch,"spawn-helper")].find(existsSync)!;
    chmodSync(helper,0o644); // as npm unpacks it
    const copied = {command,args:["--import",use,...args]}, client = alone(command,copied.args), kept = join(home,".ccc/server/pty/spawn-helper");
    try {
        expect(await ownerWorks(copied)).toBe(true);
        const first = await begin(client), holder = ownerPid(home);
        const opens = async () => {
            const {id} = await begin(client);
            expect(await client.call("settled",{project:"p",id,wait:300})).toEqual({state:"running"});
        };
        writeFileSync(helper,"another version");
        await opens();
        renameSync(library,library + ".old");
        await opens();
        rmSync(kept);
        await opens();
        expect(ownerPid(home)).toBe(holder);
        expect((await client.call("list",{project:"p"})).sessions.find(s => s.id === first.id)?.state).toBe("running");
        expect(await ownerWorks(copied)).toBe(false);
    } finally { client.close(); }
    await stopOwner(home);
    expect(existsSync(kept)).toBe(false);
});

/** A server process that is replaced at once. It prints what replaceServer decided. */
function replacement(parent: string, stopped: boolean) {
    const supervisor = new URL("../system/adapters/supervisor.ts",import.meta.url).href, next = join(home,"next.mjs");
    writeFileSync(next,"process.exit(7);");
    return `import {replaceServer} from ${JSON.stringify(supervisor)};
let stopped = false;
const code = await replaceServer({stop:async () => { stopped = ${stopped}; },stopped:() => stopped},${JSON.stringify(next)},${parent});
console.log(code);process.exit(0);`;
}
local.each([["its parent lives","process.ppid",false,"75"],["its parent is gone","process.ppid + 1",false,"7"],["it was the first server","undefined",false,"7"],
    ["the user stopped it meanwhile","process.ppid",true,"0"],["the user stopped the first server meanwhile","undefined",true,"0"]])("hands over correctly if %s",(_name,parent,stopped,expected) => {
    const out = execFileSync(process.execPath,["--import",import.meta.resolve("tsx"),"--input-type=module","-e",replacement(parent,stopped)],{encoding:"utf8",timeout:120000});
    expect(out.trim()).toBe(expected);
});
