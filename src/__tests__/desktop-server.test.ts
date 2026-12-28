import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { userEnvironment } from "../../desktop/src/environment.js";
import { brings, later } from "../../desktop/src/server.js";

describe("the order of versions",() => {
    it("is the one of semver.org",() => {
        const order = ["1.1.90","1.2.0-alpha","1.2.0-alpha.1","1.2.0-alpha.beta","1.2.0-beta.2","1.2.0-beta.11","1.2.0-rc.1","1.2.0","1.2.1-rc.1","1.10.0","2.0.0"];
        for (const [i,a] of order.entries()) for (const [j,b] of order.entries()) expect(later(a,b),a + " later than " + b).toBe(i > j);
        expect([later("1.2.0+build.2","1.2.0+build.1"),later("1.2.0+a-b","1.2.0")]).toEqual([false,false]);
    });
    it("lets a finished version replace the server of its trial version",() => {
        expect(brings({release:"1.2.0"},{release:"1.2.0-rc.1"},true)).toBe(true);
        expect(brings({release:"1.2.0-rc.1"},{release:"1.2.0"},true)).toBe(false);
    });
    it("lets the copy that the user opens win among those of one version",() => {
        expect(brings({release:"1.2.0",build:"b"},{release:"1.2.0",build:"a"},false)).toBe(true);
        expect(brings({release:"1.2.0",build:"a"},{release:"1.2.0",build:"a"},true)).toBe(false);
        expect(brings({release:"1.2.0",build:"b"},{release:"1.2.0"},false)).toBe(false);
    });
});

describe.skipIf(process.platform === "win32")("on this computer",() => {
    let home: string;
    beforeEach(() => { home = mkdtempSync(join(tmpdir(),"ccc-desktop-")); vi.stubEnv("HOME",home); vi.resetModules(); });
    afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

    it("hands on the variables of the user whose names begin as those of Electron",async () => {
        for (const [name,value] of Object.entries({CHROME_EXECUTABLE:"/my/chrome",CHROME_BIN:"/my/bin",ELECTRON_MIRROR:"https://mirror",ELECTRON_RUN_AS_NODE:"1",CHROME_DESKTOP:"ccc.desktop",CHROME_CRASHPAD_PIPE_NAME:"pipe"})) vi.stubEnv(name,value);
        const {env} = await userEnvironment(process.execPath);
        expect(env).toMatchObject({CHROME_EXECUTABLE:"/my/chrome",CHROME_BIN:"/my/bin",ELECTRON_MIRROR:"https://mirror"});
        for (const name of ["ELECTRON_RUN_AS_NODE","CHROME_DESKTOP","CHROME_CRASHPAD_PIPE_NAME"]) expect(env).not.toHaveProperty(name);
    });

    const state = () => join(home,".ccc/server/state"), alive = (pid: number) => { try { process.kill(pid,0); return true; } catch { return false; } };
    /** `answering`: it publishes itself like the real one and answers. */
    async function app(answering: boolean) {
        const program = join(home,"server.cjs"), pids = join(home,"pid");
        writeFileSync(program,`const fs = require("node:fs"), http = require("node:http");
            fs.writeFileSync(${JSON.stringify(pids)},String(process.pid));
            const server = http.createServer((_ask,answer) => answer.end(JSON.stringify({id:"new",origins:["http://127.0.0.1:2"]}))).listen(0,"127.0.0.1",() => { if (!${answering}) return;
                const {port} = server.address(); fs.writeFileSync(${JSON.stringify(join(state(),"server.json"))},JSON.stringify({id:"new",port,key:"k",url:"http://127.0.0.1:" + port + "/" + "a".repeat(48),release:"1.0.0",identity:{pid:process.pid}})); });`);
        mkdirSync(state(),{recursive:true});
        // Of a server that crashed.
        writeFileSync(join(state(),"server.json"),JSON.stringify({id:"old",port:1,key:"k",url:"http://127.0.0.1:1/" + "b".repeat(48),release:"1.0.0",identity:{pid:spawnSync(process.execPath,["-e",""]).pid}}));
        const {userServer} = await import("../../desktop/src/server.js");
        const server = userServer({programs:async () => ({node:process.execPath,server:program}),release:"1.0.0",mayReplace:async () => false,kept() { /* not here */ },log:join(home,"log"),note:join(home,"note")});
        return {server,pid:() => vi.waitFor(() => Number(readFileSync(pids,"utf8")) || expect.fail("not yet"),{timeout:10000})};
    }
    it("does not take the number of another program for the server that is starting",async () => {
        const {server,pid} = await app(false), found = server.find(async () => ({...process.env}) as Record<string,string>).catch((error: Error) => error), started = await pid(), file = join(state(),"server.json");
        // The number of the crashed server belongs to something else by now.
        writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")) as object,identity:{pid:process.pid}}));
        server.look();
        server.giveUp();
        await found;
        expect(alive(started)).toBe(false);
        expect(() => readFileSync(join(home,"note"))).toThrow();
    });
    it("ends a server that is still starting, although the file of a crashed one is there",async () => {
        const {server,pid} = await app(false), found = server.find(async () => ({...process.env}) as Record<string,string>).catch((error: Error) => error), started = await pid();
        expect(server.look()).toEqual({gone:false});
        server.giveUp();
        expect(await found).toMatchObject({message:"CCC 서버를 시작하지 못했습니다."});
        expect(alive(started)).toBe(false);
    });
    it.each([["newer","reachable","newer"],["newer","incompatible","newer"],["readable","incompatible","sessions"],["unreadable","reachable","failed"]])("keeps the server that runs when its data are %s and its terminals %s, and says why",async (data,owner,why) => {
        const program = join(home,"server.cjs"), kept = vi.fn();
        writeFileSync(program,`console.log(JSON.stringify({state:${JSON.stringify(data)},owner:${JSON.stringify(owner)}}));`);
        const running = createServer((_ask,answer) => answer.end(JSON.stringify({id:"here",origins:[]})));
        await new Promise<void>(done => running.listen(0,"127.0.0.1",done));
        try {
            const {port} = running.address() as AddressInfo;
            mkdirSync(state(),{recursive:true});
            writeFileSync(join(state(),"server.json"),JSON.stringify({id:"here",port,key:"k",url:`http://127.0.0.1:${port}/` + "a".repeat(48),release:"1.0.0",build:"a",identity:{pid:process.pid}}));
            writeFileSync(join(home,"note"),"here");
            const {userServer} = await import("../../desktop/src/server.js");
            const server = userServer({programs:async () => ({node:process.execPath,server:program}),release:"1.0.0",build:"b",mayReplace:async () => true,kept,log:join(home,"log"),note:join(home,"note")});
            expect(await server.find(async () => ({...process.env}) as Record<string,string>)).toMatchObject({id:"here"});
            expect(kept.mock.calls).toEqual([["1.0.0",why]]);
        } finally { running.close(); }
    });
    it("never ends one that has answered, because later it is the parent of its successors",async () => {
        const {server} = await app(true), {identity:{pid},origins} = await server.find(async () => ({...process.env}) as Record<string,string>);
        // Its window may show a page of an earlier server from there.
        expect(origins).toEqual(["http://127.0.0.1:2"]);
        try {
            // Its successor has written the file.
            writeFileSync(join(state(),"server.json"),readFileSync(join(state(),"server.json"),"utf8").replace(`"pid":${pid}`,`"pid":${process.pid}`));
            server.giveUp();
            await new Promise(done => setTimeout(done,300));
            expect(alive(pid)).toBe(true);
        } finally { process.kill(pid,"SIGKILL"); }
    });
});
