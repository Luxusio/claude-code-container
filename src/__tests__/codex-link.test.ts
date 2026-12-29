// The real program that runs Codex, with stand-ins for Codex and for the CCC server.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** An app server that asks these things as soon as somebody follows its conversation. `late`: what it says after a turn was asked for, before its answer. It speaks as much of a WebSocket as that takes. */
const codex = (asks: object[], says: object[] = [], late: object[] = []) => `
const {createHash} = require("node:crypto");
if (process.argv[2] !== "app-server") setInterval(() => {},1000);
else require("node:http").createServer().on("upgrade",(req,socket) => {
    socket.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: "
        + createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64") + "\\r\\n\\r\\n");
    const say = value => { const body = Buffer.from(JSON.stringify(value)), head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(body.length),2); socket.write(Buffer.concat([head,body])); };
    const answers = {"config/read":{config:{projects:{[process.cwd()]:{trust_level:"trusted"}}},layers:[]},"thread/loaded/list":{data:["t"]},"thread/read":{thread:{id:"t"}},"thread/resume":{thread:{status:{type:"active"},turns:[]}}};
    let rest = Buffer.alloc(0);
    socket.on("error",() => {}).on("data",data => {
        rest = Buffer.concat([rest,data]);
        while (rest.length > 5) {
            const short = rest[1] & 127, from = short === 126 ? 4 : 2, size = short === 126 ? rest.readUInt16BE(2) : short;
            if (rest.length < from + 4 + size) return;
            const mask = rest.subarray(from,from + 4), body = Buffer.from(rest.subarray(from + 4,from + 4 + size).map((b,i) => b ^ mask[i % 4])), isText = (rest[0] & 15) === 1;
            rest = rest.subarray(from + 4 + size);
            if (!isText) continue;
            const {id,method,params} = JSON.parse(body.toString());
            if (method === "turn/start") require("node:fs").appendFileSync("turns",params.threadId + "\\n");
            if (method === "turn/interrupt") require("node:fs").writeFileSync("stopped",String(Date.now()));
            if (method === "thread/unsubscribe") require("node:fs").appendFileSync("left",params.threadId + "\\n");
            if (method === "turn/start") ${JSON.stringify(late)}.forEach(one => say(one));
            if (id !== undefined && method) say({id,result:method === "thread/read" ? {thread:{id:params.threadId}} : method === "thread/resume" && params.threadId !== "t" ? {thread:{status:{type:"idle"},turns:[]}} : method === "turn/start" ? {turn:{id:"x"}} : answers[method] ?? {}});
            if (method === "thread/resume" && params.threadId === "t") { ${JSON.stringify(asks)}.forEach((ask,i) => say(ask.method === "item/started" ? ask : {id:"ask" + i,...ask})); ${JSON.stringify(says)}.forEach(({after,...one}) => after ? setTimeout(() => say(one),after) : say(one)); }
        }
    });
}).listen(0,"127.0.0.1",function() { console.log("ws://127.0.0.1:" + this.address().port); });
`;

/** What the program tells CCC when Codex asks these things. */
async function askedFor(asks: object[], first: object[] = []) {
    const root = temporaryHome(), program = join(root,"codex.cjs"), asked = new Map<string,{tool: string; about: Record<string,string>; cut?: boolean}>();
    writeFileSync(program,codex([...first,...asks]));
    const server = createServer((req,res) => {
        let body = "";
        req.on("data",(part: Buffer) => { body += part.toString(); }).on("end",() => {
            if (req.url === "/asking") { const ask = JSON.parse(body) as {id: string; tool: string; about: Record<string,string>}; asked.set(ask.id,ask); }
            else if (req.url !== "/link/next") res.end("{}");
        });
    }).listen(0,"127.0.0.1");
    await once(server,"listening");
    const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const child = spawn(process.execPath,[resolve("scripts/codex-link/run.mjs"),program],{cwd:root,stdio:"ignore",env:{...process.env,CCC_AGENT_URL:url,CCC_AGENT_KEY:"k"}});
    try {
        await vi.waitFor(() => { expect(asked.size).toBe(asks.length); },{timeout:20000});
        return [...asked.values()];
    } finally { child.kill(); await once(child,"exit"); server.closeAllConnections(); server.close(); rmSync(root,{recursive:true,force:true}); }
}
const command = (text: string, more = {}) => ({method:"item/commandExecution/requestApproval",params:{threadId:"t",turnId:"u",itemId:"i",startedAtMs:1,command:text,...more}});

