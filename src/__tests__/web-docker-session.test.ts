import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { coordinator } from "../agent/adapters/server.js";
import type { PreparedDocker } from "../execution/adapters/docker.js";
import { _setRuntimeInfoForTest } from "../container-runtime.js";
import { nativeProjects } from "../project/composition/native.js";
import { ServerError } from "../server/adapters/errors.js";
import { TerminalError, UnansweredRequest } from "../terminal/domain/session.js";
import { createSessions, type HostedProject, type SessionPorts, type StartSession } from "../server/composition/sessions.js";

let home: string;
beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(),"ccc-docker-"))); vi.stubEnv("HOME",home); vi.stubEnv("USERPROFILE",home); vi.stubEnv("CCC_PROFILE","");
    // This computer may have no container program.
    _setRuntimeInfoForTest({runtime:"docker"});
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

/** The terminal owner and the container are stand-ins. Nothing is run. */
function setup(running: boolean, claim: NonNullable<SessionPorts["claim"]>) {
    mkdirSync(join(home,"app"));
    const projects = nativeProjects(), project = projects.open(join(home,"app")).project;
    const started: Record<string,unknown>[] = [], opened = vi.fn(() => ({id:randomUUID(),key:"k"}));
    const owner = {leftovers:() => [],call:vi.fn(async (name: string, input: {id: string; requestId: string; refs: object; command: {cwd: string}}) => {
        if (name === "list") return {sessions:started};
        const session = {...input,cwd:input.command.cwd,pid:4242,state:"running"};
        started.push(session);
        return session;
    })} as unknown as SessionPorts["owner"];
    const container = vi.fn((): PreparedDocker => { if (!running) throw new ServerError("environment-not-ready","not running"); return {containerId:"a".repeat(64),cwd:"/project/app"} as PreparedDocker; });
    const assign = vi.fn(async () => undefined);
    const host = {port:1,watch:vi.fn(),coordinator:{open:opened,close:vi.fn(),registry:{list:() => []}}} as unknown as HostedProject;
    const sessions = createSessions({projects,owner,entry:"/ccc/index.js",hosted:() => host,host:async () => host,container,claim,accounts:() => ({assign}) as never});
    const start = (extra: Partial<StartSession> = {}) => sessions.start({project:project.id,environment:"docker",runtime:"codex",profile:"work",origin:"user",client:randomUUID(),cols:80,rows:24,requestId:randomUUID(),...extra});
    return {start,started,opened,assign,container};
}

it("starts an agent in Docker only in a container that already runs", async () => {
    const claim = vi.fn(async () => undefined);
    const {start,started,opened,assign,container} = setup(false,claim);
    // `ccc codex` itself would pull an image and create or replace a container.
    await expect(start()).rejects.toMatchObject({code:"environment-not-ready"});
    expect(container).toHaveBeenCalledWith(join(home,"app"),join(home,"app"),"work");
    expect([started.length,opened.mock.calls.length,assign.mock.calls.length,claim.mock.calls.length]).toEqual([0,0,0,0]);
});

it("leaves the claim of an agent's container to its own ccc command", async () => {
    const claim = vi.fn(async () => undefined);
    const {start,started} = setup(true,claim);
    await start();
    expect(started).toHaveLength(1);
    expect(claim).not.toHaveBeenCalled();
});

it("asks again for the protection of a shell that already runs, and names it", async () => {
    const claim = vi.fn(async () => undefined as void).mockRejectedValueOnce(new Error("busy"));
    // The command of a shell needs a real invocation. Only the repeat matters here.
    const {start,started} = setup(true,claim);
    const requestId = randomUUID(), id = randomUUID();
    const {project,refs} = {project:"",refs:{checkouts:[] as string[],cwdRef:"",environment:"docker",profile:"work",runtime:"shell"}};
    started.push({id,project,requestId,refs,cwd:join(home,"app"),pid:7,state:"running"});
    await expect(start({runtime:"shell",requestId})).rejects.toMatchObject({code:"not-protected",details:{session:id}});
    expect((await start({runtime:"shell",requestId})).id).toBe(id);
    expect(started).toHaveLength(1);
    expect(claim).toHaveBeenCalledTimes(2);
});

it("leaves nothing in the lists when an agent finds no room, however often it is tried", async () => {
    mkdirSync(join(home,"app"));
    const projects = nativeProjects(), project = projects.open(join(home,"app")).project.id, answer = {code:"history-full" as "history-full" | "limit" | "unconfirmed"};
    let finish = (_ok: boolean, _result: string) => {};
    const save = vi.fn(), agents = coordinator((_key,_provider,_prompt,done) => { finish = done; return () => undefined; },20000,{save,resume:() => () => undefined});
    agents.server.listen(0,"127.0.0.1");
    await once(agents.server,"listening");
    try {
        let suspended = true;
        const owner = {leftovers:() => [],call:async (name: string) => {
            if (name === "list") return {sessions:[]};
            if (name === "opened" && !suspended) return {owner:"owner",opened:false};
            throw answer.code === "unconfirmed" ? new UnansweredRequest("owner") : new TerminalError(answer.code,"refused");
        }} as unknown as SessionPorts["owner"];
        const host = {port:1,watch:vi.fn(),coordinator:agents,root:home} as unknown as HostedProject, failed = vi.fn();
        const sessions = createSessions({projects,owner,entry:"/ccc/index.js",hosted:() => host,host:async () => host,container:() => ({containerId:"a".repeat(64),cwd:"/project/app"}) as PreparedDocker,
            accounts:() => ({assign:async () => ({account:"a",label:"",env:{},started:vi.fn(),failed})}) as never});
        const start = () => sessions.start({project,environment:"docker",runtime:"codex",origin:"user",client:randomUUID(),cols:80,rows:24,requestId:randomUUID()});
        const job = await agents.registry.adopt(undefined,{provider:"claude",task:"work"});
        finish(true,"done");
        const before = await sessions.list(project);
        // More often than the registry has places. It would forget finished work to make room.
        for (let i = 0; i < 300; i++) {
            answer.code = i % 2 ? "limit" : "history-full";
            await expect(start()).rejects.toMatchObject({code:answer.code});
        }
        expect(await sessions.list(project)).toEqual(before);
        expect(agents.registry.result(undefined,job)).toMatchObject({result:"done"});
        expect(agents.registry.notifications()).toHaveLength(1);
        expect(failed).toHaveBeenCalledTimes(300);
        // Its key does not work any more either.
        expect(save.mock.lastCall![0]).toMatchObject({keys:[],sessions:[{id:job}]});
        // Without an answer the terminal may exist, so its agent stays until the owner says that it does not.
        answer.code = "unconfirmed";
        await expect(start()).rejects.toMatchObject({code:"unconfirmed"});
        expect((await sessions.list(project)).sessions).toHaveLength(2);
        suspended = false;
        await vi.waitFor(async () => expect(await sessions.list(project)).toEqual(before));
        expect(host.watch).not.toHaveBeenCalled();
        expect(failed).toHaveBeenCalledTimes(301);
    } finally { agents.shutdown(); }
});
