// Who stops a container that the page did not prepare. Claims, guardians, clean-up and the processes that hold them
// are real and run from the sources. A script stands for docker, and `session` for a `ccc` command around its CLI.
import { systemFolders } from "./helpers/programs.js";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Coordinator } from "../agent/adapters/server.js";
import { bindMountSourceIdentityDigest, captureBindMountSourceIdentity } from "../container/adapters/container-mount-observations.js";
import { captureNativeRuntimeInvocation } from "../container-runtime.js";
import { observeContainer } from "../environment/adapters/container.js";
import { liveSessionsOfProfile } from "../profile-sessions.js";
import { nativeProjects } from "../project/composition/native.js";
import { createSessions } from "../server/composition/sessions.js";
import { createNativeSessionClaimObservationStore } from "../session/adapters/session-claim-observation.js";
import { userClaims } from "../session/adapters/claim-owner.js";
import { captureNativeSessionOwnership } from "../session/adapters/session-ownership.js";
import type { OwnerClient } from "../terminal/adapters/owner-client.js";
import { getProjectId } from "../utils.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

const id = "a".repeat(64);
let home: string, root: string, children: ChildProcess[], closed: Promise<unknown>[];
beforeEach(() => {
    home = temporaryHome(); root = join(home,"app"); children = []; closed = [];
    for (const path of [root,join(home,"bin")]) mkdirSync(path);
    vi.stubEnv("HOME",home);
    vi.stubEnv("CCC_PROFILE","");
    vi.stubEnv("CCC_CLAUDE_ACCOUNTS","");
    vi.stubEnv("CCC_CODEX_ACCOUNTS","");
    vi.stubEnv("CCC_RUNTIME","docker");
    vi.stubEnv("DOCKER_HOST","unix:///nonexistent");
    vi.stubEnv("PATH",join(home,"bin") + systemFolders);
    // The processes of this test, and those that they start, run from the TypeScript sources.
    vi.stubEnv("NODE_OPTIONS","--import=" + import.meta.resolve("tsx"));
    const labels = {"ccc.managed":"true","ccc.project.path":root,"ccc.project.mount-identity":bindMountSourceIdentityDigest(captureBindMountSourceIdentity(root))};
    writeFileSync(join(home,"bin/docker"),`#!/bin/sh
unset NODE_OPTIONS
host=; while :; do case "$1" in --host) host=$2; shift 2;; --config) shift 2;; --*) shift;; *) break;; esac; done
running=true; [ -e "${home}/stopped" ] && running=false
case "$1" in
  context) printf '{"Name":"default","Endpoints":{"docker":{"Host":"%s"}}}\\n' "$DOCKER_HOST";;
  ps) echo ${id};;
  inspect) printf '{"Id":"${id}","State":{"Running":%s},"Config":{"Labels":${JSON.stringify(labels)}},"Mounts":[]}\\n' $running;;
  stop) [ "$host" != unix:///gone ] || exit 1; echo "$host" >> "${home}/stopped";;
  info) [ ! -e "${home}/silent" ] || exit 1; echo '{"ID":"fixture","OperatingSystem":"Linux","SecurityOptions":[]}';;
esac
`,{mode:0o755});
    writeFileSync(join(home,"session.mts"),`
import {existsSync,writeFileSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
import {acquireHostSessionOwnership,cleanupSession,confirmSessionOwnership,setSessionCleanupEnabled} from ${JSON.stringify(import.meta.resolve("../session.ts"))};
import {inspectSessionContainerOwnership} from ${JSON.stringify(import.meta.resolve("../docker.ts"))};
import {getProjectId} from ${JSON.stringify(import.meta.resolve("../utils.ts"))};
const [name,tool,how,profile]=process.argv.slice(2),root=${JSON.stringify(root)};
await acquireHostSessionOwnership({projectId:getProjectId(root),projectPath:root,toolName:tool,...(profile?{profile}:{})},async r=>{
  if(how==="fails") throw new Error("no answer");
  if(how==="hangs"){ writeFileSync(${JSON.stringify(home + "/")}+name+"-ready",""); await delay(600000); }
  return {...inspectSessionContainerOwnership(r.projectPath,r.profile),runtime:"docker",...(how==="unnamed"?{containerId:null}:{})};
});
if(how!=="unnamed"){ setSessionCleanupEnabled(true); await confirmSessionOwnership(); }
writeFileSync(${JSON.stringify(home + "/")}+name+"-ready","");
while(!existsSync(${JSON.stringify(home + "/")}+name+"-end")) await delay(50);
try{cleanupSession();}catch(error){console.error(error.message);process.exit(1);}
process.exit(0);`);
});
afterEach(async () => {
    for (const child of children) if (child.exitCode === null) child.kill("SIGKILL");
    // A guardian writes to the terminal of its session. It may still clean up in the home folder until that is closed.
    await Promise.all(closed);
    await vi.waitFor(() => expect(claims()).toHaveLength(0),20000).catch(() => undefined);
    vi.unstubAllEnvs();
    // A guardian that goes on after its session can still be at its last file.
    rmSync(home,{recursive:true,force:true,maxRetries:20,retryDelay:100});
});
const until = (check: () => void) => vi.waitFor(check,{interval:50});
const locks = () => { try { return readdirSync(join(home,".ccc/run/locks")).filter(n => n.endsWith(".lock")); } catch { return []; } };
const claims = () => locks().map(n => JSON.parse(readFileSync(join(home,".ccc/run/locks",n),"utf8")) as {pid: number});
/** Whether the process of this claim can stop the container, or take that duty over. */
const responsible = (name: string) => {
    try { return createNativeSessionClaimObservationStore().read(captureNativeSessionOwnership(join(home,".ccc/run/locks",name)),{prefix:getProjectId(root)})?.observation.lastAcknowledged?.cleanupEnabled === true; }
    catch { return false; }
};
const stops = () => existsSync(join(home,"stopped")) ? readFileSync(join(home,"stopped"),"utf8").trim().split("\n").length : 0;
function run(command: string, args: string[]) {
    const child = spawn(command,args,{cwd:home,stdio:["ignore","ignore","pipe"]});
    let text = "";
    child.stderr.on("data",chunk => { text += chunk; });
    children.push(child);
    const close = once(child,"close");
    closed.push(close);
    return {pid:child.pid!,gone:once(child,"exit"),text:() => text,end:() => child.kill(),ended:async () => { await close; return {code:child.exitCode,text}; }};
}
/** One `ccc` command. `unnamed`: it still prepares and has named no container. `hangs`: Docker does not answer it. `end` is what its CLI does when the user leaves it. */
async function session(name: string, tool: string, how?: "unnamed" | "hangs", profile = "") {
    const child = run(process.execPath,[join(home,"session.mts"),name,tool,how ?? "",profile]);
    await until(() => expect(existsSync(join(home,name + "-ready"))).toBe(true)).catch(() => { throw new Error("Not started: " + child.text()); });
    return {pid:child.pid,gone:child.gone,end() { writeFileSync(join(home,name + "-end"),""); return child.ended(); }};
}
/** The guardian of the only session. */
const onlyGuardian = () => createNativeSessionClaimObservationStore().read(captureNativeSessionOwnership(join(home,".ccc/run/locks",locks()[0])),{prefix:getProjectId(root)})!.observation.guardian;
/** Kills the only session. Its guardian waits, so whoever comes next removes the record before it. */
function killable(pid: number) {
    const guardian = onlyGuardian();
    return async () => {
        process.kill(guardian.pid,"SIGSTOP");
        process.kill(pid,"SIGKILL");
        await until(() => expect(children.find(c => c.pid === pid)!.signalCode).toBe("SIGKILL"));
        return {goOn:() => process.kill(guardian.pid,"SIGCONT")};
    };
}
/** Starts a session in the page. The terminal owner answers with a process of this test. */
async function page(runtime: "shell" | "codex", pid: number) {
    const projects = nativeProjects(), project = projects.open(root).project.id;
    const call = async (action: string, request: object) => action === "list" ? {sessions:[]} : {...request,pid,state:"running",cwd:root};
    const host = {coordinator:{open:() => ({id:randomUUID(),key:"k"}),close:vi.fn(),registry:{list:() => []}} as unknown as Coordinator,port:1,watch:vi.fn()};
    const sessions = createSessions({projects,owner:{call} as unknown as OwnerClient,entry:"/ccc.js",hosted:() => host,host:async () => host,container:() => ({invocation:captureNativeRuntimeInvocation("docker"),containerId:id,cwd:"/project/app"})});
    await sessions.start({project,environment:"docker",runtime,origin:"user",client:randomUUID(),cols:80,rows:24,requestId:randomUUID()});
}

