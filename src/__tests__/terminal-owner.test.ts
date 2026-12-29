// Real owner processes and real shells in a temporary HOME.
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import type { Socket } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { probeDeviceRuntimeProcessLiveness } from "@ccc/device-lab/device-lab-process-identity.js";
import { ownerClient, type OwnerClient } from "../terminal/adapters/owner-client.js";
import { lockFile, preparePrivateDirectory, protocol, publishDescriptor } from "../terminal/adapters/state.js";
import { ownProcessRecord } from "@ccc/device-lab/device-lab-process-identity.js";
import { localShell } from "../terminal/adapters/shell.js";
import { recovered, type SessionRecord } from "../terminal/domain/session.js";
import { TerminalReplay } from "../terminal/domain/replay.js";
import { alive, gone, launcher, ownerPid, stopOwner, temporaryHome, type OwnerConnection } from "./helpers/terminal-owner.js";

const local = it.skipIf(process.platform === "win32");
const refs = {checkouts:["c"],cwdRef:"c",environment:"local",profile:"default",runtime:"shell"};
const me = randomUUID(), other = randomUUID();
let home: string, directory: string, clients: OwnerConnection[];

function connect() {
    const client = ownerClient({launcher});
    clients.push(client);
    return client;
}
const start = (client: OwnerConnection, project = "a", more = {}) => client.call("start",{project,client:me,size:{cols:90,rows:30},label:"Shell",
    refs,command:localShell(home),...more},true);
const type = (client: OwnerConnection, id: string, data: string, more = {}) => client.call("input",{project:"a",id,client:me,data,...more});
async function until(client: OwnerConnection, id: string, text: string, after = 0, project = "a", timeout = 20000) {
    let output = "";
    for (const end = Date.now() + timeout; Date.now() < end;) {
        const part = await client.call("read",{project,id,client:me,after,wait:250});
        output += part.data;
        after = part.cursor;
        if (output.includes(text)) return {output,cursor:after};
    }
    throw new Error("Not printed: " + text + "\n" + output);
}
const descriptor = () => JSON.parse(readFileSync(join(directory,"owner.json"),"utf8"));

beforeEach(() => {
    home = temporaryHome();
    directory = join(home,".ccc/server/pty");
    clients = [];
    vi.stubEnv("HOME",home);
    vi.stubEnv("SHELL","/bin/sh");
    vi.stubEnv("ENV","");
    vi.stubEnv("LANG","en_US.UTF-8");
});
afterEach(async () => {
    for (const client of clients) client.close();
    await stopOwner(home);
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});

local("replaces a dead owner whose address is unreadable", async () => {
    const client = connect();
    // The next owner still knows which directories it was started with.
    const startFolder = {path:home,identity:{device:"1",inode:"2",born:"3"}}, otherFolders = [{...startFolder,path:"/other"}];
    const {id,pid} = await start(client,"a",{refs:{...refs,startFolder,otherFolders}});
    const owner = ownerPid(home)!;
    process.kill(owner,"SIGKILL");
    await gone(owner);
    expect(await gone(pid)).toBe(true); // its shell ends a moment later
    writeFileSync(join(directory,"owner.json"),"",{mode:0o600});
    const next = await start(connect());
    expect((await client.call("list",{project:"a"})).sessions.map(s => [s.id,s.state,s.refs.startFolder,s.refs.otherFolders]))
        .toEqual([[id,"lost",startFolder,otherFolders],[next.id,"running",undefined,undefined]]);
});

local("gives new files in a session the rights that the user gives them, and keeps its own files private", async () => {
    const before = process.umask(0o022);
    try {
        const client = connect(), rights = 'umask; : > made; ls -l made | cut -c1-10; echo "do""ne"';
        const {id} = await start(client);
        await type(client,id,rights + "\r");
        expect((await until(client,id,"done")).output).toMatch(/0022\s+-rw-r--r--/);
        const unseen = await start(client,"a",{command:{...localShell(home),file:"/bin/sh",args:["-c",rights + "; exec sleep 60"],mode:"pipe"}});
        expect((await until(client,unseen.id,"done")).output).toMatch(/0022\s+-rw-r--r--/);
        for (const name of ["owner.json","sessions.json"]) expect(lstatSync(join(directory,name)).mode & 0o777).toBe(0o600);
    } finally { process.umask(before); }
});

