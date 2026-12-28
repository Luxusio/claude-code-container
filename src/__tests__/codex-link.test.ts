// The real program that runs Codex, with stand-ins for Codex and for the CCC server.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** An app server that asks these things as soon as somebody follows its conversation. It speaks as much of a WebSocket as that takes. */
const codex = (asks: object[]) => `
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
            const {id,method} = JSON.parse(body.toString());
            if (id !== undefined && method) say({id,result:answers[method] ?? {}});
            if (method === "thread/resume") ${JSON.stringify(asks)}.forEach((ask,i) => say({id:"ask" + i,...ask}));
        }
    });
}).listen(0,"127.0.0.1",function() { console.log("ws://127.0.0.1:" + this.address().port); });
`;

it("says when it does not give everything that Codex asks to allow", async () => {
    const root = temporaryHome(), program = join(root,"codex.cjs"), asked = new Map<string,{tool: string; about: Record<string,string>; cut?: boolean}>();
    const command = (text: string) => ({method:"item/commandExecution/requestApproval",params:{command:text}});
    writeFileSync(program,codex([command("echo a"),command("echo a; ".repeat(1000)),{method:"item/fileChange/requestApproval",params:{reason:"고칩니다"}}]));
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
        await vi.waitFor(() => { expect(asked.size).toBe(3); },{timeout:20000});
        // What Codex wants to change in the files, it does not say here.
        expect([...asked.values()].map(a => [a.tool,a.cut ?? false])).toEqual([["exec_command",false],["exec_command",true],["apply_patch",true]]);
    } finally { child.kill(); await once(child,"exit"); server.closeAllConnections(); server.close(); rmSync(root,{recursive:true,force:true}); }
},30000);
