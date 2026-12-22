import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { coordinator } from "../agent/adapters/server.js";
import { nativeProjects } from "../project/composition/native.js";
import type { AccountService } from "../server/presentation/services.js";
import { createSessions, type StartSession } from "../server/composition/sessions.js";
import type { OwnerClient } from "../terminal/adapters/owner-client.js";
import { Hold, type Fate } from "../terminal/application/hold.js";
import type { TerminalSummary } from "../terminal/application/sessions.js";
import { TerminalError, UnansweredRequest } from "../terminal/domain/session.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// What a start has taken is settled by the terminal owner alone: by its answer, or without one by what it says about the start.
let home: string;
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    vi.stubEnv("SHELL","/bin/sh");
    mkdirSync(join(home,"app"));
    // The start only looks for the program. The one of the user must not decide these tests.
    mkdirSync(join(home,"bin"));
    writeFileSync(join(home,"bin/claude"),"#!/bin/sh\nexit 1\n",{mode:0o755});
    vi.stubEnv("PATH",join(home,"bin"));
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

/** `replaced`: the owner that was asked is gone, and its successor lists nothing. `older`: the owner cannot say what happened. */
type Outcome = "late" | "never" | "refused" | "replaced" | "older" | "first";
function world(mode: Outcome) {
    const open: {id: string; state: string; mode: string; refs: object}[] = [], conversation = randomUUID();
    const started = vi.fn(), never = vi.fn();
    let suspended = mode === "never";
    const owner = {leftovers:() => [],call:async (method: string, params: any) => {
        if (method === "list") return {sessions:open};
        if (method === "forget") throw new TerminalError("not-found","Refresh the terminal list.");
        if (method === "settled") return new Promise(() => {});
        if (method === "opened") {
            const session = open.find(s => s.id === params.id);
            if (mode === "older") throw new TerminalError("bad-request","Unknown terminal request.");
            if (suspended || mode === "late" && !session) throw new UnansweredRequest("owner");
            return {owner:mode === "replaced" ? "next" : "owner",opened:session !== undefined,...(session ? {session} : {})};
        }
        if (mode === "refused") throw new TerminalError("limit","full");
        const {id,project,requestId,refs} = params;
        const session = {id,project,pid:process.pid,state:"running",requestId,refs,title:"Session 1",mode:"pty"} as never;
        // It carried out an earlier attempt of the same request, whose answer was lost.
        if (mode === "first") return Object.assign(session,{id:randomUUID()});
        // The answer is lost. The process appears a moment later.
        if (mode === "late" || mode === "older") setTimeout(() => open.push(session),1500);
        throw new UnansweredRequest("owner");
    }} as unknown as OwnerClient;
    const projects = nativeProjects(), project = projects.open(join(home,"app")).project, checkout = project.checkouts[0].id;
    const agents = coordinator(() => () => {}), host = {coordinator:agents,port:1,watch:vi.fn()};
    // An ended agent whose conversation can be continued.
    const earlier = randomUUID(), refs = {checkouts:[checkout],cwdRef:checkout,environment:"docker",profile:"default",runtime:"antigravity"};
    const accounts = {
        assign:async () => undefined,
        accountOf:() => undefined,
        conversationsOf:() => new Map([[earlier,conversation]]),
    } as unknown as AccountService;
    open.push({id:earlier,state:"exited",mode:"pty",refs,title:"Antigravity 1"} as never);
    const sessions = createSessions({projects,owner,entry:"/x",hosted:() => host,host:async () => host,started,accounts:() => accounts,
        container:(_root,cwd) => ({invocation:{} as never,containerId:"c".repeat(64),cwd}),
        extended:async (_request,hold) => {
            hold.take({never});
            return {command:{file:"/bin/sh",args:[],cwd:home,env:{},mode:"pty"}};
        }});
    const start = (runtime: StartSession["runtime"], more: Partial<StartSession> = {}) => sessions.start({project:project.id,environment:"local",
        origin:"user",runtime,client:randomUUID(),requestId:randomUUID(),cols:80,rows:24,...more});
    const resume = (requestId = randomUUID()) => start("antigravity",{environment:"docker",resumeOf:earlier,evenIfGone:true,requestId});
    return {resumeOwner() { suspended = false; },project:project.id,sessions,started,never,start,resume,agents,host,isStarting:() => sessions.isStarting(project.id,checkout)};
}

it("announces a session whose start was confirmed late, and keeps its folder reserved until then", {timeout:15000}, async () => {
    const w = world("late");
    await expect(w.start("shell")).rejects.toMatchObject({code:"unconfirmed"});
    expect(w.isStarting()).toBe(true);
    expect(w.started).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(w.started).toHaveBeenCalledTimes(1),{timeout:6000});
    expect(w.isStarting()).toBe(false);
    w.agents.shutdown();
});

it("gives back what an extension session held once it is certain that nothing was opened", {timeout:15000}, async () => {
    const w = world("never");
    await expect(w.start("test.one/x")).rejects.toMatchObject({code:"unconfirmed"});
    expect(w.never).not.toHaveBeenCalled();
    w.resumeOwner();
    await vi.waitFor(() => expect(w.never).toHaveBeenCalledTimes(1),{timeout:9000});
    expect(w.isStarting()).toBe(false);
    expect(w.started).not.toHaveBeenCalled();
    w.agents.shutdown();
});