local("shows the errors of a program only where they were asked for, and only until it says something itself", async () => {
    const client = connect(), run = async (env: Record<string,string>) => {
        const command = {...localShell(home),file:"/bin/sh",args:["-c",'echo "sign in: $CCC_SHOWS_FIRST_ERRORS." >&2; sleep 0.3; echo answer; sleep 0.3; echo late >&2; echo end'],mode:"pipe" as const};
        const {id} = await start(client,"a",{command:{...command,env:{...command.env,...env}}});
        return (await until(client,id,"end")).output;
    };
    expect(await run({})).toBe("answer\nend\n"); expect(await run({CCC_SHOWS_FIRST_ERRORS:"1"})).toBe("sign in: .\nanswer\nend\n");
});

local("does not wait for what a program left behind that still holds its errors", async () => {
    const client = connect(), local = localShell(home), {id,pid} = await start(client,"a",{command:{...local,file:"/bin/sh",args:["-c","sleep 20 >/dev/null & echo why >&2; exit 3"],mode:"pipe",env:{...local.env,CCC_SHOWS_FIRST_ERRORS:"1"}}});
    expect(await client.call("settled",{project:"a",id,wait:5000})).toMatchObject({state:"exited",exitCode:3});
    expect((await until(client,id,"why")).output).toBe("why\n"); process.kill(-pid,"SIGKILL");
});

local("gets the answer to a large request while the server is busy", async () => {
    const client = connect(), requestId = randomUUID();
    // Larger than what macOS keeps for a local socket, as with the environment of a usual shell.
    const command = {...localShell(home),env:{HOME:home,LARGE:"x".repeat(20000)}};
    const {id} = await start(client,"a",{requestId,command});
    const busy = setInterval(() => { for (const end = Date.now() + 15; Date.now() < end;); },0);
    try {
        // The same request ID names the same session, so nothing else is started.
        for (let n = 0; n < 25; n++) expect((await start(client,"a",{requestId,command})).id).toBe(id);
    } finally { clearInterval(busy); }
});

local("shows a session until its end is confirmed, also if the owner dies meanwhile", async () => {
    const client = connect();
    const job = await start(client,"a",{label:"Task",command:{...localShell(home),args:["-c","trap '' TERM; echo ready; while :; do sleep 1; done"],mode:"pipe"}});
    await until(client,job.id,"ready");
    const waiting = client.call("settled",{project:"a",id:job.id,wait:15000});
    const stopping = client.call("stop",{project:"a",id:job.id,client:me});
    await vi.waitFor(async () => expect((await client.call("list",{project:"a"})).sessions).toMatchObject([{id:job.id,state:"running",ending:true}]));
    await expect(type(client,job.id,"x")).rejects.toMatchObject({code:"exited"});
    let answered = false;
    void waiting.then(() => { answered = true; });
    await new Promise(next => setTimeout(next,100));
    expect([answered,alive(job.pid)]).toEqual([false,true]);
    await stopping;
    expect(await waiting).toMatchObject({state:"exited"});
    expect(alive(job.pid)).toBe(false);

    const second = await start(client,"a",{label:"Task",command:{...localShell(home),args:["-c","trap '' TERM; echo ready; while :; do sleep 1; done"],mode:"pipe"}});
    await until(client,second.id,"ready");
    client.call("stop",{project:"a",id:second.id,client:me}).catch(() => undefined);
    await vi.waitFor(async () => expect((await client.call("list",{project:"a"})).sessions).toContainEqual(expect.objectContaining({id:second.id,ending:true})));
    process.kill(ownerPid(home)!,"SIGKILL");
    await gone(ownerPid(home)!);
    expect(client.leftovers("a")).toMatchObject([{id:job.id,state:"exited"},{id:second.id,state:"unknown"}]);
    process.kill(-second.pid,"SIGKILL");
});

