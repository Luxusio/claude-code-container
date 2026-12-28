import { systemFolders } from "./helpers/programs.js";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Coordinator } from "../agent/adapters/server.js";
import { ATTACHED, FOLDERS_LABEL, hasFolders } from "../container/adapters/attached-folders.js";
import { bindMountSourceIdentityDigest, captureBindMountSourceIdentity } from "../container/adapters/container-mount-observations.js";
import type { ContainerExecPorts, ContainerStartOptions } from "../container/ports/container-exec.js";
import { _resetRuntimeCacheForTest, _setRuntimeInfoForTest, captureNativeRuntimeInvocation, runWithNativeRuntimeInvocation } from "../container-runtime.js";
import { containerFiles, containerRunning, observeContainer } from "../environment/adapters/container.js";
import { projectToolsTrusted } from "../environment/adapters/mise.js";
import { preparedContainerPorts } from "../environment/composition/prepared-container.js";
import { preparedContainerVariable } from "../environment/domain/environment.js";
import { dockerTerminal } from "../execution/adapters/docker-terminal.js";
import { placeInContainer } from "../folder-access.js";
import { nativeProjects } from "../project/composition/native.js";
import { preparedContainer, runningContainer } from "../server/adapters/container-lookup.js";
import { ServerError } from "../server/adapters/errors.js";
import { agentCommand } from "../server/composition/agent-start.js";
import { createSessions } from "../server/composition/sessions.js";
import type { OwnerClient } from "../terminal/adapters/owner-client.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** The folders whose identity was looked up. */
const looked = vi.hoisted(() => vi.fn());
vi.mock("../container/adapters/container-mount-observations.js",async original => {
    const real = await original<typeof import("../container/adapters/container-mount-observations.js")>();
    return {...real,captureBindMountSourceIdentity:(path: string) => { looked(path); return real.captureBindMountSourceIdentity(path); }};
});

const id = "a".repeat(64);
let home: string;
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    for (const name of ["CCC_PROFILE","CCC_CLAUDE_ACCOUNTS","CCC_CODEX_ACCOUNTS","CCC_AGY_ACCOUNTS","CCC_DOCKER_SOCKET"]) vi.stubEnv(name,"");
    vi.spyOn(console,"error").mockImplementation(() => undefined);
    // The computer may have no Docker.
    _setRuntimeInfoForTest({runtime:"docker"});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

function native(status = {exists:true,running:true,containerId:id,imageId:"i"}) {
    const start = vi.fn((..._args: unknown[]) => "ccc-app"), prepareCommand = vi.fn(), installProjectTools = vi.fn(), ensureProjectTools = vi.fn();
    const prepareContainer = vi.fn(() => ({start,initialize:vi.fn()}));
    const ports = {containerStatus:() => status,prepareContainer,prepareCommand,installProjectTools,ensureProjectTools} as unknown as ContainerExecPorts<object>;
    return {ports,start,prepareContainer,prepareCommand,installProjectTools,ensureProjectTools};
}
/** A script stands for docker. It never reaches the real one. */
function standin() {
    const file = join(home,"bin/docker");
    mkdirSync(join(home,"bin"),{recursive:true});
    writeFileSync(file,"#!/bin/sh\necho '{\"Name\":\"default\",\"Endpoints\":{\"docker\":{\"Host\":\"unix:///nonexistent\"}}}'");
    chmodSync(file,0o755);
    vi.stubEnv("PATH",join(home,"bin") + systemFolders);
    vi.stubEnv("DOCKER_HOST","unix:///nonexistent");
    return {file,invocation:captureNativeRuntimeInvocation("docker")};
}
it.skipIf(process.platform === "win32")("names Git settings of the container among what is lost, also if this computer has some", () => {
    const box = join(home,"box"), own = join(box,"home/ccc/.gitconfig"), written = join(box,"usr/local/lib/ccc/gitconfig");
    const {file,invocation} = standin();
    writeFileSync(file,`#!/bin/sh
for word; do case $word in
    diff) printf 'C /home/ccc/.gitconfig\\nA /tmp/x\\n'; exit;;
    inspect) echo '[{"Id":"x","State":{"Running":false},"Config":{},"Mounts":[]}]'; exit;;
    ${id}:*) path=\${word#*:}; exec tar -cf - -C "${box}\${path%/*}" "\${path##*/}";;
esac; done
`);
    for (const path of [own,written]) mkdirSync(dirname(path),{recursive:true});
    writeFileSync(join(home,".gitconfig"),"[user]\n\tname = Me\n");
    const lost = () => runWithNativeRuntimeInvocation(invocation,() => containerFiles(id)!.total);
    const settings = "[user]\n\tname = Me\n[safe]\n\tdirectory = *\n";
    writeFileSync(own,"[safe]\n\tdirectory = *\n");
    expect(lost()).toBe(1);
    writeFileSync(own,settings);
    expect(lost()).toBe(2);
    writeFileSync(written,settings);
    expect(lost()).toBe(1);
    writeFileSync(own,settings + "[alias]\n\tst = status\n");
    expect(lost()).toBe(2);
    rmSync(own);
    symlinkSync(written,own);
    expect(lost()).toBe(2);
});

