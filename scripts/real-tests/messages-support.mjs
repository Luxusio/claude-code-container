// A real CCC server, terminal owner and PTYs in a temporary HOME. Provider CLIs are stand-ins on a restricted PATH.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { trialHome, trustFolders } from "./trial-home.cjs";

const dist = join(process.cwd(),"dist");
export const alive = pid => { try { process.kill(pid,0); return true; } catch { return false; } };
export async function until(check, what, timeout = 15000) {
    for (const end = Date.now() + timeout; Date.now() < end; await delay(40)) { const value = await check(); if (value) return value; }
    throw new Error("Timed out: " + what);
}

/** Uses exactly the arguments and hooks that CCC passes to the real CLIs. As a terminal it runs in raw mode, like they do,
 *  and records every byte it is given. `!tool {json}` calls an MCP tool, `!take` reads the inbox without confirming,
 *  `!helper` announces a sub-agent. Any other line is a submitted prompt and runs the prompt hook. */
const standIn = `
const {execFile}=require("node:child_process"),fs=require("node:fs"),args=process.argv.slice(2),name=require("node:path").basename(process.argv[1]);
const {CCC_AGENT_URL:url,CCC_AGENT_KEY:key,HOME}=process.env;
// CCC asks Codex first for its app server. A stand-in has none, and Codex starts as always then.
if(name==="codex"&&args[0]==="app-server")process.exit(1);
const settings=name==="claude"&&JSON.parse(args[args.indexOf("--settings")+1]);
const hook=name==="claude"?settings.hooks.UserPromptSubmit[0].hooks[0].command:name==="codex"?JSON.parse(/command=("(?:[^"\\\\]|\\\\.)*")/.exec(args.find(a=>a.startsWith("hooks.UserPromptSubmit=")))[1]):undefined;
const post=(path,body)=>fetch(url+path,{method:"POST",headers:{Authorization:"Bearer "+key,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},body:JSON.stringify(body)});
async function call(tool,input){const r=(await (await post("/mcp",{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:tool,arguments:input}})).json()).result;return (r.isError?"refused ":"")+r.content[0].text}
const shell=(command,input="")=>new Promise(done=>{const c=execFile("/bin/sh",["-c",command],(e,out)=>done(out));c.stdin.end(input)});
const out=text=>process.stdout.write("<<"+text+">>\\r\\n");
const job=name==="claude"?args.includes("-p"):name==="codex"?args[0]==="exec":args.includes("-p");
fs.appendFileSync(HOME+"/runs",JSON.stringify({name,pid:process.pid,cwd:process.cwd(),job,last:args.at(-1)})+"\\n");
if(job)(async()=>{
 const task=args.at(-1).replace("Delegated task:\\n","");let text="done:"+task;
 if(task.startsWith("wait"))while(!fs.existsSync(HOME+"/go"))await new Promise(r=>setTimeout(r,50));
 if(task.includes("report")){const {self,sessions}=JSON.parse(await call("list_child_agents",{}));const parent=sessions.find(s=>s.id===self).parent;
  text+=" | "+await call("send_agent_message",{id:parent,message:"보고: "+self})+" | "+await call("notify_operator",{kind:"input",text:"부모가 끝났습니다. 계속할까요?"})}
 if(task.endsWith("delegate"))text+=" | delegated "+await call("spawn_agent",{provider:"codex",task:"grandchild"});
 console.log("setup chatter");
 console.log(JSON.stringify(name==="claude"?{type:"result",result:text}:name==="codex"?{type:"item.completed",item:{type:"agent_message",text}}:{response:text}));
})();
else{
 process.stdin.setRawMode(true);process.stdin.setEncoding("utf8");out("ready "+name);
 let line="";const log=HOME+"/input-"+process.pid;fs.writeFileSync(log,"");
 process.stdin.on("data",async data=>{
  fs.appendFileSync(log,data);line+=data;
  if(!line.includes("\\r"))return;
  const text=line.replace(/\\r$/,"");line="";
  try{
   if(text==="!take")return out("took "+await (await post("/inbox",{confirm:true})).text());
   if(text==="!helper"){await shell(settings.hooks.SubagentStart[0].hooks[0].command,JSON.stringify({hook_event_name:"SubagentStart",agent_id:"h1",agent_type:"Explore"}));return out("helper")}
   if(text[0]==="!"){const [,tool,input]=/^!(\\w+) (.*)$/s.exec(text);return out(tool+" "+await call(tool,JSON.parse(input)))}
   const context=hook?await shell(hook):"";
   // Every prompt also carries a line about commits, and the first one about tasks, see agent-commits.test.ts and task-records.test.ts.
   const shown=(context?JSON.parse(context).hookSpecificOutput.additionalContext:"").replace(/^.*automatic commits.*\\n?/,"").replace(/^CCC keeps a list of tasks.*\\n?/m,"")||"-";
   // The model sees only a preview of what exceeds the limit of its CLI.
   const cut=name==="codex"?Buffer.byteLength(shown)>10000:shown.length>10000;
   out("prompt ["+text+"] "+(cut?"PREVIEW ONLY "+shown.slice(0,2000):shown));
  }catch(e){out("error "+e.message)}
 });
}`;