local("ends or forgets a container session whose container is gone", async () => {
    const client = connect();
    const cleanup = (remains?: string[]) => ({command:{...localShell(home),cleanup:{file:"/bin/sh",args:["-c","exit 1"],...(remains ? {remains} : {})}}});
    const removed = await start(client,"a",cleanup(["-c","exit 0"]));
    const present = await start(client,"a",cleanup(["-c","echo id"]));
    const unreachable = await start(client,"a",cleanup(["-c","exit 1"]));
    await client.call("stop",{project:"a",id:removed.id,client:me});
    await Promise.all([present,unreachable].map(({id}) => expect(client.call("stop",{project:"a",id,client:me})).rejects.toMatchObject({code:"unconfirmed"})));
    expect((await client.call("list",{project:"a"})).sessions.map(s => [s.id,s.state])).toEqual([[removed.id,"exited"],[present.id,"unknown"],[unreachable.id,"unknown"]]);
    const running = await start(client);
    await expect(client.call("forget",{project:"a",id:running.id})).rejects.toMatchObject({code:"invalid"});
    await client.call("forget",{project:"a",id:present.id});
    // An owner that ends normally must not turn this uncertainty into "gone".
    const last = await start(client,"a",cleanup());
    process.kill(ownerPid(home)!,"SIGTERM");
    await gone(ownerPid(home)!);
    expect(client.leftovers("a").find(s => s.id === last.id)?.state).toBe("unknown");
});

local("ends a container session whose container just stops, although Docker still lists it", async () => {
    const client = connect(), asked = join(home,"asked");
    // Its last session ended, so the container stops. That ends the cleanup inside, and a moment later Docker lists the container no more.
    const cleanup = {file:"/bin/sh",args:["-c","exit 137"],remains:["-c",`test -e '${asked}' || { touch '${asked}'; echo id; }`]};
    const {id} = await start(client,"a",{command:{...localShell(home),cleanup}});
    await client.call("stop",{project:"a",id,client:me});
    expect((await client.call("list",{project:"a"})).sessions).toMatchObject([{id,state:"exited"}]);
    expect(existsSync(asked)).toBe(true);
});

local("leaves no start in doubt while an owner ends", async () => {
    const client = connect();
    await start(client);
    for (let round = 0; round < 6; round++) {
        const owner = ownerPid(home)!;
        process.kill(owner,"SIGTERM");
        await new Promise(next => setTimeout(next,round * 45));
        await start(connect());
    }
});

it("reports the exact range that left the buffer", () => {
    const replay = new TerminalReplay();
    replay.append("x".repeat(300 * 1024));
    expect(replay.read(10)).toMatchObject({gap:true,missing:{from:10,to:49152}});
    expect(replay.read(300 * 1024).missing).toBeUndefined();
});

it("never reports a session as running once its owner is gone", () => {
    const record = {state:"running"} as SessionRecord;
    expect(recovered(record,"gone").state).toBe("lost");
    expect(recovered(record,"alive").state).toBe("unknown");
    expect(recovered(record,"unverifiable").state).toBe("unknown");
    // The container process may outlive the client that was observed.
    expect(recovered({...record,cleanup:{file:"docker",args:[]}},"gone").state).toBe("unknown");
    expect(recovered({...record,state:"exited"},"alive").state).toBe("exited");
});

local("elects one owner when many servers start at once and keeps every shell", async () => {
    const started = await Promise.all(Array.from({length:6},() => start(connect())));
    expect(new Set(started.map(s => s.pid)).size).toBe(6);
    const owners = await Promise.all(clients.map(c => c.current()));
    expect(new Set(owners.map(o => o!.identity.pid)).size).toBe(1);
    expect((await clients[0].call("list",{project:"a"})).sessions).toHaveLength(6);
    // The losing processes ended by themselves.
    expect(readdirSync(directory).filter(f => f.endsWith(".s"))).toHaveLength(1);
});

