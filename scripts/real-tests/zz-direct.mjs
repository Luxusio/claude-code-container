// The tools of a clean Windows without the server: this very machine stands in for the Sandbox. Throwaway.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerBorrowTools } from "../../dist/borrow/presentation/tools.js";
import { createClean } from "../../dist/borrow/application/clean.js";
import { leadWindows } from "../../dist/borrow/adapters/windows/guest.js";
import { Unfit } from "../../dist/borrow/ports/index.js";
const [out,port,project] = process.argv.slice(2); mkdirSync(out,{recursive:true});
const messages = [], start = async () => {
    const home = mkdtempSync(join(tmpdir(),"ccc-win-")), give = join(home,"give"), take = join(home,"take"); mkdirSync(give); mkdirSync(take);
    const helper = spawn("powershell.exe",["-NoProfile","-ExecutionPolicy","Bypass","-WindowStyle","Hidden","-File",join(import.meta.dirname,"../windows-guest/guest.ps1"),"-Requests",give,"-Answers",take],{stdio:"ignore",windowsHide:true});
    const {device,ready} = leadWindows({give,take},async () => { helper.kill(); },give); await ready(60_000); return device;
};
const ports = {start,explain:e => ({why:e.message}),tell:(_o,text) => { messages.push(text); },note() {},forget() {},changed() {},patience:s => new Promise(d => { const t = setTimeout(d,40_000); s.addEventListener("abort",() => { clearTimeout(t); d(); }); }),rest:() => () => undefined,report:e => console.log("REPORT",e)};
const none = {has:() => false}, windows = createClean(ports,"Windows"), server = new McpServer({name:"ccc",version:"1"});
registerBorrowTools(server,{loans:none,phones:none,clean:{...none,borrow:async () => ({state:"refused",why:"(this trial has only windows)"})},windows,holder:async () => ({project:"p",session:"s",local:true}),
    file:async (path,use) => { try { readFileSync(join(project,path)); } catch { return {state:"refused",why:"There is no file " + path + " in the project."}; } return use(join(project,path)); }},"s");
const client = new Client({name:"t",version:"1"}), [a,b] = InMemoryTransport.createLinkedPair(); await Promise.all([server.connect(a),client.connect(b)]);
let n = 0; const run = async ({what,value}) => {
    if (what === "messages") return JSON.stringify(messages.splice(0));
    if (what === "tools") return (await client.listTools()).tools.map(t => "## " + t.name + "\n" + t.description + "\n" + JSON.stringify(t.inputSchema.properties)).join("\n\n");
    const id = ++n, r = await client.callTool({name:what,arguments:JSON.parse(value || "{}")},undefined,{timeout:200_000});
    return (r.isError ? "ERROR " : "") + r.content.map(c => { if (c.type === "text") return c.text; const f = "ai-" + id + ".png"; writeFileSync(join(out,f),Buffer.from(c.data,"base64")); return "[picture: " + f + "]"; }).join("\n").replace(/\\n/g,"\n");
};
createServer(async (q,s) => { let t = ""; for await (const c of q) t += c; const ask = JSON.parse(t); if (ask.who === "stop") { s.end("bye"); await windows.stop(); process.exit(); } s.end(await run(ask).catch(e => "ERROR " + e.message)); }).listen(+port,"127.0.0.1",() => console.log("READY"));
