// Programs that a running server starts after its installed files were replaced.
// scripts/real-tests/system-install.mjs replaces them for real.
import { systemFolders } from "./helpers/programs.js";
import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { coordinator } from "../agent/adapters/server.js";
import { sandbox } from "../automation/adapters/sandbox.js";
import { environmentFeature } from "../environment/presentation/feature.js";
import { encodePackage, readFolder } from "../plugin/adapters/copies.js";
import { nativeProjects } from "../project/composition/native.js";
import { ServerError } from "../server/adapters/errors.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import { createSessions, type SessionPorts } from "../server/composition/sessions.js";
import type { Action, FeatureContext } from "../server/presentation/feature.js";
import * as helpers from "../system/adapters/helpers.js";
import { helperProtocols } from "../system/domain/helpers.js";
import { TerminalError } from "../terminal/domain/session.js";
import { serverWith, until, writePlugin } from "./helpers/plugins.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

const guarded = vi.hoisted(() => ({refused:[] as string[],asked:[] as string[]}));
vi.mock("../system/adapters/helpers.js",async original => ({...await original<typeof helpers>(),async requireHelper(name: string) {
    guarded.asked.push(name);
    if (guarded.refused.includes(name)) throw new ServerError("restart-needed","다시 시작하세요.");
}}));
// Whether the CLIs are installed on this computer makes no difference here.
vi.mock("../tool/adapters/local.js",async original => ({...await original<typeof import("../tool/adapters/local.js")>(),
    startOf:async () => ({file:process.execPath,args:[]})}));

let home: string;
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    guarded.refused = [];
    guarded.asked = [];
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true,maxRetries:5}); });

it("refuses only the programs that an installed version changed incompatibly",async () => {
    const file = join(home,"helpers.js"), install = (protocols: object) => { rmSync(file,{force:true}); writeFileSync(file,"export const helperProtocols = " + JSON.stringify(protocols) + ";"); };
    writeFileSync(join(home,"package.json"),'{"type":"module"}');
    install(helperProtocols);
    const need = helpers.helperGuard(file), refused = {code:"restart-needed",message:expect.stringContaining("서버를 다시 시작")};
    await need("plugin");
    install({...helperProtocols,later:7});
    await need("plugin");
    install({...helperProtocols,plugin:helperProtocols.plugin + 1});
    await expect(need("plugin")).rejects.toMatchObject(refused);
    await need("environment");
    // An installer removes the old files first. Later versions may have no such program.
    renameSync(file,file + ".old");
    await expect(need("environment")).rejects.toMatchObject(refused);
    writeFileSync(file,"export {};");
    await expect(need("session")).rejects.toMatchObject(refused);
    writeFileSync(file,"not code");
    await expect(need("session")).rejects.toMatchObject(refused);
    // The running version was put back.
    install(helperProtocols);
    await need("session");
    await expect(helpers.helperGuard(file,join(home,"removed/node"))("session")).rejects.toMatchObject(refused);
});

it("a plugin that ended asks for the restart instead of starting again and again",async () => {
    const s = serverWith();
    try {
        await s.connect(writePlugin(join(home,"one"),`export function activate(context) { context.register("steps",{id:"who",title:"Q",effect:"read",input:{},output:{},execute:async p => ({output:await (async () => ({pid:process.pid}))(p)})}); }`));
        const ask = () => s.ask("test.one","who");
        const {pid} = (await ask()).value as {pid: number};
        guarded.refused = ["plugin"];
        guarded.asked = [];
        process.kill(pid,"SIGKILL");
        await until(async () => (await s.find("test.one")).problem?.code === "restart-needed","reason");
        await new Promise(next => setTimeout(next,600)); // longer than the first two waits
        expect(guarded.asked).toEqual(["plugin"]);
        for (let i = 0; i < 4; i++) expect(await ask()).toMatchObject({code:"restart-needed",message:"다시 시작하세요."});
        // Nothing was given up: it works as soon as the files fit again.
        guarded.refused = [];
        expect((await ask()).value).toMatchObject({pid:expect.any(Number)});
    } finally { await s.feature.stop?.(); }
});

