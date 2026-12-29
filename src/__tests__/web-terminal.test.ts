import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { terminalSessions } from "../terminal/application/sessions.js";
import { TerminalReplay } from "../terminal/domain/replay.js";

const noScreen = () => { throw new Error("Nothing prints that much here."); };

it("bounds replay, preserves Unicode packet boundaries and reports history loss", () => {
    const replay = new TerminalReplay();
    const text = "a".repeat(65535) + "😀한글" + "한".repeat(32);
    replay.append(text);
    const first = replay.read(0);
    expect(first.cursor).toBe(65535);
    const last = replay.read(first.cursor);
    expect(first.data + last.data).toBe(text);
    expect(last.caughtUp).toBe(true);
    replay.append("z".repeat(512 * 1024));
    const stale = replay.read(last.cursor);
    expect(stale.gap).toBe(true);
    expect(stale.data).toHaveLength(65536);
    expect(replay.read(stale.cursor).gap).toBe(false);
});

it("limits open and retained sessions and wakes blocked readers during shutdown", async () => {
    const close = vi.fn(async () => true);
    const exits: Array<() => void> = [];
    const cancel = vi.fn();
    const manager = terminalSessions({
        id:randomUUID, now:()=>1, changed:vi.fn(), requests:{has:() => false,add() {}}, reclaim:vi.fn(async () => true), survivor:() => "gone", screen:noScreen,
        open(_command,_size,_output,exit) {
            exits.push(exit);
            return {pid:exits.length,write:vi.fn(),resize:vi.fn(),pause:vi.fn(),resume:vi.fn(),kill:close};
        },
        timeout:()=>cancel,
    });
    const refs = {checkouts:["c"],cwdRef:"c",environment:"local",profile:"default",runtime:"shell"};
    const command = {file:"/bin/sh",args:[],cwd:"/",env:{},mode:"pty" as const};
    const open = (project = "p") => manager.start({project,client:"owner",size:{cols:80,rows:30},label:"Shell",refs,command});
    const first = open();
    for (let i=1; i<8; i++) open();
    expect(() => open()).toThrow();
    // One project's limit does not block another, and neither sees the other's sessions.
    const elsewhere = open("q");
    expect(manager.list("p").sessions.some(s=>s.id===elsewhere.id)).toBe(false);
    await expect(manager.read("p",elsewhere.id,0,"owner")).rejects.toThrow();
    exits[0]();
    expect((await manager.read("p",first.id,0,"owner")).exited).toBe(true);
    for (let i=0; i<9; i++) {
        open();
        exits[9+i]();
    }
    const remaining = manager.list("p").sessions;
    expect(remaining).toHaveLength(16);
    expect(remaining.some(s=>s.id===first.id)).toBe(false);
    const pending = manager.read("p",remaining[0].id,0,"owner");
    await manager.stop("p",remaining[0].id,"owner");
    expect((await pending).exited).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
    await manager.dispose();
    expect(close).toHaveBeenCalledTimes(8);
    expect(() => open()).toThrow();
});

it("removes the oldest ended session for a new one, but never an archived one", async () => {
    const exits: Array<() => void> = [];
    const manager = terminalSessions({
        id:randomUUID, now:() => 1, changed:vi.fn(), requests:{has:() => false,add() {}}, reclaim:vi.fn(async () => true), survivor:() => "gone", screen:noScreen, timeout:() => vi.fn(),
        open(_command,_size,_output,exit) { exits.push(exit); return {pid:1,write:vi.fn(),resize:vi.fn(),pause:vi.fn(),resume:vi.fn(),kill:async () => true}; },
    });
    const refs = {checkouts:["c"],cwdRef:"c",environment:"local",profile:"default",runtime:"shell"};
    const ended = () => {
        const s = manager.start({project:"p",client:"c",size:{cols:80,rows:24},label:"Shell",refs,command:{file:"/bin/sh",args:[],cwd:"/",env:{},mode:"pty"}});
        exits.at(-1)!();
        return s.id;
    };
    const kept = ended(), first = ended();
    manager.complete("p",kept,true);
    for (let i = 0; i < 16; i++) ended();
    const now = () => manager.list("p").sessions.map(s => s.id);
    // The archived one takes no place.
    expect(now()).toHaveLength(17);
    expect(now()).toContain(kept);
    expect(now()).not.toContain(first);
    for (const id of now()) manager.complete("p",id,true);
    ended();
    expect(now()).toHaveLength(18);
    manager.complete("p",kept,false);
    for (let i = 0; i < 15; i++) ended();
    expect(now()).not.toContain(kept);
});

