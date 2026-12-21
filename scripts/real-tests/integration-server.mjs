// Real CCC server, owner and page panel from a built checkout, in a temporary HOME. Jira, GitLab and Claude are stand-ins.
//   node scripts/real-tests/integration-server.mjs
//   PW=<playwright-core> BIN=<Chromium> SHOTS=<folder> node scripts/real-tests/integration-server.mjs   also drives the panel
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild-wasm";
import { gitlab, jira } from "./integration-standins.mjs";

const home = realpathSync(mkdtempSync("/tmp/ccc-i-")), bin = join(home,"bin"), app = join(home,"app");
const token = "tok-SECRET-" + randomUUID();
const env = {HOME:home,PATH:bin + ":/usr/bin:/bin:/usr/sbin:/sbin",SHELL:"/bin/sh",LANG:"en_US.UTF-8",CCC_DEVICE_BROKER_AUTO_START:"0",GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1"};
const alive = pid => { try { process.kill(pid,0); return true; } catch { return false; } };
async function until(check, what, timeout = 20000) {
    for (const end = Date.now() + timeout; Date.now() < end; await delay(50)) { const value = await check(); if (value) return value; }
    throw new Error("Timed out: " + what);
}
let server, log = "";
async function serve() {
    const child = spawn(process.execPath,[join(process.cwd(),"dist/index.js"),"agent","serve"],{cwd:app,env,stdio:["ignore","pipe","pipe"]});
    let text = "";
    for (const stream of [child.stdout,child.stderr]) stream.on("data",chunk => { text += chunk; log += chunk; });
    const url = await until(() => { if (child.exitCode !== null) throw new Error("Server failed: " + text); return /http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/.exec(text)?.[0]; },"server address");
    const post = async (action,params = {}) => {
        const response = await fetch(url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(url).origin},body:JSON.stringify({action,...params})});
        return {status:response.status,value:await response.json()};
    };
    server = {child,url,post,async api(action,params) {
        const {status,value} = await post(action,params);
        if (status !== 200) throw Object.assign(new Error(action + ": " + JSON.stringify(value)),{code:value.code});
        return value;
    },async end(signal) { const closed = once(child,"exit"); child.kill(signal); await closed; }};
}
const pass = text => console.log("PASS " + text);
const issue = (n, more = {}) => ({key:"AB-" + n,title:"이슈 " + n,versions:["TMF 5.1"],cycle:"정기",...more});
const tracker = await jira(token,[]), lab = await gitlab(token);
try {
    mkdirSync(bin); mkdirSync(app);
    // Prints its last argument, then stays open like the real CLI.
    writeFileSync(join(bin,"claude"),"#!/bin/sh\nfor last; do :; done\nprintf 'first input: [%s]\\n' \"$last\"\nexec /bin/cat\n",{mode:0o755});
    const git = (...args) => execFileSync("git",args,{cwd:app,env});
    git("init","-q","-b","work/ab-1");
    git("remote","add","origin",lab.url + "/group/sub/app.git");

    await serve();
    const [project] = (await server.api("projectList")).projects, checkout = project.checkouts[0].id, client = randomUUID();
    const size = {client,cols:80,rows:24};
    const shell = await server.api("sessionStart",{project:project.id,environment:"local",runtime:"shell",requestId:randomUUID(),...size});
    assert.deepEqual((({connections,records,limit}) => ({connections,records,limit}))(await server.api("integrationState")),{connections:[],records:[],limit:3});
    await server.api("sessionStop",{project:project.id,id:shell.id,client});
    pass("projects and sessions work with no integration configured");

    const {id:connection} = await server.api("integrationConnectionSave",{kind:"jira-server",name:"Jira",baseUrl:tracker.url});
    await server.api("integrationTokenSet",{id:connection,token});
    assert.equal((await server.api("integrationConnectionTest",{id:connection})).account,"Me");
    const mapping = {solutionField:"fixVersions",cycleField:"Release Cycle",runtime:"claude",profile:"default",environment:"local",prompt:"/talos:develop {{issue.key}}",
        solutions:[{id:randomUUID(),name:"TMF",match:["TMF *"],project:project.id,repositories:[{repository:checkout,mode:"shared",bases:[{cycle:"정기",branch:"develop"},{cycle:"비정기",branch:"hotfix"}]}]}]};
    await server.api("integrationMappingSave",{mapping,revision:0});
    const records = async () => Object.fromEntries((await server.api("integrationState")).records.map(r => [r.key,r]));
    const claudes = async () => (await server.api("sessionList",{project:project.id})).sessions.filter(s => s.refs.runtime === "claude" && s.state !== "exited");

    // CCC opened these sessions. The page takes the input right before it controls one.
    const close = async id => { await server.api("sessionClaim",{project:project.id,id,client}); await server.api("sessionStop",{project:project.id,id,client}); };

    tracker.issues = [1,2,3,4,5].map(n => issue(n));
    await server.api("integrationWatchSave",{connection,query:"assignee = currentUser()",everySeconds:30,enabled:true,autoStart:true});
    const manual = await server.api("integrationIssueStart",{connection,key:"AB-1"});
    const seen = await until(async () => { const r = await records(); return r["AB-5"] && r["AB-3"]?.state === "started" && r; },"first round");
    assert.deepEqual([1,2,3,4,5].map(n => seen["AB-" + n].state),["started","started","started","waiting","waiting"]);
    assert.equal(seen["AB-4"].reason,"limit");
    assert.equal(seen["AB-1"].session,manual.session);
    assert.equal((await claudes()).length,3);
    const screen = await until(async () => { const {data} = await server.api("sessionRead",{project:project.id,id:manual.session,client,after:0,wait:200}); return data.includes("first input") && data; },"Claude output");
    assert(screen.includes("first input: [/talos:develop AB-1]"),screen);
    pass("a watch and a click on the same issue open one session, and the fourth issue waits");

    await server.end("SIGKILL");
    const polls = tracker.requests.length;
    await serve();
    await until(() => tracker.requests.slice(polls).some(r => r.path.endsWith("/search")),"watch after restart");
    await delay(500);
    assert.equal((await claudes()).length,3);
    await close(manual.session);
    const next = await until(async () => { const r = await records(); return r["AB-4"].state === "started" && r; },"next issue");
    assert.deepEqual([next["AB-1"].main,next["AB-5"].state,(await claudes()).length],["ended","waiting",3]);
    pass("after a crash the same assignment starts nothing again, and an ended session makes room for the fourth");

    tracker.issues.push(issue(6,{versions:["Unknown 1"]}),issue(7,{versions:[]}),issue(8,{cycle:null}));
    await server.api("integrationIssueCancel",{id:next["AB-5"].id});
    for (const n of [6,7,8]) {
        const waiting = await server.api("integrationIssueStart",{connection,key:"AB-" + n});
        assert.deepEqual([waiting.state,waiting.reason],["waiting","mapping"]);
        await server.api("integrationIssueCancel",{id:waiting.id});
    }
    pass("issues without a clear mapping wait");

    // The server dies at different moments of a start.
    await server.api("integrationLimitSave",{limit:50});
    for (const [n,pause] of [[11,0],[12,10],[13,25],[14,60]]) {
        tracker.issues.push(issue(n));
        const lost = server.post("integrationIssueStart",{connection,key:"AB-" + n}).catch(() => undefined);
        await delay(pause);
        await server.end("SIGKILL");
        await lost;
        await serve();
        const {session} = await server.api("integrationIssueStart",{connection,key:"AB-" + n});
        const r = (await records())["AB-" + n];
        assert.deepEqual([r.state,r.session],["started",session]);
        const open = await claudes(), known = new Set(Object.values(await records()).map(x => x.session));
        assert(open.every(s => known.has(s.id)),"no session without its issue");
        await close(session);
    }
    pass("a start that the server's death interrupted continues without a second session");

    const hub = await server.api("integrationConnectionSave",{kind:"gitlab",name:"GitLab",baseUrl:lab.url});
    await server.api("integrationTokenSet",{id:hub.id,token});
    const id = next["AB-1"].id, merge = {id,checkout,source:"work/ab-1",target:"develop",title:"AB-1 <img onerror=1>",body:"",requestId:randomUUID()};
    // GitLab creates it, but the server dies before the answer.
    const calls = () => lab.requests.filter(r => r.method === "POST").length;
    lab.faults.push({match:"POST",lose:true});
    const lost = server.post("integrationMergeCreate",merge).catch(() => undefined);
    await until(() => calls() === 1,"creation");
    await server.end("SIGKILL");
    await lost;
    await serve();
    const made = await server.api("integrationMergeCreate",merge);
    assert.deepEqual([made.id,made.source,made.target,lab.merges.length,calls()],["1","work/ab-1","develop",1,1]);
    assert.deepEqual((await server.api("integrationMergeRequests",{id})).repositories[0].requests,[made]);
    pass("a merge request whose answer was lost with the server exists once");

    const files = readdirSync(join(home,".ccc"),{recursive:true,withFileTypes:true}).filter(f => f.isFile()).map(f => join(f.parentPath,f.name));
    assert.deepEqual(files.filter(f => readFileSync(f,"utf8").includes(token)).map(f => f.slice(home.length)),["/.ccc/server/integration/secrets.json"]);
    assert(!log.includes(token) && !JSON.stringify(await server.api("integrationState")).includes(token));
    pass("the token is only in its private file");

    if (process.env.PW) await page({connection,project,checkout,mapping});
} finally {
    if (server && server.child.exitCode === null) server.child.kill("SIGKILL");
    const file = join(home,".ccc/run/pty/owner.json"), pid = existsSync(file) ? JSON.parse(readFileSync(file,"utf8")).identity.pid : undefined;
    if (pid && alive(pid)) { process.kill(pid,"SIGTERM"); await until(() => !alive(pid),"owner exit").catch(() => process.kill(pid,"SIGKILL")); }
    tracker.close(); lab.close();
    rmSync(home,{recursive:true,force:true});
}

