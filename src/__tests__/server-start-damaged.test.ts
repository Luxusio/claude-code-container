import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { gone, temporaryHome } from "./helpers/terminal-owner.js";
import { trialHome } from "../../scripts/real-tests/trial-home.cjs";

// The real server from the sources, in a temporary HOME.
const local = it.skipIf(process.platform === "win32");
let home: string;
beforeEach(() => { home = temporaryHome(); });
afterEach(() => { rmSync(home,{recursive:true,force:true}); });

local.each(["closed","restored","archive-later","names"])("starts although the list of %s sessions is damaged",async list => {
    const folder = join(home,".ccc/server/sessions");
    mkdirSync(folder,{recursive:true,mode:0o700});
    writeFileSync(join(folder,list + ".json"),"{ damaged " + randomUUID(),{mode:0o600});
    const program = fileURLToPath(new URL("../system/composition/server-process.ts",import.meta.url));
    let said = "";
    const server = spawn(process.execPath,["--import",import.meta.resolve("tsx"),program,"serve"],{cwd:home,env:{...process.env,...trialHome(home),CCC_PROFILE:""},stdio:["ignore","pipe","pipe"]});
    for (const stream of [server.stdout,server.stderr]) stream.on("data",part => { said += part; });
    try {
        await vi.waitFor(() => {
            expect(server.exitCode,said).toBeNull();
            expect(existsSync(join(home,".ccc/server/state/server.json"))).toBe(true);
        },{timeout:30000,interval:200});
        await new Promise(done => setTimeout(done,500));
        // One that gives up takes its address back.
        expect(existsSync(join(home,".ccc/server/state/server.json")),said).toBe(true);
    } finally {
        server.kill("SIGTERM");
        await gone(server.pid!);
    }
},60000);

local("ends what the user has closed also if the end is asked for twice",async () => {
    mkdirSync(join(home,"app"));
    const program = fileURLToPath(new URL("../system/composition/server-process.ts",import.meta.url)), state = join(home,".ccc/server/state/server.json");
    const server = spawn(process.execPath,["--import",import.meta.resolve("tsx"),program,"serve"],{cwd:home,env:{...process.env,...trialHome(home),CCC_PROFILE:""},stdio:"ignore"});
    try {
        // It must know how to end from the moment it can be found.
        await vi.waitFor(() => { expect(existsSync(state)).toBe(true); },{timeout:30000,interval:2});
        server.kill("SIGHUP");
        await new Promise(done => setTimeout(done,20));
        server.kill("SIGHUP");
        const [code,signal] = await once(server,"exit") as [number | null,string | null];
        // It took back its address itself and was not cut off.
        expect([code,signal,existsSync(state)]).toEqual([0,null,false]);
    } finally { server.kill("SIGKILL"); await gone(server.pid!); }
},60000);

local("does not promise open pages the way to a server at another port",async () => {
    mkdirSync(join(home,"app"));
    const program = fileURLToPath(new URL("../index.ts",import.meta.url)), start = async (...options: string[]) => {
        let said = "";
        const server = spawn(process.execPath,["--import",import.meta.resolve("tsx"),program,"agent","serve",...options],{cwd:join(home,"app"),env:{...process.env,...trialHome(home),CCC_PROFILE:""},stdio:["ignore","pipe","pipe"]});
        for (const stream of [server.stdout,server.stderr]) stream.on("data",part => { said += part; });
        try { await vi.waitFor(() => { expect(said).toContain("Open terminals keep running"); },{timeout:30000,interval:100}); }
        finally { server.kill("SIGTERM"); await gone(server.pid!); }
        return said;
    };
    const first = await start();
    expect(first).toContain("Pages that are open then reconnect by themselves.");
    const port = Number(/127\.0\.0\.1:(\d+)/.exec(first)![1]), other = createServer(socket => socket.destroy()).listen(port,"127.0.0.1");
    await once(other,"listening");
    try {
        const second = await start("--port","5000");
        expect(second).toContain("may need this link");
        expect(second).not.toContain("reconnect by themselves");
        expect(second).toContain("Ignored: --port 5000");
    } finally { other.close(); }
},90000);