const intent = {runtime:"docker",target:"ccc-app",workdir:"/project/app",environment:[["A","1"],["MISE_TRUSTED_CONFIG_PATHS","/project/app"]],command:{kind:"command",arguments:["codex"]}} as never;

it("lets an agent of the page join only the prepared container, without replacing it or installing its tools", async () => {
    const n = native(), ports = preparedContainerPorts(n.ports,id,() => true);
    expect(ports.containerStatus("ccc-app").containerId).toBe(id);
    // Its own image is good enough, so no newer one is downloaded for it.
    ports.prepareContainer();
    expect(n.prepareContainer).toHaveBeenLastCalledWith({joinedContainerId:id});
    ports.prepareContainer().start("/app",() => undefined,{mounts:[],profile:"work",assertReplacementApproved() {},replacementGuard(recreate) { recreate(); return true; },onReady:() => undefined,onStarted:() => undefined});
    const options = n.start.mock.calls[0][2] as ContainerStartOptions, recreate = vi.fn();
    expect(options.profile).toBe("work");
    expect(options.replacementGuard(recreate)).toBe(false);
    expect(recreate).not.toHaveBeenCalled();
    ports.installProjectTools("ccc-app","/project/app");
    await ports.ensureProjectTools("/app");
    expect(n.installProjectTools).not.toHaveBeenCalled();
    expect(n.ensureProjectTools).not.toHaveBeenCalled();
    for (const other of [{running:false,containerId:id},{running:true,containerId:"b".repeat(64)}])
        expect(() => preparedContainerPorts(native({exists:true,imageId:"i",...other}).ports,id).containerStatus("ccc-app")).toThrow(/no longer runs/);
    // Account variables of the user may choose another profile. Its container is still never replaced.
    expect(preparedContainerPorts(native({exists:true,imageId:"i",running:false,containerId:"b"}).ports,undefined).containerStatus("x").running).toBe(false);
});

it("never passes trust of the project's mise files on, and ignores them until the user trusted them", async () => {
    const n = native();
    await preparedContainerPorts(n.ports,id,() => false).prepareCommand(intent);
    await preparedContainerPorts(n.ports,id,() => true).prepareCommand(intent);
    expect(n.prepareCommand.mock.calls.map(([i]) => i.environment)).toEqual([
        [["A","1"],["MISE_TRUSTED_CONFIG_PATHS",""],["MISE_IGNORED_CONFIG_PATHS","/project/app"]],
        [["A","1"],["MISE_TRUSTED_CONFIG_PATHS",""]]]);
    const {invocation} = standin();
    expect(dockerTerminal({invocation,containerId:id,cwd:"/project/app"},randomUUID(),{}).args).toContain("MISE_TRUSTED_CONFIG_PATHS=");
});

