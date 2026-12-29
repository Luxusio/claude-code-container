// What the terminal owner must not conclude from a missing answer.
import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { nativeTerminalHost } from "../terminal/adapters/node-pty.js";
import { ownerClient, ownerStatus } from "../terminal/adapters/owner-client.js";
import { localShell } from "../terminal/adapters/shell.js";
import { gone, launcher, ownerPid, stopOwner, temporaryHome } from "./helpers/terminal-owner.js";

const absent = vi.hoisted(() => ({ps:false}));
vi.mock("node:child_process",async original => {
    const actual = await original<typeof import("node:child_process")>();
    return {...actual,execFile:(file: string, ...rest: unknown[]) =>
        (actual.execFile as (...args: unknown[]) => unknown)(absent.ps && file === "/bin/ps" ? "/bin/no-such-ps" : file,...rest)};
});

const local = it.skipIf(process.platform === "win32");
const refs = {checkouts:["c"],cwdRef:"c",environment:"local",profile:"default",runtime:"shell"};
let home: string, directory: string;
const journal = () => join(directory,"sessions.json");
const aside = () => readdirSync(directory).filter(name => name.endsWith(".unreadable")).map(name => readFileSync(join(directory,name),"utf8"));
beforeEach(() => {
    home = temporaryHome();
    directory = join(home,".ccc/server/pty");
    vi.stubEnv("HOME",home);
    vi.stubEnv("SHELL","/bin/sh");
    vi.stubEnv("ENV","");
});
afterEach(async () => {
    vi.restoreAllMocks();
    await stopOwner(home);
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});

local("an owner that ends neither deletes nor replaces a journal that it cannot read", async () => {
    const client = ownerClient({launcher}), project = "a", me = randomUUID();
    try {
        const {id} = await client.call("start",{project,client:me,size:{cols:90,rows:30},label:"Shell",refs,command:localShell(home)},true);
        await client.call("stop",{project,id,client:me});
        await client.call("forget",{project,id});
        // Nothing to report itself. What lies there now can be the list of a successor.
        writeFileSync(journal(),"{\"version\":1,",{mode:0o600});
        const owner = ownerPid(home)!;
        process.kill(owner,"SIGTERM");
        expect(await gone(owner,15000)).toBe(true);
        expect([existsSync(journal()) && readFileSync(journal(),"utf8"),...aside()]).toContain("{\"version\":1,");
    } finally { client.close(); }
});

local("a job that does not take a signal is not gone", async () => {
    mkdirSync(directory,{recursive:true,mode:0o700});
    const host = nativeTerminalHost(() => {},directory);
    let output = "";
    const shell = host.open({mode:"pty",file:"/bin/sh",args:["-i"],cwd:home,env:{PATH:"/usr/bin:/bin",PS1:"$ "}},{cols:80,rows:24},data => { output += data; },() => {});
    shell.write("sh -c 'trap \"\" HUP; echo job=$$; exec sleep 60'\r");
    await vi.waitFor(() => expect(output).toMatch(/job=\d+/),{timeout:8000});
    const job = Number(/job=(\d+)/.exec(output)![1]), kill = process.kill.bind(process);
    // Like a job of another user, for example one that was started with sudo.
    vi.spyOn(process,"kill").mockImplementation((pid,name) => {
        if (Math.abs(pid) === job) throw Object.assign(new Error("kill EPERM"),{code:"EPERM"});
        return kill(pid,name);
    });
    try { expect(await shell.kill()).toBe(false); }
    finally {
        vi.restoreAllMocks();
        try { process.kill(-job,"SIGKILL"); } catch { /* The hang-up ended it. */ }
    }
});

