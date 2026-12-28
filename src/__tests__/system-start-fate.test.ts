// What became of a start whose answer was lost. Real owner processes and shells in a temporary HOME, unless a stand-in is named.
import { systemFolders } from "./helpers/programs.js";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { firstQuestion, saysSomething, sessionEnd } from "../server/adapters/jobs.js";
import { fateOfStart, openTerminal, ownerClient, type OwnerClient } from "../terminal/adapters/owner-client.js";
import { localShell } from "../terminal/adapters/shell.js";
import { Hold } from "../terminal/application/hold.js";
import { nobody, TerminalError } from "../terminal/domain/session.js";
import { launcher, ownerPid, stopOwner, temporaryHome } from "./helpers/terminal-owner.js";
import { trialHome } from "../../scripts/real-tests/trial-home.cjs";

const local = it.skipIf(process.platform === "win32");
const refs = {checkouts:["c"],cwdRef:"c",environment:"local",profile:"default",runtime:"shell"};
const project = "a", me = randomUUID();
let home: string, clients: OwnerClient[];
beforeEach(() => {
    home = temporaryHome();
    clients = [];
    vi.stubEnv("HOME",home);
    vi.stubEnv("SHELL","/bin/sh");
    vi.stubEnv("ENV","");
});
afterEach(async () => {
    for (const client of clients) client.close();
    await stopOwner(home);
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
function connect() {
    const client = ownerClient({launcher});
    clients.push(client);
    return client;
}
const request = (id: string = randomUUID(), requestId: string = randomUUID()) =>
    ({project,id,requestId,client:me,size:{cols:80,rows:24},label:"Shell",refs,command:localShell(home)});
const open = (client: OwnerClient, asked = request()) => Hold.during(hold => openTerminal(client,asked,hold));
const listed = async (client: OwnerClient) => (await client.call("list",{project})).sessions.map(s => s.id);

local("lets no start happen any more once it said that it never happened", async () => {
    const client = connect(), {id} = await open(client), owner = (await client.current())!.id, late = request();
    expect(await fateOfStart(client,{project,id},owner)).toMatchObject({kind:"opened",session:{id,state:"running"}});
    expect(await fateOfStart(client,late,owner)).toEqual({kind:"never"});
    await expect(open(client,late)).rejects.toMatchObject({code:"conflict"});
    // The request itself may be repeated. That is another start.
    const again = await open(client,request(randomUUID(),late.requestId));
    expect(await listed(client)).toEqual([id,again.id]);
    // It did happen, although nobody has it any more.
    await client.call("claim",{project,id:again.id,client:me});
    await client.call("stop",{project,id:again.id,client:me});
    await client.call("forget",{project,id:again.id});
    expect(await fateOfStart(client,again,owner)).toEqual({kind:"gone"});
    await expect(open(client,request(randomUUID(),late.requestId))).rejects.toMatchObject({code:"exited"});
});

local("speaks only for itself about a start that another owner may have carried out", async () => {
    const client = connect(), {id} = await open(client), before = (await client.current())!.id;
    await stopOwner(home);
    // No owner runs. What the last one left behind counts.
    expect(await fateOfStart(client,{project,id},before)).toMatchObject({kind:"opened",session:{state:"lost"}});
    expect(await fateOfStart(client,request(),before)).toEqual({kind:"gone"});
    await open(client);
    expect(await fateOfStart(client,request(),before)).toEqual({kind:"gone"});
});

local("agrees with what a suspended owner does after all", async () => {
    const client = connect();
    await open(client);
    const pid = ownerPid(home)!, asked = request(), opened = vi.fn(), never = vi.fn(), gone = vi.fn();
    process.kill(pid,"SIGSTOP");
    try {
        // Fails only when the request has waited its full time.
        await expect(Hold.during(async hold => {
            hold.take({opened,never,gone});
            return openTerminal(client,asked,hold);
        })).rejects.toMatchObject({code:"unconfirmed"});
        expect([opened,never,gone].flatMap(f => f.mock.calls)).toEqual([]);
    } finally { process.kill(pid,"SIGCONT"); }
    await vi.waitFor(() => expect(opened.mock.calls.length + never.mock.calls.length).toBe(1),{timeout:40000,interval:100});
    await new Promise(next => setTimeout(next,1500));
    expect(gone).not.toHaveBeenCalled();
    expect((await listed(client)).includes(asked.id)).toBe(opened.mock.calls.length === 1);
});

it("asks an owner of an earlier version once, and concludes nothing from its list", async () => {
    // A stand-in for the owner.
    let sessions: {id: string}[] = [];
    const id = randomUUID(), owner = {leftovers:() => [],call:async (method: string) => {
        if (method === "opened") throw new TerminalError("bad-request","Unknown terminal request.");
        return {sessions};
    }} as unknown as OwnerClient;
    expect(await fateOfStart(owner,{project,id},"o")).toBeUndefined();
    sessions = [{id}];
    expect(await fateOfStart(owner,{project,id},"o")).toEqual({kind:"opened",session:{id}});
});

it("hears at once that the owner has a terminal, also after a question that failed", async () => {
    // A stand-in for an owner that answers a question about a running terminal when its time is over.
    const waits: number[] = [], call = async (_method: string, {wait}: {wait: number}) => {
        waits.push(wait);
        if (waits.length === 1) throw new TerminalError("owner-unresponsive","busy");
        if (wait) return new Promise(() => {});
        return {state:"running"};
    };
    const runs = vi.fn();
    void sessionEnd({leftovers:() => [],call} as unknown as OwnerClient,project,randomUUID(),runs);
    await vi.waitFor(() => expect(waits).toEqual([0,0,20000]));
    expect(runs).toHaveBeenCalledOnce();
});

local("prints only the reason of a refused agent command", () => {
    const entry = fileURLToPath(new URL("../index.ts",import.meta.url)), folder = join(home,"app"), bin = join(home,"bin");
    mkdirSync(folder);
    mkdirSync(bin);
    writeFileSync(join(bin,"docker"),"#!/bin/sh\nexit 1\n",{mode:0o755});
    execFileSync("git",["init","-q",folder]);
    const {stderr,status} = spawnSync(process.execPath,["--import",import.meta.resolve("tsx"),entry,"agent","spawn","claude","task"],
        {cwd:folder,encoding:"utf8",env:{...trialHome(home),PATH:bin + systemFolders,DOCKER_HOST:"unix:///nonexistent"}});
    expect(status).toBe(1);
    expect(stderr.trim()).toBe("[ccc] Run ccc agent serve first in the same project.");
});

local("gives the input of a session that a server started to the first window that asks, also while the start is watched", async () => {
    const client = connect(), {id} = await open(client,{...request(),client:nobody,command:{...localShell(home),file:"/bin/sh",args:["-c","sleep 30"]}}), first = randomUUID();
    let starting = true;
    const watched = firstQuestion(client,{project,id},() => starting);
    await new Promise(done => setTimeout(done,300));
    await expect(client.call("claim",{project,id,client:first,open:[first]})).resolves.toMatchObject({lease:2});
    // From then on it holds it.
    await expect(client.call("claim",{project,id,client:randomUUID(),open:[]})).rejects.toMatchObject({code:"not-owner"});
    starting = false;
    await watched;
});

local("tells a CLI that asks before it begins from one that begins, ends or only prepares", async () => {
    const client = connect(), keys = "printf '\\033[?2004h'; ";
    const follow = async (script: string, isStarting = () => true) => {
        const {id} = await open(client,{...request(),command:{...localShell(home),file:"/bin/sh",args:["-c",script]}});
        return firstQuestion(client,{project,id},isStarting,1500);
    };
    let reported = false;
    const [asks,pictured,moves,ends,prepares,begins] = await Promise.all([
        follow(keys + "printf 'Trust this folder?'; sleep 30"),
        // Below its question a picture keeps moving.
        follow(keys + "printf 'Sign in'; while :; do printf '\\033[3;1H*'; sleep .2; done"),
        follow(keys + "for i in 1 2 3 4 5 6 7 8; do printf $i; sleep .5; done"),
        follow(keys + "printf bye"),
        // Installing tools can be silent for long, and no question of a CLI is on the screen.
        Promise.race([follow("printf installing; sleep 30",() => !reported),new Promise(done => setTimeout(done,4000,"still followed"))]),
        follow(keys + "sleep 30",() => !reported),
        new Promise(done => setTimeout(done,700)).then(() => { reported = true; }),
    ]);
    expect({asks,pictured,moves,ends,begins}).toEqual({asks:true,pictured:true,moves:false,ends:false,begins:false});
    expect(prepares).not.toBe(true);
});

it("takes a moving picture for silence and written words for work",() => {
    expect(["\x1b[2;5H⣿⣷","\x1b]0;⠋ project\x07","\x1b[38;5","\x1b(B\x1b[m ─ *"].map(saysSomething)).toEqual([false,false,false,false]);
    expect(["\x1b[1mWorking","3","신뢰"].map(saysSomething)).toEqual([true,true,true]);
});