local("keeps the socket, key and journal private and out of other projects", async () => {
    const client = connect();
    const secret = "private-" + randomUUID();
    const {id} = await start(client,"a",{command:{...localShell(home),env:{...localShell(home).env,SECRET:secret}}});
    await type(client,id,"printf '%s\\n' \"$SECRET\"\r");
    await until(client,id,secret);
    expect(lstatSync(directory).mode & 0o777).toBe(0o700);
    for (const name of readdirSync(directory)) expect(lstatSync(join(directory,name)).mode & 0o077, name).toBe(0);
    expect(readFileSync(join(directory,"sessions.json"),"utf8")).toContain(id);
    for (const name of ["sessions.json","owner.json","owner.log"]) expect(readFileSync(join(directory,name),"utf8")).not.toContain(secret);

    expect((await client.call("list",{project:"b"})).sessions).toEqual([]);
    const target = {project:"b",id,client:me};
    await expect(client.call("read",{...target,after:0})).rejects.toMatchObject({code:"not-found"});
    await expect(client.call("claim",target)).rejects.toMatchObject({code:"not-found"});
    await expect(client.call("input",{...target,data:"x"})).rejects.toMatchObject({code:"not-found"});
    await expect(client.call("stop",target)).rejects.toMatchObject({code:"not-found"});

    const {socket} = descriptor();
    const status = (authorization?: string) => new Promise(done => request({socketPath:socket,path:"/list",method:"POST",
        headers:authorization ? {authorization} : {}},res => { res.resume(); done(res.statusCode); }).end("{}"));
    expect(await status()).toBe(403);
    expect(await status("Bearer " + "0".repeat(64))).toBe(403);
    chmodSync(directory,0o755);
    await expect(connect().call("list",{project:"a"})).rejects.toThrow(/private/);
    chmodSync(directory,0o700);
});

local("accepts one writer, refuses late input and never types a retry twice", async () => {
    const client = connect();
    const requestId = randomUUID();
    const [first,again] = await Promise.all([start(client,"a",{requestId}),start(client,"a",{requestId})]);
    expect(again.id).toBe(first.id);
    await expect(start(client,"b",{requestId})).rejects.toMatchObject({code:"conflict"});
    const {id} = first;
    await type(client,id,"stty -echo\r",{lease:1,sequence:1});
    await type(client,id,"printf 'n%s;' 1\r",{lease:1,sequence:2});
    expect(await type(client,id,"printf 'n%s;' 1\r",{lease:1,sequence:2})).toEqual({duplicate:true});
    await expect(type(client,id,"x",{lease:1,sequence:4})).rejects.toMatchObject({code:"input-order"});
    await type(client,id,"printf 'end%s\\n' ok\r",{lease:1,sequence:3});
    expect((await until(client,id,"endok")).output.match(/n1;/g)).toHaveLength(1);

    // Two browsers race for the terminal. Exactly one of them holds it.
    await Promise.all([me,other].map(who => client.call("claim",{project:"a",id,client:who})));
    const views = await Promise.all([me,other].map(who => client.call("read",{project:"a",id,client:who,after:0})));
    expect(views.filter(v => v.owner)).toHaveLength(1);
    // Input sent before losing and regaining the terminal belongs to an old claim.
    const {lease} = await client.call("claim",{project:"a",id,client:me});
    await expect(type(client,id,"late",{lease:1,sequence:4})).rejects.toMatchObject({code:"stale-lease"});
    await expect(client.call("stop",{project:"a",id,client:me,lease:1})).rejects.toMatchObject({code:"stale-lease"});
    await expect(client.call("input",{project:"a",id,client:other,data:"x"})).rejects.toMatchObject({code:"not-owner"});
    await type(client,id,"printf '한글 %s\\n' 입력\r",{lease,sequence:1});
    await until(client,id,"한글 입력");

    // The answer to an input was lost. The fence tells whether it arrived, once, and keeps it from arriving later.
    const about = {project:"a",id,client:me,lease,sequence:2}, fenced = await client.call("fence",about);
    expect(fenced).toEqual({lease:lease + 1,arrived:false});
    await expect(type(client,id,"late",{lease,sequence:2})).rejects.toMatchObject({code:"stale-lease"});
    expect(await client.call("fence",about)).toEqual({});
    expect(await client.call("fence",{...about,client:other,lease:fenced.lease!})).toEqual({});
    await type(client,id,"printf 'fe%s\\n' nce\r",{lease:fenced.lease,sequence:1});
    await until(client,id,"fence");
    expect(await client.call("fence",{...about,lease:fenced.lease!,sequence:1})).toEqual({lease:lease + 2,arrived:true});

    // A repeated stop is acknowledged. It cannot reach the next session.
    const next = await start(client);
    await client.call("stop",{project:"a",id,client:me,lease:lease + 2});
    await client.call("stop",{project:"a",id,client:me,lease:lease + 2});
    expect(await gone(first.pid)).toBe(true);
    expect(alive(next.pid)).toBe(true);
});

