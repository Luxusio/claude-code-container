// Messages between sessions of two projects, with a real server, terminal owner and terminals in a home of its own. Works on Windows as well.
// Run from a built checkout: node scripts/real-tests/messages-projects.mjs [--hold]
// Stand-in: the CLIs, which only pass on the key that CCC gave them. This script then calls the tools and runs the hook in their name.
// --hold: afterwards the page stays open for a look, until the file `go` appears in that home or ten minutes have passed.
import { strict as assert } from "node:assert";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

const windows = process.platform === "win32", home = realpathSync.native(mkdtempSync(join(windows ? tmpdir() : "/tmp","ccc-p-")));
const bin = join(home,"bin"), agents = join(home,"agents"), shop = join(home,"work","가게 shop"), api = join(home,"work","api");
for (const folder of [bin,agents,shop,api,join(home,"codex"),join(home,"AppData","Roaming"),join(home,"AppData","Local")]) mkdirSync(folder,{recursive:true});
writeFileSync(join(bin,"stand-in.cjs"),`const fs=require("node:fs"),args=process.argv.slice(2);
if(args[0]==="app-server")process.exit(1);
const at=args.indexOf("--settings"),hook=at<0?undefined:JSON.parse(args[at+1]).hooks.UserPromptSubmit[0].hooks[0];
fs.writeFileSync(${JSON.stringify(agents)}+"/"+process.pid+".json",JSON.stringify({url:process.env.CCC_AGENT_URL,key:process.env.CCC_AGENT_KEY,cwd:process.cwd(),hook}));
console.log("ready");setInterval(()=>{},1000);`);
for (const name of ["claude","codex"]) {
    if (windows) writeFileSync(join(bin,name + ".cmd"),'@node "%~dp0\\stand-in.cjs" %*\r\n');
    else { writeFileSync(join(bin,name),`#!/bin/sh\nexec "${process.execPath}" "${join(bin,"stand-in.cjs")}" "$@"\n`); chmodSync(join(bin,name),0o755); }
}
const system = windows ? Object.fromEntries(["SystemRoot","SystemDrive","ComSpec","PATHEXT","TEMP","TMP","NUMBER_OF_PROCESSORS","PROCESSOR_ARCHITECTURE"].flatMap(name => process.env[name] ? [[name,process.env[name]]] : [])) : {SHELL:"/bin/sh"};
// Nothing here may reach a CLI, a container or the settings of this computer. Codex on Windows does not follow HOME.
const env = {...system,HOME:home,CCC_PROGRAM_FOLDERS:"given",USERPROFILE:home,APPDATA:join(home,"AppData","Roaming"),LOCALAPPDATA:join(home,"AppData","Local"),CODEX_HOME:join(home,"codex"),LANG:"en_US.UTF-8",
    CCC_PROFILE:"default",CCC_DEVICE_BROKER_AUTO_START:"0",DOCKER_HOST:"tcp://127.0.0.1:9",
    PATH:[bin,dirname(process.execPath),...(windows ? [join(process.env.SystemRoot,"System32"),join(process.env.SystemRoot,"System32","WindowsPowerShell","v1.0")] : ["/usr/bin","/bin","/usr/sbin","/sbin"])].join(delimiter)};
