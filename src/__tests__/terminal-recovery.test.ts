// What a start, a list and a stop do when the saved state of the terminals is damaged, or this server ends in between.
// Real owner processes and shells in a temporary HOME.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { formatContainerStartupError } from "../container-restart-guidance.js";
import { readPrivateJson } from "../private-json.js";
import { nativeProjects } from "../project/composition/native.js";
import type { Projects } from "../project/application/projects.js";
import type { ProjectError } from "../project/domain/registry.js";
import { createEvents } from "../server/application/events.js";
import { createSessions, type SessionPorts, type StartSession } from "../server/composition/sessions.js";
import { sessionApi } from "../server/presentation/api.js";
import type { AccountService } from "../server/presentation/services.js";
import { coordinator } from "../agent/adapters/server.js";
import { TerminalError } from "../terminal/domain/session.js";
import { ownerClient, type OwnerClient } from "../terminal/adapters/owner-client.js";
import { localShell, terminalEnvironment } from "../terminal/adapters/shell.js";
import { gone, launcher, ownerPid, stopOwner, temporaryHome, type OwnerConnection } from "./helpers/terminal-owner.js";

// Where a container reaches this computer depends on the engine, which these tests do without.
vi.mock("../docker.js",async original => ({...await original<object>(),isDockerDesktop:() => false}));

const local = it.skipIf(process.platform === "win32");
let home: string, owner: OwnerConnection, projects: Projects, project: string, checkouts: string[];
const journal = () => join(home,".ccc/server/pty/sessions.json");
const client = randomUUID();

beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    vi.stubEnv("SHELL","/bin/sh");
    vi.stubEnv("ENV","");
    vi.stubEnv("CCC_PROFILE","");
    for (const name of ["a","b"]) mkdirSync(join(home,name));
    projects = nativeProjects();
    project = projects.open(join(home,"a")).project.id;
    checkouts = projects.connect(project,join(home,"b")).checkouts.map(c => c.id);
    owner = ownerClient({launcher});
});
afterEach(async () => {
    owner.close();
    await stopOwner(home);
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});

const none = {hosted:() => undefined,host:async () => { throw new Error("no agents here"); }};
const sessionsWith = (more: Partial<SessionPorts> = {}) => createSessions({projects,owner,entry:"/ccc.js",...none,...more});
function apiOf(sessions: ReturnType<typeof createSessions>) {
    const handle = sessionApi({projects,owner,sessions,events:createEvents(Date.now,vi.fn()),changed:async () => undefined});
    return async (action: string, params: object) => (await handle({action,...params})).body as Record<string,unknown> & {id: string; code?: string; message: string; sessions: {id: string}[]};
}
const shell = (more: Partial<StartSession> = {}): StartSession => ({project,environment:"local",runtime:"shell",origin:"user",client,cols:80,rows:24,requestId:randomUUID(),...more});
async function endOwner() {
    const pid = ownerPid(home)!;
    process.kill(pid,"SIGKILL");
    await gone(pid);
}

local("opens a session although the list of the earlier ones cannot be read, and names that file until then", async () => {
    const sessions = sessionsWith(), call = apiOf(sessions);
    for (const damage of [() => writeFileSync(journal(),"{\"version\":1,"),() => chmodSync(journal(),0o644),
        () => writeFileSync(journal(),JSON.stringify({version:2,owner:randomUUID(),sessions:[]}))]) {
        await sessions.start(shell());
        await endOwner();
        damage();
        const kept = readdirSync(join(home,".ccc/server/pty")).filter(name => name.endsWith(".unreadable")).length;
        expect(await call("sessionList",{project})).toMatchObject({code:"state-unreadable",message:expect.stringContaining(journal())});
        const {origin:_origin,...asked} = shell(), next = await call("sessionStart",asked); // The page cannot state who asked.
        expect(next).toMatchObject({state:"running"});
        expect((await call("sessionList",{project})).sessions.map(s => s.id)).toEqual([next.id]);
        // The evidence of the earlier sessions is kept.
        expect(readdirSync(join(home,".ccc/server/pty")).filter(name => name.endsWith(".unreadable"))).toHaveLength(kept + 1);
        // A living owner knows its sessions without the file.
        chmodSync(journal(),0o644);
        expect(await call("sessionClaim",{project,id:next.id,client})).toMatchObject({lease:expect.any(Number)});
        expect(await call("sessionStop",{project,id:next.id,client})).toEqual({});
    }
});

