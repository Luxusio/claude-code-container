import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { gone, temporaryHome } from "./helpers/terminal-owner.js";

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
    const server = spawn(process.execPath,["--import",import.meta.resolve("tsx"),program,"serve"],{cwd:home,env:{...process.env,HOME:home,CCC_PROFILE:""},stdio:["ignore","pipe","pipe"]});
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
