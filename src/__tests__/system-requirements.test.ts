// The requirements of doc/server/REQ__access-and-data.md that no test of a single area covers.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { once } from "node:events";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { coordinator } from "../agent/adapters/server.js";
import { visualEditor } from "../../web/automation/editor.js";
import type { Catalog, Definition } from "../../web/automation/model.js";
import { notes } from "../../web/sessions/create.js";
import { builtinSteps } from "../automation/adapters/steps.js";
import { noted } from "../failure/adapters/incidents.js";
import { nativeProjects } from "../project/composition/native.js";
import { ServerError } from "../server/adapters/errors.js";
import { jsonStore } from "../server/adapters/json-store.js";
import { agentHosts } from "../server/composition/agent-hosts.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { ownerDirectory, preparePrivateDirectory, showLife } from "../terminal/adapters/state.js";
import { terminalSessions } from "../terminal/application/sessions.js";
import type { TerminalHost } from "../terminal/ports/host.js";
import { startPage } from "../web/presentation/server.js";
import { serverWith, writeExtension } from "./helpers/extensions.js";
import { inPage, standInPage } from "./helpers/page-elements.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

const repository = fileURLToPath(new URL("../../",import.meta.url));
const local = it.skipIf(process.platform === "win32");
const mode = (path: string) => statSync(path).mode & 0o777;
let home: string;
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});

it("listens on loopback only, for the page and for agents", async () => {
    const page = await startPage({assets:{} as never}), server = createServer(), projects = nativeProjects();
    const folder = join(home,"project");
    mkdirSync(folder);
    projects.open(folder);
    const coordinator = {server,admin:"a".repeat(64),registry:{saved:() => []},external:() => [],silent:() => [],save:() => undefined,detach:() => undefined};
    const hosts = agentHosts({projects,owner:{} as never,client:randomUUID(),sessions:() => ({list:async () => ({sessions:[]})}) as never,
        inbox:() => undefined,coordinate:() => coordinator as never,report:error => { throw error; }});
    try {
        await hosts.refresh();
        for (const each of [page.server,server]) expect((each.address() as AddressInfo).address).toBe("127.0.0.1");
    } finally {
        hosts.close();
        server.close();
        page.server.close();
    }
});

it("answers agents only under the two names it gives them, with a key and without an Origin", async () => {
    const agents = coordinator(() => () => undefined);
    agents.server.listen(0,"127.0.0.1");
    await once(agents.server,"listening");
    const {port} = agents.server.address() as AddressInfo;
    const ask = (headers: Record<string,string>) => new Promise(done => request({port,host:"127.0.0.1",path:"/list",method:"POST",
        headers:{Authorization:"Bearer " + agents.admin,...headers}},res => { res.resume(); done(res.statusCode); }).end("{}"));
    try {
        for (const name of ["127.0.0.1","host.docker.internal"]) expect(await ask({Host:name + ":" + port}),name).toBe(200);
        const wrong: Record<string,string>[] = [{Host:"example.com:" + port},{Host:"127.0.0.1:1"},{Origin:"http://127.0.0.1:" + port},
            {Authorization:"Bearer x"}];
        for (const headers of wrong) expect(await ask(headers),JSON.stringify(headers)).toBe(403);
    } finally { agents.shutdown(); }
});

local("creates its folders and state files for this user only, whichever comes first", () => {
    preparePrivateDirectory(ownerDirectory());
    for (const path of [".ccc",".ccc/server",".ccc/server/pty"]) expect(mode(join(home,path)),path).toBe(0o700);
    rmSync(join(home,".ccc"),{recursive:true});
    showLife("server",{pid:process.pid,startedAt:"now"} as never);
    for (const path of [".ccc",".ccc/run"]) expect(mode(join(home,path)),path).toBe(0o700);
    expect(mode(join(home,".ccc/run/server.alive.json"))).toBe(0o600);
    rmSync(join(home,".ccc"),{recursive:true});
    jsonStore<string[]>({file:"example/records.json",version:1,schema:z.array(z.string()),initial:() => []}).update(list => { list.push("x"); });
    for (const path of [".ccc",".ccc/server",".ccc/server/example"]) expect(mode(join(home,path)),path).toBe(0o700);
    expect(mode(join(home,".ccc/server/example/records.json"))).toBe(0o600);
});

it("logs a failure of background work without its message, which can hold foreign text", () => {
    const lines: string[] = [], ports = {now:() => new Date(0),number:() => "",log:(line: string) => { lines.push(line); }};
    let broken: unknown;
    try { JSON.parse("private-text"); } catch (error) { broken = error; }
    noted("Background work",broken,ports);
    noted("Background work",new ServerError("state-unreadable","private-text",{file:"/private-text"}),ports);
    noted("Background work","private-text",ports);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^1970-01-01T00:00:00.000Z Background work: SyntaxError\n {4}.*__tests__\/system-requirements\.test\.ts:/);
    expect(lines[1]).toContain("ServerError state-unreadable");
    expect(lines.join()).not.toContain("private-text");
});