const versioned = (version: string) => `export function activate(context) { context.register("steps",{id:"version",title:"Q",effect:"read",input:{},output:{},execute:async p => ({output:await (async () => ${JSON.stringify(version)})(p)})}); }`;
it("a version confirmed before the restart runs after it",async () => {
    const folder = join(home,"one"), answers = (s: ReturnType<typeof serverWith>, version: string) => until(async () => (await s.ask("test.one","version")).value === version,version);
    async function restart(s: ReturnType<typeof serverWith>) {
        await s.feature.stop?.();
        const next = serverWith();
        await next.feature.start?.();
        return next;
    }
    async function confirm(s: ReturnType<typeof serverWith>, version: string) {
        const upload = randomUUID(), data = encodePackage((await readFolder(writePlugin(folder,versioned(version),{version}))).files);
        await s.call("pluginUpload",{upload,index:0,data});
        const {plugins:[{waiting}]} = await s.call("pluginInstallFile",{upload,name:"one.cccplugin"});
        expect(await s.call("pluginApprove",{plugin:"test.one",revision:waiting!.revision,permissions:[]})).toMatchObject({status:409,code:"restart-needed"});
    }
    let s = serverWith();
    try {
        guarded.refused = ["plugin"];
        await confirm(s,"1.0.0");
        expect(await s.find("test.one")).toMatchObject({state:"failed",problem:{code:"restart-needed"}});
        // This restart did not help yet, so the next one tries again.
        guarded.asked = [];
        s = await restart(s);
        await until(() => guarded.asked.length,"another try");
        guarded.refused = [];
        s = await restart(s);
        await answers(s,"1.0.0");
        expect((await s.find("test.one")).problem).toBeUndefined();
        // The same for a newer version of a plugin that runs.
        guarded.refused = ["plugin"];
        await confirm(s,"2.0.0");
        await answers(s,"1.0.0");
        guarded.refused = [];
        s = await restart(s);
        await answers(s,"2.0.0");
        // Turned off meanwhile: it waits until the user turns it on.
        guarded.refused = ["plugin"];
        await confirm(s,"3.0.0");
        await s.call("pluginEnable",{plugin:"test.one",enabled:false});
        guarded.refused = [];
        s = await restart(s);
        expect((await s.find("test.one")).state).toBe("disabled");
        await s.call("pluginEnable",{plugin:"test.one",enabled:true});
        await answers(s,"3.0.0");
        // A return to an earlier version is the later decision.
        guarded.refused = ["plugin"];
        await confirm(s,"4.0.0");
        guarded.refused = [];
        const old = (await s.find("test.one")).versions.find(v => v.version === "2.0.0")!;
        await s.call("pluginRestore",{plugin:"test.one",revision:old.revision});
        s = await restart(s);
        await answers(s,"2.0.0");
    } finally { await s.feature.stop?.(); }
});

it("a return to an earlier version that waits for the restart is not undone by the folder",async () => {
    const folder = writePlugin(join(home,"one"),versioned("1.0.0"));
    const answers = async (s: ReturnType<typeof serverWith>) => (await s.ask("test.one","version")).value;
    let s = serverWith();
    try {
        await s.connect(folder);
        const {active:first} = await s.find("test.one");
        writePlugin(folder,versioned("2.0.0"),{version:"2.0.0"});
        await until(async () => await answers(s) === "2.0.0","second version");
        guarded.refused = ["plugin"];
        expect(await s.call("pluginRestore",{plugin:"test.one",revision:first})).toMatchObject({status:409,code:"restart-needed"});
        expect(await answers(s)).toBe("2.0.0");
        guarded.refused = [];
        await s.feature.stop?.();
        s = serverWith();
        await s.feature.start?.();
        await until(async () => await answers(s) === "1.0.0","return");
        await new Promise(next => setTimeout(next,2500)); // longer than the first look at the folder
        expect(await answers(s)).toBe("1.0.0");
        expect(await s.find("test.one")).toMatchObject({active:first,follow:false});
        // Asked for by the user, the folder counts again.
        await s.call("pluginReload",{plugin:"test.one"});
        expect(await answers(s)).toBe("2.0.0");
    } finally { await s.feature.stop?.(); }
});