it("gives it back at once if the owner refused", async () => {
    const w = world("refused");
    await expect(w.start("test.one/x")).rejects.toMatchObject({code:"limit"});
    expect(w.never).toHaveBeenCalledTimes(1);
    expect(w.isStarting()).toBe(false);
    w.agents.shutdown();
});

it("lets no other request open a conversation while nobody knows whether the first one did", {timeout:15000}, async () => {
    const w = world("never"), requestId = randomUUID();
    await expect(w.resume(requestId)).rejects.toMatchObject({code:"unconfirmed"});
    await expect(w.resume()).rejects.toMatchObject({code:"conversation-open"});
    // The same request may ask again: the owner recognises it.
    await expect(w.resume(requestId)).rejects.toMatchObject({code:"unconfirmed"});
    await expect(w.start("claude")).rejects.toMatchObject({code:"unconfirmed"});
    w.resumeOwner();
    // Certain now, so nothing of it stays in the lists and another request may try.
    await vi.waitFor(() => expect(w.agents.registry.list()).toEqual([]),{timeout:9000});
    expect(w.host.watch).not.toHaveBeenCalled();
    await expect(w.resume()).rejects.toMatchObject({code:"unconfirmed"});
    w.agents.shutdown();
});

it("keeps what it cannot settle for certain, and says so", {timeout:20000}, async () => {
    const w = world("replaced"), requestId = randomUUID();
    await expect(w.start("claude",{requestId})).rejects.toMatchObject({code:"unconfirmed"});
    // The owner that got it may have run it. Nobody has the terminal now, so nothing is held or watched any more.
    await vi.waitFor(() => expect(w.agents.registry.saved()).toMatchObject([{phase:"unknown",over:true}]),{timeout:5000});
    expect([w.isStarting(),w.host.watch.mock.calls.length]).toEqual([false,0]);
    w.agents.shutdown();
});

it("waits for an owner of an earlier version until its list shows the session, unless the user removes it", {timeout:30000}, async () => {
    const w = world("older"), state = async () => (await w.sessions.list(w.project)).sessions.filter(s => s.refs.runtime === "claude").map(s => s.state);
    await expect(w.start("claude")).rejects.toMatchObject({code:"unconfirmed"});
    expect(await state()).toEqual(["unknown"]);
    expect(w.isStarting()).toBe(true);
    await vi.waitFor(async () => expect(await state()).toEqual(["running"]),{timeout:5000});
    await vi.waitFor(() => expect(w.started).toHaveBeenCalledTimes(1),{timeout:15000});
    expect(w.isStarting()).toBe(false);
    const other = w.agents.registry.open("claude",undefined,"local");
    w.agents.registry.doubt(other);
    await w.sessions.remove({project:w.project,id:other});
    expect(await state()).toEqual(["running"]);
    w.agents.shutdown();
});

it("leaves nothing of a repeated attempt behind if the first one opened the session", async () => {
    const w = world("first");
    const {id} = await w.start("claude");
    expect(w.agents.registry.list()).toEqual([]);
    expect(w.host.watch).not.toHaveBeenCalled();
    expect(w.isStarting()).toBe(false);
    expect(id).toBeTruthy();
    w.agents.shutdown();
});

const session = {id:"s"} as TerminalSummary;
/** A start that is answered, or whose fate is found out later. */
const handover = (fate?: Fate) => ({id:"s",unclear:() => fate !== undefined,open:async () => { if (fate) throw new Error("no answer"); return session; },
    settle:async () => fate!});

it("settles everything exactly once, the last taken first, whatever one of them throws", async () => {
    const order: string[] = [], report = vi.fn();
    const take = (hold: Hold) => {
        hold.take({opened:() => order.push("first opened"),never:() => order.push("first never")});
        hold.take({opened() { throw new Error("broken"); },never() { throw new Error("broken"); }});
        hold.take({opened:() => order.push("last opened"),never:() => order.push("last never")});
    };
    expect(await Hold.during(async hold => {
        take(hold);
        return Hold.hand(hold,handover());
    },report)).toBe(session);
    expect(order.splice(0)).toEqual(["last opened","first opened"]);
    // The preparation failed, so nothing was sent.
    await expect(Hold.during(async hold => { take(hold); throw new Error("no container"); },report)).rejects.toThrow("no container");
    expect(order).toEqual(["last never","first never"]);
    expect(report).toHaveBeenCalledTimes(2);
    // Whoever took something after the request was sent would never hear of its end.
    await expect(Hold.during(async hold => {
        await Hold.hand(hold,handover());
        hold.take({});
    })).rejects.toThrow("after the request was sent");
});

it("says that a start is unclear before it says what became of it", async () => {
    const ends = [[{kind:"opened",session},"opened"],[{kind:"never"},"never"],[{kind:"gone"},"gone"]] as const;
    for (const [fate,end] of ends) {
        const order: string[] = [];
        await expect(Hold.during(async hold => {
            hold.take({unclear:() => order.push("unclear"),opened:() => order.push("opened"),never:() => order.push("never"),gone:() => order.push("gone")});
            // Whoever knows only one way to give something back hears of that one.
            hold.take({never:reason => { if (end === "gone") expect(reason).toMatchObject({code:"unconfirmed"}); else expect(reason).toMatchObject({code:"undelivered"}); }});
            return Hold.hand(hold,handover(fate));
        })).rejects.toThrow("no answer");
        expect(order[0]).toBe("unclear");
        await vi.waitFor(() => expect(order).toEqual(["unclear",end]));
    }
});