local("a new server continues the same shell, command, cursor and size", async () => {
    const before = connect();
    const {id,pid} = await start(before);
    // Without job control: bash 3.2 of macOS sometimes prints "child setpgid: Operation not permitted" between the lines of a busy computer.
    await type(before,id,"set +m; stty -echo; cd /usr; i=0; while [ ! -e ~/enough ]; do i=$((i+1)); echo \"tick $i;\"; sleep 0.1; done; echo loop-$((1))over\r");
    const {cursor} = await until(before,id,"tick 3;");
    await before.call("resize",{project:"a",id,client:me,cols:101,rows:37});
    before.close();
    await expect(before.call("list",{project:"a"})).rejects.toMatchObject({code:"closing"});

    const after = connect();
    expect((await after.call("list",{project:"a"})).sessions).toMatchObject([{id,pid,state:"running",cols:101,rows:37}]);
    const {output} = await until(after,id,"tick 12;",cursor);
    const ticks = [...output.matchAll(/tick (\d+);/g)].map(m => Number(m[1]));
    expect(ticks).toEqual(Array.from({length:ticks.length},(_,i) => ticks[0] + i));
    expect(ticks[0]).toBeLessThanOrEqual(5);
    await after.call("claim",{project:"a",id,client:other});
    // Ends by a file, not by Ctrl+C: a shell on macOS loses many of those between two short commands of a loop, also without CCC.
    writeFileSync(join(home,"enough"),"");
    await until(after,id,"loop-1over",cursor);
    await after.call("input",{project:"a",id,client:other,data:"pwd; stty size; echo $$\r"});
    const {output:answer} = await until(after,id,"" + pid,cursor);
    expect(answer).toMatch(new RegExp("/usr\\r\\n37 101\\r\\n" + pid));

    // More output than the buffer holds is reported, not silently skipped.
    await after.call("input",{project:"a",id,client:other,data:"seq 100000 140000; echo all-$((1))done\r"});
    await until(after,id,"all-1done");
    expect(await after.call("read",{project:"a",id,client:other,after:cursor})).toMatchObject({gap:true,missing:{from:cursor}});
});

local("reports sessions of a killed owner and never starts them again", async () => {
    const client = connect();
    const plain = await start(client);
    const stubborn = await start(client);
    await type(client,stubborn.id,"trap '' HUP; echo ready; exec sleep 300\r");
    await until(client,stubborn.id,"ready\r\n");
    const owner = ownerPid(home)!;
    process.kill(owner,"SIGKILL");
    expect(await gone(owner)).toBe(true);
    expect(await gone(plain.pid)).toBe(true);
    expect(alive(stubborn.pid)).toBe(true);

    await expect(type(client,plain.id,"echo again\r")).rejects.toMatchObject({code:"owner-absent"});
    await expect(client.call("list",{project:"a"})).rejects.toMatchObject({code:"owner-absent"});
    const states = () => Object.fromEntries(client.leftovers("a").map(s => [s.id,s.state]));
    expect(states()).toEqual({[plain.id]:"lost",[stubborn.id]:"unknown"});
    expect(client.leftovers("b")).toEqual([]);
    expect(ownerPid(home)).toBe(owner); // still the dead one: reading started nothing

    // The next explicit start brings a new owner that keeps reporting both.
    const fresh = await start(client);
    const list = (await client.call("list",{project:"a"})).sessions;
    expect(list.map(s => [s.id,s.state])).toEqual([[plain.id,"lost"],[stubborn.id,"unknown"],[fresh.id,"running"]]);
    await expect(client.call("input",{project:"a",id:stubborn.id,client:me,data:"x"})).rejects.toMatchObject({code:"not-owner"});
    await client.call("claim",{project:"a",id:stubborn.id,client:me});
    await expect(type(client,stubborn.id,"x")).rejects.toMatchObject({code:"exited"});
    await client.call("stop",{project:"a",id:stubborn.id,client:me});
    expect(await gone(stubborn.pid)).toBe(true);
});