it("the container process is not asked and nothing is recorded",async () => {
    mkdirSync(join(home,"app"));
    const projects = nativeProjects(), project = projects.open(join(home,"app")).project.id, started = join(home,"started");
    writeFileSync(join(home,"worker.mjs"),`import {writeFileSync} from "node:fs"; writeFileSync(${JSON.stringify(started)},""); console.log('{"state":"none","claims":[]}');`);
    const feature = environmentFeature({command:process.execPath,args:[join(home,"worker.mjs")]})({projects,sessions:{list:async () => ({sessions:[]})},events:createEvents(Date.now,vi.fn()),
        operations:nativeOperations(),services:{},origin:() => "",report:vi.fn()} as unknown as FeatureContext);
    const ask = (name: string, input: object) => { const {input:schema,run} = (feature.actions as Record<string,Action>)[name]; return Promise.resolve().then(() => run(schema.parse(input) as never)); };
    guarded.refused = ["environment"];
    await expect(ask("environmentState",{project})).rejects.toMatchObject({code:"restart-needed"});
    await expect(ask("environmentPrepare",{project,requestId:randomUUID()})).rejects.toMatchObject({code:"restart-needed"});
    expect(await ask("environmentOperation",{project})).toEqual({operation:null});
    expect(() => renameSync(started,started)).toThrow();
    guarded.refused = [];
    expect(await ask("environmentState",{project})).toMatchObject({container:{state:"none"}});
    await feature.stop?.();
});

it("an agent in Docker is refused before it exists, a local one is not affected",async () => {
    mkdirSync(join(home,"app"));
    const projects = nativeProjects(), {id} = projects.open(join(home,"app")).project;
    const host = vi.fn(async () => { throw new ServerError("older-server",""); });
    const owner = {call:async () => { throw new TerminalError("owner-absent",""); },leftovers:() => []} as unknown as SessionPorts["owner"];
    const sessions = createSessions({projects,owner,entry:"/ccc/index.js",hosted:() => undefined,host});
    const start = (environment: "local" | "docker") => sessions.start({project:id,environment,runtime:"claude",origin:"user",client:randomUUID(),cols:80,rows:24,requestId:randomUUID()});
    mkdirSync(join(home,"bin"));
    writeFileSync(join(home,"bin",process.platform === "win32" ? "claude.exe" : "claude"),"",{mode:0o755});
    vi.stubEnv("PATH",join(home,"bin") + systemFolders);
    guarded.refused = ["session"];
    await expect(start("docker")).rejects.toMatchObject({code:"restart-needed"});
    expect(host).not.toHaveBeenCalled();
    await expect(start("local")).rejects.toMatchObject({code:"older-server"});
});

it("an agent whose terminal was refused leaves no session, however often it is tried",async () => {
    mkdirSync(join(home,"app"));
    mkdirSync(join(home,"bin"));
    writeFileSync(join(home,"bin/claude"),"#!/bin/sh\n",{mode:0o755});
    vi.stubEnv("PATH",join(home,"bin") + systemFolders);
    const projects = nativeProjects(), {id} = projects.open(join(home,"app")).project, agents = coordinator(() => () => {});
    let code: "restart-needed" | "unconfirmed" = "restart-needed";
    const owner = {call:async (method: string) => { throw new TerminalError(method === "start" ? code : method === "opened" ? "owner-unresponsive" : "owner-absent",""); },leftovers:() => []} as unknown as SessionPorts["owner"];
    const hosted = {coordinator:agents,port:1,watch:vi.fn()}, sessions = createSessions({projects,owner,entry:"/ccc/index.js",hosted:() => hosted,host:async () => hosted});
    const start = () => sessions.start({project:id,environment:"local",runtime:"claude",origin:"user",client:randomUUID(),cols:80,rows:24,requestId:randomUUID()});
    try {
        for (let i = 0; i < 3; i++) await expect(start()).rejects.toMatchObject({code});
        expect((await sessions.list(id)).sessions).toEqual([]);
        // Without an answer the terminal may exist.
        code = "unconfirmed";
        await expect(start()).rejects.toMatchObject({code});
        expect((await sessions.list(id)).sessions).toMatchObject([{state:"unknown"}]);
    } finally { agents.shutdown(); }
});

it("a code step uses no installed file, and says when Node.js itself was removed",async () => {
    const run = () => sandbox().run({source:"export default async () => ({ok:true})",input:{},event:{},now:0,signal:new AbortController().signal,call:async () => ({})} as never);
    expect(await run()).toEqual({ok:true});
    expect(guarded.asked).toEqual([]);
    const real = process.execPath;
    try {
        process.execPath = join(home,"removed/node");
        expect(run).toThrow(expect.objectContaining({code:"restart-needed"}));
    } finally { process.execPath = real; }
});
