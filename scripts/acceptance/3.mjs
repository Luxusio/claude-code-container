// Acceptance scenario 3: three Codex sessions at once, two in one profile with different accounts and one in another profile.
// Settings and logins, a login that runs out while they work, messages under the hands of the user, a container that is
// replaced, conversations that go on, and a child that outlives its parent.
//   node scripts/acceptance/3.mjs [folder for pictures]      (dist must be built; Node 22.18 or later; PW and BIN choose another browser)
// Everything runs in a temporary HOME. Prints one line per clause and exits non-zero on a FAIL.
//   real      server, terminal owner, `ccc codex` processes, Chromium, and the real Docker behind the front of 4-docker.mjs
//   stand-in  the Codex CLI in the containers, its logins, the CLI that renews them, the sign-in service and the usage service
// The user's side is done in the page. The API is asked only where a clause says so. Docker, the log of the stand-in CLI and the
// sign-in service are read directly, only to compare. The clipboard programs are stand-ins too, so the user's clipboard stays out.
// A running session looks at its login only once a minute, and eight containers and sessions start, so this takes four to five minutes.
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isolatedDocker } from "./4-docker.mjs";

process.chdir(join(dirname(fileURLToPath(import.meta.url)),"../.."));
process.env.PW ||= "/opt/homebrew/lib/node_modules/openclaw/node_modules/playwright-core";
if (!process.env.BIN) {
    const root = join(homedir(),"Library/Caches/ms-playwright/chromium-1247");
    for (const folder of existsSync(root) ? readdirSync(root).filter(n => n.startsWith("chrome-mac")) : [])
        process.env.BIN = join(root,folder,"Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
}
const {sandbox,center} = createRequire(import.meta.url)("../real-tests/web-support.cjs");
const {standinLogins} = await import("../../src/__tests__/helpers/login-standin.ts");
const pictures = process.argv[2];
if (pictures) { mkdirSync(pictures,{recursive:true}); process.env.CCC_WEB_TEST_ARTIFACTS = pictures; }

const began = Date.now(), results = [];
let picture = async () => undefined, home;
function report(verdict, name, kind, text) {
    results.push({verdict,name});
    console.log(verdict.padEnd(12) + " " + name + " [" + kind + "] " + String(text).replace(/\u001b\[\d+m/g,"").split("\n").slice(0,8).join(" | ").replace(/http:\/\/127\.0\.0\.1:\d+\/\w+/g,"[page]"));
}
/** A clause that failed does not stop the others. `needs` are results without which it would prove nothing. */
async function clause(name, kind, run, ...needs) {
    if (needs.includes(false)) { report("NOT VERIFIED",name,kind,"an earlier step that it depends on failed"); return false; }
    try { report("PASS",name,kind,await run()); return true; }
    catch (error) { report("FAIL",name,kind,error.message); await picture("failed").catch(() => undefined); return false; }
    finally { if (process.env.TIMES) console.log("  " + Math.round((Date.now() - began) / 1000) + " s"); }
}
const ask = (file, ...args) => { try { return execFileSync(file,args,{encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim(); } catch { return ""; } };
/** Processes of this run with their start time, so that none can be mistaken for a later one with the same PID. Their command lines are never read. */
const mine = new Map();
const table = () => new Map(ask("/bin/ps","-axo","pid=,ppid=,lstart=").split("\n").map(l => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean).map(m => [Number(m[1]),{parent:Number(m[2]),started:m[3].trim()}]));
function own(...roots) {
    const rows = table();
    for (const queue = [...roots.filter(Boolean),...[...mine].filter(([pid,at]) => rows.get(pid)?.started === at).map(([pid]) => pid)], seen = new Set(); queue.length;) {
        const pid = queue.pop();
        if (seen.has(pid) || !rows.has(pid)) continue;
        seen.add(pid); mine.set(pid,rows.get(pid).started);
        for (const [child,{parent}] of rows) if (parent === pid) queue.push(child);
    }
}
const remaining = () => { const rows = table(); return [...mine].filter(([pid,at]) => rows.get(pid)?.started === at).map(([pid]) => pid); };

/** The Codex CLI in the containers. It takes exactly the arguments, hooks, login file and tools that CCC gives the real one, keeps
 *  its conversation in the folder for conversations, and records every byte it is given. It reads its login again for every prompt.
 *  `!sh` runs a command like an AI would, `!tool` calls a tool of CCC, `!later` sends messages while the user goes on typing. */
const codex = String.raw`#!/usr/bin/env node
const {execFile}=require("node:child_process"),fs=require("node:fs"),{randomUUID}=require("node:crypto"),args=process.argv.slice(2);
if(args.includes("--version")){console.log("codex-cli 0.0.0");process.exit(0)}
if(args.includes("--help")||args[0]==="app-server")process.exit(1);
const {CCC_AGENT_URL:url,CCC_AGENT_KEY:key,CODEX_HOME:folder}=process.env,out=t=>process.stdout.write("\r\n"+t+"\r\n> ");
const hooks=[...args.find(a=>a.startsWith("hooks.UserPromptSubmit=")).matchAll(/command=("(?:[^"\\]|\\.)*")/g)].map(m=>JSON.parse(m[1]));
const at=args.indexOf("resume"),id=at<0?randomUUID():args[at+1],talk=folder+"/sessions/"+id+".jsonl";
if(at>=0&&!fs.existsSync(talk)){console.error("No conversation "+id);process.exit(1)}
const turns=()=>fs.existsSync(talk)?fs.readFileSync(talk,"utf8").trim().split("\n").map(l=>JSON.parse(l).text):[];
const login=()=>{const t=JSON.parse(fs.readFileSync(folder+"/auth.json","utf8")).tokens,c=JSON.parse(Buffer.from(t.access_token.split(".")[1],"base64url"));return {account:t.account_id,token:c.jti,left:Math.round(c.exp-Date.now()/1000),renews:t.refresh_token!==""}};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const shell=(command,input="")=>new Promise(done=>{const c=execFile("/bin/sh",["-c",command],(e,o,err)=>done(o+(err||"")));c.stdin.end(input)});
async function call(name,input){const r=await fetch(url+"/mcp",{method:"POST",headers:{Authorization:"Bearer "+key,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:input}})});
 const {result}=await r.json();return (result.isError?"refused ":"")+result.content[0].text}
(async()=>{
 const {self,sessions}=JSON.parse(await call("list_child_agents",{})),parent=sessions.find(s=>s.id===self).parent,place="/home/ccc/.codex/stand-in";
 fs.mkdirSync(place,{recursive:true});fs.writeFileSync(place+"/"+self+".raw","");
 const log=(kind,data)=>fs.appendFileSync(place+"/"+self+".jsonl",JSON.stringify({kind,...data})+"\n");
 async function prompt(text){
  let context="";for(const command of hooks){const o=await shell(command,JSON.stringify({session_id:id,hook_event_name:"UserPromptSubmit",prompt:text}));if(o)context+=JSON.parse(o).hookSpecificOutput.additionalContext.replace(/^.*automatic commits.*\\n?/,"").replace(/^CCC keeps a list of tasks.*\\n?/m,"")}
  fs.appendFileSync(talk,JSON.stringify({text})+"\n");const now=login();
  log("prompt",{text,context,...now});out("["+now.account+"] "+text+(context?"\r\n  + "+(context.match(/"from":/g)||[]).length+" messages":""));
 }
 async function work(task){
  // The child: says hello to its parent, works on, and reports as soon as the tests of the project passed.
  log("hello",{answer:await call("send_agent_message",{id:parent,message:"시작했습니다",message_id:"hello-"+self})});
  for(let n=1;!fs.existsSync("tests-passed");n++){fs.appendFileSync("progress.txt",n+"\n");await sleep(200)}
  log("report",{answer:await call("send_agent_message",{id:parent,message:"테스트 통과",message_id:"report-"+self}),operator:await call("notify_operator",{kind:"input",text:"테스트가 통과했습니다. 부모 세션은 끝났습니다. 병합할까요?"})});
 }
 async function submit(text){
  if(text.startsWith("!sh ")){const output=await shell(text.slice(4));log("sh",{output});out("$ "+text.slice(4,60))}
  else if(text.startsWith("!tool ")){const [,name,input]=/^!tool (\w+) (.*)$/s.exec(text),answer=await call(name,JSON.parse(input));log("tool",{name,answer});out(name+" "+answer.slice(0,60))}
  else if(text.startsWith("!later ")){const {to,name,count,after,every}=JSON.parse(text.slice(7));out("작업 중");(async()=>{await sleep(after);const states=[];for(let n=0;n<count;n++){for(const t of to){const a=await call("send_agent_message",{id:t,message:name+" "+n+" 메시지",message_id:name+"-"+to.indexOf(t)+"-"+n});if(a.startsWith("refused"))throw new Error(a);states.push(a)};await sleep(every)}log("sent",{states})})().catch(e=>log("error",{message:e.stack}))}
  else await prompt(text);
  log("done",{});
 }
 process.stdin.setRawMode(true);process.stdin.setEncoding("utf8");
 let line="",queue=Promise.resolve();
 process.stdin.on("data",data=>{fs.appendFileSync(place+"/"+self+".raw",data);process.stdout.write(data.replace(/\r/g,""));line+=data;for(let end;(end=line.indexOf("\r"))>=0;){const text=line.slice(0,end);line=line.slice(end+1);queue=queue.then(()=>submit(text)).catch(e=>log("error",{message:e.stack}))}});
 log("start",{conversation:id,resumed:at>=0,turns:turns(),pid:process.pid,folder,home:process.env.HOME,...login()});
 out("Codex stand-in · "+login().account+" · "+(at<0?"새 대화":"이어진 대화 "+turns().length+"개 입력"));
 const task=args.at(-1);if(task.startsWith("Delegated task:")){await prompt(task);void work(task).catch(e=>log("error",{message:e.stack}))}
})().catch(e=>{console.error(e);process.exit(1)});
`;

let box, kept, logins;
await sandbox(async t => {
    home = t.home;
    const {until} = t, at = (...p) => join(home,...p), put = (path,text) => { mkdirSync(dirname(path),{recursive:true}); writeFileSync(path,text); };
    const app = t.folder("app");
    // Sign-ins of the user. Codex account A lies in the profile "work", B in "personal". Both profiles also have a Claude account.
    logins = await standinLogins(home,4000);
    mkdirSync(at(".local/bin"),{recursive:true}); renameSync(at("bin/codex"),at(".local/bin/codex"));
    logins.codex("work","company",Date.now() + 5 * 3600_000);
    logins.claudeProfile("work","claude-company",Date.now() + 5 * 3600_000); logins.claudeProfile("personal","claude-private",Date.now() + 5 * 3600_000);
    // The user switched the Harness plugin of Codex off. Otherwise CCC downloads it from GitHub into every profile.
    for (const profile of ["work","personal"]) put(at(".ccc/profiles",profile,"codex/config.toml"),"[plugins.\"harness@harness\"]\nenabled = false\n");
    // The usage service, inside the server. Any other address is refused and recorded.
    put(at("services.cjs"),`const fs=require("node:fs");globalThis.fetch=(real=>async(url,options)=>{const {hostname}=new URL(url);if(hostname==="127.0.0.1")return real(url,options);fs.appendFileSync(${JSON.stringify(at("asked"))},hostname+"\\n");
const reset=Math.floor(Date.now()/1000)+3600;if(hostname==="chatgpt.com")return Response.json({rate_limit:{primary_window:{used_percent:options.headers["ChatGPT-Account-Id"]==="company"?28:59,limit_window_seconds:18000,reset_at:reset}}});
if(hostname==="api.anthropic.com")return new Response("",{status:503});throw new Error("Unexpected request");})(globalThis.fetch);`);
    put(at("asked"),"");
    // An empty clipboard. Without a C compiler CCC asks these programs instead of its own helper.
    for (const name of ["osascript","pbpaste","pbcopy"]) t.program(name,"");
    for (const name of ["pngpaste","cc"]) t.program(name,"process.exit(1);");

    try { box = isolatedDocker(home,t.program); }
    catch (error) { logins.close(); return report("NOT VERIFIED","The whole scenario, because it needs real containers","real",error.message); }
    const env = {HOME:home,CCC_PROFILE:"default",PATH:at("bin") + ":/usr/bin:/bin:/usr/sbin:/sbin",SHELL:"/bin/sh",LANG:"en_US.UTF-8",GIT_CONFIG_NOSYSTEM:"1",CCC_DEVICE_BROKER_AUTO_START:"0",...box.env};
    let child, watch;
    try {
        child = spawn(process.execPath,["--require",at("services.cjs"),join(process.cwd(),"dist/index.js"),"agent","serve"],{cwd:app,env,stdio:["ignore","pipe","pipe"]});
        let output = "";
        for (const stream of [child.stdout,child.stderr]) stream.on("data",chunk => { output += chunk; });
        const url = await until(() => { if (child.exitCode !== null) throw new Error("Server failed: " + output); return /http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/.exec(output)?.[0]; },"server");
        watch = setInterval(() => own(child.pid,t.ownerPid()),700);
        const post = async (action, params = {}) => { const response = await fetch(url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(url).origin},body:JSON.stringify({action,...params})}); return response.json(); };
        const {browser} = await t.browser(), page = await t.page(await browser.newContext({viewport:{width:1500,height:950}}),url);
        page.setDefaultTimeout(12000);
        let shots = 0;
        picture = async name => { if (pictures) await page.screenshot({path:join(pictures,String(++shots).padStart(2,"0") + "-" + name + ".png")}); };

        // What the user does ------------------------------------------------------------------------------------------
        const l = selector => page.locator(selector), panel = () => l(".section-panel:not([hidden])"), dialog = l("dialog");
        const keys = () => l('.tree [data-key^="s:"]').evaluateAll(all => all.map(e => e.dataset.key.slice(2)));
        const settings = async section => { await l("#settings").click(); await l(`[data-section=${section}]`).click(); };
        /** Every key that the user pressed in the terminal of a session. */
        const typed = new Map(), press = (id, text) => typed.set(id,(typed.get(id) ?? "") + text);
        async function show(id) {
            await l(`.tree [data-key="s:${id}"]`).click();
            await page.waitForFunction(k => document.querySelector(".tree [aria-current]")?.dataset.key === k,"s:" + id);
            // The page takes the input right of its own sessions. Another one, such as a child, waits for the user.
            await t.owns(page,center);
            await l(center + " .term-screen:not([hidden]) textarea").focus();
        }
        const letters = async (id, text) => { await page.keyboard.type(text,{delay:30}); press(id,text); };
        const enter = async id => { await page.keyboard.press("Enter"); press(id,"\r"); };
        /** Korean through an input method. `open` leaves the last syllable unfinished. */
        async function syllable(id, steps) { await t.compose(page,steps); return async () => { await t.commit(page,steps.at(-1)); press(id,steps.at(-1)); }; }
        async function start(profile, alias) {
            const before = await keys();
            await l(".project").filter({hasText:"app"}).getByLabel("app에 새 세션").click();
            for (const [name,value] of [["runtime","codex"],["environment","docker"]]) await dialog.locator(`select[name=${name}]`).selectOption(value);
            await t.advanced(page);
            await dialog.locator("select[name=profile]").selectOption(profile);
            await dialog.locator("select[name=account] option",{hasText:alias}).waitFor({state:"attached"});
            await dialog.locator("select[name=account]").selectOption({label:alias});
            await dialog.getByText("컨테이너가 실행 중입니다.").waitFor();
            await picture("new-session-" + profile + "-" + alias);
            await dialog.locator("button[type=submit]").click();
            await dialog.waitFor({state:"detached",timeout:30000});
            return until(async () => (await keys()).find(k => !before.includes(k)),"new session");
        }
        async function resume(id) {
            const before = await keys();
            await l(`.tree [data-key="s:${id}"]`).click();
            await l("[data-action=resume]").click();
            return until(async () => (await keys()).find(k => !before.includes(k)),"continued session",30000);
        }
        // What the stand-in CLI saw -----------------------------------------------------------------------------------
        const place = (id, end) => ["work","personal"].map(p => at(".ccc/profiles",p,"codex/stand-in",id + end)).find(existsSync);
        const log = id => { const file = place(id,".jsonl"); return file ? readFileSync(file,"utf8").split("\n").filter(Boolean).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } }) : []; };
        const raw = id => readFileSync(place(id,".raw"),"utf8");
        const ready = id => until(async () => log(id).find(e => e.kind === "start"),"CLI of a session",45000).catch(async error => { await show(id).catch(() => undefined); throw new Error(error.message + ": " + (await t.screen(page)).trim().slice(-400)); });
        const done = id => log(id).filter(e => e.kind === "done").length;
        async function finished(id, n) { await until(() => done(id) > n || log(id).some(e => e.kind === "error"),"answer of the CLI",20000); const wrong = log(id).find(e => e.kind === "error"); assert(!wrong,wrong?.message); return log(id).filter(e => e.kind !== "done" && e.kind !== "sent").at(-1); }
        /** Types a whole line and returns what the CLI made of it. */
        async function say(id, text) { await show(id); const n = done(id); await page.keyboard.insertText(text); press(id,text); await enter(id); return finished(id,n); }
        const usage = async (id, text) => { await show(id); await l("#usage").getByText(text).waitFor(); };
        const inside = (container, ...command) => { try { return box.docker("exec",container,...command); } catch { return ""; } };
        const renewals = account => logins.refreshes.filter(r => r.account === account);
        const claimsOf = text => { const {tokens} = JSON.parse(text); return {account:tokens.account_id,refresh:tokens.refresh_token,token:JSON.parse(Buffer.from(tokens.access_token.split(".")[1],"base64url")).jti}; };

        // Containers of both profiles ---------------------------------------------------------------------------------
        const containers = {};
        const containerOf = profile => box.mine().find(id => (() => { try { return JSON.parse(box.docker("inspect",id))[0].Mounts; } catch { return []; /* It was just removed. */ } })().some(m => m.Destination === "/home/ccc/.codex" && m.Source.endsWith("/profiles/" + profile + "/codex")));
        const environments = () => l(".environments"), status = text => environments().locator("[role=status]").getByText(text,{exact:true}).waitFor({timeout:90000});
        const prepared = await clause("The containers of two profiles are prepared for one project","real",async () => {
            await settings("environments");
            for (const profile of ["work","personal"]) {
                await environments().locator('[data-key="profile"]').selectOption(profile);
                await status("컨테이너 없음");
                await environments().getByRole("button",{name:"준비",exact:true}).click();
                await environments().getByText(/^준비 중/).waitFor();
            }
            for (const profile of ["personal","work"]) { await environments().locator('[data-key="profile"]').selectOption(profile); await status("실행 중"); containers[profile] = containerOf(profile); }
            await picture("prepared");
            assert.equal(box.mine().length,2); assert(containers.work && containers.personal);
            for (const id of box.mine()) { const mounts = JSON.parse(box.docker("inspect",id))[0].Mounts.map(m => m.Source.replace(/^\/host_mnt/,"")); assert(mounts.every(m => m.startsWith(home) || m.includes("ccc-acc4-")),"foreign mounts: " + mounts); assert(!mounts.some(m => m.includes("/.ccc/server")),"the logins that CCC holds are mounted"); }
            // The stand-in takes the place of the npm package, in the tool volume of this run.
            put(at("codex.cjs"),codex);
            const bin = inside(containers.work,"sh","-c","dirname $(ls -d /home/ccc/.local/share/mise/installs/node/22.*/bin/node | head -1)");
            assert.match(bin,/installs\/node\/22/);
            box.docker("cp",at("codex.cjs"),containers.work + ":" + bin + "/codex"); box.docker("exec","-u","root",containers.work,"chmod","755",bin + "/codex");
            return "one container for each profile, both on the same folder";
        });

        // Accounts and three sessions ---------------------------------------------------------------------------------
        let one, two, three, first = {};
        const accounts = () => l(".acct"), card = name => accounts().locator("section").filter({has:page.getByRole("heading",{name,exact:true})});
        const running = await clause("Three sessions run at the same time: two in one profile with different accounts, one in another profile","stand-in",async () => {
            // This login runs out after the sessions started. CCC renews four minutes before the end. On a busy computer the three
            // accounts and sessions below need more than a minute, and nothing may be renewed before they run.
            logins.codex("personal","private",Date.now() + 240_000 + 130_000);
            await settings("accounts");
            async function connect(profile, source, alias) {
                await card(profile).getByRole("button",{name:"계정 연결"}).click();
                await dialog.getByLabel("연결할 로그인").selectOption("codex:" + source);
                await dialog.getByLabel("계정 별칭").fill(alias);
                await dialog.getByRole("button",{name:"계속"}).click();
                await dialog.getByRole("heading",{name:alias + " 계정을 " + profile + "에 연결"}).waitFor();
                await dialog.locator(".acct-preview").waitFor();
                await dialog.getByRole("button",{name:"적용"}).click();
                await card(profile).locator(".acct-item b",{hasText:alias}).waitFor();
            }
            await connect("work","work","회사"); await connect("work","personal","개인"); await connect("personal","personal","개인");
            await picture("accounts");
            one = await start("work","회사"); two = await start("work","개인"); three = await start("personal","개인");
            for (const id of [one,two,three]) first[id] = await ready(id);
            assert.deepEqual([one,two,three].map(id => first[id].account),["company","private","private"]);
            assert.equal(new Set([one,two,three].map(id => first[id].conversation)).size,3);
            for (const id of [one,two,three]) assert.equal((await say(id,"첫 질문")).account,first[id].account);
            await usage(one,"Codex · 회사 · 5시간 72% 남음"); await picture("session-company");
            await usage(two,"Codex · 개인 · 5시간 41% 남음"); await usage(three,"Codex · 개인 · 5시간 41% 남음"); await picture("session-private");
            assert.equal(logins.refreshes.length,0,"nothing had to be renewed yet");
            return "work/회사, work/개인 and personal/개인. The bar below each session names its own account and what is left of it";
        },prepared);

        await clause("What one session changes in the settings is there for the other session of its profile, and not for the other profile","real",async () => {
            await say(one,`!sh printf '\\n[mcp_servers.warehouse]\\ncommand = "true"\\n' >> $CODEX_HOME/config.toml; mkdir -p $CODEX_HOME/skills/review; echo 'Review the stock' > $CODEX_HOME/skills/review/SKILL.md; echo half > /home/ccc/scratch.txt`);
            const look = "!sh cat $CODEX_HOME/config.toml $CODEX_HOME/skills/review/SKILL.md";
            const same = (await say(two,look)).output, other = (await say(three,look)).output;
            assert(same.includes("[mcp_servers.warehouse]") && same.includes("Review the stock"),same);
            assert(!other.includes("warehouse") && !other.includes("Review the stock"),other); assert(other.includes("harness@harness"),"the other profile keeps its own settings");
            return "an MCP server and a skill, changed in place. A CLI that replaces the settings file instead was not checked";
        },running);

        // Logins apart ------------------------------------------------------------------------------------------------
        const everything = "!sh for f in /dev/shm/ccc-login-*/credential $(find /home/ccc /tmp -name auth.json 2>/dev/null); do tr -d '\\n' < $f 2>/dev/null && echo; done";
        const readable = text => text.split("\n").filter(l => l.startsWith("{")).map(claimsOf);
        await clause("No container can read what renews a connected login, and no session reads a login of the other profile","stand-in",async () => {
            const secrets = ["work","personal"].map(p => JSON.parse(readFileSync(at(".ccc/server/account/logins",p,"auth.json"),"utf8")).tokens.refresh_token);
            assert.equal(new Set(secrets).size,2);
            // The short login of the profile is found with the same search, so the search works.
            const holds = (container, text) => box.docker("exec",container,"sh","-c",'grep -rlF -e "$1" /home/ccc/.codex /home/ccc/.ccc-session-* /dev/shm /tmp /project 2>/dev/null || true',"sh",text);
            for (const [profile,container] of Object.entries(containers)) {
                const short = JSON.parse(readFileSync(at(".ccc/server/account/logins",profile,"auth.json"),"utf8")).tokens.access_token;
                assert.match(holds(container,short),/\/home\/ccc\/\.codex\/auth\.json/); assert.match(holds(container,short),/\/dev\/shm\//);
                for (const secret of secrets) assert.equal(holds(container,secret),"");
            }
            const seen = readable((await say(three,everything)).output);
            assert(seen.length); assert.deepEqual([...new Set(seen.map(s => s.account))],["private"]); assert(seen.every(s => s.refresh === ""));
            return "a session of personal finds only short logins of its own account 개인. The refresh tokens of both Codex accounts stay on this computer, outside of every mount";
        },running);
        await clause("A session cannot read the login of the other session in the same profile","stand-in",async () => {
            const seen = readable((await say(one,everything)).output), foreign = [...new Set(seen.map(s => s.account))].filter(a => a !== "company");
            const names = (await say(one,"!sh for p in /proc/[0-9]*; do { tr '\\0' '\\n' < $p/environ; } 2>/dev/null | grep '^CCC_AGENT_KEY='; done | sort -u | wc -l")).output.trim();
            assert(!foreign.length,"the session of 회사 read the access token of 개인, which another session of the profile uses, from /dev/shm. It also sees " + names + " different session keys (CCC_AGENT_KEY) in /proc, its own is one of them. All sessions of a profile are one user in one container");
            return "only its own";
        },running);

        // Two Claude accounts: known to be missing ----------------------------------------------------------------------
        await clause("Two Claude accounts that are both stored in CCC profiles can be used in one profile","stand-in",async () => {
            await settings("accounts");
            await card("work").getByRole("button",{name:"계정 연결"}).click();
            const all = await dialog.getByLabel("연결할 로그인").locator("option")
                .evaluateAll(list => list.map(o => ({value:o.value,text:o.textContent,disabled:o.disabled})));
            await picture("two-claude-accounts");
            await dialog.getByRole("button",{name:"취소"}).click();
            await dialog.waitFor({state:"detached"});
            const options = all.filter(o => !o.disabled).map(o => o.value), reason = all.find(o => o.value === "claude:personal")?.text ?? "it is not listed";
            assert(options.includes("claude:work"),"the login of the profile itself is offered: " + JSON.stringify(all));
            // The page has no button for it, so the refusal of the server is asked through the API.
            const answer = await post("accountPreview",{change:{kind:"connect",profile:"work",runtime:"claude",source:"personal",alias:"Claude 개인"}});
            assert(options.includes("claude:personal") && answer.stamp,"known unmet part. The page says: \"" + reason + "\" The server refuses with " + answer.code);
            return "both are offered";
        },prepared);

        // Messages under the hands of the user --------------------------------------------------------------------------
        const messages = () => l(".msgs");
        async function open(id) {
            await show(id);
            if (!await messages().isVisible()) await t.tool(page,"messages");
            await messages().getByLabel("보낼 메시지").waitFor();
        }
        async function link(id, other) {
            await open(id);
            const part = messages().locator("details").filter({has:page.getByLabel("연결할 세션")});
            if (!await part.evaluate(e => e.open)) await part.locator("summary").click();
            await messages().getByLabel("연결할 세션").locator(`option[value="${other}"]`).waitFor({state:"attached"});
            await messages().getByLabel("연결할 세션").selectOption(other);
            await messages().getByRole("button",{name:"연결",exact:true}).click();
            await messages().locator(`button[data-row="${other}"]`,{hasText:"해제"}).waitFor();
        }
        /** IDs of the messages that the CLI of a session was given, in order. */
        const given = id => log(id).filter(e => e.kind === "prompt").flatMap(e => [...e.context.matchAll(/"id":"([^"]+)","from":"([^"]+)"/g)].map(m => m[1]));
        const contextOf = id => log(id).filter(e => e.kind === "prompt").map(e => e.context).join("\n");
        const linked = await clause("Messages between running sessions arrive once and only at their receiver, while the user types into the same terminals","stand-in",async () => {
            await link(three,one); await picture("links"); await link(three,two);
            const refused = await say(one,`!tool send_agent_message ${JSON.stringify({id:two,message:"nicht erlaubt"})}`); assert.match(refused.answer,/^refused /,"sessions that the user did not link");
            const later = (id, to, name) => say(id,"!later " + JSON.stringify({to,name,count:8,after:1200,every:600}));
            await later(one,[three],"from-one"); await later(two,[three],"from-two"); await later(three,[one,two],"from-three");
            // Three unfinished lines, one of them with an open syllable, while 32 messages arrive below them.
            await show(three); await letters(three,"재고 표를 "); const syllable3 = await syllable(three,["ㅎ","화","확"]);
            const before = raw(three); await until(() => log(one).some(e => e.kind === "sent") || false,"messages while a syllable is open",15000);
            assert.equal(raw(three),before,"nothing was typed for the user"); await picture("open-syllable");
            await syllable3(); await letters(three,"인하고 ");
            await show(one); await letters(one,"rm -rf 는 "); await show(two); await letters(two,"둘째 줄 ");
            await open(one); await messages().getByLabel("보낼 메시지").fill("먼저 테스트를 고치세요"); await messages().getByRole("button",{name:"보내기"}).click(); await messages().getByText("먼저 테스트를 고치세요").waitFor(); await picture("waiting-messages");
            await until(() => [one,two,three].every(id => log(id).some(e => e.kind === "sent")),"all messages are sent",20000);
            for (const id of [one,two,three]) assert.equal(raw(id),typed.get(id),"the terminal got the keys of the user and nothing else");
            for (const [id,rest,all] of [[three,"정리해","재고 표를 확인하고 정리해"],[one,"쓰지 마","rm -rf 는 쓰지 마"],[two,"끝","둘째 줄 끝"]]) { await show(id); const n = done(id); await letters(id,rest); await enter(id); assert.equal((await finished(id,n)).text,all); }
            const expected = {[three]:[...Array(8).keys()].flatMap(n => ["from-one-0-" + n,"from-two-0-" + n]),[one]:[...Array(8).keys()].map(n => "from-three-0-" + n),[two]:[...Array(8).keys()].map(n => "from-three-1-" + n)};
            for (const id of [one,two,three]) for (let i = 0; i < 6 && given(id).filter(m => /^from-/.test(m)).length < expected[id].length; i++) await say(id,"더 있나");
            for (const id of [one,two,three]) {
                const got = given(id).filter(m => /^from-/.test(m));
                assert.deepEqual([...got].sort(),[...expected[id]].sort()); assert.equal((await say(id,"또")).context,"");
                for (const name of ["from-one","from-two","from-three"]) { const numbers = got.filter(m => m.startsWith(name)).map(m => Number(m.split("-")[3])); assert.deepEqual(numbers,[...numbers].sort((a,b) => a - b),"in order"); }
                assert.equal(raw(id),typed.get(id));
            }
            assert(contextOf(one).includes("먼저 테스트를 고치세요") && ![two,three].some(id => contextOf(id).includes("먼저 테스트를 고치세요")));
            await open(three); await messages().locator(".msgs-item .ui-badge").getByText(/^(도구가 받음|처리함)$/).first().waitFor(); await picture("received-messages");
            return "32 messages of the sessions and one of the user, each once, in order. Every terminal got exactly the keys of the user, also with an open Korean syllable";
        },running);

        // The login runs out ------------------------------------------------------------------------------------------
        const renewed = await clause("A login that runs out under two sessions is renewed exactly once, and both get it while they run, with the same account","stand-in",async () => {
            const old = first[two].token; assert.equal(first[three].token,old);
            const current = container => inside(container,"sh","-c","cat /dev/shm/ccc-login-*/credential").replaceAll("}{","}\n{").split("\n").filter(Boolean).map(claimsOf).filter(c => c.account === "private").map(c => c.token);
            await until(() => ["work","personal"].every(p => { const tokens = current(containers[p]); return tokens.length === 1 && tokens[0] !== old; }),"both sessions get the new login",200000);
            const calls = renewals("private"); assert.deepEqual(calls.map(c => c.accepted),[true]);
            const [a,b,c] = [await say(two,"아직 되나"),await say(three,"아직 되나"),await say(one,"아직 되나")];
            assert.deepEqual([a.account,b.account,c.account],["private","private","company"]); assert.equal(a.token,b.token); assert.notEqual(a.token,old); assert.equal(c.token,first[one].token);
            assert(a.left > 3000 && !a.renews,"a fresh login without the means to renew it");
            for (const id of [one,two,three]) assert.equal(log(id).filter(e => e.kind === "start").length,1,"no CLI was started again");
            await usage(two,"Codex · 개인"); await picture("renewed");
            return "1 call for 개인, 0 for 회사. The CLIs were not restarted";
        },running);

        // Replace the container ----------------------------------------------------------------------------------------
        const replaced = await clause("The container of one profile is replaced after the page showed what that ends, and the other profile goes on","real",async () => {
            const old = containers.work, other = [containers.personal,box.docker("inspect",containers.personal,"--format","{{.State.StartedAt}}")];
            await settings("environments"); await environments().locator('[data-key="profile"]').selectOption("work"); await status("실행 중");
            const question = page.locator("dialog",{has:page.locator(".env-review")});
            await environments().getByRole("button",{name:"교체",exact:true}).click(); await question.getByText("끝나는 세션 2개").waitFor();
            await question.getByText(/사라지는 임시 파일 \d+개/).waitFor(); await question.getByText(/^\/home\/ccc/).first().waitFor();
            const shown = (await question.locator("li").allTextContents()).join("; ");
            assert.equal((shown.match(/진행 중인 작업은 끊기고 대화 기록은 남습니다/g) ?? []).length,2,shown);
            await picture("replace-question");
            await question.getByRole("button",{name:"취소"}).click(); await question.waitFor({state:"detached"});
            assert.equal(containerOf("work"),old); assert.equal((await say(one,"아직 여기")).account,"company");
            await settings("environments"); await environments().getByRole("button",{name:"교체",exact:true}).click();
            await question.getByRole("button",{name:"세션을 끝내고 교체"}).click();
            await until(() => { const now = containerOf("work"); return now && now !== old && (containers.work = now); },"new container",60000);
            await status("실행 중"); await picture("replaced");
            for (const id of [one,two]) await l(`.tree [data-key="s:${id}"] .dot.running`).waitFor({state:"detached"});
            assert.equal(box.docker("exec",containers.work,"sh","-c","test -e /home/ccc/scratch.txt && echo there || echo gone"),"gone","the file that the page announced as lost is gone");
            assert.deepEqual([containerOf("personal"),box.docker("inspect",containers.personal,"--format","{{.State.StartedAt}}")],other);
            assert.equal((await say(three,"bin ich noch da")).account,"private"); assert.equal(log(three).filter(e => e.kind === "start").length,1);
            return "cancelling changed nothing. The question named two sessions and the temporary files. " + shown.slice(0,300);
        },running);

        let again, second;
        const continued = await clause("Each conversation goes on in the new container with exactly its reported ID and the same account","stand-in",async () => {
            await show(one).catch(() => undefined); await picture("ended-session");
            again = await resume(one); second = await resume(two);
            for (const [id,from] of [[again,one],[second,two]]) {
                const now = await ready(id), before = first[from], asked = log(from).filter(e => e.kind === "prompt").map(e => e.text);
                assert.deepEqual([now.resumed,now.conversation,now.account],[true,before.conversation,before.account]); assert.deepEqual(now.turns,asked,"the whole conversation is there"); assert.notEqual(now.folder,before.folder);
                assert.equal((await say(id,"weiter")).account,before.account);
            }
            await usage(again,"Codex · 회사"); await picture("continued"); await usage(second,"Codex · 개인");
            const settingsNow = (await say(again,"!sh cat $CODEX_HOME/config.toml $CODEX_HOME/skills/review/SKILL.md")).output;
            assert(settingsNow.includes("warehouse") && settingsNow.includes("Review the stock"),"the settings of the profile are back");
            assert.equal(renewals("company").length,0); assert.equal(renewals("private").length,1);
            return "both conversations of the profile, each with its own account, and the settings of the profile";
        },replaced);

        // Delegation ---------------------------------------------------------------------------------------------------
        let helper;
        const ticks = () => { const text = t.content("app/progress.txt"); return text ? Number(text.trim().split("\n").at(-1)) : 0; };
        const delegated = await clause("A session starts a child. Its first message waits while the user is typing to the parent","stand-in",async () => {
            const started = await say(again,"!tool spawn_agent " + JSON.stringify({provider:"codex",task:"재고 테스트를 고치고 통과하면 보고하세요",mode:"terminal"}));
            assert.doesNotMatch(started.answer,/^refused/,started.answer); helper = JSON.parse(started.answer).id;
            await letters(again,"이건 내가 ");
            const hello = "hello-" + helper; await ready(helper); await until(() => log(helper).some(e => e.kind === "hello"),"first message of the child",20000);
            assert.equal(raw(again),typed.get(again)); const n = done(again); await letters(again,"쓴 글"); await enter(again);
            const line = await finished(again,n); assert.equal(line.text,"이건 내가 쓴 글"); assert(line.context.includes(hello) && line.context.includes("시작했습니다"));
            // The page lists it in its parent. From there the user puts it on the left, where the next steps open it.
            const work = l(center + " .work-toggle"), task = l(center + ` .work-card[data-session="${helper}"]`);
            await work.waitFor();
            if (await work.getAttribute("aria-expanded") !== "true") await work.click();
            await task.waitFor();
            await task.getByText("왼쪽에 표시",{exact:true}).click();
            await l(`.tree [data-key="s:${helper}"]`).waitFor();
            assert.equal(log(helper).find(e => e.kind === "prompt").text,"Delegated task:\n재고 테스트를 고치고 통과하면 보고하세요");
            await usage(helper,"Codex · 회사"); await show(again); await picture("child");
            return "the child runs in the same container and profile, with the account " + log(helper).find(e => e.kind === "start").account;
        },continued);

        const survived = await clause("The parent ends and the child goes on with the same process","real",async () => {
            const pid = log(helper).find(e => e.kind === "start").pid, up = () => inside(containers.work,"sh","-c","test -d /proc/" + pid + " && tr '\\0' ' ' < /proc/" + pid + "/cmdline | grep -c codex");
            assert.equal(up(),"1");
            await show(again); await t.inMenu(page,"close").click();
            // It asks only if there is something to lose.
            const sure = dialog.getByRole("button",{name:"닫기",exact:true}); await sure.or(l("[data-action=reopen]").first()).first().waitFor(); await picture("end-parent"); if (await sure.isVisible()) await sure.click();
            await until(async () => { const list = (await post("sessionList",{project:(await post("projectList")).projects[0].id})).sessions, parent = list.find(s => s.id === again); return !parent || parent.state !== "running"; },"end of the parent",60000);
            const before = ticks(); await until(() => ticks() > before + 5,"the child works on"); assert.equal(up(),"1");
            await show(helper); await picture("orphan");
            assert.equal(log(helper).filter(e => e.kind === "start").length,1);
            return "its work went on from step " + before + ", in the same process";
        },delegated);

        await clause("The child reports to the user, gets the answer, and messages from another session stay apart from what the user types to it","stand-in",async () => {
            await link(helper,three);
            await say(three,"!later " + JSON.stringify({to:[helper],name:"from-other",count:6,after:300,every:200}));
            await show(helper); await letters(helper,"덧붙이면 "); const last = await syllable(helper,["ㄱ","겨","결"]);
            put(join(app,"tests-passed"),"");
            const said = await until(() => log(helper).find(e => e.kind === "report"),"report of the child",15000);
            assert.match(said.answer,/^refused .*has ended/); assert.doesNotMatch(said.operator,/^refused/);
            await until(() => log(three).filter(e => e.kind === "sent").length === 2,"messages of the other session",15000);
            assert.equal(raw(helper),typed.get(helper)); await last();
            await page.evaluate(() => { location.hash = "#v/inbox"; });
            const question = l(".inbox-card").filter({hasText:"테스트가 통과했습니다. 부모 세션은 끝났습니다. 병합할까요?"}); await question.waitFor(); assert.equal(await question.count(),1); await picture("inbox-question");
            // Once it is answered the card no longer shows the question.
            const asked = l(`.inbox-card[data-id="${await question.getAttribute("data-id")}"]`);
            await l("select[aria-label='표시할 알림']").selectOption("all"); await question.locator("textarea").fill("네, 병합하세요"); await question.getByRole("button",{name:"답변 보내기"}).click();
            await asked.getByText("답변을 전달하는 중입니다.").waitFor();
            await show(helper); const n = done(helper); await letters(helper,"과도 보여줘"); await enter(helper);
            const line = await finished(helper,n); assert.equal(line.text,"덧붙이면 결과도 보여줘");
            assert(line.context.includes("네, 병합하세요") && line.context.includes('"from":"operator"'));
            const got = given(helper); assert.deepEqual(got.filter(m => m.startsWith("from-")),[0,1,2,3,4,5].map(n => "from-other-0-" + n)); assert.equal(got.length,7,"six messages and the answer: " + got);
            assert.equal(raw(helper),typed.get(helper)); assert.equal((await say(helper,"또")).context,"");
            await page.evaluate(() => { location.hash = "#v/inbox"; }); await asked.getByText("답변을 전달했습니다.").waitFor(); await picture("inbox-answered");
            assert(![second,three].some(id => contextOf(id).includes("병합하세요")),"nobody else heard it");
            return "the parent is reported as ended, so the question went to the inbox once. The answer and six messages came with the next line of the user, whose keys arrived unchanged";
        },survived,linked);

        await clause("What the user ended is shown as ended by the user","real",async () => {
            const wrong = [], tree = await l(".tree").innerText();
            if (tree.includes("외부 터미널")) wrong.push("the parent, a session of this page that the user ended with 종료, is now listed as \"Codex · 외부 터미널\"");
            await page.evaluate(() => { location.hash = "#v/inbox"; }); await l("select[aria-label='표시할 알림']").selectOption("all");
            const alarms = await l(".inbox-card h3").allTextContents(), errors = alarms.filter(a => a.includes("오류로 종료됨"));
            await picture("inbox-all");
            if (errors.length) wrong.push("the sessions that the user agreed to end with the container are reported as failures: " + errors.join(", "));
            assert(!wrong.length,wrong.join("; "));
            return "no false alarm in the tree and the inbox";
        },replaced,survived);
        await clause("At the end every login is as the user left it, and only the known services were asked","stand-in",async () => {
            assert.equal(renewals("private").length,1); assert.equal(renewals("company").length,0);
            await settings("accounts"); await card("work").locator(".acct-item b",{hasText:"회사"}).waitFor(); await picture("accounts-end");
            const asked = [...new Set(readFileSync(at("asked"),"utf8").trim().split("\n"))].sort(); assert.deepEqual(asked.filter(h => !["api.anthropic.com","chatgpt.com"].includes(h)),[]);
            return "1 renewal in the whole run. The usage questions to " + asked.join(" and ") + " were answered inside this run";
        },renewed);
        await clause("The pages reported no error","real",() => { const found = t.problems.splice(0); assert.deepEqual(found,[]); return "no exception and no console error"; });
    } finally {
        clearInterval(watch);
        own(child?.pid,t.ownerPid());
        if (child && child.exitCode === null && child.signalCode === null) { const ended = once(child,"exit"); child.kill("SIGTERM"); await ended; }
        box.clean(); logins.close();
        // The processes behind the sessions notice that and still write their last state.
        await until(() => { const owner = t.ownerPid(); return remaining().every(pid => pid === owner); },"end of the session processes",15000).catch(() => undefined);
        kept = {left:box.left,used:box.verbs()};
    }
});