it("says when it does not give everything that Codex asks to allow", async () => {
    const asked = await askedFor([command("echo a"),command("echo a; ".repeat(1000)),{method:"item/fileChange/requestApproval",params:{reason:"고칩니다"}}]);
    // It asks here about a step that it has not told anything of.
    expect(asked.map(a => [a.tool,a.cut ?? false])).toEqual([["exec_command",false],["exec_command",true],["apply_patch",true]]);
},30000);

it("shows which files Codex wants to change, and how", async () => {
    const diff = "@@ -1 +1 @@\n-a\n+b\n", changes = [{path:"/elsewhere/a.md",kind:{type:"update",move_path:null},diff},{path:"/elsewhere/b.md",kind:{type:"add"},diff:"새 글\n"},{path:"/elsewhere/c.md",kind:{type:"delete"},diff:"옛 글\n"}];
    const begins = (id: string, all: object[]) => ({method:"item/started",params:{threadId:"t",turnId:"u",item:{type:"fileChange",id,changes:all,status:"inProgress"}}});
    const asks = (itemId: string) => ({method:"item/fileChange/requestApproval",params:{threadId:"t",turnId:"u",itemId,startedAtMs:1}});
    const [some,long] = await askedFor([asks("some"),asks("long")],[begins("some",changes),begins("long",[{...changes[0],diff:"+a\n".repeat(5000)}])]);
    expect(some.cut ?? false).toBe(false);
    expect(some.about.changes.replace(/[^\s]*elsewhere[/\\]/g,"")).toBe("a.md\n" + diff + "\nb.md (새 파일)\n새 글\n\nc.md (삭제)\n옛 글");
    expect(long.cut).toBe(true);
},30000);

it("gives every permission that a command of Codex wants, and says so when there is one that it does not know", async () => {
    const network = {host:"example.com",protocol:"https"}, permissions = {network:{enabled:true},fileSystem:{write:["/data"]}};
    const asked = await askedFor([
        command("curl",{kind:"command",environmentId:"local",approvalId:null,commandActions:[{type:"unknown"}],proposedExecpolicyAmendment:["curl"],availableDecisions:["accept"],reason:null,networkApprovalContext:null,additionalPermissions:null}),
        command("curl",{networkApprovalContext:network,additionalPermissions:permissions}),command("y",{kind:"writeStdin",environmentId:"far"}),command("curl",{somethingNew:{wide:true}})]);
    expect(asked.map(a => [a.about,a.cut ?? false])).toEqual([[{command:"curl"},false],[{command:"curl",network:JSON.stringify(network),permissions:JSON.stringify(permissions)},false],
        [{command:"y",kind:"writeStdin",environment:"far"},false],[{command:"curl"},true]]);
},30000);