export async function sandbox(run) {
    const home = realpathSync(mkdtempSync("/tmp/ccc-m-"));
    const servers = new Set(), bin = join(home,"bin");
    mkdirSync(bin);
    for (const name of ["claude","codex","agy"]) { writeFileSync(join(bin,name),"#!" + process.execPath + "\n" + standIn); chmodSync(join(bin,name),0o755); }
    // System programs only: a test must never reach a provider CLI or a container of this computer.
    // Without CCC_PROFILE the usage bar of the page would ask for the login of this Mac, which ignores HOME.
    const env = {...trialHome(home),CCC_PROGRAM_FOLDERS:"given",PATH:bin + ":/usr/bin:/bin:/usr/sbin:/sbin",SHELL:"/bin/sh",LANG:"en_US.UTF-8",CCC_AUTOMATION:process.env.CCC_AUTOMATION ?? "1",CCC_PROFILE:"default",CCC_DEVICE_BROKER_AUTO_START:"0",DOCKER_HOST:"unix://" + home + "/no-docker.sock"};
    const root = join(home,"work/app");
    mkdirSync(root,{recursive:true});
    trustFolders(home,root,join(home,"work/lib"));
    async function serve() {
        const child = spawn(process.execPath,[join(dist,"index.js"),"agent","serve"],{cwd:root,env,stdio:["ignore","pipe","pipe"]});
        servers.add(child);
        let text = "";
        for (const stream of [child.stdout,child.stderr]) stream.on("data",chunk => { text += chunk; });
        const url = await until(() => {
            if (child.exitCode) throw new Error("Server failed: " + text);
            return /http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/.exec(text)?.[0];
        },"server address");
        const post = async (action,params = {}) => {
            const response = await fetch(url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(url).origin},body:JSON.stringify({action,...params})});
            return {status:response.status,value:await response.json()};
        };
        const api = async (action,params) => {
            const {status,value} = await post(action,params);
            if (status !== 200) throw Object.assign(new Error(action + ": " + JSON.stringify(value)),{code:value.code});
            return value;
        };
        return {child,url,post,api,text:() => text,async end(signal) { const closed = once(child,"exit"); child.kill(signal); await closed; }};
    }
    const owner = () => { const file = join(home,".ccc/server/pty/owner.json"); return existsSync(file) ? JSON.parse(readFileSync(file,"utf8")).identity.pid : undefined; };
    /** Files below ~/.ccc that contain a text. */
    const stored = text => {
        const found = [];
        const walk = path => { for (const name of readdirSync(path)) { const full = join(path,name), stat = statSync(full,{throwIfNoEntry:false}); if (stat?.isDirectory()) walk(full); else if (stat?.isFile() && readFileSync(full).includes(text)) found.push(full); } };
        walk(join(home,".ccc"));
        return found;
    };
    try { return await run({home,root,env,serve,stored,runs:() => existsSync(join(home,"runs")) ? readFileSync(join(home,"runs"),"utf8").trim().split("\n").map(l => JSON.parse(l)) : []}); }
    finally {
        for (const child of servers) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        const pid = owner();
        if (pid && alive(pid)) { process.kill(pid,"SIGTERM"); await until(() => !alive(pid),"owner exit").catch(() => process.kill(pid,"SIGKILL")); }
        rmSync(home,{recursive:true,force:true,maxRetries:10,retryDelay:200});
    }
}

/** A terminal as the page uses it: only this function ever types. */
export function terminals(current, project) {
    const client = randomUUID();
    async function attach(id, name) {
        let cursor = 0, output = "";
        const target = {project,id,client};
        await current().api("sessionClaim",target);
        const typed = [];
        const until_ = (pattern,what = String(pattern),timeout) => until(async () => {
            const part = await current().api("sessionRead",{...target,after:cursor,wait:100});
            output += part.data; cursor = part.cursor;
            const found = pattern.exec(output);
            if (found) output = output.slice(found.index + found[0].length);
            return found;
        },(name ?? id) + " output " + what,timeout);
        const t = {id,name,typed,wait:until_,
            async type(data) { typed.push(data); await current().api("sessionInput",{...target,data}); },
            /** Everything the terminal shows between << and >> as the answer to one line. */
            async line(text, timeout) { await t.type(text + "\r"); return (await until_(/<<((?!ready).*?)>>/s,text,timeout))[1].replace(/\r?\n/g,""); },
            async tool(tool,input,timeout) {
                const answer = (await t.line("!" + tool + " " + JSON.stringify(input),timeout)).slice(tool.length + 1);
                if (answer.startsWith("refused ")) throw new Error(answer.slice(8));
                return JSON.parse(answer);
            },
            stop: async () => {
                // A page that shows it may have taken the input meanwhile.
                await current().api("sessionClaim",target);
                await current().api("sessionStop",target);
            }};
        return t;
    }
    return {client,attach,async open(runtime,parent,more = {}) {
        const session = await current().api("sessionStart",{project,environment:"local",runtime,client,cols:400,rows:50,requestId:randomUUID(),...(parent ? {parent} : {}),...more});
        const t = await attach(session.id,runtime);
        t.pid = session.pid;
        if (runtime !== "shell") await t.wait(/<<ready \w+>>/);
        return t;
    }};
}