async function until(check, what, timeout = 30000) {
    for (const end = Date.now() + timeout; Date.now() < end; await pause(100)) { const value = await check(); if (value) return value; }
    throw new Error("Timed out: " + what);
}
let server;
async function serve() {
    const child = spawn(process.execPath,[join(process.cwd(),"dist","index.js"),"agent","serve"],{cwd:shop,env,stdio:["ignore","pipe","pipe"],windowsHide:true});
    let text = "";
    for (const stream of [child.stdout,child.stderr]) stream.on("data",chunk => { text += chunk; });
    server = {child,url:await until(() => {
        if (child.exitCode !== null) throw new Error("Server failed: " + text);
        return /http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/.exec(text)?.[0];
    },"server address")};
}
async function crash() { const ended = once(server.child,"exit"); server.child.kill("SIGKILL"); await ended; }
async function call(action, params = {}) {
    const response = await fetch(server.url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(server.url).origin},body:JSON.stringify({action,...params})});
    const value = await response.json();
    if (!response.ok) throw Object.assign(new Error(action + ": " + JSON.stringify(value)),{code:value.code});
    return value;
}
const client = randomUUID();
async function open(project, runtime) {
    const known = new Set(readdirSync(agents));
    const {id} = await call("sessionStart",{project,environment:"local",runtime,client,cols:100,rows:30,requestId:randomUUID()});
    const file = await until(() => readdirSync(agents).find(name => !known.has(name)),runtime + " starts");
    const agent = await until(() => { try { return JSON.parse(readFileSync(join(agents,file),"utf8")); } catch { return undefined; } },"key of " + runtime);
    return {id,project,...agent,
        async tool(name, args = {}) {
            const response = await fetch(agent.url + "/mcp",{method:"POST",headers:{Authorization:"Bearer " + agent.key,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},
                body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})});
            const {result} = await response.json();
            if (result.isError) throw new Error(result.content[0].text);
            return JSON.parse(result.content[0].text);
        },
        /** What the model gets with the next prompt, through the command that CCC gave to the CLI. */
        prompt:() => new Promise(done => {
            const {command,args} = agent.hook, options = {env:{...env,CCC_AGENT_URL:agent.url,CCC_AGENT_KEY:agent.key},windowsHide:true};
            const child = execFile(args ? command : "/bin/sh",args ?? ["-c",command],options,(_error,out) => done(out ? JSON.parse(out).hookSpecificOutput.additionalContext : ""));
            child.stdin.end("{}");
        }),
        messages:async () => (await call("messageList",{project,session:id})).messages,
        elsewhere:async () => (await call("messageList",{project,session:id})).elsewhere,
    };
}
const pass = text => console.log("PASS " + text);
const refused = (run, pattern) => assert.rejects(run,error => { assert.match(error.message,pattern); return true; });
try {
    await serve();
    const one = (await call("projectList")).projects[0].id, {id:two} = await call("projectOpen",{path:api});
    for (const project of [one,two]) await call("projectTrust",{project,trusted:true});
    const a = await open(one,"claude"), b = await open(two,"codex");
    assert.notEqual(a.url,b.url,"every project has a coordinator of its own");
    assert.deepEqual(await a.elsewhere(),[{project:two,id:b.id,receives:true,linked:false}]);
    await refused(() => a.tool("send_agent_message",{id:b.id,message:"x"}),/Unknown session/);
    pass("without a link nothing goes from one project to the other");

    await call("messageLink",{project:one,session:a.id,other:b.id,enabled:true});
    assert.equal((await b.elsewhere())[0].linked,true);
    assert.equal((await a.tool("list_child_agents")).sessions.find(s => s.id === b.id).project,"api");
    const text = "주문 API가 바뀌었나요? $(touch hacked)";
    await a.tool("send_agent_message",{id:b.id,message:text,message_id:"ask"});
    const got = await b.tool("read_agent_inbox");
    assert.deepEqual(got,[{id:"ask",from:a.id,project:"가게 shop",text}]);
    await b.tool("report_agent_message",{message_id:"ask",outcome:"processed"});
    await until(async () => (await a.tool("get_message_states"))[0].state === "processed","state for the sender");
    await b.tool("send_agent_message",{id:a.id,message:"네, v2로 바뀌었습니다",message_id:"answer"});
    const context = await a.prompt();
    assert(context.includes("네, v2로 바뀌었습니다") && context.includes('"project":"api"'),context);
    await until(async () => (await b.messages()).find(m => m.id === "answer").state === "received","confirmed by the hook");
    assert.equal((await a.messages()).length,2);
    const {events} = await call("eventList",{after:0});
    for (const project of [one,two]) assert(events.some(e => e.type === "message.changed" && e.project === project && e.data.id === "ask"),"both pages hear of it");
    assert(!JSON.stringify(events).includes("주문"),"events carry no text");
    pass("question and answer between Claude in one project and Codex in the other, through the tools and the real hook");

    await a.tool("send_agent_message",{id:b.id,message:"서버가 죽어도 남는 말",message_id:"kept"});
    await crash();
    await serve();
    await until(async () => (await b.elsewhere().catch(() => []))[0]?.linked,"link after the crash");
    await a.tool("send_agent_message",{id:b.id,message:"서버가 죽어도 남는 말",message_id:"kept"});
    assert.deepEqual((await b.tool("read_agent_inbox")).map(m => [m.id,m.project]),[["kept","가게 shop"]]);
    pass("link and waiting message survive a killed server, and a repetition is not sent twice");

    await a.tool("send_agent_message",{id:b.id,message:"아직",message_id:"late"});
    await call("messageLink",{project:two,session:b.id,other:a.id,enabled:false});
    const late = (await a.messages()).find(m => m.id === "late");
    assert.deepEqual([late.state,late.reason],["undeliverable","unlinked"]);
    assert.deepEqual(await b.tool("read_agent_inbox"),[]);
    await refused(() => a.tool("send_agent_message",{id:b.id,message:"x"}),/Unknown session/);
    pass("the other side can remove the link, and what nobody has read is withdrawn");

    if (process.argv.includes("--hold")) {
        console.log("OPEN " + server.url + "#p/" + one + "/" + a.id + "\nHOME " + home);
        await until(() => existsSync(join(home,"go")),"a look at the page",600000).catch(() => undefined);
        console.log("AFTER " + JSON.stringify({linked:(await a.elsewhere())[0]?.linked}));
    }
    await call("messageLink",{project:one,session:a.id,other:b.id,enabled:true});
    await call("sessionStop",{project:two,id:b.id,client});
    await until(async () => !(await a.elsewhere()).length,"the end of the other session");
    await refused(() => a.tool("send_agent_message",{id:b.id,message:"x"}),/Unknown session/);
    pass("the link ends with a session");
} finally {
    if (server?.child.exitCode === null && server.child.signalCode === null) await crash();
    // The process that holds the terminals of this home.
    const owner = join(home,".ccc/server/pty/owner.json");
    if (existsSync(owner)) { try { process.kill(JSON.parse(readFileSync(owner,"utf8")).identity.pid); } catch { /* It has ended. */ } }
    await pause(1000);
    rmSync(home,{recursive:true,force:true,maxRetries:20,retryDelay:300});
}
