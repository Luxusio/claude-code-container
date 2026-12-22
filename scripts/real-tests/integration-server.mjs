// Real CCC server, owner and page from a built checkout, in a temporary HOME. Jira, GitLab, Claude and the service behind the extension are stand-ins.
//   node scripts/real-tests/integration-server.mjs
//   PW=<playwright-core> BIN=<Chromium> SHOTS=<folder> node scripts/real-tests/integration-server.mjs   also drives the panel
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { gitlab, jira } from "./integration-standins.mjs";

const home = realpathSync(mkdtempSync("/tmp/ccc-i-")), bin = join(home,"bin"), app = join(home,"app"), lib = join(home,"lib");
const token = "tok-SECRET-" + randomUUID();
// /usr/bin/git of macOS searches the real one again for each new home folder, for more than a second a call.
const gitFolder = execFileSync("git",["--exec-path"],{encoding:"utf8"}).trim();
// Without CCC_PROFILE the quota bar of the page asks for the login of this Mac, whatever HOME says.
const env = {HOME:home,CCC_PROFILE:"default",PATH:[bin,gitFolder,"/usr/bin","/bin","/usr/sbin","/sbin"].join(":"),SHELL:"/bin/sh",LANG:"en_US.UTF-8",CCC_DEVICE_BROKER_AUTO_START:"0",GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1",
    GIT_AUTHOR_NAME:"T",GIT_AUTHOR_EMAIL:"t@example.invalid",GIT_COMMITTER_NAME:"T",GIT_COMMITTER_EMAIL:"t@example.invalid"};
