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
            if (method === "thread/unsubscribe") require("node:fs").appendFileSync("left",params.threadId + "\\n");
            if (method === "turn/start") ${JSON.stringify(late)}.forEach(one => say(one));
            if (id !== undefined && method) say({id,result:method === "thread/read" ? {thread:{id:params.threadId}} : method === "thread/resume" && params.threadId !== "t" ? {thread:{status:{type:"idle"},turns:[]}} : method === "turn/start" ? {turn:{id:"x"}} : answers[method] ?? {}});
            if (method === "thread/resume" && params.threadId === "t") { ${JSON.stringify(asks)}.forEach((ask,i) => say({id:"ask" + i,...ask})); ${JSON.stringify(says)}.forEach(one => say(one)); }
        }
    });
}).listen(0,"127.0.0.1",function() { console.log("ws://127.0.0.1:" + this.address().port); });
`;

/** What the program tells CCC when Codex asks these things. */
async function askedFor(asks: object[]) {
    const root = temporaryHome(), program = join(root,"codex.cjs"), asked = new Map<string,{tool: string; about: Record<string,string>; cut?: boolean}>();
    writeFileSync(program,codex(asks));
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

const byContent = <T>(items: T[]) => [...items].sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

it("says when it does not give everything that Codex asks to allow", async () => {
    const asked = await askedFor([command("echo a"),command("echo a; ".repeat(1000)),{method:"item/fileChange/requestApproval",params:{reason:"고칩니다"}}]);
    // What Codex wants to change in the files, it does not say here.
    expect(byContent(asked.map(a => [a.tool,a.cut ?? false]))).toEqual(byContent([["exec_command",false],["exec_command",true],["apply_patch",true]]));
},30000);

it("gives every permission that a command of Codex wants, and says so when there is one that it does not know", async () => {
    const network = {host:"example.com",protocol:"https"}, permissions = {network:{enabled:true},fileSystem:{write:["/data"]}};
    const asked = await askedFor([
        command("curl",{kind:"command",environmentId:"local",approvalId:null,commandActions:[{type:"unknown"}],proposedExecpolicyAmendment:["curl"],availableDecisions:["accept"],reason:null,networkApprovalContext:null,additionalPermissions:null}),
        command("curl",{networkApprovalContext:network,additionalPermissions:permissions}),command("y",{kind:"writeStdin",environmentId:"far"}),command("curl",{somethingNew:{wide:true}})]);
    expect(byContent(asked.map(a => [a.about,a.cut ?? false]))).toEqual(byContent([[{command:"curl"},false],[{command:"curl",network:JSON.stringify(network),permissions:JSON.stringify(permissions)},false],
        [{command:"y",kind:"writeStdin",environment:"far"},false],[{command:"curl"},true]]));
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
            setTimeout(() => { const next = isGiven || (JSON.parse(body) as {busy: boolean}).busy ? {op:"none"} : {op:"prompt",ids:["m"],text:"일"}; isGiven ||= next.op === "prompt"; res.end(JSON.stringify(next)); },500);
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

it("queues stop arriving before turn/started or while turn/start is in flight, and retries 503 refused before next", async () => {
    const root = temporaryHome(), program = join(root,"codex.cjs");
    // Custom app-server that records turn/interrupt, delays turn/start, and fails the second turn/start.
    writeFileSync(program,`