it.skipIf(process.platform === "win32").each([["and stops the container that nobody keeps",false],["and leaves a container that the page keeps",true]] as const)("ends an agent of the page without an error %s",async (_title,kept) => {
    const keeper = kept ? await session("keeper","environment") : undefined;
    const terminal = await session("terminal","command"), agent = await session("agent","codex");
    await page("codex",agent.pid);
    expect(await terminal.end()).toEqual({code:0,text:""});
    expect(stops()).toBe(0);
    expect(await agent.end()).toEqual({code:0,text:""});
    expect(stops()).toBe(kept ? 0 : 1);
    await keeper?.end();
});

it.skipIf(process.platform === "win32")("counts as a session only what the user can exit",async () => {
    const left = () => userClaims(getProjectId(root),locks()).length, keeper = await session("keeper","environment");
    expect([locks().length,left()]).toEqual([1,0]);
    const terminal = await session("terminal","command");
    expect([locks().length,left()]).toEqual([2,1]);
    await terminal.end();
    await keeper.end();
});
it.skipIf(process.platform === "win32")("tells a container that the page keeps from the sessions of a profile",async () => {
    const keeper = await session("keeper","environment",undefined,"work"), agent = await session("agent","codex",undefined,"work"), count = () => { const {sessions,kept} = liveSessionsOfProfile("work"); return [sessions.length,kept.length]; };
    expect(count()).toEqual([1,1]);
    await agent.end();
    expect(count()).toEqual([0,1]);
    await keeper.end();
    expect(count()).toEqual([0,0]);
});