local("releases nothing of a session whose start was on its way when this server closed", async () => {
    const failed = vi.fn();
    // The owner carries the start out, but its answer comes after the connection was cut.
    const cut: OwnerClient = {...owner,call:(async (method: string, params: never, start: boolean) => {
        const answer = await owner.call(method as "start",params,start);
        if (method === "start") throw new TerminalError("closing","The server is closing.");
        return answer;
    }) as OwnerClient["call"]};
    const extended = async () => ({command:localShell(join(home,"a")),failed});
    const request = shell({runtime:"sample/tool"});
    await expect(sessionsWith({owner:cut,extended}).start(request)).rejects.toMatchObject({code:"closing"});
    expect((await sessionsWith().list(project)).sessions).toMatchObject([{requestId:request.requestId,state:"running"}]);
    expect(failed).not.toHaveBeenCalled();
});

it("keeps the account of an agent whose start may have happened, and never undoes a start because of the account", async () => {
    let answer: "closing" | "limit" | "started" = "closing", closed = false;
    const stub = {leftovers:() => [],call:async (method: string, {id}: {id: string}) => {
        if (method === "list") {
            if (closed) throw new TerminalError("closing","");
            return {sessions:[]};
        }
        closed = answer === "closing";
        if (answer !== "started") throw new TerminalError(answer,"");
        return {id,pid:1,project,refs:{environment:"docker",runtime:"codex"},state:"running"};
    }} as unknown as OwnerClient;
    const failed = vi.fn(), agents = coordinator(() => () => {});
    const hosted = {coordinator:agents,port:1,watch:vi.fn()};
    const accounts = () => ({assign:async () => ({account:"x",label:"",env:{},failed})}) as unknown as AccountService;
    const sessions = createSessions({projects,owner:stub,entry:"/ccc.js",hosted:() => undefined,host:async () => hosted,accounts,
        container:(_root,cwd) => ({invocation:{} as never,containerId:"c".repeat(64),cwd})});
    const start = () => sessions.start(shell({environment:"docker",runtime:"codex"}));
    try {
        await expect(start()).rejects.toMatchObject({code:"closing"});
        expect(failed).not.toHaveBeenCalled();
        expect(agents.registry.list()).toMatchObject([{phase:"open"}]);
        answer = "limit";
        closed = false;
        await expect(start()).rejects.toMatchObject({code:"limit"});
        expect(failed).toHaveBeenCalledOnce();
        answer = "started";
        const {id} = await start();
        expect(failed).toHaveBeenCalledOnce();
        expect(agents.registry.list().map(s => s.id)).toContain(id);
    } finally { agents.shutdown(); }
});

local("refuses to repeat a start whose session was stopped, also after the owner ended", async () => {
    const sessions = sessionsWith(), call = apiOf(sessions), request = shell();
    const first = await sessions.start(request);
    expect((await sessions.start(request)).id).toBe(first.id);
    await call("sessionStop",{project,id:first.id,client});
    expect(await sessions.start(request)).toMatchObject({id:first.id,state:"exited"});
    await call("sessionForget",{project,id:first.id});
    // The next server asks an owner that still remembers.
    await expect(sessionsWith().start(request)).rejects.toMatchObject({code:"exited"});
    await endOwner();
    await expect(sessions.start(request)).rejects.toMatchObject({code:"exited"});
    expect((await sessions.start(shell())).id).not.toBe(first.id);
});

local("keeps a folder connected while a session is being started in it", async () => {
    let go!: () => void;
    const waiting = new Promise<void>(done => { go = done; });
    const extended = async ({path}: {path: string}) => { await waiting; return {command:localShell(path)}; };
    const sessions = sessionsWith({extended}), call = apiOf(sessions), [,second] = checkouts;
    const opening = sessions.start(shell({runtime:"sample/tool",checkout:second}));
    await vi.waitFor(() => expect(sessions.isStarting(project,second)).toBe(true));
    expect(await call("checkoutDisconnect",{project,checkout:second})).toMatchObject({code:"in-use"});
    go();
    const {id} = await opening;
    expect(await call("checkoutDisconnect",{project,checkout:second})).toMatchObject({code:"in-use"});
    await call("sessionStop",{project,id,client});
    expect(sessions.isStarting(project,second)).toBe(false);
    expect(await call("checkoutDisconnect",{project,checkout:second})).toMatchObject({checkouts:[{id:checkouts[0]}]});
});

local("becomes reachable again after only its socket was deleted", async () => {
    const {id,pid} = await sessionsWith().start(shell());
    const directory = join(home,".ccc/server/pty"), before = ownerPid(home);
    for (const name of readdirSync(directory).filter(f => f.endsWith(".s"))) rmSync(join(directory,name));
    // The client waits for the repair instead of reporting an owner that does not answer.
    expect((await owner.call("list",{project})).sessions).toMatchObject([{id,pid,state:"running"}]);
    expect(ownerPid(home)).toBe(before);
    expect(readdirSync(directory).filter(f => f.endsWith(".s"))).toHaveLength(1);
});