const alive = pid => { try { process.kill(pid,0); return true; } catch { return false; } };
/** A start that a busy computer did not confirm in time is looked at again after a minute, with the next look 30 seconds later at most. */
async function until(check, what, timeout = 120000) {
    for (const end = Date.now() + timeout; Date.now() < end; await delay(50)) { const value = await check(); if (value) return value; }
    throw new Error("Timed out: " + what);
}
let server, log = "";
async function serve() {
    const from = Date.now(), child = spawn(process.execPath,[join(process.cwd(),"dist/index.js"),"agent","serve"],{cwd:app,env,stdio:["ignore","pipe","pipe"]});
    let text = "";
    for (const stream of [child.stdout,child.stderr]) stream.on("data",chunk => { text += chunk; log += chunk; });
    const url = await until(() => { if (child.exitCode !== null) throw new Error("Server failed: " + text); return /http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/.exec(text)?.[0]; },"server address");
    const post = async (action,params = {}) => {
        const response = await fetch(url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(url).origin},body:JSON.stringify({action,...params})});
        return {status:response.status,value:await response.json()};
    };
    server = {child,url,post,took:Date.now() - from,async api(action,params) {
        const {status,value} = await post(action,params);
        if (status !== 200) throw Object.assign(new Error(action + ": " + JSON.stringify(value)),{code:value.code});
        return value;
    },async end(signal) { const closed = once(child,"exit"); child.kill(signal); await closed; }};
}
const pass = text => console.log("PASS " + text);
const issue = (n, more = {}) => ({key:"AB-" + n,title:"이슈 " + n,versions:["TMF 5.1"],cycle:"정기",...more});
const tracker = await jira(token,[]), lab = await gitlab(token);
const forge = join(home,"forge");
try {
    mkdirSync(forge);
    writeFileSync(join(forge,"ccc-extension.json"),JSON.stringify({manifest:1,id:"test.forge",name:"Forge",version:"1.0.0",sdk:"1.0",main:"main.mjs",capabilities:["issueTrackers","repositoryProviders"],permissions:[]}));
    writeFileSync(join(forge,"main.mjs"),`export function activate(context) {
        const issue = s => { if (s.address !== "https://forge.example" || !s.token) throw Object.assign(new Error("no login"),{code:"login"}); return {key:"team/app#7",title:"Forge 이슈 " + s.board,url:"https://forge.example/7",status:"open",fields:{fixVersions:["QMS 9"]}}; };
        const settings = [{key:"address",title:"주소",type:"text"},{key:"site",title:"사이트",type:"text",address:true},{key:"token",title:"토큰",type:"secret"},{key:"board",title:"보드",type:"choice",choices:["A","B"],default:"A"}];
        context.register("issueTrackers",{id:"work",title:"Forge",settings,search:async s => [issue(s)],get:async s => issue(s)});
        context.register("repositoryProviders",{id:"work",title:"Forge",settings,search:async s => { issue(s); return [{id:"1",name:"team/forge-app",cloneUrl:"https://forge.example/team/app.git",defaultBranch:"main"}]; }});
    }`);
    mkdirSync(bin); mkdirSync(app);
    // Prints its folders and its last argument, then stays open like the real CLI.
    writeFileSync(join(bin,"claude"),"#!/bin/sh\nfor last; do case \"$last\" in --add-dir=*) echo \"also [$last]\";; esac; done\necho \"in [$PWD]\"\nprintf 'first input: [%s]\\n' \"$last\"\nexec /bin/cat\n",{mode:0o755});
    const git = (cwd, ...args) => execFileSync("git",args,{cwd,env,encoding:"utf8"}).trim();
    for (const [folder,bases,now] of [[app,["develop","hotfix"],"work/ab-1"],[lib,["release/1"],"main"]]) {
        mkdirSync(folder,{recursive:true});
        git(folder,"init","-q","-b","main");
        git(folder,"commit","-q","--allow-empty","-m","main");
        for (const base of bases) { git(folder,"switch","-q","-c",base,"main"); git(folder,"commit","-q","--allow-empty","-m",base); }
        git(folder,"switch","-q",...(now === "main" ? [now] : ["-c",now,"develop"]));
    }
    git(app,"remote","add","origin",lab.url + "/group/sub/app.git");

    await serve();
    const [project] = (await server.api("projectList")).projects, checkout = project.checkouts[0].id, client = randomUUID();
    const size = {client,cols:80,rows:24};
    const shell = await server.api("sessionStart",{project:project.id,environment:"local",runtime:"shell",requestId:randomUUID(),...size});
    assert.deepEqual((({connections,records,limit}) => ({connections,records,limit}))(await server.api("integrationState")),{connections:[],records:[],limit:3});
    await server.api("sessionStop",{project:project.id,id:shell.id,client});
    pass("projects and sessions work with no integration configured");

    const {id:connection} = await server.api("integrationConnectionSave",{kind:"jira-server",name:"Jira",baseUrl:tracker.url});
    await server.api("integrationTokenSet",{id:connection,token,baseUrl:tracker.url});
    assert.equal((await server.api("integrationConnectionTest",{id:connection})).account,"Me");
    await server.api("checkoutConnect",{project:project.id,path:lib});
    const known = Object.fromEntries((await server.api("integrationRepositories",{project:project.id})).repositories.map(r => [r.name,r.id]));
    const mapping = {solutionField:"fixVersions",cycleField:"Release Cycle",runtime:"claude",profile:"default",environment:"local",prompt:"/talos:develop {{issue.key}}",
        solutions:[{id:randomUUID(),name:"TMF",match:["TMF *"],project:project.id,repositories:[{repository:known.app,mode:"shared",bases:[{cycle:"정기",branch:"develop"},{cycle:"비정기",branch:"hotfix"}]}]},
        {id:randomUUID(),name:"BOTH",match:["BOTH"],project:project.id,repositories:[{repository:known.app,mode:"fork",bases:[{cycle:"정기",branch:"develop"},{cycle:"비정기",branch:"hotfix"}]},{repository:known.lib,mode:"fork",bases:[{branch:"release/1"}]}]}]};
    await server.api("integrationMappingSave",{mapping,revision:0});
    const records = async () => Object.fromEntries((await server.api("integrationState")).records.map(r => [r.key,r]));
    const claudes = async () => (await server.api("sessionList",{project:project.id})).sessions.filter(s => s.refs.runtime === "claude" && s.state !== "exited");

    // CCC opened these sessions. The page takes the input right before it controls one.
    const close = async id => { await server.api("sessionClaim",{project:project.id,id,client}); await server.api("sessionStop",{project:project.id,id,client}); await server.api("sessionForget",{project:project.id,id}); };

    tracker.issues = [1,2,3,4,5].map(n => issue(n));
    await server.api("integrationWatchSave",{connection,query:"assignee = currentUser()",everySeconds:30,enabled:true,autoStart:true});
    const manual = await server.api("integrationIssueStart",{connection,key:"AB-1"});
    const seen = await until(async () => { const r = await records(); return r["AB-5"] && [1,2,3].every(n => r["AB-" + n]?.state === "started") && r; },"first round");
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

    // The server dies, or is stopped by the user, at different moments of a start with new working copies.
    await server.api("integrationLimitSave",{limit:50});
    for (const [n,pause,signal] of [[11,0,"SIGKILL"],[12,10,"SIGKILL"],[13,60,"SIGKILL"],[14,300,"SIGKILL"],...[0,30,100,200,300,450,600,800].map((pause,i) => [51 + i,pause,"SIGTERM"])]) {
        tracker.issues.push(issue(n,{versions:["BOTH"]}));
        const lost = server.post("integrationIssueStart",{connection,key:"AB-" + n}).catch(() => undefined);
        await delay(pause);
        await server.end(signal);
        await lost;
        const left = JSON.parse(readFileSync(join(home,".ccc/server/integration/issues.json"),"utf8")).content.find(r => r.key === "AB-" + n);
        assert(!left || ["starting","started"].includes(left.state),signal + " after " + pause + " ms left " + JSON.stringify(left));
        await serve();
        await until(async () => (await records())["AB-" + n]?.state !== "starting","recovery of AB-" + n);
        // A start that a busy computer did not confirm in time is "starting" without a session, and CCC looks at it again by itself.
        const asked = await server.api("integrationIssueStart",{connection,key:"AB-" + n});
        assert(["starting","started"].includes(asked.state),JSON.stringify(asked));
        await until(async () => (await records())["AB-" + n].state !== "starting","start of AB-" + n);
        const r = (await records())["AB-" + n], {session} = r;
        assert.equal(r.state,"started");
        if (asked.session) assert.equal(session,asked.session);
        const open = await claudes(), known = new Set(Object.values(await records()).map(x => x.session));
        assert(open.every(s => known.has(s.id)),"no session without its issue");
        await close(session);
    }
    pass("a start that the server's death or a normal stop interrupted continues without a second session");

    tracker.issues.push(issue(31,{versions:["BOTH"]}));
    const both = await server.api("integrationIssueStart",{connection,key:"AB-31"});
    const copies = async () => (await server.api("repositoryList",{project:project.id})).folders.filter(f => both.checkouts.some(c => c.checkout === f.checkout));
    assert.deepEqual((await copies()).map(f => [f.path.slice(home.length),f.branch,f.sessions]).sort(),[["/app--feature-AB-31","feature/AB-31",1],["/lib--feature-AB-31","feature/AB-31",1]]);
    assert.deepEqual([git(join(home,"app--feature-AB-31"),"log","-1","--format=%s"),git(join(home,"lib--feature-AB-31"),"log","-1","--format=%s")],["develop","release/1"]);
    const shown = (await until(async () => { const {data} = await server.api("sessionRead",{project:project.id,id:both.session,client,after:0,wait:200}); return data.includes("first input") && data; },"Claude in two folders")).replace(/\r?\n/g,"");
    assert(shown.includes("in [" + join(home,"app--feature-AB-31") + "]") && shown.includes("--add-dir=" + join(home,"lib--feature-AB-31") + "]"),shown);
    await close(both.session);
    await until(async () => (await records())["AB-31"].main === "ended","end of AB-31");
    for (const f of await copies()) await server.api("repositoryClean",{project:project.id,copy:f.copy,head:f.head,requestId:randomUUID()});
    const again = await server.api("integrationIssueStart",{connection,key:"AB-31"});
    assert.equal(again.state,"started",again.text);
    await close(again.session);
    tracker.issues.find(i => i.key === "AB-31").cycle = "비정기";
    await until(async () => (await records())["AB-31"].main === "ended","second end of AB-31");
    const asked = await server.api("integrationIssueStart",{connection,key:"AB-31"});
    assert.deepEqual([asked.state,asked.reason],["waiting","copy"]);
    await server.api("integrationIssueCancel",{id:asked.id});
    pass("one session works in both repositories, starts again after its copies were removed, and asks when the base changed");

    // Jira accepts connections but never answers. The page must not wait for it.
    await server.api("integrationLimitSave",{limit:1});
    for (const n of [41,42,43,44]) { tracker.issues.push(issue(n)); await server.api("integrationIssueStart",{connection,key:"AB-" + n}); }
    const queued = Object.values(await records()).filter(r => r.main === "running");
    for (const r of queued) await close(r.session);
    await server.end("SIGTERM");
    tracker.faults.push(...Array.from({length:50},() => ({match:"/rest/",delay:20000})));
    await serve();
    assert(server.took < 10000,"address after " + server.took + " ms");
    await server.end("SIGTERM");
    tracker.faults.length = 0;
    await serve();
    await server.api("integrationLimitSave",{limit:50});
    await until(async () => { const r = await records(); return [41,42,43,44].every(n => r["AB-" + n].state === "started"); },"queue after the silence");
    for (const n of [41,42,43,44]) await close((await records())["AB-" + n].session);
    pass("a silent issue service does not delay the page, and its queue continues later (" + server.took + " ms)");

    const hub = await server.api("integrationConnectionSave",{kind:"gitlab",name:"GitLab",baseUrl:lab.url});
    await server.api("integrationTokenSet",{id:hub.id,token,baseUrl:lab.url});
    const id = next["AB-1"].id, merge = {id,checkout,connection:hub.id,repository:"group/sub/app",source:"work/ab-1",target:"develop",title:"AB-1 <img onerror=1>",body:"",requestId:randomUUID()};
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

    if (process.env.PW) {
        // The clone of the user is behind its remote.
        git(app,"update-ref","refs/remotes/origin/develop",git(app,"commit-tree","-p","develop","-m","newer","develop^{tree}"));
        await page({connection,project:project.id,close});
        assert.equal(git(join(home,"app--feature-AB-23"),"log","-1","--format=%s"),"newer");
    }
} finally {
    if (server && server.child.exitCode === null) server.child.kill("SIGKILL");
    const file = join(home,".ccc/server/pty/owner.json"), pid = existsSync(file) ? JSON.parse(readFileSync(file,"utf8")).identity.pid : undefined;
    if (pid && alive(pid)) { process.kill(pid,"SIGTERM"); await until(() => !alive(pid),"owner exit").catch(() => process.kill(pid,"SIGKILL")); }
    tracker.close(); lab.close();
    rmSync(home,{recursive:true,force:true});
}