const {createHash} = require("node:crypto");
const fs = require("node:fs");
if (process.argv[2] !== "app-server") setInterval(() => {},1000);
else require("node:http").createServer().on("upgrade",(req,socket) => {
    socket.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: "
        + createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64") + "\\r\\n\\r\\n");
    const say = value => { const body = Buffer.from(JSON.stringify(value)), head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(body.length),2); socket.write(Buffer.concat([head,body])); };
    const answers = {"config/read":{config:{projects:{[process.cwd()]:{trust_level:"trusted"}}},layers:[]},"thread/loaded/list":{data:["t"]},"thread/read":{thread:{id:"t"}},"thread/resume":{thread:{status:{type:"active"},turns:[]}}};
    let rest = Buffer.alloc(0), starts = 0, activeTurn = null;
    socket.on("error",() => {}).on("data",data => {
        rest = Buffer.concat([rest,data]);
        while (rest.length > 5) {
            const short = rest[1] & 127, from = short === 126 ? 4 : 2, size = short === 126 ? rest.readUInt16BE(2) : short;
            if (rest.length < from + 4 + size) return;
            const mask = rest.subarray(from,from + 4), body = Buffer.from(rest.subarray(from + 4,from + 4 + size).map((b,i) => b ^ mask[i % 4])), isText = (rest[0] & 15) === 1;
            rest = rest.subarray(from + 4 + size);
            if (!isText) continue;
            const {id,method,params} = JSON.parse(body.toString());
            if (method === "turn/interrupt") {
                // Real Codex answers turn/start before the turn is active and rejects early interrupts with -32600.
                if (activeTurn !== params.turnId) {
                    fs.appendFileSync("rejected-interrupts",params.turnId + "\\n");
                    say({id,error:{code:-32600,message:"no active turn to interrupt"}});
                    continue;
                }
                fs.appendFileSync("interrupts",params.turnId + "\\n");
                activeTurn = null;
                say({id,result:{}});
                say({method:"turn/completed",params:{threadId:"t",turn:{id:params.turnId}}});
                continue;
            }
            if (method === "turn/start") {
                starts++;
                if (starts === 1) {
                    setTimeout(() => {
                        say({id,result:{turn:{id:"u2"}}});
                        setTimeout(() => { activeTurn = "u2"; say({method:"turn/started",params:{threadId:"t",turn:{id:"u2"}}}); },150);
                    },200);
                } else if (starts === 2) {
                    // Answers immediately, turn becomes active 150ms later: a stop sent in between hits -32600 first.
                    say({id,result:{turn:{id:"u3"}}});
                    setTimeout(() => { activeTurn = "u3"; say({method:"turn/started",params:{threadId:"t",turn:{id:"u3"}}}); },150);
                } else {
                    say({id,error:{message:"rejected"}});
                }
                continue;
            }
            if (id !== undefined && method) say({id,result:answers[method] ?? {}});
            if (method === "thread/resume") {
                setTimeout(() => { activeTurn = "u1"; say({method:"turn/started",params:{threadId:"t",turn:{id:"u1"}}}); },300);
            }
        }
    });
}).listen(0,"127.0.0.1",function() { console.log("ws://127.0.0.1:" + this.address().port); });
`);
    const log: {url: string; body: Record<string,unknown>; status: number}[] = [];
    let phase = 0, refusedOnce = false;
    const server = createServer((req,res) => {
        let body = "";
        req.on("data",(part: Buffer) => { body += part.toString(); }).on("end",() => {
            const data = body ? JSON.parse(body) as Record<string,unknown> : {};
            if (req.url === "/link/refused") {
                if (!refusedOnce) { refusedOnce = true; log.push({url:req.url,body:data,status:503}); res.writeHead(503).end("{}"); return; }
                log.push({url:req.url,body:data,status:200}); res.end("{}"); return;
            }
            if (req.url !== "/link/next") { log.push({url:req.url!,body:data,status:200}); res.end("{}"); return; }
            log.push({url:req.url,body:data,status:200});
            if (phase === 0 && data.busy) { phase = 1; res.end(JSON.stringify({op:"stop"})); return; }
            if (phase === 1 && !data.busy) { phase = 2; res.end(JSON.stringify({op:"prompt",ids:["m1"],text:"one"})); return; }
            if (phase === 2 && data.busy) { phase = 3; res.end(JSON.stringify({op:"stop"})); return; }
            if (phase === 3 && !data.busy) { phase = 4; res.end(JSON.stringify({op:"prompt",ids:["m2"],text:"two"})); return; }
            if (phase === 4 && data.busy) { phase = 5; setTimeout(() => res.end(JSON.stringify({op:"stop"})),30); return; }
            if (phase === 5 && !data.busy) { phase = 6; res.end(JSON.stringify({op:"prompt",ids:["m3"],text:"three"})); return; }
            setTimeout(() => { res.end(JSON.stringify({op:"none"})); },100);
        });
    }).listen(0,"127.0.0.1");
    await once(server,"listening");
    const child = spawn(process.execPath,[resolve("scripts/codex-link/run.mjs"),program],{cwd:root,stdio:"ignore",env:{...process.env,CCC_AGENT_URL:"http://127.0.0.1:" + (server.address() as AddressInfo).port,CCC_AGENT_KEY:"k"}});
    try {
        await vi.waitFor(() => {
            expect(existsSync(join(root,"interrupts"))).toBe(true);
            expect(readFileSync(join(root,"interrupts"),"utf8").trim().split("\n")).toEqual(["u1","u2","u3"]);
            expect(existsSync(join(root,"rejected-interrupts"))).toBe(true);
            expect(readFileSync(join(root,"rejected-interrupts"),"utf8").trim().split("\n")).toEqual(["u2","u3"]);
            expect(log.some(e => e.url === "/link/refused" && e.status === 200)).toBe(true);
        },{timeout:20000});
        const first503 = log.findIndex(e => e.url === "/link/refused" && e.status === 503);
        const okRefused = log.findIndex(e => e.url === "/link/refused" && e.status === 200);
        expect(first503).toBeGreaterThanOrEqual(0);
        expect(okRefused).toBeGreaterThan(first503);
        const nextBetween = log.slice(first503 + 1,okRefused).filter(e => e.url === "/link/next" && e.body.busy === false);
        expect(nextBetween).toEqual([]);
    } finally { child.kill(); await once(child,"exit"); server.closeAllConnections(); server.close(); rmSync(root,{recursive:true,force:true}); }
},30000);