local.for(process.platform === "linux" ? [false,true] : [false])("confirms the end of a shell with its job, and of one that ended before (without ps: %s)", async without => {
    absent.ps = without;
    onTestFinished(() => { absent.ps = false; });
    mkdirSync(directory,{recursive:true,mode:0o700});
    const host = nativeTerminalHost(() => {},directory);
    let output = "", ended = false;
    const open = () => host.open({mode:"pty",file:"/bin/sh",args:["-i"],cwd:home,env:{PATH:"/usr/bin:/bin",PS1:"$ "}},{cols:80,rows:24},
        data => { output += data; },() => { ended = true; });
    const busy = open();
    busy.write("sh -c 'echo job=$$; exec sleep 60'\r");
    await vi.waitFor(() => expect(output).toMatch(/job=\d+/),{timeout:8000});
    expect(await busy.kill()).toBe(true);
    ended = false;
    const done = open();
    done.write("exit\r");
    await vi.waitFor(() => expect(ended).toBe(true),{timeout:8000});
    expect(await done.kill()).toBe(true);
});

local("gives a program the bytes of a report about the mouse as they are, and a text as text", async () => {
    mkdirSync(directory,{recursive:true,mode:0o700});
    let output = "";
    const shell = nativeTerminalHost(() => {},directory).open({mode:"pty",file:"/bin/sh",args:["-c","stty raw -echo; echo go; exec od -An -tx1 -N8"],cwd:home,env:{PATH:"/usr/bin:/bin"}},{cols:80,rows:24},
        data => { output += data; },() => undefined);
    await vi.waitFor(() => expect(output).toContain("go"),{timeout:8000});
    shell.write("\x1b[M \xa0",true);
    shell.write("가");
    await vi.waitFor(() => expect(output).toMatch(/1b +5b +4d +20 +a0 +ea +b0 +80/),{timeout:8000});
    await shell.kill();
});

local("gives a file that gets the number of a closed terminal nothing of its input, and a slow program all of a large paste", async () => {
    mkdirSync(directory,{recursive:true,mode:0o700});
    const host = nativeTerminalHost(() => {},directory), pause = (ms: number) => new Promise(done => setTimeout(done,ms));
    const run = async (command: string, exit: () => void) => {
        let output = "";
        const shell = host.open({mode:"pty",file:"/bin/sh",args:["-c","stty raw -echo; echo go; " + command],cwd:home,env:{PATH:"/usr/bin:/bin"}},{cols:80,rows:24},
            data => { output += data; },exit);
        await vi.waitFor(() => expect(output).toContain("go"),{timeout:8000});
        return shell;
    };
    const paste = Array.from({length:20000},(_,i) => i + "가").join(" "), size = Buffer.byteLength(paste), files: number[] = [], written = join(home,"written");
    const take = () => { files.push(openSync(written,"a")); };
    try {
        // They end without reading anything. The owner writes its list at that moment, as here.
        for (let round = 0; round < 10; round++) {
            const shell = await run("sleep 0.1",take);
            shell.write(paste);
            await vi.waitFor(() => expect(files).toHaveLength(round + 1),{timeout:8000});
        }
        // It lives on without its terminal.
        const deaf = await run("exec sleep 30 <&- >&- 2>&-",() => undefined);
        for (let i = 0; i < 30; i++) { take(); await pause(10); }
        deaf.write("late");
        deaf.resize(90,30);
        await pause(100);
        await deaf.kill();
        expect(readFileSync(written,"utf8")).toBe("");
    } finally { files.forEach(fd => closeSync(fd)); }
    const ended = vi.fn(), slow = await run(`while [ "$(cat got 2>/dev/null | wc -c)" -lt ${size} ]; do dd bs=4000 count=1 2>/dev/null >> got; sleep 0.01; done`,ended);
    for (let at = 0; at < paste.length; at += 4096) slow.write(paste.slice(at,at + 4096));
    await vi.waitFor(() => expect(ended).toHaveBeenCalled(),{timeout:15000});
    expect(readFileSync(join(home,"got"),"utf8") === paste).toBe(true);
});

local("goes on with a damaged address, and never in a folder that others can write to", async () => {
    mkdirSync(directory,{recursive:true,mode:0o700});
    writeFileSync(join(directory,"owner.json"),"{",{mode:0o600});
    expect(await ownerStatus(directory)).toEqual({kind:"absent"});
    chmodSync(directory,0o777);
    await expect(ownerStatus(directory)).rejects.toMatchObject({code:"state-unreadable",details:{file:directory}});
});
