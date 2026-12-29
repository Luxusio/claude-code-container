// Closing a session, taking that back, and what returns after the computer or the process that holds the terminals stopped.
// Real owner processes and shells in a temporary HOME. No provider CLI.
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nativeProjects } from "../project/composition/native.js";
import type { Projects } from "../project/application/projects.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { closedSessions, restoredSessions } from "../server/adapters/closed.js";
import { sessionNames } from "../server/adapters/names.js";
import { sessionClosing } from "../server/composition/closing.js";
import { restoreSessions } from "../server/composition/restoring.js";
import { createSessions, openedByServer, type StartSession } from "../server/composition/sessions.js";
import { createTaskFeature } from "../task/presentation/feature.js";
import { ownerClient } from "../terminal/adapters/owner-client.js";
import { maxRunning, TerminalError } from "../terminal/domain/session.js";
import { alive, gone, launcher, ownerPid, stopOwner, temporaryHome, type OwnerConnection } from "./helpers/terminal-owner.js";

const local = it.skipIf(process.platform === "win32");
let home: string, owner: OwnerConnection, projects: Projects, project: string;
const client = randomUUID(), report = vi.fn();
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    vi.stubEnv("SHELL","/bin/sh");
    vi.stubEnv("ENV","");
    vi.stubEnv("CCC_PROFILE","");
    report.mockClear();
    mkdirSync(join(home,"a/inside"),{recursive:true});
    projects = nativeProjects();
    project = projects.open(join(home,"a")).project.id;
    owner = ownerClient({launcher});
});
afterEach(async () => {
    owner.close();
    await stopOwner(home);
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
/** Everything that a server has, as after its start. */
function server() {
    const names = sessionNames({enabled:() => true,report}), closed = closedSessions(), restored = restoredSessions();
    const ends = sessionClosing({owner,closed,client,report,changed:vi.fn()});
    const sessions = createSessions({projects,owner,entry:"/ccc.js",names,closed,restored,makeRoom:ends.makeRoom,report,hosted:() => undefined,host:async () => { throw new Error("no agents here"); }});
    const closing = (time: number) => sessionClosing({owner,closed,client,report,changed:vi.fn(),time});
    const restore = (enabled = true) => restoreSessions({projects:() => [project],sessions,restored,names,enabled:() => enabled,closing:() => false,report});
    const list = async () => (await sessions.list(project)).sessions;
    return {sessions,closing,ends,restore,list,restored};
}
const shell = (more: Partial<StartSession> = {}): StartSession => ({project,environment:"local",runtime:"shell",origin:"user",cols:90,rows:30,requestId:randomUUID(),...more});

local("lets the first window type into a session that no window started", async () => {
    const {sessions} = server(), {id} = await sessions.start(shell()), window = randomUUID(), other = randomUUID();
    await owner.call("claim",{project,id,client:window,open:[window]});
    await expect(owner.call("claim",{project,id,client:other,open:[window,other]})).rejects.toMatchObject({code:"not-owner"});
});
async function endOwner(signal: NodeJS.Signals = "SIGKILL") {
    const pid = ownerPid(home)!;
    process.kill(pid,signal);
    await gone(pid);
}

local("ends a closed session only after the time in which the user can take it back", async () => {
    const {sessions,closing,list} = server(), quick = closing(0), slow = closing(60000);
    const kept = await sessions.start(shell()), ended = await sessions.start(shell());
    slow.close(project,kept.id);
    expect((await list()).find(s => s.id === kept.id)).toMatchObject({state:"running",closed:expect.any(Number)});
    await slow.reopen(project,kept.id);
    const back = (await list()).find(s => s.id === kept.id)!;
    expect(back).toMatchObject({state:"running",pid:kept.pid});
    expect(back).not.toHaveProperty("closed");

    quick.close(project,ended.id);
    await vi.waitFor(async () => expect((await list()).find(s => s.id === ended.id)).toMatchObject({state:"exited",closed:expect.any(Number)}),{timeout:20000});
    await expect(quick.reopen(project,ended.id)).rejects.toMatchObject({code:"exited"});
    expect(alive(kept.pid)).toBe(true);
    expect(report).not.toHaveBeenCalled();
});

local("lets the first window type into what a feature opened, and keeps what a window opened with that window", async () => {
    const {sessions} = server(), [feature,window,other] = [randomUUID(),randomUUID(),randomUUID()];
    const opened = await openedByServer(sessions).start(shell({client:feature})), own = await sessions.start(shell({client:window}));
    expect(await owner.call("claim",{project,id:opened.id,client:window,open:[window]})).toMatchObject({lease:expect.any(Number)});
    for (const id of [opened.id,own.id]) await expect(owner.call("claim",{project,id,client:other,open:[other]})).rejects.toMatchObject({code:"not-owner"});
});

local("ends the new session of a task that was finished meanwhile, unless a window types in it", async () => {
    const {sessions,list} = server(), opened = openedByServer(sessions), window = randomUUID();
    let meanwhile: (id: string) => Promise<unknown>;
    // Only the program is another one: a shell instead of an AI tool.
    const start = async ({client,requestId}: StartSession) => {
        const session = await opened.start(shell({client,requestId}));
        await meanwhile(session.id);
        return session;
    };
    const {actions} = createTaskFeature({projects,owner,report,services:{},events:{publish:vi.fn()},sessions:{...opened,start}} as unknown as FeatureContext);
    const call = async (name: string, input: object) => { const a = actions![name]; return await a.run(a.input.parse(input) as never) as {task: {id: string; revision: number}}; };
    const give = async (act: typeof meanwhile) => {
        const {task:{id,revision}} = await call("taskAdd",{project,title:"정리",requestId:randomUUID()});
        meanwhile = async session => { await act(session); await call("taskChange",{project,id,revision,state:"done"}); };
        await expect(call("taskGive",{project,id,revision})).rejects.toMatchObject({code:"changed"});
    };
    await give(async () => undefined);
    expect((await list()).map(s => s.state)).toEqual(["exited"]);
    await give(id => owner.call("claim",{project,id,client:window,open:[window]}));
    expect((await list()).map(s => s.state).sort()).toEqual(["exited","running"]);
    expect(report).not.toHaveBeenCalled();
});

local("gives the place of a closed session to a new one at once", async () => {
    const {sessions,ends,list} = server(), all = [];
    for (let i = 0; i < maxRunning; i++) all.push(await sessions.start(shell()));
    // The refusal says how many run, so that the user knows what to do.
    await expect(sessions.start(shell())).rejects.toMatchObject({code:"limit",details:{running:maxRunning,resting:[]}});
    ends.close(project,all[2].id);
    ends.close(project,all[1].id);
    expect(await sessions.start(shell())).toMatchObject({state:"running"});
    const now = await list();
    expect(now.filter(s => s.state !== "running").map(s => s.id)).toEqual([all[2].id]);
    ends.stop();
});

local("closes, takes back and ends the extra shells of a session with it", async () => {
    const {sessions,ends,list} = server(), root = await sessions.start(shell()), extra = await sessions.start(shell({parent:root.id}));
    ends.close(project,root.id,[extra.id]);
    const closed = (await list()).map(s => "closed" in s && s.closed);
    expect(closed).toEqual([expect.any(Number),closed[0]]);
    await ends.reopen(project,root.id,[extra.id]);
    expect((await list()).filter(s => "closed" in s)).toEqual([]);
    ends.close(project,root.id,[extra.id]);
    await ends.endAll();
    expect((await list()).map(s => s.state)).toEqual(["exited","exited"]);
});

local("the next server ends what the one before had closed", async () => {
    const first = server(), {id,pid} = await first.sessions.start(shell()), slow = first.closing(60000);
    slow.close(project,id);
    slow.stop();
    server().closing(0).resume();
    expect(await gone(pid,20000)).toBe(true);
});

local("repeats nothing that a running server saw end, unless the computer was restarted since", async () => {
    const {sessions,restore,list,restored} = server();
    await restore();
    const s = await sessions.start(shell());
    await endOwner();
    const seen = Date.now();
    restored.lost(project,[s.id],seen);
    await server().restore();
    expect((await list()).map(o => o.state)).toEqual(["lost"]);

    expect(restored.settled(seen - 1000).has(s.id)).toBe(true);
    expect(restored.settled(seen + 500).has(s.id)).toBe(false);
});

local("does not bring back after a restart what was lost long before", async () => {
    const {restored} = server(), [old,late] = [randomUUID(),randomUUID()], minute = 60000;
    restored.lost(project,[old],0);
    restored.stayed(minute,-1);
    expect(restored.settled(2 * minute).has(old)).toBe(false);
    restored.lost(project,[late],6 * minute);
    restored.stayed(7 * minute,-1);
    // The computer stops now and starts later.
    expect([...restored.settled(60 * minute)]).toEqual([old]);
    // The first server after that could not make the attempt, so the next one still does.
    restored.stayed(120 * minute,60 * minute);
    expect([...restored.settled(60 * minute)]).toEqual([old]);
});

local("opens the terminals again after a restart, once, in their folder and with their name", async () => {
    const first = server();
    await first.restore();
    const s = await first.sessions.start(shell({folder:"inside"})), below = await first.sessions.start(shell({parent:s.id}));
    const shut = await first.sessions.start(shell()), work = await first.sessions.start(shell({origin:"agent"}));
    await first.sessions.rename(project,s.id,"빌드");
    first.closing(60000).close(project,shut.id);
    await endOwner();
    const next = server();
    await next.restore();
    const list = await next.list(), again = list.find(o => "restored" in o && o.restored === s.id)!;
    expect(again).toMatchObject({state:"running",title:"빌드",cwd:join(home,"a/inside"),cols:90,rows:30,origin:"user"});
    expect(list.find(o => "restored" in o && o.restored === below.id)).toMatchObject({state:"running",parent:again.id});
    // The first window that shows it can type at once, and no other one takes that from it.
    const [window,other] = [randomUUID(),randomUUID()];
    expect(await owner.call("claim",{project,id:again.id,client:window,open:[window]})).toEqual({lease:2});
    await expect(owner.call("claim",{project,id:again.id,client:other,open:[other]})).rejects.toMatchObject({code:"not-owner"});
    // Neither what the user closed nor what an agent started is repeated.
    expect(list.map(o => o.id).sort()).toEqual([again.id,list.find(o => o.parent === again.id)!.id,shut.id,work.id].sort());
    expect(list.filter(o => o.state === "running")).toHaveLength(2);
    // Another start of the server finds nothing to do.
    await server().restore();
    expect((await server().list()).map(o => o.id).sort()).toEqual(list.map(o => o.id).sort());
    expect(report).not.toHaveBeenCalled();
});

local("leaves the input of a session that a feature started to the first window that shows it", async () => {
    const {sessions} = server(), window = randomUUID();
    const {id} = await openedByServer(sessions).start(shell({client:randomUUID(),origin:"automation"}));
    expect(await owner.call("claim",{project,id,client:window,open:[window]})).toEqual({lease:2});
    // One that a window started stays with it.
    const own = await sessions.start(shell({client:window}));
    const other = randomUUID();
    await expect(owner.call("claim",{project,id:own.id,client:other,open:[other]})).rejects.toMatchObject({code:"not-owner"});
});

local("leaves a terminal to the next server if this one ends while it opens it", async () => {
    const first = server();
    await first.restore();
    const {id} = await first.sessions.start(shell());
    await endOwner();
    const {sessions,restored} = server(), start = vi.fn(async () => { throw new TerminalError("closing",""); });
    await restoreSessions({projects:() => [project],sessions:{...sessions,start},restored,enabled:() => true,closing:() => false,report});
    expect(start).toHaveBeenCalledOnce();
    await server().restore();
    expect(await server().list()).toEqual([expect.objectContaining({restored:id,state:"running"})]);
    expect(report).not.toHaveBeenCalled();
});

local("does not take a folder that is gone for a defect when it opens again what ran", async () => {
    const first = server();
    await first.restore();
    const {id} = await first.sessions.start(shell());
    await endOwner();
    rmSync(projects.list()[0].checkouts[0].path,{recursive:true});
    await server().restore();
    expect(await server().list()).toEqual([expect.objectContaining({id,state:"lost"})]);
    expect(report).not.toHaveBeenCalled();
});

local("leaves a terminal to the next server also if another step fails while this one ends", async () => {
    const first = server();
    await first.restore();
    const {id} = await first.sessions.start(shell());
    await endOwner();
    let ending = false;
    const {sessions,restored} = server(), start = vi.fn(async () => { ending = true; throw new Error("connection lost"); });
    await restoreSessions({projects:() => [project],sessions:{...sessions,start},restored,enabled:() => true,closing:() => ending,report});
    expect(start).toHaveBeenCalledOnce();
    await server().restore();
    expect(await server().list()).toEqual([expect.objectContaining({restored:id,state:"running"})]);
    expect(report).not.toHaveBeenCalled();
});

local("returns also what ended with an orderly shutdown of the computer", async () => {
    const first = server();
    await first.restore();
    const {id} = await first.sessions.start(shell());
    await endOwner("SIGTERM");
    expect((await first.list())[0]).toMatchObject({id,state:"lost"});
    await server().restore();
    expect(await server().list()).toEqual([expect.objectContaining({restored:id,state:"running"})]);
});

local("opens nothing if the user does not want it, and nothing that an earlier version left behind", async () => {
    const {id} = await server().sessions.start(shell());
    await endOwner();
    // The first server of this version cannot tell how old that is.
    await server().restore();
    await server().restore();
    expect(await server().list()).toEqual([expect.objectContaining({id,state:"lost"})]);
    const second = await server().sessions.start(shell());
    await endOwner();
    await server().restore(false);
    await server().restore();
    expect((await server().list()).find(s => s.id === second.id)).toMatchObject({state:"lost"});
});

local("tells what a program in a shell reports, until the user has seen its result", async () => {
    const {sessions,list} = server(), {id} = await sessions.start(shell());
    await owner.call("claim",{project,id,client});
    const say = (state: string) => owner.call("input",{project,id,client,data:`printf '\\033]7501;state=${state}\\007'\r`});
    const shows = (state?: string) => vi.waitFor(async () => expect((await list())[0].activity?.state).toBe(state),{timeout:10000});
    await say("blocked");
    await shows("waiting");
    await say("done");
    await shows("ready");
    await owner.call("seen",{project,id});
    await shows(undefined);
});