local("ends the terminal of a killed owner, whatever runs in the later ones", async () => {
    const client = connect(), first = await start(client), second = await start(client), third = await start(client);
    for (const {id} of [second,third]) {
        await type(client,id,"trap '' HUP; echo ready; exec sleep 300\r");
        await until(client,id,"ready\r\n");
    }
    if (process.platform === "linux") for (const {pid} of [first,second,third])
        expect(readdirSync(`/proc/${pid}/fd`).filter(fd => /ptmx/.test(readlinkSync(`/proc/${pid}/fd/${fd}`)))).toEqual([]);
    const owner = ownerPid(home)!;
    process.kill(owner,"SIGKILL");
    try {
        expect(await gone(owner)).toBe(true);
        expect(await gone(first.pid,5000)).toBe(true);
    } finally { for (const {pid} of [second,third]) if (alive(pid)) process.kill(pid,"SIGKILL"); }
});

local("replaces a stale owner whose PID was reused, but not one that is only silent", async () => {
    const client = connect();
    const {pid} = await start(client);
    const owner = ownerPid(home)!;
    process.kill(owner,"SIGSTOP");
    try {
        const second = connect();
        await expect(start(second)).rejects.toMatchObject({code:"owner-unresponsive"});
        expect(alive(pid)).toBe(true);
    } finally { process.kill(owner,"SIGCONT"); }
    expect((await client.call("list",{project:"a"})).sessions).toHaveLength(1);

    const stale = descriptor();
    process.kill(owner,"SIGKILL");
    await gone(owner);
    // The old PID now belongs to this unrelated test process.
    writeFileSync(join(directory,"owner.json"),JSON.stringify({...stale,identity:{...stale.identity,pid:process.pid}}),{mode:0o600});
    writeFileSync(join(directory,"owner.lock"),JSON.stringify({token:"dead"}),{mode:0o600});
    await start(connect());
    expect(ownerPid(home)).not.toBe(process.pid);
    expect(ownerPid(home)).not.toBe(owner);
    expect(alive(process.pid)).toBe(true);
});

local("ends a foreground program that ignores hangup, and exits when nothing is left", async () => {
    const client = connect();
    const {id,pid} = await start(client);
    await type(client,id,"/bin/sh -c 'trap \"\" HUP; echo child:$$:; sleep 300; :'\r");
    const child = Number(/child:(\d+):/.exec((await until(client,id,":\r\n")).output)?.[1]);
    expect(child).toBeGreaterThan(1);
    await client.call("stop",{project:"a",id,client:me});
    expect(await gone(pid,500)).toBe(true);
    // Without an init nobody asks for its result, and its number stays.
    expect(await gone(child,500) || probeDeviceRuntimeProcessLiveness(child) === "exited").toBe(true);
    await client.call("forget",{project:"a",id});
    expect(await gone(ownerPid(home)!,9000)).toBe(true);
    expect(readdirSync(directory).filter(f => f !== "owner.log")).toEqual([]);
});

// A program that runs servers starts each in a group of its own and ends them itself, by force if one does not listen.
it.runIf(process.platform !== "win32").each([["gives a program the time to end its servers itself",1500],["ends the servers of a program that it has to kill",60000]])("%s", async (_,patience) => {
    const client = connect(), {id} = await start(client,"a"), script = join(home,"manager.cjs"), note = join(home,"server"), deaf = `for (const s of ["SIGHUP","SIGTERM"]) process.on(s,() => {});`;
    writeFileSync(script,`const {spawn} = require("child_process"), server = spawn(process.execPath,["-e",${JSON.stringify(deaf + "setInterval(() => {},1000); console.log(1);")}],{detached:true,stdio:["ignore","pipe","ignore"]});
        server.stdout.once("data",() => require("fs").writeFileSync(${JSON.stringify(note)},String(server.pid)));
        process.on("SIGHUP",() => setTimeout(() => { process.kill(server.pid,"SIGKILL"); process.exit(); },${patience})); setInterval(() => {},1000);`);
    await type(client,id,`'${process.execPath}' '${script}'\r`);
    const server = await vi.waitFor(() => { const pid = Number(readFileSync(note,"utf8")); expect(pid).toBeGreaterThan(0); return pid; },{timeout:20000});
    try {
        await client.call("stop",{project:"a",id,client:me});
        expect(await gone(server,3000) || probeDeviceRuntimeProcessLiveness(server) === "exited").toBe(true);
    } finally { if (alive(server)) process.kill(server,"SIGKILL"); }
},40000);