/** In which conversation a message arrives after the app server said these things, and which one CCC was told of. */
async function arrivesIn(says: object[]) {
    const root = temporaryHome(), program = join(root,"codex.cjs"), told: string[] = []; let isGiven = false;
    writeFileSync(program,codex([],says));
    const server = createServer((req,res) => {
        let body = "";
        req.on("data",(part: Buffer) => { body += part.toString(); }).on("end",() => {
            if (req.url === "/conversation") told.push((JSON.parse(body) as {id: string}).id);
            if (req.url !== "/link/next") return void res.end("{}");
            // Only once all of it has arrived.
            setTimeout(() => { if (res.destroyed) return; const next = isGiven || (JSON.parse(body) as {busy: boolean}).busy ? {op:"none"} : {op:"prompt",ids:["m"],text:"일"}; isGiven ||= next.op === "prompt"; res.end(JSON.stringify(next)); },500);
        });
    }).listen(0,"127.0.0.1");
    await once(server,"listening");
    const child = spawn(process.execPath,[resolve("scripts/codex-link/run.mjs"),program],{cwd:root,stdio:"ignore",env:{...process.env,CCC_AGENT_URL:"http://127.0.0.1:" + (server.address() as AddressInfo).port,CCC_AGENT_KEY:"k"}});
    try {
        await vi.waitFor(() => { expect(existsSync(join(root,"turns"))).toBe(true); },{timeout:20000});
        return {turns:readFileSync(join(root,"turns"),"utf8").trim(),told,left:existsSync(join(root,"left")) ? readFileSync(join(root,"left"),"utf8").trim().split("\n") : []};
    } finally { child.kill(); await once(child,"exit"); server.closeAllConnections(); server.close(); rmSync(root,{recursive:true,force:true}); }
}
const status = (threadId: string, type: string) => ({method:"thread/status/changed",params:{threadId,status:{type}}});

it("gives a message to the conversation that the user opened last in the terminal", async () => {
    expect(await arrivesIn([status("t","idle")])).toEqual({turns:"t",told:[],left:[]});
    expect(await arrivesIn([status("t","idle"),status("other","idle")])).toMatchObject({turns:"other",told:["other"],left:["t"]});
    // The one before comes to its end meanwhile.
    expect(await arrivesIn([status("t","active"),status("other","idle"),status("t","active"),status("t","idle")])).toMatchObject({turns:"other",told:["other"],left:["t"]});
    // The user goes on in the first one again.
    expect(await arrivesIn([status("t","idle"),status("other","idle"),status("t","active"),status("t","idle")])).toMatchObject({turns:"t",told:["other","t"]});
},90000);

it("tells CCC of a first prompt that fails at once, before CCC follows that conversation", async () => {
    const root = temporaryHome(), program = join(root,"codex.cjs"), told: unknown[] = [];
    // The end of such a turn is only told to whoever has subscribed. The second one is told both ways.
    const started = {method:"thread/started",params:{thread:{id:"new",status:{type:"idle"}}}}, ended = {method:"turn/completed",params:{threadId:"new",turn:{id:"x",status:"failed"}}};
    writeFileSync(program,codex([],[started,status("new","active"),status("new","systemError"),ended,status("new","active"),status("new","systemError"),ended]));
    const server = createServer((req,res) => {
        let body = "";
        req.on("data",(part: Buffer) => { body += part.toString(); }).on("end",() => {
            if (req.url === "/activity") told.push(JSON.parse(body));
            if (req.url !== "/link/next") res.end("{}");
        });
    }).listen(0,"127.0.0.1");
    await once(server,"listening");
    const child = spawn(process.execPath,[resolve("scripts/codex-link/run.mjs"),program],{cwd:root,stdio:"ignore",env:{...process.env,CCC_AGENT_URL:"http://127.0.0.1:" + (server.address() as AddressInfo).port,CCC_AGENT_KEY:"k"}});
    try {
        const failure = {event:"StopFailure",type:""};
        await vi.waitFor(() => { expect(told).toEqual([failure,failure]); },{timeout:20000});
    } finally { child.kill(); await once(child,"exit"); server.closeAllConnections(); server.close(); rmSync(root,{recursive:true,force:true}); }
},30000);

