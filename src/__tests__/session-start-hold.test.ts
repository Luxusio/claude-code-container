import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { coordinator } from "../agent/adapters/server.js";
import { nativeProjects } from "../project/composition/native.js";
import type { AccountService } from "../server/presentation/services.js";
import { createSessions, type StartSession } from "../server/composition/sessions.js";
import type { OwnerClient } from "../terminal/adapters/owner-client.js";
import { Hold } from "../terminal/application/hold.js";
import type { TerminalSummary } from "../terminal/application/sessions.js";
import { TerminalError } from "../terminal/domain/session.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// What a start has taken is settled by the terminal owner alone: by its answer, or without one by its list.
let home: string;
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    vi.stubEnv("SHELL","/bin/sh");
    mkdirSync(join(home,"app"));
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

type Outcome = "late" | "never" | "refused";
function world(mode: Outcome) {
    const open: {id: string; state: string; mode: string; refs: object}[] = [], conversation = randomUUID();
    const started = vi.fn(), never = vi.fn();
    const owner = {leftovers:() => [],call:async (method: string, params: any) => {
        if (method === "list") return {sessions:open};
        if (method === "settled") return new Promise(() => {});
        if (mode === "refused") throw new TerminalError("limit","full");
        const {id,project,requestId,refs} = params;
        // The answer is lost. The process appears a moment later.
        if (mode === "late") setTimeout(() => open.push({id,project,pid:process.pid,state:"running",requestId,refs,mode:"pty"} as never),1500);
        throw new TerminalError("unconfirmed","no answer");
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
    open.push({id:earlier,state:"exited",mode:"pty",refs});
    const sessions = createSessions({projects,owner,entry:"/x",hosted:() => host,host:async () => host,started,accounts:() => accounts,
        container:(_root,cwd) => ({invocation:{} as never,containerId:"c".repeat(64),cwd}),
        extended:async (_request,hold) => {
            hold.take({never});
            return {command:{file:"/bin/sh",args:[],cwd:home,env:{},mode:"pty"}};
        }});
    const start = (runtime: StartSession["runtime"], more: Partial<StartSession> = {}) => sessions.start({project:project.id,environment:"local",
        origin:"user",runtime,client:randomUUID(),requestId:randomUUID(),cols:80,rows:24,...more});
    const resume = (requestId = randomUUID()) => start("antigravity",{environment:"docker",resumeOf:earlier,requestId});
    return {sessions,started,never,start,resume,agents,host,isStarting:() => sessions.isStarting(project.id,checkout)};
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
    // Certain now, so nothing of it stays in the lists and another request may try.
    await vi.waitFor(() => expect(w.agents.registry.list()).toEqual([]),{timeout:9000});
    expect(w.host.watch).not.toHaveBeenCalled();
    await expect(w.resume()).rejects.toMatchObject({code:"unconfirmed"});
    w.agents.shutdown();
});

const session = {id:"s"} as TerminalSummary;
const unclear = () => false;

it("settles everything exactly once, the last taken first, whatever one of them throws", async () => {
    const order: string[] = [], report = vi.fn();
    const take = (hold: Hold) => {
        hold.take({opened:() => order.push("first opened"),never:() => order.push("first never")});
        hold.take({opened() { throw new Error("broken"); },never() { throw new Error("broken"); }});
        hold.take({opened:() => order.push("last opened"),never:() => order.push("last never")});
    };
    expect(await Hold.during(async hold => {
        take(hold);
        return Hold.hand(hold,async () => session,unclear,async () => undefined);
    },report)).toBe(session);
    expect(order.splice(0)).toEqual(["last opened","first opened"]);
    // The preparation failed, so nothing was sent.
    await expect(Hold.during(async hold => { take(hold); throw new Error("no container"); },report)).rejects.toThrow("no container");
    expect(order).toEqual(["last never","first never"]);
    expect(report).toHaveBeenCalledTimes(2);
    // Whoever took something after the request was sent would never hear of its end.
    await expect(Hold.during(async hold => {
        await Hold.hand(hold,async () => session,unclear,async () => undefined);
        hold.take({});
    })).rejects.toThrow("after the request was sent");
});

it("says that a start is unclear before it says what became of it", async () => {
    for (const found of [session,undefined]) {
        const order: string[] = [];
        await expect(Hold.during(async hold => {
            hold.take({unclear:() => order.push("unclear"),opened:() => order.push("opened"),never:() => order.push("never")});
            return Hold.hand(hold,async () => { throw new Error("no answer"); },() => true,async () => found);
        })).rejects.toThrow("no answer");
        expect(order[0]).toBe("unclear");
        await vi.waitFor(() => expect(order).toEqual(["unclear",found ? "opened" : "never"]));
    }
});
