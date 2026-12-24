// A person uses the app of an agent, the whole way: a real CCC server and page, and a container that CCC itself prepares, starts
// and connects. Chromium of the agent is started by the DevTools server exactly as CCC configures it.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/live-container.mjs [picture folder]     (after a build)
// Only the agent itself is a stand-in, so no account is used: a program that starts the app, opens it in its browser, adds a task
// and waits. Image, volumes, home folder and containers belong to this run and are removed. Needs ccc:latest to exist.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dockerFront } from "./docker-front.mjs";

const {sandbox} = createRequire(import.meta.url)("./web-support.cjs");
const pictures = process.argv[2], run = "ccc-live-test-" + randomUUID().slice(0,8), label = "ccc.live.test=" + run;
const realDocker = spawnSync("which",["docker"],{encoding:"utf8"}).stdout.trim();
const tryDocker = (...args) => spawnSync(realDocker,args,{encoding:"utf8",timeout:300_000,maxBuffer:64 * 1024 * 1024});
const docker = (...args) => { const r = tryDocker(...args); assert.equal(r.status,0,"docker " + args[0] + ": " + r.stderr); return r.stdout.trim(); };
const lines = (...args) => docker(...args).split("\n").filter(Boolean);
const user = docker("image","inspect","ccc:latest","--format","{{.Id}}"), identities = () => lines("images","--no-trunc","--format","{{.Repository}}:{{.Tag}}").filter(n => /^ccc-identity(-base)?:/.test(n));
const before = identities(), volumes = Object.fromEntries(["mise-cache","codex-packages"].map(kind => ["ccc-" + kind + "-v1-desktop-1000-1000",run + "-" + kind]));
const pass = text => console.log("PASS " + text);

