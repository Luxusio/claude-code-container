// The hooks and settings that CCC gives to Codex, with the real Codex and a stand-in for its model: Codex trusts every hook without asking and runs them,
// and CCC hears of it. It has a home of its own and no login.
// Run: node --import tsx scripts/real-tests/codex-hooks.mjs <codex, or on Windows the codex.js that npm installed>
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { nativeArguments } from "../../src/agent/adapters/native.ts";
import { hooksIn } from "../../src/agent/adapters/hook-command.ts";
import { model, settings } from "./fixtures/codex-model.mjs";

const program = process.argv[2], isScript = /\.[cm]?js$/i.test(program ?? "");
if (!program) throw new Error("Which Codex?");
const codex = (args,options) => isScript ? spawn(process.execPath,[program,...args],options) : spawn(program,args,options);
const root = realpathSync.native(mkdtempSync(join(tmpdir(),"ccc-codex-"))), home = join(root,"codex home"), folder = join(root,"First Last (x86)","hooks"), project = join(root,"가게 Shop");
for (const path of [home,project]) mkdirSync(path);
cpSync(join(import.meta.dirname,"../agent-hooks"),folder,{recursive:true});
spawnSync("git",["init","-q"],{cwd:project,windowsHide:true});
const heard = [], server = createServer((req,res) => { heard.push(req.url); req.resume().on("end",() => res.end("{}")); });
await new Promise(done => server.listen(0,"127.0.0.1",done));
const url = "http://127.0.0.1:" + server.address().port, stand = await model();
const trusted = process.platform === "win32" ? project.toLowerCase() : project;
writeFileSync(join(home,"config.toml"),settings(stand.port,"/another") + `[projects.'${trusted}']\ntrust_level="trusted"\n`);
const hooks = hooksIn(folder), args = nativeArguments("codex",url,undefined,undefined,[],{hooks}).slice(1);
const given = args.flatMap((arg,i) => arg === "-c" ? [arg,args[i + 1]] : []);
const child = codex(["app-server",...given,"--listen","ws://127.0.0.1:0"],{cwd:project,windowsHide:true,stdio:["ignore","pipe","pipe"],
    env:{...process.env,...hooks.env,CODEX_HOME:home,CCC_AGENT_URL:url,CCC_AGENT_KEY:"k",HTTPS_PROXY:"http://127.0.0.1:9",NO_PROXY:"127.0.0.1,localhost"}});
let said = "";
for (const stream of [child.stdout,child.stderr]) stream.on("data",data => { said += data; });
try {
    let address;
    for (let i = 0; i < 100 && !(address = /ws:\/\/127\.0\.0\.1:\d+/.exec(said)?.[0]); i++) await pause(200);
    assert(address,said);
    const socket = new WebSocket(address), waiting = new Map(), ran = [];
    let last = 0, isOver = false;
    await new Promise((done,fail) => { socket.onopen = done; socket.onerror = fail; });
    socket.onmessage = ({data}) => {
        const message = JSON.parse(data);
        if (message.method === "hook/completed") ran.push([message.params.run.eventName,message.params.run.status]);
        if (message.method === "turn/completed") isOver = true;
        if (!message.method) waiting.get(message.id)?.(message);
    };
    const call = (method,params) => new Promise((done,fail) => { waiting.set(++last,({error,result}) => { if (error) fail(new Error(method + ": " + JSON.stringify(error))); else done(result); }); socket.send(JSON.stringify({id:last,method,params})); });
    await call("initialize",{clientInfo:{name:"ccc",title:"CCC",version:"1"},capabilities:{experimentalApi:true}});
    socket.send(JSON.stringify({method:"initialized"}));
    const all = (await call("hooks/list",{cwds:[project]})).data.flatMap(d => d.hooks);
    assert(all.length >= 8,"hooks: " + all.length);
    assert.deepEqual(all.filter(h => h.trustStatus !== "trusted").map(h => h.eventName + " " + h.trustStatus),[]);
    const {thread} = await call("thread/start",{cwd:project});
    await call("turn/start",{threadId:thread.id,input:[{type:"text",text:"안녕",text_elements:[]}]});
    for (let i = 0; i < 100 && !(isOver && heard.includes("/limits")); i++) await pause(200);
    assert.deepEqual(ran.filter(([,status]) => status !== "completed"),[]);
    for (const path of ["/inbox","/conversation","/activity","/limits"]) assert(heard.includes(path),path + " not heard: " + heard);
    socket.close();
    console.log("ok: " + all.length + " hooks trusted, " + ran.length + " ran, CCC heard " + [...new Set(heard)].join(" "));
} finally {
    if (process.platform === "win32") spawnSync("taskkill",["/PID",String(child.pid),"/T","/F"],{stdio:"ignore",windowsHide:true}); else child.kill();
    server.close(); server.closeAllConnections(); stand.close();
    await pause(500);
    rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:300});
}
process.exit(0);
