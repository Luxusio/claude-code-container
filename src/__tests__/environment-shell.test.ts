// Who stops a container that the page did not prepare. Claims, guardians, clean-up and the processes that hold them
// are real and run from the sources. A script stands for docker, and `session` for a `ccc` command around its CLI.
import { systemFolders } from "./helpers/programs.js";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Coordinator } from "../agent/adapters/server.js";
import { bindMountSourceIdentityDigest, captureBindMountSourceIdentity } from "../container/adapters/container-mount-observations.js";
import { captureNativeRuntimeInvocation } from "../container-runtime.js";
import { observeContainer } from "../environment/adapters/container.js";
import { nativeProjects } from "../project/composition/native.js";
import { createSessions } from "../server/composition/sessions.js";
import { createNativeSessionClaimObservationStore } from "../session/adapters/session-claim-observation.js";
import { captureNativeSessionOwnership } from "../session/adapters/session-ownership.js";
import type { OwnerClient } from "../terminal/adapters/owner-client.js";
import { getProjectId } from "../utils.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

const id = "a".repeat(64);
let home: string, root: string, children: ChildProcess[];
beforeEach(() => {
    home = temporaryHome(); root = join(home,"app"); children = [];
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
while :; do case "$1" in --config|--host) shift 2;; --*) shift;; *) break;; esac; done
running=true; [ -e "${home}/stopped" ] && running=false
case "$1" in
  context) echo '{"Name":"default","Endpoints":{"docker":{"Host":"unix:///nonexistent"}}}';;
  ps) echo ${id};;
  inspect) printf '{"Id":"${id}","State":{"Running":%s},"Config":{"Labels":${JSON.stringify(labels)}},"Mounts":[]}\\n' $running;;
  stop) echo x >> "${home}/stopped";;
  info) [ ! -e "${home}/silent" ] || exit 1; echo Linux;;
esac
`,{mode:0o755});
    writeFileSync(join(home,"session.mts"),`
import {existsSync,writeFileSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
import {acquireHostSessionOwnership,cleanupSession,confirmSessionOwnership,setSessionCleanupEnabled} from ${JSON.stringify(import.meta.resolve("../session.ts"))};
import {inspectSessionContainerOwnership} from ${JSON.stringify(import.meta.resolve("../docker.ts"))};
import {getProjectId} from ${JSON.stringify(import.meta.resolve("../utils.ts"))};
const [name,tool,unnamed]=process.argv.slice(2),root=${JSON.stringify(root)};
await acquireHostSessionOwnership({projectId:getProjectId(root),projectPath:root,toolName:tool},r=>({...inspectSessionContainerOwnership(r.projectPath,r.profile),runtime:"docker",...(unnamed?{containerId:null}:{})}));
if(!unnamed){ setSessionCleanupEnabled(true); await confirmSessionOwnership(); }
writeFileSync(${JSON.stringify(home + "/")}+name+"-ready","");
while(!existsSync(${JSON.stringify(home + "/")}+name+"-end")) await delay(50);
try{cleanupSession();}catch(error){console.error(error.message);process.exit(1);}
process.exit(0);`);
});
afterEach(async () => {
    for (const child of children) if (child.exitCode === null) child.kill("SIGKILL");
    await vi.waitFor(() => expect(claims()).toHaveLength(0),20000).catch(() => undefined);
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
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
    return {pid:child.pid!,text:() => text,end:() => child.kill(),ended:() => new Promise<{code: number | null; text: string}>(done => { if (child.exitCode !== null) done({code:child.exitCode,text}); else child.once("close",code => done({code,text})); })};
}
/** One `ccc` command. `unnamed`: it still prepares and has named no container. `end` is what its CLI does when the user leaves it. */
async function session(name: string, tool: string, unnamed = false) {
    const child = run(process.execPath,[join(home,"session.mts"),name,tool,...(unnamed ? ["unnamed"] : [])]);
    await until(() => expect(existsSync(join(home,name + "-ready"))).toBe(true)).catch(() => { throw new Error("Not started: " + child.text()); });
    return {pid:child.pid,end() { writeFileSync(join(home,name + "-end"),""); return child.ended(); }};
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
    const preparing = await session("preparing","claude",true), terminal = await session("terminal","command"), since = Date.now();
    expect(await terminal.end()).toEqual({code:0,text:""});
    expect(Date.now() - since).toBeLessThan(6000);
    expect(stops()).toBe(0);
    expect(await preparing.end()).toEqual({code:0,text:""});
    expect(stops()).toBe(1);
});

it.skipIf(process.platform === "win32")("stops the container when two sessions that started together end together",async () => {
    const [preparing,terminal] = await Promise.all([session("preparing","claude",true),session("terminal","command")]);
    expect(await Promise.all([preparing.end(),terminal.end()])).toEqual([{code:0,text:""},{code:0,text:""}]);
    expect(stops()).toBe(1);
    expect(locks()).toHaveLength(0);
});

it.skipIf(process.platform === "win32")("stops the container that a killed session was to stop, after the last session",async () => {
    const terminal = await session("terminal","command"), [name] = locks(), file = join(home,".ccc/run/locks",name);
    const {guardian} = createNativeSessionClaimObservationStore().read(captureNativeSessionOwnership(file),{prefix:getProjectId(root)})!.observation;
    const preparing = await session("preparing","claude",true);
    // Whoever comes next removes the record before the guardian gets to it.
    process.kill(guardian.pid,"SIGSTOP");
    try {
        process.kill(terminal.pid,"SIGKILL");
        await until(() => expect(children[0].signalCode).toBe("SIGKILL"));
        expect(await preparing.end()).toEqual({code:0,text:""});
        expect(locks()).toHaveLength(0);
        expect(stops()).toBe(1);
    } finally { process.kill(guardian.pid,"SIGCONT"); }
});
