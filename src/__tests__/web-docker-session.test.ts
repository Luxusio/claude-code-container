import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PreparedDocker } from "../execution/adapters/docker.js";
import { nativeProjects } from "../project/composition/native.js";
import { ServerError } from "../server/adapters/errors.js";
import { createSessions, type HostedProject, type SessionPorts, type StartSession } from "../server/composition/sessions.js";

let home: string;
beforeEach(() => { home = realpathSync(mkdtempSync(join(tmpdir(),"ccc-docker-"))); vi.stubEnv("HOME",home); vi.stubEnv("USERPROFILE",home); vi.stubEnv("CCC_PROFILE",""); });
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
    const start = (extra: Partial<StartSession> = {}) => sessions.start({project:project.id,environment:"docker",runtime:"codex",profile:"work",client:randomUUID(),cols:80,rows:24,requestId:randomUUID(),...extra});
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

it("claims the container of an agent, so that its command replaces nothing, without failing over it", async () => {
    const claim = vi.fn(async () => { throw new Error("another ccc command works on it"); });
    const {start,started} = setup(true,claim);
    const session = await start();
    expect(started).toHaveLength(1);
    expect(claim).toHaveBeenCalledExactlyOnceWith(join(home,"app"),"work",4242,session.id);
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
