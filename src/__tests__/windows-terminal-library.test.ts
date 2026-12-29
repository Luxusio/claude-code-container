// A real terminal owner of Windows whose installed files npm replaces.
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { release } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ownerClient } from "../terminal/adapters/owner-client.js";
import { localShell } from "../terminal/adapters/shell.js";
import { launcher, ownerPid, stopOwner, temporaryHome } from "./helpers/terminal-owner.js";

let home: string;
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("USERPROFILE",home);
});
afterEach(async () => {
    await stopOwner(home);
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true,maxRetries:20,retryDelay:200});
});

/** An owner that has a copy of node-pty of its own. */
function withOwnLibrary() {
    const library = join(home,"node-pty"), from = dirname(dirname(createRequire(import.meta.url).resolve("node-pty"))), use = join(home,"use.mjs"), state = join(home,".ccc/server/pty");
    const install = () => {
        for (const part of ["package.json","lib","prebuilds/win32-" + process.arch,"build/Release"]) if (existsSync(join(from,part))) cpSync(join(from,part),join(library,part),{recursive:true});
    };
    install();
    writeFileSync(use,`import Module from "node:module";
const {_resolveFilename} = Module;
Module._resolveFilename = function(name,...rest) { return _resolveFilename.call(this,name.replace(/^node-pty(?=\\/|$)/,() => ${JSON.stringify(library)}),...rest); };`);
    const client = randomUUID(), owner = ownerClient({launcher:{command:launcher.command,args:["--import",pathToFileURL(use).href,...launcher.args]}});
    const begin = () => owner.call("start",{project:"p",client,size:{cols:80,rows:24},label:"Shell",command:localShell(home),
        refs:{checkouts:["c"],cwdRef:"c",environment:"local",profile:"default",runtime:"shell"}},true);
    return {library,state,owner,client,install,begin};
}

it.runIf(process.platform === "win32")("npm can replace and remove node-pty while a session runs, and the owner goes on",async () => {
    const {library,state,owner,client,install,begin} = withOwnLibrary();
    try {
        const first = await begin(), holder = ownerPid(home);
        rmSync(library,{recursive:true});
        install();
        const second = await begin();
        rmSync(library,{recursive:true});
        expect((await owner.call("list",{project:"p"})).sessions.map(s => s.state)).toEqual(["running","running"]);
        expect(ownerPid(home)).toBe(holder);
        expect(readdirSync(state).filter(name => name.startsWith("console-") || name.endsWith(".node"))).toHaveLength(1);
        for (const {id} of [first,second]) await owner.call("stop",{project:"p",id,client});
    } finally { owner.close(); }
},90000);

it.runIf(process.platform === "win32").each(["is missing","cannot start"])("sessions run in the console of Windows if the newer one %s",async trouble => {
    const {library,state,owner,client,begin} = withOwnLibrary(), newer = join(library,"prebuilds/win32-" + process.arch,"conpty");
    if (trouble === "is missing") rmSync(newer,{recursive:true}); else writeFileSync(join(newer,"OpenConsole.exe"),"no program");
    try {
        const {id} = await begin(), build = Number(release().split(".")[2]);
        await vi.waitFor(async () => {
            const shown = await owner.call("read",{project:"p",id,client,after:0});
            expect(shown.console).toBe(build);
            expect(shown.data).toContain(">");
        },{timeout:30000});
        expect(existsSync(join(state,readdirSync(state).find(name => name.startsWith("console-"))!,"conpty"))).toBe(trouble !== "is missing");
        await owner.call("stop",{project:"p",id,client});
    } finally { owner.close(); }
},90000);