it.skipIf(process.platform === "win32")("tells a missing container and an untrusted file from a missing answer", () => {
    const {file,invocation} = standin();
    const answer = <T>(script: string, ask: () => T) => { writeFileSync(file,"#!/bin/sh\n" + script); return runWithNativeRuntimeInvocation(invocation,ask); };
    const running = (value: boolean) => `echo '${JSON.stringify([{Id:id,State:{Running:value},Config:{Labels:{}},Mounts:[]}])}'`;
    expect(answer(running(true),() => containerRunning(id))).toBe(true);
    expect(answer(running(false),() => containerRunning(id))).toBe(false);
    // Only the complete list proves that a container is gone. The wording of the failure proves nothing.
    const gone = (list: string) => `case "$*" in *"container inspect"*) echo "$words" >&2; exit 1;; *"container ls"*) ${list};; *) exit 9;; esac`;
    for (const words of ["Error response from daemon: No such container: x","Fehler: Container nicht gefunden"]) {
        const said = "words='" + words + "'\n";
        expect(answer(said + gone(`echo '${"b".repeat(64)} other'`),() => containerRunning(id))).toBe(false);
        expect(answer(said + gone(`echo '${id} ccc-app'`),() => containerRunning(id))).toBeUndefined();
        expect(answer(said + gone("exit 1"),() => containerRunning(id))).toBeUndefined();
    }
    expect(answer("echo 'Cannot connect to the Docker daemon' >&2; exit 1",() => containerRunning(id))).toBeUndefined();
    const trusted = () => projectToolsTrusted(id,"/project/app");
    expect(answer("echo '/project/app: trusted'",trusted)).toBe(true);
    expect(answer("echo '/project/app: trusted'; echo '/project: untrusted'",trusted)).toBe(false);
    expect(answer("echo 'No trusted config files found.' >&2",trusted)).toBe(true);
    expect(answer("exit 1",trusted)).toBe(false);
    // Another version of mise may say it in other words. That is no trust.
    expect(answer("echo '/project/app: not trusted yet'",trusted)).toBe(false);
    expect(answer("echo '/project/app: ignored'; echo '/project: trusted'",trusted)).toBe(false);
    expect(answer("",trusted)).toBe(false);
});

it("tells why Docker cannot be used, in the start as in the state", () => {
    const root = join(home,"app"), bin = join(home,"bin");
    for (const path of [root,bin]) mkdirSync(path);
    vi.stubEnv("PATH",bin);
    vi.stubEnv("DOCKER_HOST","unix:///nonexistent");
    vi.stubEnv("CCC_RUNTIME","");
    const program = (name: string, answers = "") => writeFileSync(join(bin,name),`#!/bin/sh
case "$*" in --version) echo 'version 27.0.0'; exit;; *"context inspect"*) echo '{"Name":"default","Endpoints":{"docker":{"Host":"unix:///nonexistent"}}}'; exit;; esac
${answers}
echo 'Cannot connect to the Docker daemon at unix:///nonexistent. Is the docker daemon running?' >&2; exit 1`,{mode:0o755});
    const codes = () => {
        _resetRuntimeCacheForTest();
        try { preparedContainer(root,root); } catch (error) { return [(error as ServerError).code,observeContainer(root,"default").reason]; }
    };
    expect(codes()).toEqual(["engine-missing","engine-missing"]);
    program("docker");
    expect(codes()).toEqual(["engine-unavailable","engine-unavailable"]);
    program("podman");
    expect(codes()).toEqual(["engine-unsupported","engine-unsupported"]);
    vi.stubEnv("CCC_RUNTIME","docker");
    expect(codes()).toEqual(["engine-unavailable","engine-unavailable"]);
    // The choice of the user does not mean that the program is there.
    rmSync(join(bin,"docker"));
    expect(codes()).toEqual(["engine-missing","engine-missing"]);
    program("docker",'case "$*" in *info*) echo {}; exit;; *" ps "*) exit;; *) echo "Error: No such object" >&2; exit 1;; esac');
    expect(codes()).toEqual(["environment-not-ready",undefined]);
    _resetRuntimeCacheForTest();
});