/** The real page of the real server. Other panels are opened first, because their styles stay on the page. */
async function page({connection,project,close}) {
    const {chromium} = createRequire(import.meta.url)(process.env.PW), browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
    try {
        const p = await browser.newPage({viewport:{width:1200,height:900}}), errors = [];
        p.setDefaultTimeout(30000);
        p.on("pageerror",e => errors.push(e.message));
        // Refusals that this check asks for: a mistake of the user, a state, an outside service that says no, and an answer that was lost. 500 is a defect.
        p.on("console",m => { if (m.type() === "error" && !/409|status of/.test(m.text())) errors.push(m.text()); });
        // The console names only the status of a refused request. This says which one it was.
        p.on("response",async r => {
            if (r.status() < 400 || [400,409,502,504].includes(r.status())) return;
            const {action} = r.request().postDataJSON() ?? {}, answer = await r.text().catch(() => "");
            errors.push([r.status(),action ?? new URL(r.url()).pathname.split("/").pop(),answer.slice(0,300)].join(" "));
        });
        const shot = name => process.env.SHOTS ? p.screenshot({path:join(process.env.SHOTS,"integration-" + name + ".png")}) : undefined;
        const panel = p.locator(".ccc-integrations"), item = text => panel.locator("section:not([hidden]) .ig-item").filter({hasText:text}).first();
        const tab = name => panel.getByRole("tab",{name,exact:true}).click(), press = name => panel.getByRole("button",{name,exact:true}).click();
        const open = async () => { await p.locator("#settings").click(); await p.locator('[data-section="integrations"]').click(); await panel.waitFor(); };
        /** A started issue shows its session. Back to the issues for the next one. */
        const session = async key => {
            // On a busy computer the start may stay unconfirmed at first. The issue then says so, and gets its session later.
            const unsure = item(key).getByText("시작 확인 필요");
            await until(async () => !await panel.isVisible() || await unsure.isVisible(),"the session of " + key + ", or that its start is unclear");
            if (await panel.isVisible()) await item(key).getByRole("button",{name:"세션 열기"}).click({timeout:120000});
            await panel.waitFor({state:"hidden"});
            await p.locator('[data-panel="session"] .stage').first().waitFor();
            await open();
        };
        const said = text => p.getByText(text).first().waitFor();
        tracker.issues.push(issue(21,{title:"<img src=x onerror=window.hacked=1><b>굵게</b>"}),issue(22,{versions:["QMS 2"],title:"QMS 이슈"}),issue(23,{versions:["BOTH"]}));
        await p.goto(server.url);
        await p.locator(".project").first().waitFor();
        /** The panel that was opened shows what it has. */
        const loaded = () => p.waitForFunction(() => {
            const seen = selector => [...document.querySelectorAll(selector)].some(e => e.checkVisibility());
            return seen(".panel-body") && !seen(".ui-spinner");
        });
        for (const name of ["알림","대시보드","자동화","세션 관계"]) { await p.locator("aside").getByRole("button",{name}).first().click(); await loaded(); }
        await p.locator("#settings").click();
        for (const name of ["extensions","accounts","environments","system"]) { await p.locator('[data-section="' + name + '"]').click(); await loaded(); }
        await open();
        // Before the first search a queued issue shows only its key.
        await item("AB-21").getByText("굵게").waitFor();
        assert.equal(await item("AB-21").locator("img,b").count(),0);
        assert.equal(await p.evaluate(() => window.hacked),undefined);
        await shot("issues");
        // Watching is still on: AB-22 waits by itself, or shows what is missing before that.
        await item("AB-22").getByRole("button",{name:"매핑 설정"}).click();
        await panel.getByRole("tab",{name:"솔루션 매핑"}).and(p.locator("[aria-selected=true]")).waitFor();
        assert.equal(await panel.getByLabel("솔루션 필드 값").inputValue(),"QMS 2");
        await press("미리보기");
        await item("QMS 2").getByText(/이 값에 연결된 솔루션이 없습니다/).waitFor();
        await press("솔루션 추가");
        const card = panel.locator("section:not([hidden]) > .ig-card").last();
        await card.getByLabel("솔루션",{exact:true}).fill("QMS");
        await card.getByLabel(/fixVersions 값/).fill("QMS *");
        await card.getByLabel(/^프로젝트/).selectOption({label:"app"});
        await card.getByRole("button",{name:"저장소 추가"}).click();
        await card.getByLabel(/^저장소/).selectOption({label:"app"});
        await card.getByLabel("기준 브랜치",{exact:true}).fill("main");
        await press("미리보기");
        await item("QMS 2").getByText(/QMS · app/).waitFor();
        await shot("mapping");
        await press("실제 이슈로 확인");
        await item("AB-22").getByText(/app ← main/).waitFor();
        await press("매핑 저장");
        await said(/매핑을 저장했습니다/);
        await tab("이슈");
        await item("AB-22").getByRole("button",{name:/세션 열기|시작/}).first().click();
        await session("AB-22");
        await item("AB-23").getByRole("button",{name:/시작|다시 확인/}).or(item("AB-23").getByRole("button",{name:"origin/develop 사용"})).first().click();
        await item("AB-23").getByText(/develop.*서로 다른 커밋/).waitFor();
        await shot("base");
        await item("AB-23").getByRole("button",{name:"origin/develop 사용"}).click();
        await item("AB-23").getByText("app--feature-AB-23 · feature/AB-23 → develop").waitFor();
        await item("AB-23").getByText("lib--feature-AB-23 · feature/AB-23 → release/1").waitFor();
        // Already the first refusal stands at its issue.
        const notice = item("AB-31").locator(".ui-notice");
        assert.equal(await notice.count(),0);
        tracker.faults.push({match:"/issue/AB-31",status:403});
        await item("AB-31").getByRole("button",{name:"시작",exact:true}).click();
        await notice.waitFor();
        await shot("refused");
        // Another page starts the issue. What it waits for replaces the refusal.
        await server.api("integrationIssueStart",{connection,key:"AB-31"});
        await item("AB-31").getByText(/develop에서 시작했고 지금 매핑은 hotfix/).waitFor();
        assert.equal(await notice.count(),0);
        await shot("copy");
        await item("AB-31").getByRole("button",{name:"새 사본 만들기"}).click();
        await session("AB-31");
        await item("AB-31").getByText("app--feature-AB-31-2 · feature/AB-31-2 → hotfix").waitFor();
        await item("AB-1 ").getByRole("button",{name:"병합 요청"}).click();
        await panel.getByRole("link",{name:"MR !1"}).waitFor();
        assert((await panel.getByRole("link",{name:"MR !1"}).getAttribute("href")).startsWith(lab.url + "/group/sub/app/-/merge_requests/1"));
        await shot("merge");
        // A creation whose answer is lost. The same button only looks again and finds the late result.
        const sent = () => lab.requests.filter(r => r.method === "POST").length, before = sent();
        await item("AB-31").getByRole("button",{name:"병합 요청"}).click();
        const fresh = panel.locator("details").filter({hasText:"새로 만들기 (feature/AB-31-2)"}).first(), make = fresh.getByRole("button",{name:"MR 만들기"});
        await fresh.locator("summary").click();
        lab.faults.push({match:"POST",status:502});
        await make.click();
        await said(/만들기 결과를 확인하지 못했습니다/);
        await make.click();
        await said(/만들어졌는지 아직 알 수 없습니다/);
        await shot("merge-unclear");
        // The service is away for the next look. The button goes on with the same creation afterwards.
        lab.faults.push({match:"GET /api/v4/projects/group%2Fsub%2Fapp/merge_requests",status:503});
        const looked = lab.requests.length;
        await make.click();
        await until(() => lab.requests.length > looked && !lab.faults.length,"look at the silent service");
        await make.and(panel.locator(":not([aria-busy])")).waitFor();
        await make.click();
        await said(/만들어졌는지 아직 알 수 없습니다. 원격 저장소에 없으면/);
        assert.equal(sent(),before + 1);
        // The page loses the server for the next click, which is not carried out.
        await p.route("**/api",route => route.request().postData()?.includes("integrationMergeCreate") ? route.fulfill({status:404,body:""}) : route.continue());
        const dropped = p.waitForResponse(r => r.status() === 404);
        await make.click();
        await dropped;
        await p.unroute("**/api");
        await make.and(panel.locator(":not([aria-busy])")).waitFor();
        await delay(1500);
        const answer = p.waitForResponse(r => r.request().postData()?.includes("integrationMergeCreate") ?? false);
        await make.click();
        assert.equal((await (await answer).json()).code,"unconfirmed");
        errors.splice(0,errors.length,...errors.filter(e => !/404/.test(e)));
        assert.equal(sent(),before + 1);
        lab.merges.push({iid:7,state:"opened",source:"feature/AB-31-2",target:"hotfix",title:"t"});
        await make.click();
        await panel.getByRole("link",{name:"MR !7"}).waitFor();
        assert.equal(sent(),before + 1);
        await panel.getByLabel("동시에 개발할 이슈 수").fill("0");
        await press("적용");
        await panel.locator("[aria-invalid=true]").and(panel.getByLabel("동시에 개발할 이슈 수")).waitFor();
        await panel.getByLabel("동시에 개발할 이슈 수").fill("4");
        await press("적용");
        await panel.getByText(/개발 중 \d+ \/ 4/).waitFor();
        await tab("연결");
        await item("Jira").getByRole("button",{name:"연결 확인"}).click();
        await said(/Me 계정/);
        await press("연결 추가");
        await panel.getByLabel(/^서비스/).selectOption("github");
        await panel.getByLabel(/^주소/).fill("http://example.com");
        await press("저장");
        // It says so right in the form, which keeps what was entered.
        await panel.locator(".ui-field",{has:p.getByLabel(/^주소/)}).locator(".ui-problem").getByText(/https 주소만 사용할 수/).waitFor();
        assert.equal(await panel.getByLabel(/^주소/).inputValue(),"http://example.com");
        await press("취소");

        // A service of an extension: connected, searched and started like the built-in ones.
        await server.api("integrationLimitSave",{limit:50});
        const {extensions:[added]} = await server.api("extensionConnect",{path:forge});
        await server.api("extensionApprove",{extension:added.id,revision:added.waiting.revision,permissions:added.waiting.permissions});
        await press("연결 추가");
        await panel.locator("option",{hasText:"Forge (확장)"}).waitFor({state:"attached"});
        await panel.getByLabel(/^서비스/).selectOption({label:"Forge (확장)"});
        await panel.getByLabel(/^주소/).fill("https://bob:pa55word@forge.example");
        await press("저장");
        await panel.locator(".ui-field",{has:p.getByLabel(/^주소/)}).locator(".ui-problem").getByText(/로그인 정보를 넣지 마세요/).waitFor();
        await panel.getByLabel(/^주소/).fill("https://forge.example");
        // What is being corrected is no mistake any more.
        assert.equal(await panel.getByText(/로그인 정보를 넣지 마세요/).count(),0);
        await panel.getByLabel(/^토큰/).fill(token);
        await panel.getByLabel(/^보드/).selectOption("B");
        await shot("extension-connection");
        await press("저장");
        await item("Forge").getByText("준비됨").waitFor();
        await item("Forge").getByRole("button",{name:"연결 확인"}).click();
        await said("Forge: 연결했습니다.");
        // Another value of a setting that the extension marks as an address: the token has to be entered again.
        for (const [site,secret,state] of [["mine",token,"준비됨"],["other","","토큰 없음"],["mine",token,"준비됨"]]) {
            await item("Forge").getByRole("button",{name:"수정"}).click();
            await panel.getByLabel(/^사이트/).fill(site);
            if (secret) await panel.getByLabel(/^토큰/).fill(secret);
            await press("저장");
            await panel.getByRole("button",{name:"저장",exact:true}).waitFor({state:"detached"});
            await item("Forge").getByText(state).waitFor();
            if (!secret) await shot("extension-other-site");
        }
        // The entry of the extension itself knows no address and token, so only its connection can be searched.
        const {providers} = await server.api("repositoryProviders"), forges = providers.filter(x => x.id.startsWith("test.forge/"));
        assert.equal(forges.length,1);
        assert.deepEqual((await server.api("repositorySearch",{provider:forges[0].id,query:""})).repositories.map(r => r.name),["team/forge-app"]);
        await tab("이슈");
        await panel.getByLabel(/^조건/).first().selectOption({label:"새 조건"});
        await panel.getByLabel(/^연결/).selectOption({label:"Forge"});
        await press("조회");
        await item("team/app#7").getByText("Forge 이슈 B").waitFor();
        await shot("extension-issues");
        await item("team/app#7").getByRole("button",{name:"시작",exact:true}).click();
        await session("team/app#7");
        await item("team/app#7").getByText(/feature\/team\/app-7 → main/).waitFor();
        await p.locator(".tree").getByText("team/app#7 Forge 이슈 B",{exact:true}).waitFor();

        // Removed and added again, for example to repair it: the running issue is known.
        const running = async () => (await server.api("integrationState")).records.filter(r => r.key === "team/app#7").map(r => [r.state,r.main]);
        await tab("연결");
        await item("Forge").getByRole("button",{name:"연결 삭제"}).click();
        await p.getByRole("dialog").getByRole("button",{name:"삭제",exact:true}).click();
        await item("Forge").waitFor({state:"detached"});
        const back = await server.api("integrationConnectionSave",{kind:"test.forge/work",name:"Forge",settings:{address:"https://forge.example",site:"mine",board:"B"}});
        await server.api("integrationTokenSet",{id:back.id,secrets:{token},baseUrl:back.baseUrl,place:back.place});
        await server.api("integrationWatchSave",{connection:back.id,query:"",everySeconds:30,enabled:true,autoStart:true});
        await until(async () => (await server.api("integrationState")).watches.find(w => w.connection === back.id).status?.count === 1,"watch of the new connection");
        await p.waitForTimeout(500);
        assert.deepEqual(await running(),[["started","running"]]);
        // Its row in the lower list belongs to the new connection, also for another session.
        await tab("이슈");
        const lower = panel.locator("section:not([hidden]) > div").last().locator(".ig-item").filter({hasText:"team/app#7"});
        await close((await server.api("integrationState")).records.find(r => r.key === "team/app#7").session);
        await lower.getByRole("button",{name:"새 세션 시작"}).click();
        await session("team/app#7");
        assert.deepEqual(await running(),[["started","running"]]);

        // Sessions that the user archived are never removed by CCC, so there is no room for another one.
        const list = async () => (await server.api("sessionList",{project})).sessions.filter(s => s.source !== "external");
        // The watch looks every 30 seconds. Its last new issue would otherwise start a session between the shells.
        await until(async () => (await server.api("integrationState")).records.some(r => r.key === "AB-21" && r.state === "started"),"start by the watch");
        // Without its watches CCC starts no further issue in between.
        for (const {id,connection,query,everySeconds,autoStart} of (await server.api("integrationState")).watches)
            await server.api("integrationWatchSave",{id,connection,query,everySeconds,autoStart,enabled:false});
        await until(async () => {
            const open = (await list()).filter(s => s.state === "running"), {records} = await server.api("integrationState");
            for (const s of open) await close(s.id);
            return !open.length && !records.some(r => r.state === "starting" || r.state === "waiting" && r.reason === "limit");
        },"no session runs or is about to start");
        const client = randomUUID();
        async function fill() {
            const {id} = await server.api("sessionStart",{project,environment:"local",runtime:"shell",requestId:randomUUID(),client,cols:80,rows:24});
            await server.api("sessionInput",{project,id,client,data:"exit\r"});
            await until(async () => (await list()).find(s => s.id === id).state === "exited","end of a shell");
            await server.api("sessionComplete",{project,id,completed:true});
        }
        for (let n = 0; n < 16; n++) await fill();
        await assert.rejects(fill(),{code:"history-full"});
        await panel.getByLabel(/^조건/).first().selectOption({index:0});
        tracker.issues.push(issue(61));
        await press("조회");
        await item("AB-61").getByRole("button",{name:/^(시작|다시 확인)$/}).first().click();
        await item("AB-61").getByText("이 프로젝트의 세션 기록이 가득 찼습니다. 보관한 세션 중 필요 없는 세션을 제거하세요.").waitFor({timeout:120000});
        await item("AB-61").getByText("준비 대기").waitFor();
        await shot("history-full");
        assert.equal((await server.api("inboxList")).notices.filter(n => n.state === "open" && n.text.includes("세션 기록이 가득")).length,1);
        await close((await list())[0].id);
        await item("AB-61").getByRole("button",{name:"다시 확인"}).click();
        await session("AB-61");
        assert.equal((await server.api("integrationState")).records.find(r => r.key === "AB-61").state,"started");
        await until(async () => !(await server.api("inboxList")).notices.some(n => n.state === "open" && n.text.includes("세션 기록이 가득")),"the notice about the full history ends");

        // The repository panel names the entry that uses the connection.
        await item("AB-61").getByRole("button",{name:"세션 열기"}).click();
        await panel.waitFor({state:"hidden"});
        const tools = p.getByRole("navigation",{name:"세션 도구"});
        await tools.getByRole("button",{name:"더보기"}).click();
        await tools.getByRole("button",{name:"저장소",exact:true}).click();
        const repos = p.locator(".repos"), services = repos.getByLabel("서비스에서 찾기");
        await repos.getByRole("button",{name:"원격 저장소 추가"}).click();
        await services.locator("option",{hasText:"Forge (연동)"}).waitFor({state:"attached"});
        await services.selectOption({label:"Forge (연동)"});
        await repos.getByRole("button",{name:"찾기"}).click();
        await repos.getByRole("button",{name:"team/forge-app"}).waitFor();
        await shot("repositories");
        await open();

        // No rule of another panel may name one of our classes, now that all their styles are loaded.
        const foreign = await p.evaluate(() => {
            // The shared parts are the same everywhere.
            const own = [...new Set([...document.querySelectorAll(".ccc-integrations [class]")].flatMap(e => [...e.classList]))].filter(c => c.startsWith("ig-")), found = [];
            const read = rules => { for (const r of rules) { if (r.cssRules?.length) read(r.cssRules); if (r.selectorText && !/^\.(ccc-integrations|ig-)/.test(r.selectorText)) for (const c of own) if (new RegExp("\\." + c + "(?![\\w-])").test(r.selectorText)) found.push(c + " in " + r.selectorText); } };
            for (const sheet of [...document.styleSheets,...document.adoptedStyleSheets]) read(sheet.cssRules);
            return found;
        });
        assert.deepEqual(foreign,[]);
        await p.setViewportSize({width:380,height:800});
        for (const name of ["이슈","솔루션 매핑","연결"]) {
            await tab(name);
            const [inner,outer] = await panel.evaluate(e => [e.scrollWidth,e.clientWidth]);
            assert(inner <= outer,name + " fits a narrow window: " + inner + " > " + outer);
        }
        await tab("솔루션 매핑");
        await press("GitLab 따로 정하기");
        assert.equal(await panel.getByLabel("GitLab 솔루션 필드").inputValue(),"milestone");
        await shot("fields");
        await tab("이슈");
        await shot("narrow");
        assert(!(await p.evaluate(() => document.body.innerHTML)).includes(token));
        // These were refused on purpose above.
        const wanted = /^(504 integrationMergeCreate \{"code":"unconfirmed"|400 integrationConnectionSave \{"code":"invalid")/;
        assert.deepEqual(errors.filter(e => !wanted.test(e)),[]);
        assert.equal((await server.api("integrationState")).connections.find(c => c.id === connection).token,true);
        pass("the panel connects, shows, maps, starts and links issues in the real page, also those of an extension");
    } catch (error) {
        // What CCC knew and what the page showed when it failed.
        const p = browser.contexts()[0]?.pages()[0], {records} = await server.api("integrationState"), {sessions} = await server.api("sessionList",{project});
        await p?.screenshot({path:join(process.env.SHOTS ?? home,"integration-failed.png")});
        console.error("records",records.map(r => [r.key,r.state,r.reason,r.main,r.text].join(" ")));
        console.error("sessions",sessions.map(s => [s.title,s.state,s.completed ? "archived" : ""].join(" ")));
        console.error("shown",await p?.locator(".ccc-integrations").innerText({timeout:1000}).catch(() => "no panel"));
        throw error;
    } finally { await browser.close(); }
}