it("still counts as busy when the end of the turn before is told late", async () => {
    const root = temporaryHome(), program = join(root,"codex.cjs"), asked: boolean[] = []; let isGiven = false;
    // As Codex 0.180 does: "idle" first, and a moment later that the turn is completed.
    writeFileSync(program,codex([],[status("t","idle")],[{method:"turn/completed",params:{threadId:"t",turn:{id:"before"}}},status("t","idle")]));
    const server = createServer((req,res) => {
        let body = "";
        req.on("data",(part: Buffer) => { body += part.toString(); }).on("end",() => {
            if (req.url !== "/link/next") return void res.end("{}");
            const {busy} = JSON.parse(body) as {busy: boolean};
            if (isGiven) asked.push(busy);
            else if (!busy) { isGiven = true; return void res.end(JSON.stringify({op:"prompt",ids:["m"],text:"일"})); }
            setTimeout(() => { res.end(JSON.stringify({op:"none"})); },100);
        });
    }).listen(0,"127.0.0.1");
    await once(server,"listening");
    const child = spawn(process.execPath,[resolve("scripts/codex-link/run.mjs"),program],{cwd:root,stdio:"ignore",env:{...process.env,CCC_AGENT_URL:"http://127.0.0.1:" + (server.address() as AddressInfo).port,CCC_AGENT_KEY:"k"}});
    try {
        await vi.waitFor(() => { expect(asked.length).toBeGreaterThan(2); },{timeout:20000});
        // Asked as idle, it would get the next message while the turn runs.
        expect(asked).not.toContain(false);
    } finally { child.kill(); await once(child,"exit"); server.closeAllConnections(); server.close(); rmSync(root,{recursive:true,force:true}); }
},30000);

it("stops a turn only when Codex has written down what the user said, or the conversation would be empty", async () => {
    const root = temporaryHome(), program = join(root,"codex.cjs"), from = Date.now(); let ordered = 0;
    writeFileSync(program,codex([],[{method:"turn/started",params:{threadId:"t",turn:{id:"u"}}},{after:1500,method:"item/started",params:{threadId:"t",turnId:"u",item:{type:"userMessage",id:"i"}}}]));
    const server = createServer((req,res) => {
        req.resume().on("end",() => {
            if (req.url !== "/link/next") return void res.end("{}");
            setTimeout(() => { res.end(JSON.stringify({op:ordered ? "none" : "stop"})); ordered ||= Date.now(); },200);
        });
    }).listen(0,"127.0.0.1");
    await once(server,"listening");
    const child = spawn(process.execPath,[resolve("scripts/codex-link/run.mjs"),program],{cwd:root,stdio:"ignore",env:{...process.env,CCC_AGENT_URL:"http://127.0.0.1:" + (server.address() as AddressInfo).port,CCC_AGENT_KEY:"k"}});
    try {
        await vi.waitFor(() => { expect(existsSync(join(root,"stopped"))).toBe(true); },{timeout:20000});
        const waited = Number(readFileSync(join(root,"stopped"),"utf8")) - ordered;
        expect(ordered).toBeGreaterThan(from);
        expect(waited).toBeGreaterThan(900);
        expect(waited).toBeLessThan(4500);
    } finally { child.kill(); await once(child,"exit"); server.closeAllConnections(); server.close(); rmSync(root,{recursive:true,force:true}); }
},30000);

it("tells CCC when a turn failed, because Codex runs no hook then", async () => {
    const root = temporaryHome(), program = join(root,"codex.cjs"), told: unknown[] = [], ended = (threadId: string, state: string) => ({method:"turn/completed",params:{threadId,turn:{id:"x",status:state}}});
    writeFileSync(program,codex([],[ended("t","completed"),ended("other","failed"),ended("t","failed")]));
    const server = createServer((req,res) => {
        let body = "";
        req.on("data",(part: Buffer) => { body += part.toString(); }).on("end",() => {
            if (req.url === "/activity") told.push(JSON.parse(body));
            if (req.url !== "/link/next") res.end("{}");
        });
    }).listen(0,"127.0.0.1");
    await once(server,"listening");
    const child = spawn(process.execPath,[resolve("scripts/codex-link/run.mjs"),program],{cwd:root,stdio:"ignore",env:{...process.env,CCC_AGENT_URL:"http://127.0.0.1:" + (server.address() as AddressInfo).port,CCC_AGENT_KEY:"k"}});
    try {
        await vi.waitFor(() => { expect(told).toEqual([{event:"StopFailure",type:""}]); },{timeout:20000});
    } finally { child.kill(); await once(child,"exit"); server.closeAllConnections(); server.close(); rmSync(root,{recursive:true,force:true}); }
},30000);