const shop = `<!doctype html><meta charset=utf-8><title>주문서</title><style>body{margin:0;font:16px system-ui,sans-serif;background:#f4f3ee;color:#222}main{max-width:640px;margin:0 auto;padding:28px 24px;display:grid;gap:14px}section{background:#fff;border-radius:12px;padding:18px 20px}
h1{margin:0;font-size:24px}h2{margin:0 0 10px;font-size:16px}.line{display:flex;justify-content:space-between;padding:5px 0}input{font:inherit;padding:10px 12px;border:1px solid #ccc;border-radius:8px;width:240px}button{font:inherit;padding:10px 18px;border:0;border-radius:8px;background:#1d5b45;color:#fff}</style>
<main><h1>주문서</h1><section><h2>주문 상품</h2><div class=line><span>핸드드립 세트</span><b>38,000원</b></div><div class=line><span>원두 200g</span><b>12,000원</b></div></section>
<section><h2>쿠폰</h2><input id=code aria-label="쿠폰 번호" placeholder="쿠폰 번호"> <button id=coupon>쿠폰 적용</button><p id=said></p></section><section class=line><span>결제 금액</span><b id=total>50,000원</b></section></main>
<script>coupon.onclick=()=>{fetch("/pressed",{method:"POST",body:code.value});said.textContent="‘"+code.value+"’ 쿠폰을 적용했습니다";total.textContent="47,000원"}</script>`;
/** Runs in the container instead of Claude, with the arguments and settings that Claude gets. */
const agent = `const {spawn}=require("node:child_process"),fs=require("node:fs"),http=require("node:http"),args=process.argv.slice(2);
const say=t=>process.stdout.write(t+"\\r\\n");
http.createServer((q,r)=>{if(q.method==="POST"){let b="";q.on("data",c=>b+=c).on("end",()=>{fs.appendFileSync("pressed.txt",b+"\\n");r.end()});return}r.setHeader("Content-Type","text/html; charset=utf-8");r.end(fs.readFileSync("shop.html"))}).listen(3000,"127.0.0.1");
const own=JSON.parse(args[args.indexOf("--mcp-config")+1]).mcpServers.ccc_agent,fill=t=>t.replace(/\\$\\{(\\w+)\\}/g,(_,n)=>process.env[n]);let session;
const post=async body=>{const r=await fetch(own.url,{method:"POST",headers:{...Object.fromEntries(Object.entries(own.headers).map(([k,v])=>[k,fill(v)])),"Content-Type":"application/json",Accept:"application/json, text/event-stream",...(session?{"Mcp-Session-Id":session}:{})},body:JSON.stringify({jsonrpc:"2.0",...body})});
 session??=r.headers.get("mcp-session-id")??undefined;const t=await r.text();return t&&JSON.parse(t.startsWith("{")?t:t.split("\\n").find(l=>l.startsWith("data:")).slice(5))};
const hello={protocolVersion:"2025-06-18",capabilities:{},clientInfo:{name:"claude",version:"9.9.9"}};
(async()=>{await post({id:1,method:"initialize",params:hello});await post({method:"notifications/initialized"});
 const tool=async(name,input)=>{const {result,error}=await post({id:Date.now(),method:"tools/call",params:{name,arguments:input}});if(error||result.isError)throw Error(name+": "+JSON.stringify(error??result));return JSON.parse(result.content[0].text)};
 const c=JSON.parse(fs.readFileSync(process.env.HOME+"/.claude.json","utf8")).mcpServers["chrome-devtools"],p=spawn(c.command,c.args,{env:{...process.env,...c.env},stdio:["pipe","pipe","inherit"]});
 let rest="",next=1;const wait=new Map();p.stdout.on("data",d=>{rest+=d;for(let i;(i=rest.indexOf("\\n"))>=0;rest=rest.slice(i+1)){const m=JSON.parse(rest.slice(0,i));wait.get(m.id)?.(m)}});
 const ask=(method,params)=>new Promise(done=>{wait.set(next,done);p.stdin.write(JSON.stringify({jsonrpc:"2.0",id:next++,method,params})+"\\n")});
 await ask("initialize",hello);p.stdin.write(JSON.stringify({jsonrpc:"2.0",method:"notifications/initialized"})+"\\n");
 const opened=await ask("tools/call",{name:"new_page",arguments:{url:"http://localhost:3000"}});say("opened "+JSON.stringify(opened.result?.isError??opened.error??false));
 let t=await tool("task_add",{title:"주문서에 쿠폰 입력 넣기",steps:["입력 칸 만들기","할인 계산","화면에서 확인"]});
 t=await tool("task_show",{id:t.id,revision:t.revision,pieces:[{type:"text",text:"주문서에 쿠폰 번호를 넣는 칸을 만들었습니다. 적용하면 결제 금액이 3,000원 줄어듭니다."},{type:"checks",items:[{text:"쿠폰을 넣으면 금액이 47,000원",ok:true},{text:"실제 휴대폰에서는 확인하지 못함",ok:false}]}]});
 await tool("task_update",{id:t.id,revision:t.revision,finished_steps:t.steps.map(s=>s.id)});say("agent ready")})().catch(e=>say("agent failed "+e.stack));`;