it("gives a shell neither the terminal nor the agent that the server was started from", () => {
    const env = terminalEnvironment("/p",{TERM_PROGRAM:"Apple_Terminal",TERM_PROGRAM_VERSION:"1",TERM_SESSION_ID:"A",ITERM_SESSION_ID:"B",KITTY_WINDOW_ID:"1",
        WEZTERM_PANE:"0",VTE_VERSION:"1",CLAUDECODE:"1",CLAUDE_CODE_ENTRYPOINT:"cli",CLAUDE_CODE_USE_BEDROCK:"1",
        CCC_AGENT_KEY:"k",CCC_AGENT_URL:"http://127.0.0.1:1",CCC_SESSION_ACCOUNT:"a",LANG:"C",A:"1"});
    expect(env).toEqual({CLAUDE_CODE_USE_BEDROCK:"1",LANG:"C",A:"1",PWD:"/p"});
});

it("gives a session the proxy of the user, but not for connections to this computer", () => {
    const local = "127.0.0.1,::1,[::1],localhost,host.docker.internal", proxy = {HTTPS_PROXY:"http://proxy:1",LANG:"C"};
    expect(terminalEnvironment("/p",proxy,false)).toEqual({...proxy,PWD:"/p",no_proxy:local,NO_PROXY:local});
    // Windows takes both names for one, so there is only the one that the user has.
    expect(terminalEnvironment("/p",{...proxy,No_Proxy:".corp"},true)).toMatchObject({No_Proxy:".corp," + local});
    expect(Object.keys(terminalEnvironment("/p",{...proxy,No_Proxy:".corp"},true)).filter(name => /^no_proxy$/i.test(name))).toEqual(["No_Proxy"]);
});

local("tells a missing, unsafe, damaged and sound private file apart", () => {
    const file = join(home,"x.json");
    expect(readPrivateJson(file)).toEqual({kind:"missing"});
    writeFileSync(file,"{",{mode:0o600});
    expect(readPrivateJson(file)).toEqual({kind:"damaged"});
    writeFileSync(file,"[1]");
    expect(readPrivateJson(file)).toEqual({kind:"value",value:[1]});
    expect(readPrivateJson(file,2)).toEqual({kind:"unsafe"});
    expect(readPrivateJson(home)).toEqual({kind:"unsafe"});
    chmodSync(file,0o640);
    expect(readPrivateJson(file)).toEqual({kind:"unsafe"});
    expect(existsSync(file)).toBe(true);
});

local("says with one command how to go on after a copy of the home folder has other rights", () => {
    const projects = join(home,".ccc/server/projects.json"), saved = readFileSync(projects,"utf8");
    chmodSync(projects,0o644);
    const refused = (() => { try { nativeProjects().list(); } catch (error) { return error as ProjectError & {details: {command: string}}; } throw new Error("read"); })();
    expect(refused).toMatchObject({code:"state-unreadable",details:{file:projects}});
    expect(formatContainerStartupError(refused)).toContain("Nothing is lost.");
    execFileSync("/bin/sh",["-c",refused.details.command]);
    expect(nativeProjects().list()).toHaveLength(1);
    expect(readFileSync(projects,"utf8")).toBe(saved);
    // A damaged file is no matter of rights.
    writeFileSync(projects,"{");
    expect(() => nativeProjects().list()).toThrow(expect.objectContaining({details:{file:projects}}));
});

local("keeps its programs while the home folder is away, and is reachable again when it is back", async () => {
    const {id} = await sessionsWith().start(shell()), pid = ownerPid(home)!, away = home + "-away";
    renameSync(home,away);
    await new Promise(done => setTimeout(done,2500));
    expect(existsSync(home)).toBe(false);
    renameSync(away,home);
    expect((await owner.call("list",{project})).sessions).toMatchObject([{id,state:"running"}]);
    expect(ownerPid(home)).toBe(pid);
});

it.runIf(process.platform === "linux")("leaves nothing open when its address cannot be written", async () => {
    await sessionsWith().start(shell());
    const pid = ownerPid(home)!, state = join(home,".ccc/server/pty"), sockets = () => readdirSync(state).filter(name => name.endsWith(".s")).length;
    const open = () => readdirSync(`/proc/${pid}/fd`).length, before = open();
    rmSync(join(state,"owner.json"));
    mkdirSync(join(state,"owner.json"));
    await new Promise(done => setTimeout(done,4500));
    expect(sockets()).toBe(1);
    expect(open()).toBeLessThanOrEqual(before + 1);
    rmSync(join(state,"owner.json"),{recursive:true});
    await vi.waitFor(async () => expect((await owner.call("list",{project})).sessions).toHaveLength(1),{timeout:15000});
});
