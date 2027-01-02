// The requirements of doc/server/REQ__access-and-data.md that no test of a single area covers.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import ts from "typescript";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { queueFile } from "../agent/adapters/queue-file.js";
import { coordinator } from "../agent/adapters/server.js";
import { visualEditor } from "../../web/automation/editor.js";
import type { Catalog, Definition } from "../../web/automation/model.js";
import { notes } from "../../web/sessions/create.js";
import { builtinSteps } from "../automation/adapters/steps.js";
import { allowHostSocket, hostSocketAllowed } from "../docker-access.js";
import { noted, reporter } from "../failure/adapters/incidents.js";
import { environment } from "../plugin/adapters/process.js";
import { drives } from "../project/adapters/drives.js";
import { nativeProjects } from "../project/composition/native.js";
import { protectShell } from "../server/adapters/environments.js";
import { ServerError } from "../server/adapters/errors.js";
import { jsonStore } from "../server/adapters/json-store.js";
import { agentsDirectory, coordinatorIsPublished } from "../server/adapters/state.js";
import { agentHosts } from "../server/composition/agent-hosts.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { ownerDirectory, preparePrivateDirectory, showLife } from "../terminal/adapters/state.js";
import { terminalSessions } from "../terminal/application/sessions.js";
import type { TerminalHost } from "../terminal/ports/host.js";
import { startPage } from "../web/presentation/server.js";
import { serverWith, writePlugin } from "./helpers/plugins.js";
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
    preparePrivateDirectory(agentsDirectory());
    const coordinator = {server,admin:"a".repeat(64),registry:{saved:() => [],reconcile:() => undefined},said:{prune:() => undefined},external:() => [],silent:() => [],save:() => undefined,detach:() => undefined};
    const hosts = agentHosts({projects,owner:{} as never,client:randomUUID(),sessions:() => ({list:async () => ({sessions:[]})}) as never,
        inbox:() => undefined,coordinate:() => coordinator as never,report:error => { throw error; }});
    try {
        await hosts.refresh();
        for (const each of [page.server,server]) expect((each.address() as AddressInfo).address).toBe("127.0.0.1");
        // While the drive of its folder is away, an agent there still finds its address, although another folder is there.
        const [{id}] = projects.list(), other = join(home,"other");
        mkdirSync(other);
        projects.connect(id,other);
        const away = vi.spyOn(drives,"isAway").mockImplementation(path => path === folder);
        await hosts.refresh();
        away.mockRestore();
        expect([folder,other].map(path => coordinatorIsPublished(path,coordinator.admin))).toEqual([true,false]);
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

it("logs nothing about background work that is refused because the server ends", () => {
    const lines: string[] = [], ports = {now:() => new Date(0),number:() => "",log:(line: string) => { lines.push(line); }};
    let ends = false;
    const report = reporter(() => ends,ports);
    report(new ServerError("closing","x"));
    expect(lines).toHaveLength(1);
    ends = true;
    report(new ServerError("closing","x"));
    expect(lines).toHaveLength(1);
    report(new TypeError("x"));
    report(undefined);
    expect(lines).toHaveLength(3);
});

it("logs nothing about a helper that the same Ctrl+C has ended as the server", () => {
    const lines: string[] = [], ports = {now:() => new Date(0),number:() => "",log:(line: string) => { lines.push(line); }};
    let ends = false;
    const report = reporter(() => ends,ports), ended = Object.assign(new Error("Command failed"),{code:null,signal:"SIGINT"});
    report(ended);
    expect(lines).toHaveLength(1);
    ends = true;
    report(ended);
    report(Object.assign(new Error("Command failed"),{code:0xC000013A,signal:null}));
    expect(lines).toHaveLength(1);
    report(Object.assign(new Error("Command failed"),{code:1,signal:null}));
    expect(lines).toHaveLength(2);
});

it("logs that waiting messages were lost, without their text", () => {
    const project = randomUUID(), lines: string[] = [];
    const ports = {now:() => new Date(0),number:() => "",log:(line: string) => { lines.push(line); }};
    const queue = queueFile(project,error => noted("Background work",error,ports));
    queue.keep([{id:"one",text:"private-text"}]);
    writeFileSync(join(home,".ccc/server/messages",project + ".json"),"{private-text");
    expect(queue.read()).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("Background work: CccError messages-unreadable");
    expect(lines[0]).not.toContain("private-text");
});

it("logs that the guard of a container did not start, without the path of the program", async () => {
    const log = vi.spyOn(console,"error").mockImplementation(() => undefined);
    const program = process.execPath;
    process.execPath = join(home,"private-folder/node");
    try {
        await protectShell(home,undefined,process.pid,randomUUID());
        await vi.waitFor(() => expect(log).toHaveBeenCalled());
    } finally { process.execPath = program; }
    expect(log.mock.calls.flat().join()).toMatch(/A container may keep running after its shell: Error ENOENT/);
    expect(log.mock.calls.flat().join()).not.toContain("private-folder");
});

it("gives a new container the Docker socket only for the one documented value", () => {
    for (const value of [undefined,"","0","true"]) {
        vi.stubEnv("CCC_DOCKER_SOCKET",value);
        expect(hostSocketAllowed("/work/none"),String(value)).toBe(false);
    }
    vi.stubEnv("CCC_DOCKER_SOCKET","1");
    expect(hostSocketAllowed("/work/none")).toBe(true);
});

it("gives the Docker socket to the containers of a folder that the user chose, until they take it back", () => {
    vi.stubEnv("USERPROFILE",home);
    vi.stubEnv("CCC_DOCKER_SOCKET",undefined);
    const [shop,other] = ["shop","other"].map(name => join(home,name));
    allowHostSocket(shop,true);
    allowHostSocket(other,true);
    allowHostSocket(other,false);
    expect([shop,other].map(hostSocketAllowed)).toEqual([true,false]);
    const file = join(home,".ccc","config.json"), saved = readFileSync(file,"utf8");
    // What cannot be read allows nothing.
    writeFileSync(file,"{");
    expect(hostSocketAllowed(shop)).toBe(false);
    writeFileSync(file,saved);
    allowHostSocket(shop,false);
    expect(JSON.parse(readFileSync(file,"utf8"))).toEqual({});
});

it("answers with exactly the documented fields of a session", async () => {
    const shell = {pid:7,started:"private",write:() => undefined,resize:() => undefined,pause:() => undefined,resume:() => undefined,kill:async () => true};
    const host: TerminalHost = {id:randomUUID,now:() => 1,open:() => shell,
        screen:() => { throw new Error("Nothing is printed here."); },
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

it("gives a plugin only the documented variables", async () => {
    for (const name of ["GITHUB_EXAMPLE","CCC_EXAMPLE","SSH_AUTH_SOCK","NODE_OPTIONS"]) vi.stubEnv(name,name === "NODE_OPTIONS" ? "--no-warnings" : "private");
    vi.stubEnv("https_proxy","http://127.0.0.1:9");
    const s = serverWith(), folder = writePlugin(join(home,"one"),`export function activate(context) {
        context.register("steps",{id:"names",title:"Q",effect:"read",input:{},output:{},execute:async p => ({output:await (async () => Object.keys(process.env))(p)})});
    }`);
    try {
        await s.connect(folder);
        const answer = await s.ask("test.one","names") as object as {value: string[]}, names = answer.value;
        const guide = readFileSync(join(repository,"doc/plugin/GUIDE__plugins.md"),"utf8");
        const line = guide.split("\n").find(text => text.startsWith("- The process gets only these environment variables"))!;
        const documented = [...line.matchAll(/`([\w*]+)`/g)].map(([,name]) => new RegExp("^" + name.replace("*",".+") + "$","i"));
        expect(names).toEqual(expect.arrayContaining(["PATH","HOME","https_proxy"]));
        // macOS itself adds the last one to every process.
        expect(names.filter(name => !documented.some(known => known.test(name)) && name !== "__CF_USER_TEXT_ENCODING")).toEqual([]);
    } finally { await s.feature.stop?.(); }
});

it("lets the Node.js of a plugin use the proxy of the user, except for this computer", async () => {
    const asked: string[] = [], proxy = createServer((_,response) => response.end("proxy")), own = createServer((_,response) => response.end("own"));
    for (const server of [proxy,own]) await new Promise<void>(done => server.listen(0,"127.0.0.1",done));
    // Node.js asks a proxy for a tunnel to the service. This one answers in its place.
    proxy.on("connect",(request,socket) => { asked.push(request.url!); socket.write("HTTP/1.1 200 OK\r\n\r\n"); proxy.emit("connection",socket); });
    const at = (server: typeof proxy) => "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const code = `for (const url of ["http://service.invalid/x","${at(own)}/"]) console.log(await fetch(url).then(r => r.text(),() => "none"));`;
    const run = async (address: string) => {
        for (const name of ["HTTP_PROXY","http_proxy","HTTPS_PROXY","https_proxy"]) vi.stubEnv(name,address);
        return (await promisify(execFile)(process.execPath,["--input-type=module","-e",code],{env:environment()})).stdout.split("\n").slice(0,2);
    };
    for (const name of ["NO_PROXY","no_proxy"]) vi.stubEnv(name,undefined);
    try {
        expect(await run(at(proxy))).toEqual(["proxy","own"]);
        expect(asked).toEqual(["service.invalid:80"]);
        // Node.js would not start with one of these.
        for (const address of ["proxy.example:8080",at(proxy) + "/path",at(proxy) + "/?a=1",at(proxy) + "/#a"]) expect((await run(address))[1],address).toBe("own");
    } finally { for (const server of [proxy,own]) { server.close(); server.closeAllConnections(); } }
});

/** Sources that write below ~/.ccc/server without a literal name in `jsonStore`, and what they write there. */
const writers: Record<string,string[]> = {
    "assistant/adapters/engine.ts":["assistant/folder/"],
    "assistant/adapters/store.ts":["assistant/conversation.jsonl"],
    "agent/adapters/claude-link.ts":["claude-link/"],
    "agent/adapters/said-file.ts":["said/<project>.json"],
    "agent/adapters/status-line.ts":["claude-link/"],
    "talk/adapters/attachments.ts":["attachments/<project>/"],
    "talk/adapters/shown.ts":["shown/<project>.json"],
    "thread/adapters/store.ts":["threads/<project>.json"],
    "agent/adapters/queue-file.ts":["messages/<project>.json"],
    "agent/adapters/reports.ts":["reports/<session>.json","reports/<session>.input.json"],
    "automation/adapters/past-events.ts":["automation-events/<rule>.json"],
    "automation/adapters/run-store.ts":["automation-runs/<run>.json","automation-ended/"],
    "borrow/adapters/android/emulator.ts":["borrow/android/"],
    "borrow/adapters/android/usb.ts":["borrow/phone-key"],
    "borrow/adapters/chrome.ts":["borrow/browsers/<id>/"],
    "borrow/adapters/windows/sandbox.ts":["borrow/windows/<id>/"],
    "credentials/adapters/earlier-login.ts":["account/logins/<profile>/"],
    "credentials/adapters/tool-folders.ts":["~/.ccc/tools/<profile>/"],
    "git/adapters/settings.ts":["git-changes/"],
    "git/adapters/lock.ts":["repositories/git-<hash>.run.json"],
    "plugin/adapters/copies.ts":["plugins/copies/","plugins/main/"],
    "plugin/adapters/skill-copies.ts":["plugins/skills/"],
    "plugin/composition/installed.ts":["plugins/data/<space>/","plugins/main/"],
    "project/adapters/store.ts":["projects.json"],
    "server/adapters/agent-sockets.ts":[],
    "server/adapters/state.ts":["state/server.json","state/coordinator-<project>.json"],
    "server/composition/operations.ts":["operations/used-requests"],
    "system/adapters/login-item.ts":["system/login.log"],
    "system/adapters/login-windows.ts":["system/login.mjs"],
    "terminal/adapters/node-pty.ts":["pty/used-requests","pty/spawn-helper"],
    "terminal/adapters/owner-client.ts":["pty/owner.log","pty/owner.log.old"],
    "terminal/adapters/state.ts":["pty/owner.json","pty/sessions.json"],
    "terminal/adapters/windows-console.ts":["pty/console-<content>"],
    "web/adapters/address.ts":["state/page.json"],
    "workspace/adapters/moves.ts":["workspaces/<note>.json"],
    "web/adapters/images.ts":["images/"],
    // Only the store itself, locks, folders, and reading.
    "feature-directory.ts":[],
    "private-json.ts":[],
    "repository/adapters/store.ts":[],
    "server/adapters/json-store.ts":[],
    "terminal/adapters/local-sessions.ts":[],
    "task/adapters/images.ts":["tasks/images/<project>/"],
    "task/adapters/store.ts":["tasks/<project>.json"],
    "server/composition/user-server.ts":[],
    // Below ~/.ccc/run.
    "container/adapters/attached-folders.ts":[],
    "container/adapters/container-notes.ts":[],
    "session/adapters/session-claims-store.ts":[],
    "system/composition/server-process.ts":[],
    "terminal/composition/owner-process.ts":[],
    // Other folders than ~/.ccc/server.
    "codex-state-ownership.ts":[],
    "device-lab-cleanup.ts":[],
    "device-lab-container-locks.ts":[],
    "profile.ts":[],
    "runtime/adapters/runtime-bind-authority.ts":[],
};
/** Whoever uses one of these can write there. */
const places = new Set(["featureDirectory","persistentDirectory","ownerDirectory","serverDirectory","helperFile","libraryFolder","projectsFile","usedRequests",
    "writeJsonFileAtomically"]);
/** Names in calls of `jsonStore`, and whether the source can write a file that they do not tell. */
function stateFiles(text: string) {
    const files: string[] = [];
    let more = false;
    // Most sources have none of these words, and parsing all of them takes seconds.
    if (!["jsonStore",'"server',...places].some(word => text.includes(word))) return {files,more};
    const visit = (node: ts.Node): void => {
        if (ts.isImportDeclaration(node)) return;
        // Not where something only has the same name.
        const isName = (node.parent as {name?: ts.Node} | undefined)?.name === node;
        if (ts.isIdentifier(node) && places.has(node.text) && !isName) more = true;
        // A path below the home of CCC that is put together by hand.
        if (ts.isStringLiteralLike(node) && /^server(\/|$)/.test(node.text) && ts.isCallExpression(node.parent)
            && node.parent.arguments[0].getText() === "cccHome()") more = true;
        if (ts.isIdentifier(node) && node.text === "jsonStore" && !ts.isFunctionDeclaration(node.parent)) {
            const options = ts.isCallExpression(node.parent) ? node.parent.arguments[0] : undefined;
            const file = options && ts.isObjectLiteralExpression(options)
                ? options.properties.find(p => p.name?.getText() === "file") : undefined;
            if (file && ts.isPropertyAssignment(file) && ts.isStringLiteralLike(file.initializer)) files.push(file.initializer.text);
            else more = true;
        }
        ts.forEachChild(node,visit);
    };
    visit(ts.createSourceFile("x.ts",text,ts.ScriptTarget.Latest,true));
    return {files,more};
}

it("names every state file and what it holds in the document", () => {
    const sources = readdirSync(join(repository,"src"),{recursive:true,encoding:"utf8"}).map(name => name.split("\\").join("/"))
        .filter(name => name.endsWith(".ts") && !name.startsWith("__tests__"));
    const found = sources.map(name => ({name,...stateFiles(readFileSync(join(repository,"src",name),"utf8"))}));
    const files = [...found.flatMap(source => source.files),...Object.values(writers).flat()];
    const document = readFileSync(join(repository,"doc/server/REQ__access-and-data.md"),"utf8");
    const table = document.slice(document.indexOf("## State files"));
    const cells = table.split("\n").filter(line => line.startsWith("| `")).map(line => line.split("|")[1]);
    const named = new Set(cells.flatMap(cell => [...cell.matchAll(/`([^`]+)`/g)].map(([,file]) => file)));
    const own = found.filter(source => source.more).map(source => source.name).sort();
    expect(own,"sources that write state in their own way").toEqual(Object.keys(writers).sort());
    expect([...named].sort()).toEqual([...new Set(files)].sort());
});

it("notices a state file however its name is written", () => {
    expect(stateFiles('jsonStore<A<B>>({version:1,file:"a/b.json"})')).toEqual({files:["a/b.json"],more:false});
    const unnamed = ['const file = "a/b.json"; jsonStore({file,version:1})','jsonStore({file:"a/" + id})','jsonStore(options)','const make = jsonStore;',
        'join(cccHome(),"server/a")','writeJsonFileAtomically(path,{})','featureDirectory("a")'];
    for (const text of unnamed) expect(stateFiles(text),text).toEqual({files:[],more:true});
});

it("says where something runs with all rights of the user", () => {
    expect(notes.local).toMatch(/사용자 권한 전체.*제한할 수 없습니다/);
    expect(notes.plugin).toContain("사용자 권한");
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
