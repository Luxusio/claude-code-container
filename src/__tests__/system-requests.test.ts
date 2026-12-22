// A request is carried out once, also if it comes again long after its session or its record is gone.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nobodyCanTell } from "../server/application/operations.js";
import { nativeOperations } from "../server/composition/operations.js";
import { ownerClient } from "../terminal/adapters/owner-client.js";
import { localShell } from "../terminal/adapters/shell.js";
import { usedRequests } from "../used-requests.js";
import { launcher, stopOwner, temporaryHome } from "./helpers/terminal-owner.js";

const local = it.skipIf(process.platform === "win32");
const refs = {checkouts:["c"],cwdRef:"c",environment:"local",profile:"default",runtime:"shell"};
let home: string;
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    vi.stubEnv("SHELL","/bin/sh");
    vi.stubEnv("ENV","");
});
afterEach(async () => {
    await stopOwner(home);
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});

local("opens no second session for the request of a removed one, also in the next terminal owner", {timeout:60000}, async () => {
    const client = ownerClient({launcher}) as ReturnType<typeof ownerClient>, me = randomUUID();
    const start = (requestId: string) => client.call("start",{project:"a",client:me,size:{cols:80,rows:24},label:"Shell",refs,command:localShell(home),requestId},true);
    try {
        const removed = randomUUID(), kept = randomUUID();
        const {id} = await start(removed), other = await start(kept);
        await client.call("stop",{project:"a",id,client:me});
        await client.call("forget",{project:"a",id});
        await expect(start(removed)).rejects.toMatchObject({code:"exited"});
        await stopOwner(home);
        await expect(start(removed)).rejects.toMatchObject({code:"exited"});
        // A session that is still listed answers for its own request.
        expect((await start(kept)).id).toBe(other.id);
        expect((await client.call("list",{project:"a"})).sessions).toHaveLength(1);
        expect((await start(randomUUID())).state).toBe("running");
    } finally { client.close(); }
});

it("carries out no operation again whose record had to make room, and says so in every later server", async () => {
    const folder = join(home,".ccc/server/operations"), records = join(folder,"records.json");
    const content = Array.from({length:2000},(_,i) => ({id:"r" + i,meaning:"push",state:i === 0 ? "started" : "done",at:1,result:i}));
    mkdirSync(folder,{recursive:true,mode:0o700});
    writeFileSync(records,JSON.stringify({version:1,content}),{mode:0o600});
    const write = vi.fn(async () => "new"), run = (id: string) => nativeOperations().run(id,"push",write,nobodyCanTell);
    expect(await run("fresh")).toBe("new");
    for (let i = 0; i < 2; i++) await expect(run("r1")).rejects.toMatchObject({code:"request-used",kind:"state"});
    expect(write).toHaveBeenCalledTimes(1);
    // What nobody finished is evidence and stays. The others still have their answers.
    await expect(run("r0")).rejects.toMatchObject({code:"unconfirmed"});
    expect(await run("r2")).toBe(2);
    expect(JSON.parse(readFileSync(records,"utf8")).content).toHaveLength(2000);
});

it("carries out a request that was only refused for a passing reason, also after its record had to make room", async () => {
    const folder = join(home,".ccc/server/operations");
    const content = Array.from({length:2000},(_,i) => i === 0 ? {id:"waits",meaning:"push",state:"failed",at:1,code:"login-required",message:"",kind:"state"}
        : {id:"r" + i,meaning:"push",state:"done",at:1});
    mkdirSync(folder,{recursive:true,mode:0o700});
    writeFileSync(join(folder,"records.json"),JSON.stringify({version:1,content}),{mode:0o600});
    const run = (id: string) => nativeOperations().run(id,"push",async () => "pushed " + id,async () => "not-done" as const);
    expect([await run("newer"),await run("waits")]).toEqual(["pushed newer","pushed waits"]);
});

it("reads the used requests also after a line that a full disk cut off", () => {
    const file = join(home,"used"), used = usedRequests(() => file);
    expect(used.has("a")).toBe(false);
    used.add("a");
    used.add("b");
    truncateSync(file,statSync(file).size - 5);
    used.add("c");
    expect(["a","b","c","d"].map(used.has)).toEqual([true,false,true,false]);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
});