it.skipIf(process.platform === "win32").each<[string,string,string]>([
    ["engine-forbidden","unix:///nonexistent","permission denied while trying to connect to the docker API at unix:///nonexistent"],
    ["engine-remote","tcp://build.test:2376","Cannot connect to the Docker daemon at tcp://build.test:2376. Is the docker daemon running?"],
    ["engine-colima","unix:///home/a/.colima/default/docker.sock","Cannot connect to the Docker daemon at unix:///home/a/.colima/default/docker.sock. Is the docker daemon running?"],
    ["engine-context-missing","",'context "gone": context not found: open /x/meta.json: no such file or directory'],
])("names the cause %s in the start as in the state",(code,host,said) => {
    const root = join(home,"app"), bin = join(home,"bin");
    for (const path of [root,bin]) mkdirSync(path);
    vi.stubEnv("PATH",bin);
    vi.stubEnv("CCC_RUNTIME","docker");
    const context = host ? `*"context inspect"*) echo '{"Name":"default","Endpoints":{"docker":{"Host":"${host}"}}}'; exit;;` : "";
    writeFileSync(join(bin,"docker"),`#!/bin/sh\ncase "$*" in *--version) echo 'version 27.0.0'; exit;; ${context} esac\necho '${said}' >&2; exit 1`,{mode:0o755});
    _resetRuntimeCacheForTest();
    expect(observeContainer(root,"default").reason).toBe(code);
    expect(() => preparedContainer(root,root)).toThrow(expect.objectContaining({code}));
    _resetRuntimeCacheForTest();
});

it.skipIf(process.platform === "win32")("calls a container running after its project folder was replaced, and looks at no other folder for that", () => {
    const {file,invocation} = standin(), root = join(home,"app"), beside = join(home,"beside"), place = placeInContainer(root);
    vi.stubEnv("CCC_RUNTIME","docker");
    for (const path of [root,beside]) mkdirSync(path);
    const identity = (path: string) => bindMountSourceIdentityDigest(captureBindMountSourceIdentity(path));
    const labels = {"ccc.managed":"true","ccc.project.path":root,[FOLDERS_LABEL]:ATTACHED}, details = {Id:id,Name:"/ccc-app",State:{Running:true},Config:{Labels:labels},Mounts:[]};
    const folders = [{host:root,target:place,identity:identity(root)},{host:beside,target:"/project/beside",identity:identity(beside)}];
    mkdirSync(join(home,".ccc/run/attached"),{recursive:true});
    writeFileSync(join(home,`.ccc/run/attached/${id}.json`),JSON.stringify({started:"now",folders}));
    writeFileSync(file,`#!/bin/sh
case "$*" in
  *State.StartedAt*) echo '7 now sha256:a []';;
  *" exec "*) printf '1 0 0:1 / / rw\\n2 1 0:2 / ${place} rw\\n3 1 0:2 / /project/beside rw\\n';;
  *"container inspect"*) echo '${JSON.stringify([details])}';;
  *inspect*) echo '${JSON.stringify(details)}';;
  *--version*) echo 'version 27.0.0';;
  *" ps "*) echo ${id};;
  *) echo '{}';;
esac`);
    const seen = () => runWithNativeRuntimeInvocation(invocation,() => observeContainer(root,"default"));
    expect(seen()).toMatchObject({state:"running",id});
    expect(seen().empty).toBeUndefined();
    looked.mockClear();
    expect(runWithNativeRuntimeInvocation(invocation,() => hasFolders(id,[place]))).toBe(true);
    expect(looked.mock.calls).toEqual([[root]]);
    renameSync(root,root + "-old");
    mkdirSync(root);
    expect(seen()).toMatchObject({state:"running",empty:true,id});
});