await clause("Every process, container, volume and folder of this run is gone, and the images are as before","real",async () => {
    for (const end = Date.now() + 15000; Date.now() < end && remaining().length;) await new Promise(done => setTimeout(done,200));
    const still = remaining(), names = still.map(pid => ask("/bin/ps","-o","comm=","-p",String(pid)));
    for (const pid of still) try { process.kill(pid,"SIGKILL"); } catch { /* It just ended. */ }
    assert(!existsSync(home));
    if (!box) return "Docker was not used";
    const {containers,volumes,latest,images} = kept.left();
    assert.deepEqual({containers,volumes,latest},{containers:[],volumes:"",latest:true});
    assert.deepEqual(["pull","build","buildx","tag","push","rmi"].filter(v => kept.used.includes(v)),[]);
    assert.deepEqual(names,[],"processes left");
    return mine.size + " processes, " + home + ", ccc:latest has the same ID" + (images ? "" : ". Another program changed other images meanwhile");
});
report("NOT VERIFIED","The real Codex and Claude with real accounts","real","provider CLIs and accounts are not allowed here");
const total = verdict => results.filter(r => r.verdict === verdict).length;
console.log(`${total("PASS")} passed, ${total("FAIL")} failed, ${total("NOT VERIFIED")} not verified, ${Math.round((Date.now() - began) / 1000)} s`);
if (total("FAIL")) process.exitCode = 1;