it("gives the input to a window that asks by itself only if the holder is gone", async () => {
    let now = 1000;
    const manager = terminalSessions({
        id:randomUUID, now:() => now, changed:vi.fn(), requests:{has:() => false,add() {}}, reclaim:vi.fn(async () => true), survivor:() => "gone", screen:noScreen,
         timeout:wake => { setTimeout(wake); return () => undefined; },
        open:() => ({pid:1,write:vi.fn(),resize:vi.fn(),pause:vi.fn(),resume:vi.fn(),kill:async () => true}),
    });
    const refs = {checkouts:["c"],cwdRef:"c",environment:"local",profile:"default",runtime:"shell"};
    const {id} = manager.start({project:"p",client:"old",size:{cols:80,rows:24},label:"Shell",refs,command:{file:"/bin/sh",args:[],cwd:"/",env:{},mode:"pty"}});
    const ask = (client: string, open: string[]) => manager.claim("p",id,client,open);
    const refused = expect.objectContaining({code:"not-owner"});
    now += 19999;
    expect(() => ask("new",["new"])).toThrow(refused);
    // Typing, and reading alone, both show that the window is there.
    manager.input("p",id,"old","x",1,1);
    now += 19999;
    await manager.read("p",id,0,"old");
    now += 19999;
    expect(() => ask("new",["new"])).toThrow(refused);
    now += 2;
    // A tab in the background asks for nothing, but its browser still knows it.
    expect(() => ask("new",["new","old"])).toThrow(refused);
    expect(ask("new",["new"])).toEqual({lease:2});
    expect(() => manager.input("p",id,"old","y",1,2)).toThrow(refused);
    // Of two that ask at once only the first gets it. The button takes it at any time.
    expect(() => ask("third",["third"])).toThrow(refused);
    expect(manager.claim("p",id,"third")).toEqual({lease:3});
});

it("resumes shell on backpressure settled rejection and swallows rejected shell.started without unhandled rejection (Batch 8)", async () => {
    let onData!: (chunk: string) => void;
    const rejectSettled: ((err: Error) => void)[] = [];
    const pause = vi.fn(), resume = vi.fn();
    let rejectStarted!: (err: Error) => void;
    const started = new Promise<string | undefined>((_,fail) => { rejectStarted = fail; });
    const manager = terminalSessions({
        id:randomUUID, now:() => 1000, changed:vi.fn(), requests:{has:() => false,add() {}}, reclaim:vi.fn(async () => true), survivor:() => "gone",
        screen:() => ({write() {},resize() {},picture:async () => ({cols:80,rows:24,above:0,output:""}),settled:() => new Promise<void>((_,fail) => { rejectSettled.push(fail); }),dispose() {}}),
        timeout:wake => { setTimeout(wake); return () => undefined; },
        open:(_cmd,_size,data) => { onData = data; return {pid:1,started,write:vi.fn(),resize:vi.fn(),pause,resume,kill:async () => true}; },
    });
    const refs = {checkouts:["c"],cwdRef:"c",environment:"local",profile:"default",runtime:"shell"};
    manager.start({project:"p",client:"c",size:{cols:80,rows:24},label:"Shell",refs,command:{file:"/bin/sh",args:[],cwd:"/",env:{},mode:"pty"}});
    rejectStarted(new Error("started failed"));
    // Push >256KB replay + >1MB waiting threshold to trigger backpressure pause!
    onData("x".repeat(1_500_000));
    expect(pause).toHaveBeenCalledOnce();
    for (const fail of rejectSettled) fail(new Error("screen failed"));
    await vi.waitFor(() => expect(resume).toHaveBeenCalledOnce());
    // Follow-up output verifies waiting/drained cleared cleanly after rejection so small writes don't re-pause.
    onData("ok");
    expect(pause).toHaveBeenCalledOnce();
});