local("tells the same process apart from others in any locale and time zone", async () => {
    const client = connect();
    const {pid} = await start(client);
    const owner = ownerPid(home)!;
    process.kill(owner,"SIGSTOP");
    try {
        for (const [LC_ALL,TZ] of [["ko_KR.UTF-8","Asia/Seoul"],["C","America/New_York"]]) {
            vi.stubEnv("LC_ALL",LC_ALL);
            vi.stubEnv("TZ",TZ);
            await expect(start(connect())).rejects.toMatchObject({code:"owner-unresponsive"});
        }
    } finally { process.kill(owner,"SIGCONT"); }
    expect((await client.call("list",{project:"a"})).sessions).toMatchObject([{pid}]);
});

local("elects one owner across locales", async () => {
    const started = [];
    for (const [LC_ALL,TZ] of [["C","UTC"],["ko_KR.UTF-8","Asia/Seoul"],["en_US.UTF-8","America/New_York"]]) {
        vi.stubEnv("LC_ALL",LC_ALL);
        vi.stubEnv("TZ",TZ);
        started.push(start(connect()));
        await new Promise(next => setTimeout(next,5));
    }
    await Promise.all(started);
    expect((await clients[0].call("list",{project:"a"})).sessions).toHaveLength(3);
});

local("hands over the journal while an owner is still ending its shells", async () => {
    const client = connect();
    const {id} = await start(client);
    await type(client,id,"trap '' HUP; echo ready; while :; do sleep 1; done\r");
    await until(client,id,"ready\r\n");
    const first = ownerPid(home)!;
    process.kill(first,"SIGTERM");
    // It keeps this lock from the moment it starts to end until its shells have ended.
    await vi.waitFor(() => expect(existsSync(lockFile(join(home,".ccc/server/pty")))).toBe(true),{interval:5});
    const next = await start(connect());
    expect(ownerPid(home)).not.toBe(first);
    expect(await gone(first)).toBe(true);
    process.kill(ownerPid(home)!,"SIGKILL");
    await gone(ownerPid(home)!);
    expect(client.leftovers("a").map(s => s.id).sort()).toEqual([id,next.id].sort());
});

local("keeps a session whose end was not confirmed, and notices when a survivor ends", async () => {
    const client = connect();
    const {id,pid} = await start(client,"a",{command:{...localShell(home),cleanup:{file:"/usr/bin/false",args:[]}}});
    await expect(client.call("stop",{project:"a",id,client:me})).rejects.toMatchObject({code:"unconfirmed"});
    expect(alive(pid)).toBe(false);
    expect((await client.call("list",{project:"a"})).sessions).toMatchObject([{id,state:"unknown"}]);

    const other = await start(client);
    await type(client,other.id,"trap '' HUP; echo ready; exec sleep 300\r");
    await until(client,other.id,"ready\r\n");
    process.kill(ownerPid(home)!,"SIGKILL");
    await gone(ownerPid(home)!);
    await start(client);
    const state = async () => (await client.call("list",{project:"a"})).sessions.find(s => s.id === other.id)?.state;
    expect(await state()).toBe("unknown");
    process.kill(other.pid,"SIGKILL");
    await gone(other.pid);
    expect(await state()).toBe("lost");
});

local("repairs a damaged address without a second owner, and survives the deletion of run/", async () => {
    const client = connect();
    const {id} = await start(client);
    const owner = ownerPid(home);
    // Each time the next client waits for the repair instead of starting another owner.
    for (const damage of [
        () => writeFileSync(join(directory,"owner.json"),"{",{mode:0o600}),
        () => rmSync(directory,{recursive:true}),
        () => rmSync(join(home,".ccc/run"),{recursive:true,force:true}),
    ]) {
        damage();
        await start(connect());
        expect(ownerPid(home)).toBe(owner);
    }
    expect((await client.call("list",{project:"a"})).sessions.map(s => s.id)).toContain(id);
});