it.skipIf(process.platform === "win32")("starts nothing new in a running container that controls Docker, unless the user allows it", () => {
    const {file,invocation} = standin(), root = join(home,"app");
    mkdirSync(root);
    vi.stubEnv("CCC_RUNTIME","docker");
    const labels = {"ccc.managed":"true","ccc.project.path":root,"ccc.project.mount-identity":bindMountSourceIdentityDigest(captureBindMountSourceIdentity(root))};
    const mounted = (...destinations: string[]) => {
        const details = {Id:id,State:{Running:true},Config:{Labels:labels},Mounts:destinations.map(Destination => ({Destination}))};
        // `gone` and `silent` answer only the question about the mounts.
        writeFileSync(file,`#!/bin/sh
case "$*" in
  *"container inspect"*) [ -e "${home}/silent" ] && exit 1; [ -e "${home}/gone" ] && exit 1; echo '${JSON.stringify([details])}';;
  *"container ls"*) [ -e "${home}/silent" ] && exit 1; echo;;
  *inspect*) echo '${JSON.stringify(details)}';;
  *--version*) echo 'version 27.0.0';;
  *" ps "*) echo ${id};;
  *) echo '{}';;
esac`);
    };
    const joined = (find = preparedContainer) => runWithNativeRuntimeInvocation(invocation,() => {
        try { return find(root,root).containerId; } catch (error) { return (error as ServerError).code; }
    });
    mounted("/home/ccc/.claude");
    expect(joined()).toBe(id);
    for (const socket of ["/var/run/docker.sock","/run/docker.sock"]) {
        mounted("/home/ccc/.claude",socket);
        expect(joined()).toBe("replace-needed");
    }
    // A session that is in it already still gets its pasted images.
    expect(joined(runningContainer)).toBe(id);
    vi.stubEnv("CCC_DOCKER_SOCKET","1");
    expect(joined()).toBe(id);
    vi.stubEnv("CCC_DOCKER_SOCKET","");
    // Without an answer about its mounts nothing starts either.
    writeFileSync(join(home,"gone"),"");
    expect(joined()).toBe("environment-not-ready");
    writeFileSync(join(home,"silent"),"");
    expect(joined()).toBe("engine-unavailable");
});

it("starts a Docker agent only if its container already runs, and hands its ID over", async () => {
    mkdirSync(join(home,"app"));
    const projects = nativeProjects(), project = projects.open(join(home,"app")).project.id;
    const open = vi.fn(() => ({id:randomUUID(),key:"k"})), close = vi.fn();
    const host = {coordinator:{open,close,registry:{list:() => []}} as unknown as Coordinator,port:1,watch:vi.fn()};
    const call = vi.fn(async (action: string, request: {command: object}) => action === "list" ? {sessions:[]} : {...request,pid:1,refs:{}});
    const container = vi.fn((): never => { throw new ServerError("environment-not-ready",""); });
    const make = (find: typeof container | (() => {containerId: string})) => createSessions({projects,owner:{call} as unknown as OwnerClient,entry:"/ccc.js",hosted:() => host,host:async () => host,container:find as never});
    const request = {project,environment:"docker" as const,runtime:"claude" as const,origin:"user" as const,client:randomUUID(),cols:80,rows:24};
    await expect(make(container).start({...request,requestId:randomUUID()})).rejects.toMatchObject({code:"environment-not-ready"});
    expect(call.mock.calls.filter(([action]) => action === "start")).toEqual([]);
    // Nothing was registered that would have to be closed again.
    expect([open,close].map(f => f.mock.calls.length)).toEqual([0,0]);
    const started = await make(() => ({containerId:id})).start({...request,requestId:randomUUID()}) as unknown as {command: {env: Record<string,string>}};
    expect(started.command.env[preparedContainerVariable]).toBe(id);
    // The profile of a session on the page counts, not the one named for `ccc claude` in a terminal.
    vi.stubEnv("CCC_CLAUDE_ACCOUNTS","work");
    await expect(make(container).start({...request,requestId:randomUUID()})).rejects.toMatchObject({code:"environment-not-ready"});
    expect(started.command.env).not.toHaveProperty("CCC_CLAUDE_ACCOUNTS");
    vi.stubEnv("CCC_CODEX_ACCOUNTS","work");
    await expect(make(container).start({...request,runtime:"codex",requestId:randomUUID()})).rejects.toMatchObject({code:"environment-not-ready"});
    expect(agentCommand({environment:"docker",provider:"claude",cwd:home,profile:"default",port:1,key:"k",entry:"/ccc.js"}).env).not.toHaveProperty(preparedContainerVariable);
});