it("answers with exactly the documented fields of a session", async () => {
    const shell = {pid:7,started:"private",write:() => undefined,resize:() => undefined,kill:async () => true};
    const host: TerminalHost = {id:randomUUID,now:() => 1,open:() => shell,
        reclaim:async () => true,survivor:() => "alive",timeout:() => () => undefined,changed:() => undefined,requests:{has:() => false,add:() => undefined}};
    const sessions = terminalSessions(host), project = randomUUID();
    const command = {file:"sh",args:["private"],cwd:"/p",env:{KEY:"private"},mode:"pty" as const,cleanup:{file:"docker",args:["private"]}};
    const refs = {checkouts:[],cwdRef:"c",environment:"docker",profile:"default",runtime:"shell"};
    const started = await sessions.start({project,client:randomUUID(),size:{cols:80,rows:24},command,refs,label:"Shell",requestId:randomUUID()});
    for (const answer of [started,sessions.list(project).sessions[0]]) {
        expect(Object.keys(answer).sort()).toEqual(["cols","completed","createdAt","cwd","exited",
            "id","mode","pid","project","refs","requestId","rows","state","title"]);
        expect(JSON.stringify(answer)).not.toContain("private");
    }
});

it("gives an extension only the documented variables", async () => {
    for (const name of ["GITHUB_EXAMPLE","CCC_EXAMPLE","SSH_AUTH_SOCK","NODE_OPTIONS"]) vi.stubEnv(name,name === "NODE_OPTIONS" ? "--no-warnings" : "private");
    vi.stubEnv("https_proxy","http://127.0.0.1:9");
    const s = serverWith(), folder = writeExtension(join(home,"one"),`export function activate(context) {
        context.register("queries",{id:"names",run:async () => Object.keys(process.env)});
    }`);
    try {
        await s.connect(folder);
        const answer = await s.call("extensionQuery",{extension:"test.one",query:"names"}) as object as {value: string[]}, names = answer.value;
        const guide = readFileSync(join(repository,"doc/extension/GUIDE__extensions.md"),"utf8");
        const line = guide.split("\n").find(text => text.startsWith("- The process gets only these environment variables"))!;
        const documented = [...line.matchAll(/`([\w*]+)`/g)].map(([,name]) => new RegExp("^" + name.replace("*",".+") + "$","i"));
        expect(names).toEqual(expect.arrayContaining(["PATH","HOME","https_proxy"]));
        // macOS itself adds the last one to every process.
        expect(names.filter(name => !documented.some(known => known.test(name)) && name !== "__CF_USER_TEXT_ENCODING")).toEqual([]);
    } finally { await s.feature.stop?.(); }
});

it("names every state file and what it holds in the document", () => {
    const sources = readdirSync(join(repository,"src"),{recursive:true,encoding:"utf8"}).filter(name => name.endsWith(".ts") && !name.startsWith("__tests__"));
    const stores = /jsonStore(?:<.*>)?\(\{\s*file:"([^"]+)"/g;
    const files = sources.flatMap(name => [...readFileSync(join(repository,"src",name),"utf8").matchAll(stores)].map(([,file]) => file));
    const document = readFileSync(join(repository,"doc/server/REQ__access-and-data.md"),"utf8");
    expect(files.length).toBeGreaterThan(15);
    expect(files.filter(file => !document.includes("`" + file + "`"))).toEqual([]);
});

it("says where something runs with all rights of the user", () => {
    expect(notes.local).toMatch(/사용자 권한 전체.*제한할 수 없습니다/);
    expect(notes.extension).toContain("사용자 권한");
    standInPage();
    vi.stubGlobal("requestAnimationFrame",() => 0);
    const steps = builtinSteps({projects:{},sessions:{},services:{},report:() => undefined} as unknown as FeatureContext,() => undefined);
    for (const type of ["session.start","session.delegate"]) {
        const root = document.createElement("div");
        const step = {id:"one",type,input:{runtime:"claude",environment:"local"}};
        const definition = {trigger:{type:"manual",settings:{}},steps:[step],limit:3} as unknown as Definition;
        visualEditor(root,definition,{catalog:{operations:steps,events:[],triggers:[]} as unknown as Catalog,
            choices:{checkouts:[],repositories:[],profiles:[],accounts:[]} as never,
            problems:[],formats:new Map(),changed:() => undefined});
        expect(inPage(root).textContent,type).toMatch(/사용자 권한 전체.*제한할 수 없습니다/);
    }
});