local("becomes reachable again after its state was deleted and refuses a linked state folder", async () => {
    const client = connect();
    const {id} = await start(client);
    const owner = ownerPid(home);
    rmSync(directory,{recursive:true});
    await vi.waitFor(() => expect(ownerPid(home)).toBe(owner),{interval:50});
    expect((await connect().call("list",{project:"a"})).sessions).toMatchObject([{id}]);

    const elsewhere = temporaryHome();
    try {
        vi.stubEnv("HOME",elsewhere);
        const linked = join(elsewhere,"pty");
        symlinkSync(directory,linked);
        await expect(ownerClient({launcher,directory:linked}).call("list",{project:"a"})).rejects.toThrow(/private/);
    } finally { rmSync(elsewhere,{recursive:true,force:true}); }
});

local("keeps the output of a session that the user ended until it is removed", async () => {
    const client = connect(), {id} = await start(client);
    await type(client,id,"echo kept-$((40 + 2))\r");
    await until(client,id,"kept-42");
    await client.call("stop",{project:"a",id,client:me});
    await client.call("stop",{project:"a",id,client:me});
    const [listed] = (await client.call("list",{project:"a"})).sessions;
    expect(listed).toMatchObject({id,state:"exited"});
    // The code would only tell that the user ended it.
    expect(listed).not.toHaveProperty("exitCode");
    expect((await client.call("read",{project:"a",id,client:me,after:0,wait:0})).data).toContain("kept-42");
    await client.call("forget",{project:"a",id});
    expect((await client.call("list",{project:"a"})).sessions).toEqual([]);
    await expect(client.call("read",{project:"a",id,client:me,after:0,wait:0})).rejects.toMatchObject({code:"not-found"});
});

it.runIf(process.platform === "darwin")("holds no terminal device for a session that has ended", async () => {
    const client = connect();
    const devices = () => execFileSync("/usr/sbin/lsof",["-n","-P","-a","-p",String(ownerPid(home)),"-d","0-9999"],{encoding:"utf8"})
        .split("\n").filter(line => /\/dev\/(ptmx|ttys)|\(revoked\)/.test(line)).length;
    for (let i = 0; i < 12; i++) {
        const {id} = await start(client);
        await client.call("stop",{project:"a",id,client:me});
        await client.call("forget",{project:"a",id});
    }
    const {id} = await start(client);
    // The one that still runs.
    expect(devices()).toBe(1);
    await client.call("stop",{project:"a",id,client:me});
    expect(devices()).toBe(0);
});

local("lets the client close each connection, so that the end of a long text cannot get lost", async () => {
    // macOS reports EPIPE for the rest of a request if the owner has already answered and closed.
    preparePrivateDirectory(directory);
    const id = randomUUID(), socket = join(directory,"abcdef.s"), connections = new Set<Socket>(), seen: {connection?: string; data: string}[] = [];
    const server = createServer((req,res) => {
        connections.add(req.socket);
        const chunks: Buffer[] = [];
        req.on("data",(chunk: Buffer) => chunks.push(chunk)).on("end",() => {
            if (req.url === "/hello") return res.end(JSON.stringify({protocol,id}));
            seen.push({connection:req.headers.connection,data:(JSON.parse(Buffer.concat(chunks).toString("utf8")) as {data: string}).data});
            res.end("{}");
        });
    }).listen(socket);
    await once(server,"listening");
    publishDescriptor(directory,{version:1,id,key:"0".repeat(64),socket,identity:ownProcessRecord()!});
    const text = Array.from({length:3900},(_,i) => String.fromCharCode(0xac00 + i * 2)).join("") + "🙂";
    try {
        const client = connect();
        for (let i = 0; i < 20; i++) await type(client,id,text);
        expect(seen).toHaveLength(20);
        expect(seen.every(({connection,data}) => connection === "keep-alive" && data === text)).toBe(true);
        // Never the connection of an earlier request: its owner may have ended in the meantime.
        expect(connections.size).toBe(21);
    } finally {
        server.close();
        server.closeAllConnections();
        rmSync(join(directory,"owner.json"),{force:true});
    }
});

local("saves its list of sessions later if it could not at once", async () => {
    const client = connect(), first = await start(client);
    chmodSync(directory,0o500);
    const second = await start(client);
    chmodSync(directory,0o700);
    const saved = () => (JSON.parse(readFileSync(join(directory,"sessions.json"),"utf8")) as {sessions: {id: string}[]}).sessions.map(s => s.id);
    expect(saved()).toEqual([first.id]);
    await vi.waitFor(() => expect(saved()).toEqual([first.id,second.id]));
});