/** The real panel and the real server. Only the page shell around the panel is a stand-in. */
async function page({connection}) {
    const {chromium} = createRequire(import.meta.url)(process.env.PW);
    const {outputFiles} = await build({stdin:{resolveDir:process.cwd(),loader:"ts",contents:`
        import { mount } from "./web/integrations/panel";
        import { RequestError } from "./web/app/contract";
        const log = window.log = {said:[],selected:[],asked:[]};
        const listeners = [];
        const app = {
            async request(action, params, signal) {
                const response = await fetch("/api",{method:"POST",signal,headers:{"Content-Type":"application/json"},body:JSON.stringify({action,...params})}), value = await response.json();
                if (!response.ok) throw new RequestError(value.code,value.message,value.details);
                return value;
            },
            onEvents(types, handle) { const l = {types,handle}; listeners.push(l); return () => listeners.splice(listeners.indexOf(l),1); },
            open() {}, select(scope) { log.selected.push(scope); }, say(text, kind) { log.said.push([text,kind]); }, async confirm(q) { log.asked.push(q); return true; },
        };
        window.panel = mount(document.getElementById("root"),app,{});
        window.panel.setVisible(true);
        let after = 0;
        (async () => { for (;;) { const v = await app.request("eventList",{after,wait:2000}).catch(() => undefined); if (!v) continue; after = v.sequence;
            for (const l of [...listeners]) { const e = v.events.filter(x => l.types.includes(x.type)); if (e.length || v.gap) l.handle(e,v.gap); } } })();`},
        bundle:true,write:false,format:"iife",platform:"browser",target:"es2022"});
    const shell = createServer(async (req,res) => {
        if (req.method === "POST") {
            let text = "";
            for await (const chunk of req) text += chunk;
            const answer = await fetch(server.url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(server.url).origin},body:text}).catch(() => undefined);
            return res.writeHead(answer?.status ?? 502,{"Content-Type":"application/json"}).end(answer ? await answer.text() : "{}");
        }
        if (req.url === "/panel.js") return res.writeHead(200,{"Content-Type":"text/javascript"}).end(outputFiles[0].text);
        res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Content-Security-Policy":"default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'unsafe-inline'"})
            .end("<!doctype html><html lang=ko><style>html,body,#root{height:100%;margin:0;background:#19191a;color:#e4e4e6;font-family:system-ui}</style><div id=root></div><script src=/panel.js></script>");
    });
    shell.listen(0,"127.0.0.1");
    await once(shell,"listening");
    const browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
    try {
        const p = await browser.newPage({viewport:{width:900,height:900}}), errors = [];
        p.setDefaultTimeout(8000);
        p.on("pageerror",e => errors.push(e.message));
        p.on("console",m => { if (m.type() === "error" && !/409|502/.test(m.text())) errors.push(m.text()); });
        const shot = name => process.env.SHOTS ? p.screenshot({path:join(process.env.SHOTS,"integration-" + name + ".png")}) : undefined;
        const item = text => p.locator("section:not([hidden]) .item").filter({hasText:text}).first();
        tracker.issues.push(issue(21,{title:"<img src=x onerror=window.hacked=1><b>굵게</b>"}),issue(22,{versions:["QMS 2"],title:"QMS 이슈"}));
        await p.goto("http://127.0.0.1:" + shell.address().port);
        await item("AB-21").waitFor();
        assert.equal(await item("AB-21").locator("img,b").count(),0);
        assert.equal(await p.evaluate(() => window.hacked),undefined);
        await shot("issues");
        // Watching is still on: AB-22 waits by itself, or shows what is missing before that.
        await item("AB-22").getByRole("button",{name:"매핑 설정"}).click();
        await p.getByRole("tab",{name:"솔루션 매핑"}).and(p.locator("[aria-selected=true]")).waitFor();
        assert.equal(await p.getByLabel("솔루션 필드 값").inputValue(),"QMS 2");
        await p.getByRole("button",{name:"미리보기",exact:true}).click();
        await item("QMS 2").getByText(/이 값에 연결된 솔루션이 없습니다/).waitFor();
        await p.getByRole("button",{name:"솔루션 추가"}).click();
        const card = p.locator("section:not([hidden]) > .card").last();
        await card.getByLabel("솔루션",{exact:true}).fill("QMS");
        await card.getByLabel(/fixVersions 값/).fill("QMS *");
        await card.getByLabel(/^프로젝트/).selectOption({label:"app"});
        await card.getByRole("button",{name:"저장소 추가"}).click();
        await card.getByLabel(/^저장소/).selectOption({label:"app"});
        await card.getByLabel("기준 브랜치",{exact:true}).fill("main");
        assert.equal(await p.evaluate(() => window.panel.dirty()),true);
        await p.getByRole("button",{name:"미리보기",exact:true}).click();
        await item("QMS 2").getByText(/QMS · app/).waitFor();
        await shot("mapping");
        await p.getByRole("button",{name:"실제 이슈로 확인"}).click();
        await item("AB-22").getByText(/app ← main/).waitFor();
        await p.getByRole("button",{name:"매핑 저장"}).click();
        await until(() => p.evaluate(() => !window.panel.dirty()),"saved mapping");
        await p.getByRole("tab",{name:"이슈",exact:true}).click();
        await item("AB-22").getByRole("button",{name:/세션 열기|시작/}).first().click();
        await until(() => p.evaluate(() => window.log.selected.length),"selected session");
        await item("AB-1 ").getByRole("button",{name:"병합 요청"}).click();
        await p.getByRole("link",{name:"MR !1"}).waitFor();
        assert((await p.getByRole("link",{name:"MR !1"}).getAttribute("href")).startsWith(lab.url + "/group/sub/app/-/merge_requests/1"));
        await shot("merge");
        await p.getByLabel("동시에 개발할 이슈 수").fill("4");
        await p.getByRole("button",{name:"적용"}).click();
        await p.getByText(/개발 중 \d+ \/ 4/).waitFor();
        await p.getByRole("tab",{name:"연결"}).click();
        await item("Jira").getByRole("button",{name:"연결 확인"}).click();
        await until(() => p.evaluate(() => window.log.said.some(([t]) => t.includes("Me 계정"))),"connection test");
        await p.getByRole("button",{name:"연결 추가"}).click();
        await p.getByLabel(/^서비스/).selectOption("github");
        await p.getByLabel(/^주소/).fill("http://example.com");
        await p.getByRole("button",{name:"저장",exact:true}).click();
        await until(() => p.evaluate(() => window.log.said.some(([t,k]) => k === "error" && t.includes("https"))),"refused address");
        await shot("connections");
        await p.setViewportSize({width:380,height:800});
        for (const tab of ["이슈","솔루션 매핑","연결"]) {
            await p.getByRole("tab",{name:tab,exact:true}).click();
            const [inner,outer] = await p.evaluate(() => { const e = document.querySelector(".ccc-integrations"); return [e.scrollWidth,e.clientWidth]; });
            assert(inner <= outer,tab + " fits a narrow panel: " + inner + " > " + outer);
        }
        await p.getByRole("tab",{name:"이슈",exact:true}).click();
        await shot("narrow");
        const text = await p.evaluate(() => document.body.innerHTML);
        assert(!text.includes(token));
        await p.evaluate(() => window.panel.dispose());
        assert.equal(await p.evaluate(() => document.getElementById("root").childElementCount),0);
        assert.deepEqual(errors,[]);
        assert.equal((await server.api("integrationState")).connections.find(c => c.id === connection).token,true);
        pass("the panel shows, maps, starts and links issues in Chromium");
    } finally { await browser.close(); shell.close(); shell.closeAllConnections(); }
}