it.skipIf(process.platform === "win32")("knows without an answer of Docker whether the page keeps the container",async () => {
    writeFileSync(join(home,"silent"),"");
    const terminal = await session("terminal","command"), look = () => observeContainer(root,"default",true);
    expect(look()).toMatchObject({state:"unavailable",reason:"engine-unavailable",kept:false});
    const keeper = await session("keeper","environment");
    expect(look()).toMatchObject({state:"unavailable",reason:"engine-unavailable",kept:true});
    // The process still keeps the container, but nobody can read that any more.
    const isKeeper = (name: string) => createNativeSessionClaimObservationStore()
        .read(captureNativeSessionOwnership(join(home,".ccc/run/locks",name)),{prefix:getProjectId(root)})?.observation.binding.toolName === "environment";
    const file = join(home,".ccc/run/locks",locks().find(isKeeper)! + ".guardian.json"), content = readFileSync(file);
    writeFileSync(file,"{");
    const seen = look();
    writeFileSync(file,content);
    expect(seen).toMatchObject({state:"unavailable",claims:[{},{}]});
    expect(seen.kept).toBeUndefined();
    rmSync(join(home,"silent"));
    await terminal.end();
    await keeper.end();
});

it.skipIf(process.platform === "win32")("stops the container after the last shell of the page when the terminal that started it ended first",async () => {
    const terminal = await session("terminal","command");
    const shells = [run("/bin/sleep",["600"]),run("/bin/sleep",["600"])];
    for (const {pid} of shells) await page("shell",pid);
    // The claim of each shell, and a process each that can take over the duty.
    await until(() => expect(locks().filter(responsible)).toHaveLength(3));
    expect(await terminal.end()).toEqual({code:0,text:""});
    shells[0].end();
    await until(() => expect(locks()).toHaveLength(2));
    expect(stops()).toBe(0);
    shells[1].end();
    await until(() => expect(locks()).toHaveLength(0));
    expect(stops()).toBe(1);
});

it.skipIf(process.platform === "win32")("lets a terminal end without an error right after a shell was opened in the page",async () => {
    const terminal = await session("terminal","command"), shell = run("/bin/sleep",["600"]);
    await page("shell",shell.pid);
    // The process that can take over the duty has only been started.
    expect(locks().filter(responsible)).toHaveLength(1);
    expect(await terminal.end()).toEqual({code:0,text:""});
    expect(stops()).toBe(0);
    shell.end();
    await until(() => expect(locks()).toHaveLength(0));
    expect(stops()).toBe(1);
});

it.skipIf(process.platform === "win32")("leaves no process behind for a shell in a container that the page keeps",async () => {
    const keeper = await session("keeper","environment"), shell = run("/bin/sleep",["600"]);
    await page("shell",shell.pid);
    await new Promise(next => setTimeout(next,3000));
    expect(claims().map(c => c.pid).sort()).toEqual([keeper.pid,shell.pid].sort());
    shell.end();
    expect(stops()).toBe(0);
    await keeper.end();
});