it("ends with a reason when the app server that holds the conversation has ended, instead of a screen that waits for it for ever", async () => {
    const root = temporaryHome(), program = join(root,"codex.cjs");
    // Its usual screen stays, as that of Codex does.
    writeFileSync(program,`require("node:fs").writeFileSync(process.argv[2] === "app-server" ? "server" : "screen",String(process.pid));if (process.argv[2] === "app-server") console.error("thread 'main' panicked at the disk");` + codex([]));
    const server = createServer((req,res) => { if (req.url !== "/link/next") res.end("{}"); }).listen(0,"127.0.0.1");
    await once(server,"listening");
    const child = spawn(process.execPath,[resolve("scripts/codex-link/run.mjs"),program],{cwd:root,stdio:["ignore","ignore","pipe"],env:{...process.env,CCC_AGENT_URL:"http://127.0.0.1:" + (server.address() as AddressInfo).port,CCC_AGENT_KEY:"k"}});
    let said = "";
    child.stderr.on("data",(part: Buffer) => { said += part.toString(); });
    const ended = new Promise<number | null>(done => child.once("exit",done)), pid = (name: string) => Number(readFileSync(join(root,name),"utf8"));
    try {
        await vi.waitFor(() => { expect(pid("screen")).toBeGreaterThan(0); },{timeout:20000});
        const screen = pid("screen");
        process.kill(pid("server"),"SIGKILL");
        expect(await Promise.race([ended,new Promise(done => setTimeout(() => { done("still there"); },8000))])).toBe(1);
        expect(said).toContain("다시 보내");
        // Windows knows no signals.
        expect(said).toContain(process.platform === "win32" ? "종료 코드 1" : "SIGKILL");
        expect(said).toContain("panicked at the disk");
        expect(() => process.kill(screen,0)).toThrow();
    } finally { child.kill(); await ended; server.closeAllConnections(); server.close(); rmSync(root,{recursive:true,force:true}); }
},30000);

it("leaves Codex on Windows its question about the sandbox before CCC follows the conversation", async () => {
    const root = temporaryHome(), program = join(root,"codex.cjs"), windows = join(root,"windows.cjs"), has = (name: string) => existsSync(join(root,name));
    const known = `"config/read":{config:{projects:{[process.cwd()]:{trust_level:"trusted"}}},layers:[]}`, stand = codex([]);
    expect(stand).toContain(known);
    writeFileSync(windows,`Object.defineProperty(process,"platform",{value:"win32"});`);
    // The user answers one question after the other, and Codex writes each answer down.
    writeFileSync(program,`const {existsSync,writeFileSync} = require("node:fs"); if (process.argv[2] !== "app-server") writeFileSync(process.argv.includes("--remote") ? "linked" : "asks","");`
        + stand.replace(known,`get "config/read"() { return {config:{projects:existsSync("trusted") ? {[process.cwd().toLowerCase()]:{trust_level:"trusted"}} : {},...existsSync("protected") ? {windows:{sandbox:"unelevated"}} : {}},layers:[{name:{type:"project"}}]}; },
            "windowsSandbox/readiness":{status:"notConfigured"},"thread/list":{data:[]}`));
    const server = createServer((req,res) => { if (req.url !== "/link/next") res.end("{}"); }).listen(0,"127.0.0.1");
    await once(server,"listening");
    const child = spawn(process.execPath,["--require",windows,resolve("scripts/codex-link/run.mjs"),program],{cwd:root,stdio:"ignore",env:{...process.env,CCC_AGENT_URL:"http://127.0.0.1:" + (server.address() as AddressInfo).port,CCC_AGENT_KEY:"k"}});
    try {
        await vi.waitFor(() => { expect(has("asks")).toBe(true); },{timeout:20000});
        writeFileSync(join(root,"trusted"),"");
        await new Promise(done => setTimeout(done,1500));
        expect(has("linked")).toBe(false);
        writeFileSync(join(root,"protected"),"");
        await vi.waitFor(() => { expect(has("linked")).toBe(true); },{timeout:20000});
    } finally { child.kill(); await once(child,"exit"); server.closeAllConnections(); server.close(); rmSync(root,{recursive:true,force:true}); }
},45000);
