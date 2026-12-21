// Real terminal owner, shells and processes in a temporary HOME. The installed version's answer is a stand-in here;
// scripts/real-tests/system-install.mjs asks real installations.
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import type { Action, FeatureContext } from "../server/presentation/feature.js";
import type { InboxService, NewNotice } from "../server/presentation/services.js";
import { installation, nodeProgram } from "../system/adapters/installation.js";
import type { Readiness } from "../system/domain/update.js";
import { systemFeature } from "../system/presentation/feature.js";
import { ownerClient, type OwnerClient } from "../terminal/adapters/owner-client.js";
import { localShell } from "../terminal/adapters/shell.js";
import { gone, launcher, ownerPid, stopOwner, temporaryHome } from "./helpers/terminal-owner.js";

const local = it.skipIf(process.platform === "win32");
let home: string, owner: OwnerClient;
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
    let ready: Readiness | undefined = {release:"2.0.0",owner:"incompatible"};
    const replace = vi.fn(), raised: NewNotice[] = [], closed: string[] = [], answers: Parameters<InboxService["onAnswer"]>[1][] = [];
    const events = createEvents(Date.now,vi.fn());
    const inbox: InboxService = {raise:notice => { raised.push(notice); return "n"; },close:key => { closed.push(key); },onAnswer:(_feature,handle) => { answers.push(handle); }};
    const context = {projects,owner,events,operations:nativeOperations(),services:{inbox},origin:() => "",report:vi.fn(),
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
        const requestId = randomUUID();
        for (let i = 0; i < 2; i++) await expect(ask("systemRestart",{requestId})).rejects.toMatchObject({code:"held"});
        await expect(ask("systemRestart",{requestId:randomUUID()})).rejects.toMatchObject({details:{reason:"sessions",sessions:live}});
        // Answering the notice asks the same question and explains itself in the Inbox.
        await answers[0]({notice:"n",id:"a",choice:"restart"});
        expect(raised[1]).toMatchObject({key:"system-update",choices:[{id:"restart"}]});
        ready = {release:"2.0.0",owner:"reachable"};
        const id = randomUUID();
        await Promise.all([ask("systemRestart",{requestId:id}),ask("systemRestart",{requestId:id})]);
        await ask("systemRestart",{requestId:id});
        await vi.waitFor(() => expect(replace).toHaveBeenCalled());
        expect(replace).toHaveBeenCalledTimes(1);
        await ask("systemLogin",{on:true});
        expect(login.set).toHaveBeenCalledWith(true);
        expect((await owner.call("list",{project:project.id})).sessions[0].state).toBe("running");
    } finally { await feature.stop?.(); }
},20000);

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
    // The program this server was started with is gone.
    expect(nodeProgram(join(home,"bin"),join(home,"removed/node"))).toBe(join(home,"bin/node"));
});

local("the first process starts each successor and passes one stop on",async () => {
    const server = join(home,"server.mjs"), log = join(home,"log");
    writeFileSync(server,`import fs from "node:fs";
const [mode,parent] = process.argv.slice(2), log = ${JSON.stringify(log)};
fs.appendFileSync(log,mode + (Number(parent) === process.ppid) + "\\n");
if (fs.readFileSync(log,"utf8").split("\\n").length < 4) process.exit(75);
process.on("SIGTERM",() => { fs.appendFileSync(log,"stopped\\n"); process.exit(0); });
setInterval(() => {},1000);
`);
    const supervisor = new URL("../system/adapters/supervisor.ts",import.meta.url).href;
    const first = spawn(process.execPath,["--import",import.meta.resolve("tsx"),"--input-type=module","-e",
        `import {superviseServers} from ${JSON.stringify(supervisor)};process.exit(await superviseServers(${JSON.stringify(server)}));`],{stdio:"ignore"});
    await vi.waitFor(() => expect(readFileSync(log,"utf8")).toBe("servetrue\n".repeat(3)),{timeout:10000});
    await new Promise(next => setTimeout(next,150));
    first.kill("SIGTERM");
    expect((await once(first,"exit"))[0]).toBe(0);
    expect(readFileSync(log,"utf8")).toContain("stopped");
},20000);