it.skipIf(process.platform === "win32")("ends at once beside a session that has named no container yet, which then stops it",async () => {
    const preparing = await session("preparing","claude","unnamed"), terminal = await session("terminal","command"), since = Date.now();
    expect(await terminal.end()).toEqual({code:0,text:""});
    expect(Date.now() - since).toBeLessThan(6000);
    expect(stops()).toBe(0);
    expect(await preparing.end()).toEqual({code:0,text:""});
    expect(stops()).toBe(1);
});

it.skipIf(process.platform === "win32")("stops the container when two sessions that started together end together",async () => {
    const [preparing,terminal] = await Promise.all([session("preparing","claude","unnamed"),session("terminal","command")]);
    expect(await Promise.all([preparing.end(),terminal.end()])).toEqual([{code:0,text:""},{code:0,text:""}]);
    expect(stops()).toBe(1);
    expect(locks()).toHaveLength(0);
});

it.skipIf(process.platform === "win32")("says nothing when the session is gone before its guardian can answer the goodbye",async () => {
    const terminal = await session("terminal","command"), guardian = onlyGuardian();
    process.kill(guardian.pid,"SIGSTOP");
    const ended = terminal.end();
    await terminal.gone.finally(() => process.kill(guardian.pid,"SIGCONT"));
    expect(await ended).toEqual({code:0,text:""});
    expect(stops()).toBe(1);
});

it.skipIf(process.platform === "win32")("stops the container that a killed session was to stop, after the last session",async () => {
    const terminal = await session("terminal","command"), kill = killable(terminal.pid);
    const preparing = await session("preparing","claude","unnamed");
    const guardian = await kill();
    try {
        expect(await preparing.end()).toEqual({code:0,text:""});
        expect(locks()).toHaveLength(0);
        expect(stops()).toBe(1);
    } finally { guardian.goOn(); }
});

it.skipIf(process.platform === "win32")("stops the container that a killed session was to stop, also if the next one does not start",async () => {
    const terminal = await session("terminal","command"), guardian = await killable(terminal.pid)();
    try {
        const {code,text} = await run(process.execPath,[join(home,"session.mts"),"next","claude","fails"]).ended();
        expect([code,text]).toEqual([1,expect.stringContaining("no answer")]);
        expect(locks()).toHaveLength(0);
        expect(stops()).toBe(1);
    } finally { guardian.goOn(); }
});

it.skipIf(process.platform === "win32")("stops the container also if the next session is killed while it starts",async () => {
    const terminal = await session("terminal","command"), guardian = await killable(terminal.pid)();
    try {
        const next = await session("next","claude","hangs");
        process.kill(next.pid,"SIGKILL");
        await next.gone;
        expect(stops()).toBe(0);
    } finally { guardian.goOn(); }
    await until(() => expect(stops()).toBe(1));
});

it.skipIf(process.platform === "win32")("stops the containers of two engines after the last session",async () => {
    const preparing = await session("preparing","claude","unnamed"), hosts = ["unix:///one","unix:///two"];
    const others = [];
    for (const host of hosts) { vi.stubEnv("DOCKER_HOST",host); others.push(await session(host.slice(8),"command")); }
    for (const other of others) expect(await other.end()).toEqual({code:0,text:""});
    expect(stops()).toBe(0);
    expect(await preparing.end()).toEqual({code:0,text:""});
    expect(readFileSync(join(home,"stopped"),"utf8").trim().split("\n")).toEqual(hosts);
});

it.skipIf(process.platform === "win32")("lets later sessions end without an error although an earlier container cannot be stopped",async () => {
    const preparing = await session("preparing","claude","unnamed");
    vi.stubEnv("DOCKER_HOST","unix:///gone");
    const gone = await session("gone","command");
    expect(await gone.end()).toEqual({code:0,text:""});
    const warned = {code:0,text:expect.stringMatching(/container a{12} of an earlier session could not be stopped[^]*--host unix:\/\/\/gone stop a{12}/)};
    expect(await preparing.end()).toEqual(warned);
    vi.stubEnv("DOCKER_HOST","unix:///one");
    expect(await (await session("next","command")).end()).toEqual(warned);
    expect(stops()).toBe(1);
});
