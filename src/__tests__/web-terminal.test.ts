import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { nativeProjects } from "../project/composition/native.js";
import { terminalSessions } from "../terminal/application/sessions.js";
import { TerminalReplay } from "../terminal/domain/replay.js";
import { createTerminalService } from "../terminal/presentation/service.js";
import { launcher, stopOwner, temporaryHome } from "./helpers/terminal-owner.js";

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
        id:randomUUID, now:()=>1, changed:vi.fn(), reclaim:vi.fn(async () => true), survivor:() => "gone",
        open(_command,_size,_output,exit) {
            exits.push(exit);
            return {pid:exits.length,write:vi.fn(),resize:vi.fn(),kill:close};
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

it("starts only on explicit requests, rejects paths, commands and invalid dimensions", async () => {
    vi.stubEnv("HOME",temporaryHome());
    const service = createTerminalService(process.cwd());
    const start = {client:randomUUID(), cols:80, rows:24};
    try {
        expect(await service.handle("terminalList",{})).toEqual({sessions:[]});
        for (const part of [{cwd:"/"},{env:{}},{argv:["sh"]},{cols:501},{rows:1},{client:"x"}]) {
            await expect(service.handle("terminalStart",{...start,...part})).rejects.toThrow();
        }
        // Neither listing nor a refused request left a process or state behind.
        expect(existsSync(join(process.env.HOME!,".ccc"))).toBe(false);
    } finally {
        service.dispose();
        rmSync(process.env.HOME!,{recursive:true,force:true});
        vi.unstubAllEnvs();
    }
    await expect(service.handle("terminalStart",start)).rejects.toThrow(/closing/);
});

it("does not follow a folder that was replaced or turned into a link", async () => {
    const home = temporaryHome();
    vi.stubEnv("HOME",home);
    const a = join(home,"a"), b = join(home,"b");
    for (const path of [a,b]) mkdirSync(path);
    const projects = nativeProjects();
    const {project} = projects.open(a);
    projects.open(b);
    const service = createTerminalService(a,{launcher});
    const start = () => service.handle("terminalStart",{client:randomUUID(),cols:80,rows:24});
    try {
        renameSync(a,join(home,"moved"));
        mkdirSync(a);
        await expect(start()).rejects.toMatchObject({code:"folder-replaced"});
        rmSync(a,{recursive:true});
        symlinkSync(b,a);
        await expect(start()).rejects.toMatchObject({code:"folder-missing"});
        await expect(service.handle("terminalList",{})).rejects.toMatchObject({code:"folder-missing"});
        expect(projects.open(join(home,"moved")).project.id).toBe(project.id);
    } finally {
        service.dispose();
        rmSync(home,{recursive:true,force:true});
        vi.unstubAllEnvs();
    }
});

it.skipIf(process.platform==="win32")("runs three local PTYs, isolates input, transfers ownership and replays the exit", async () => {
    const cwd = temporaryHome();
    vi.stubEnv("SHELL","/bin/sh");
    vi.stubEnv("ENV","");
    vi.stubEnv("HOME",cwd);
    const service = createTerminalService(cwd,{launcher});
    const client = randomUUID();
    const other = randomUUID();
    const rpc = service.handle;
    const read = (id:string, after=0, viewer=client) => rpc("terminalRead",{id,after,client:viewer}) as
        Promise<{data:string;cursor:number;gap:boolean;owner:boolean;exited:boolean}>;
    const input = (id:string, data:string, owner=client) => rpc("terminalInput",{id,client:owner,data});
    async function until(id:string, expected:string, after=0, viewer=client) {
        let output = "";
        for (let i=0;i<25;i++) {
            const result = await read(id,after,viewer);
            output += result.data;
            after = result.cursor;
            if (output.includes(expected)) return {...result,output};
            if (result.exited) break;
        }
        throw new Error("Expected terminal output not observed");
    }
    try {
        const sessions = await Promise.all([0,1,2].map(()=>rpc("terminalStart",{client,cols:90,rows:30}))) as {id:string;pid:number}[];
        expect(new Set(sessions.map(s=>s.pid)).size).toBe(3);
        expect(((await rpc("terminalList",{})) as {sessions:object[]}).sessions).toEqual(expect.arrayContaining(sessions));
        const ids = sessions.map(s=>s.id);
        await Promise.all(ids.map((id,i)=>input(id,"stty -echo; pwd; printf '한글 %d\\n' "+i+"\r")));
        for (let i=0;i<3;i++) {
            const result = await until(ids[i],"한글 "+i);
            expect(result.output).toContain(cwd);
            expect(result.output).not.toContain("한글 "+((i+1)%3));
            expect((await read(ids[i])).data).toContain("한글 "+i);
        }
        const id = ids[0];
        expect((await read(id,0,other)).owner).toBe(false);
        await expect(input(id,"wrong",other)).rejects.toThrow(/Claim/);
        await expect(rpc("terminalResize",{id,client:other,cols:100,rows:37})).rejects.toThrow(/Claim/);
        await expect(rpc("terminalStop",{id,client:other})).rejects.toThrow(/Claim/);
        await rpc("terminalClaim",{id,client:other});
        await expect(input(id,"wrong")).rejects.toThrow(/Claim/);
        await rpc("terminalResize",{id,client:other,cols:100,rows:37});
        await input(id,"stty size\r",other);
        const resized = await until(id,"37 100",0,other);
        expect(resized.owner).toBe(true);
        const pending = read(id,resized.cursor,other);
        await input(id,"printf 'bye\\n'; exit\r",other);
        await pending;
        await until(id,"bye",resized.cursor,other);
        await vi.waitFor(async () => expect((await read(id,0,other)).exited).toBe(true));
        await rpc("terminalStop",{id,client:other});
        await expect(read(id)).rejects.toThrow();
        const left = (await rpc("terminalList",{}) as {sessions:{id:string}[]}).sessions;
        expect(left.map(s=>s.id).sort()).toEqual(ids.slice(1).sort());

        // Replace one shell with a program that ignores the ordinary PTY hangup.
        await input(ids[1],"trap '' HUP; printf 'ready:%s!\\n' $$; exec /bin/sleep 5\r");
        const ready = await until(ids[1],"!");
        const pid = Number(/ready:(\d+)!/.exec(ready.output)?.[1]);
        expect(pid).toBeGreaterThan(1);
        // Closing the server only disconnects. An explicit stop ends the program.
        service.dispose();
        const next = createTerminalService(cwd,{launcher});
        try {
            await new Promise(done=>setTimeout(done,1300));
            expect(() => process.kill(pid,0)).not.toThrow();
            await next.handle("terminalClaim",{id:ids[1],client:other});
            await next.handle("terminalStop",{id:ids[1],client:other});
            await vi.waitFor(() => expect(() => process.kill(pid,0)).toThrow(), {timeout:3500});
        } finally { next.dispose(); }
    } finally {
        service.dispose();
        await stopOwner(cwd);
        vi.unstubAllEnvs();
        rmSync(cwd,{recursive:true,force:true});
    }
},25000);