try {
    await sandbox(async t => {
        const bin = join(t.home,"bin"), current = join(t.home,"image"), socket = join(t.home,"no-agent"), root = t.folder("초록상점"), build = t.folder("image-files");
        const picture = async (page, name) => { if (pictures) { mkdirSync(pictures,{recursive:true}); await page.screenshot({path:join(pictures,name + ".png")}); } };
        cpSync(fileURLToPath(new URL("../../packages/device-lab/providers",import.meta.url)),join(build,"providers"),{recursive:true});
        writeFileSync(join(build,"Dockerfile"),"FROM ccc:latest\nCOPY providers /opt/ccc/dist/packages/device-lab/providers\n");
        docker("build","-q","--label",label,"-t",run,build);
        writeFileSync(current,run); writeFileSync(socket,""); writeFileSync(join(root,"shop.html"),shop); writeFileSync(join(root,"mise.toml"),"[tools]\n");
        for (const name of Object.values(volumes)) docker("volume","create","--label",label,name);
        dockerFront(bin,{docker:realDocker,image:current,volumes,socket,label,log:join(t.home,"docker.log"),builds:true});
        // Where CCC keeps the CLI for all containers. It finds this one and downloads nothing.
        // It takes a launcher with the name of the tool manager in it for a shim, so that is in a second file.
        writeFileSync(join(build,"claude"),`#!/bin/sh
[ "$1" = --version ] && echo "9.9.9 (Claude Code)" && exit
exec sh "$(dirname "$(readlink -f "$0")")/../agent.sh" "$@"
`);
        writeFileSync(join(build,"agent.sh"),'exec /home/ccc/.local/bin/mise --no-config exec node@24 -- node "$(dirname "$0")/agent.cjs" "$@"\n');
        writeFileSync(join(build,"agent.cjs"),agent);
        docker("run","--rm","--label",label,"-v",volumes["ccc-mise-cache-v1-desktop-1000-1000"] + ":/home/ccc/.local/share/mise","-v",build + ":/from:ro",run,"sh","-c",
            "cd /home/ccc/.local/share/mise && mkdir -p .claude-data/versions && cp /from/claude .claude-data/versions/9.9.9 && cp /from/agent.* .claude-data/ && chmod 755 .claude-data/versions/9.9.9");
        const server = await t.serve(root,{DOCKER_HOST:"unix://" + realpathSync("/var/run/docker.sock"),CCC_RUNTIME:"docker"});
        const project = (await server.api("projectList")).projects[0].id, requestId = randomUUID();
        await server.api("environmentPrepare",{project,requestId});
        const done = await t.until(async () => { const {operation} = await server.api("environmentOperation",{project}); return operation.state !== "running" && operation; },"environment",600_000);
        assert.equal(done.state,"done",JSON.stringify(done));
        const container = (await server.api("environmentState",{project})).container.id, inside = (...args) => docker("exec",container,...args);
        const made = JSON.parse(docker("inspect",container))[0];
        assert.notEqual(made.HostConfig.NetworkMode,"host");
        assert(made.Config.Env.includes("CCC_LIVE_WEB=1"));
        pass("CCC prepared a container with its own network");

        try {
        const client = randomUUID(), session = (await server.api("sessionStart",{project,environment:"docker",runtime:"claude",client,requestId:randomUUID(),cols:100,rows:30})).id;
        const {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1440,height:900},deviceScaleFactor:2}), page = await t.page(context,server.url);
        const task = await t.until(async () => (await server.api("taskList")).tasks.find(x => x.steps.every(s => s.done)),"the task of the agent",120_000)
            .catch(async error => {
                await page.locator(".session").filter({hasText:"Claude 1"}).first().click();
                await page.waitForTimeout(1500);
                throw new Error("The agent says:\n" + await t.screen(page),{cause:error});
            });
        assert.equal(task.session,session);
        pass("the agent started the app and opened it with the DevTools server of CCC");

        await page.locator("#home, [data-page=home]").or(page.getByRole("button",{name:"홈",exact:true})).first().click();
        await page.getByText("주문서에 쿠폰 입력 넣기").first().click();
        const card = page.locator(".item-live");
        await card.getByText("‘주문서’ 화면이 켜져 있습니다").waitFor();
        assert.doesNotMatch(await card.innerText(),/그 밖에/,"the display for the clipboard is no app");
        await picture(page,"1-item");
        await card.getByRole("button",{name:"직접 눌러 보기"}).click();
        const screen = page.locator(".live-screen.ready canvas");
        await screen.waitFor();
        pass("the button of the work item leads to the live screen");
        const spot = async selector => {
            const [x,y,w,h] = JSON.parse(inside("cat","/tmp/spots.json"))[selector], box = await screen.boundingBox();
            return [box.x + x / w * box.width,box.y + y / h * box.height];
        };
        // Where things are, asked once in the page itself.
        const port = inside("sh","-c","ls -t /tmp/*/DevToolsActivePort | head -1 | xargs head -1");
        const ask = expression => inside("/home/ccc/.local/bin/mise","--no-config","exec","node@24","--","node","-e",`fetch("http://127.0.0.1:${port}/json/list").then(r=>r.json()).then(l=>{const w=new WebSocket(l.find(x=>x.url.includes(":3000")).webSocketDebuggerUrl);w.onopen=()=>w.send(JSON.stringify({id:1,method:"Runtime.evaluate",params:{expression:${JSON.stringify(expression)},returnByValue:true}}));w.onmessage=m=>{process.stdout.write(String(JSON.parse(m.data).result.result.value));process.exit()}})`);
        inside("sh","-c",'printf %s "$1" > /tmp/spots.json',"sh",ask(`JSON.stringify(Object.fromEntries(["code","coupon"].map(id=>{const r=document.getElementById(id).getBoundingClientRect();return [id,[r.x+r.width/2,r.y+r.height/2,innerWidth,innerHeight]]})))`));
        await page.mouse.click(...await spot("code"));
        await page.cdp.send("Input.imeSetComposition",{text:"겨울",selectionStart:2,selectionEnd:2});
        await page.cdp.send("Input.insertText",{text:"겨울"});
        await page.keyboard.type("25");
        await t.until(() => ask("code.value") === "겨울25","the text");
        await page.mouse.click(...await spot("coupon"));
        await t.until(() => t.content("초록상점/pressed.txt") === "겨울25\n","the app got the press");
        await t.until(() => ask("total.textContent") === "47,000원","the app shows the price");
        await page.waitForTimeout(500);
        await picture(page,"2-open");
        pass("letters and a press reach the app of the agent");
        // This check opened the session itself, so the page is a second window until it takes the input.
        await page.getByRole("button",{name:"여기서 입력하기"}).click();
        await page.getByText("여기서는 보기만 합니다").waitFor({state:"hidden"});

        await page.getByRole("button",{name:"화면에서 고칠 곳 고르기"}).click();
        await page.mouse.click(...await spot("coupon"));
        await page.locator(".live-chip").getByText("‘쿠폰 적용’").waitFor();
        await page.getByLabel("고칠 점 말하기").fill("한 번 쓰면 못 누르게 해 줘");
        await picture(page,"3-point");
        await page.keyboard.press("Enter");
        await t.until(async () => JSON.stringify(await server.api("messageList",{project,session})).includes("한 번 쓰면 못 누르게 해 줘"),"the message");
        pass("what the person points at becomes a message to the agent");
        await page.locator(".live-sizes").getByRole("button",{name:"휴대폰"}).click();
        await t.until(() => ask("innerWidth") === "390","the size of a phone");
        await page.waitForTimeout(500);
        await picture(page,"4-phone");
        pass("the page has the size of a phone");
        } finally {
            // While it runs, a program of CCC watches it and keeps files in the home folder of this run.
            await server.api("environmentStop",{project,container,accepted:(await server.api("environmentReview",{project,purpose:"stop"})).sessions.map(s => s.key),requestId:randomUUID()});
            await t.until(() => docker("inspect",container,"--format","{{.State.Running}}") === "false","the end of the container",90_000);
            await t.delay(3000);
        }
    });
} finally {
    for (const id of lines("ps","-aq","--filter","label=" + label)) tryDocker("rm","-f",id);
    for (const name of Object.values(volumes)) tryDocker("volume","rm",name);
    const mine = tryDocker("image","inspect",run,"--format","{{.Id}}").stdout.trim();
    // Only what CCC made out of the image of this run.
    if (mine) for (const name of identities()) if (!before.includes(name)
        && (name.startsWith("ccc-identity-base:") ? docker("image","inspect",name,"--format","{{.Id}}") : tryDocker("image","inspect",name,"--format",'{{index .Config.Labels "ccc.identity.base"}}').stdout.trim()) === mine) tryDocker("rmi",name);
    tryDocker("rmi",run);
    assert.equal(docker("image","inspect","ccc:latest","--format","{{.Id}}"),user);
}
