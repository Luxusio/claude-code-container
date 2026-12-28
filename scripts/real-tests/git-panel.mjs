// The Git panel in real Chromium against a real server and real Git, in a temporary HOME.
// Only the page around the panel is a stand-in. Nothing contacts an outside service.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/git-panel.mjs [picture folder]
import { pickFrom, valueOf } from "./pick.cjs";
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild-wasm";
import { pageStyles } from "../lib/page-styles.mjs";
import { turnOn, writeKit } from "./plugin-kit.cjs";
import { trialHome } from "./trial-home.cjs";

const { chromium } = createRequire(import.meta.url)(process.env.PW ?? "playwright-core");
const pictures = process.argv[2], home = realpathSync(mkdtempSync("/tmp/ccc-gp-"));
const env = {...trialHome(home),CCC_PROGRAM_FOLDERS:"given",PATH:"/usr/bin:/bin:/usr/sbin:/sbin",SHELL:"/bin/sh",LANG:"en_US.UTF-8",CCC_DEVICE_BROKER_AUTO_START:"0",GIT_CONFIG_GLOBAL:join(home,"gitconfig"),GIT_CONFIG_NOSYSTEM:"1"};
writeFileSync(env.GIT_CONFIG_GLOBAL,"[user]\n\tname = 김 개발\n\temail = dev@example.org\n[init]\n\tdefaultBranch = main\n");
const folder = name => { mkdirSync(join(home,name),{recursive:true}); return join(home,name); };
const gitIn = cwd => (...args) => execFileSync("git",args,{cwd,env,encoding:"utf8",stdio:["ignore","pipe","pipe"],maxBuffer:1 << 28}).trimEnd();
async function until(check, what, timeout = 70000) {
    for (const end = Date.now() + timeout; Date.now() < end; await delay(40)) { const value = await check(); if (value) return value; }
    throw new Error("Timed out: " + what);
}

let server;
/** As if the user had read and allowed the hooks. */
async function allowGit(project) {
    const {untrusted} = await api("gitStatus",{project});
    if (untrusted) await api("gitTrust",{project,id:untrusted.id});
}
async function serve(cwd) {
    const child = spawn(process.execPath,[join(process.cwd(),"dist/index.js"),"agent","serve"],{cwd,env,stdio:["ignore","pipe","pipe"]});
    let text = "";
    child.stdout.on("data",c => { text += c; }); child.stderr.on("data",c => { text += c; });
    const url = await until(() => { if (child.exitCode) throw new Error(text); return /http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/.exec(text)?.[0]; },"server");
    server = {child,url};
}
const end = async signal => { const closed = once(server.child,"exit"); server.child.kill(signal); await closed; };
const forward = body => fetch(server.url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(server.url).origin},body});
async function api(action, params) {
    const response = await forward(JSON.stringify({action,...params})), value = await response.json();
    if (response.status !== 200) throw Object.assign(new Error(action + " " + value.code),value);
    return value;
}

const bundle = async minify => (await build({stdin:{contents:`import "./web/ui/tokens/tokens.css"; import {mount} from "./web/git/panel"; import {RequestError} from "./web/app/contract"; window.start = (scope) => {
    const root = document.querySelector("#panel"); let after = 0, alive = true; const listeners = new Set(); window.calls = [];
    const request = async (action,params,signal) => { window.calls.push(action); let r, v;
        try { r = await fetch("/api",{method:"POST",body:JSON.stringify({action,...params}),signal}); v = await r.json(); }
        catch { throw signal?.aborted ? new RequestError("aborted","") : new RequestError("unconfirmed","연결이 끊겼습니다.",undefined,{kind:"unsure",action}); }
        if (!r.ok) throw new RequestError(v.code,v.message,v.details,{...v,action}); return v; };
    (async () => { while (alive) try { const r = await (await fetch("/api",{method:"POST",body:JSON.stringify({action:"eventList",after,wait:5000})})).json(); if (r.sequence === undefined) throw 0; after = r.sequence; if (r.events.length || r.gap) for (const l of listeners) { const e = r.events.filter(e => l.types.includes(e.type)); if (e.length || r.gap) l.handle(e,r.gap); } } catch { await new Promise(r => setTimeout(r,200)); } })();
    // The panel is always in front of the user here. What the page says otherwise is checked by git-faults.cjs.
    const app = {request,change:async ({run}) => ({value:await run(request),told:false}),onEvents(types,handle) { const l = {types,handle}; listeners.add(l); return () => listeners.delete(l); },open() {},select(s) { window.selected = s; },say() {},confirm:async q => window.confirm(q.text)};
    window.panel = mount(root,app,scope); window.panel.setVisible(true); };`,resolveDir:process.cwd(),loader:"ts"},bundle:true,format:"esm",target:"es2022",write:false,minify,plugins:[pageStyles]})).outputFiles[0].text;
const script = await bundle(false);
console.log("  panel, minified",Math.round((await bundle(true)).length / 1024) + " KiB");
const page0 = `<!doctype html><meta charset=utf-8><style>*{box-sizing:border-box}html,body{margin:0;height:100%;background:#111}#panel{height:100vh;width:100%}</style><div id=panel></div><script type=module src=/s.js></script>`;
const front = createServer(async (req,res) => {
    if (req.url === "/api") {
        let body = ""; for await (const c of req) body += c;
        try { const r = await forward(body); res.writeHead(r.status,{"Content-Type":"application/json"}).end(await r.text()); } catch { res.destroy(); }
    } else if (req.url === "/s.js") res.writeHead(200,{"Content-Type":"text/javascript"}).end(script); else res.writeHead(200,{"Content-Type":"text/html"}).end(page0);
}).listen(0,"127.0.0.1");
await once(front,"listening");

let browser, page;
const errors = [];
const shot = async name => { if (pictures) await page.screenshot({path:join(pictures,name + ".png")}); };
const text = name => page.getByRole("button",{name,exact:true});
const history = async name => { await page.locator(".git-modes").getByRole("tab",{name}).click(); };
const sheet = () => page.locator(".git-sheet");
const row = name => page.locator(".git-work .git-row",{hasText:name});
async function open(scope, width = 1400, height = 860) {
    await page.setViewportSize({width,height});
    await page.goto(`http://127.0.0.1:${front.address().port}/`);
    await page.waitForFunction(() => window.start);
    await page.evaluate(s => window.start(s),scope);
}

const steps = {
    async "daily work: lines, a commit held back, conflict over a server change, rebase, worktree"() {
        const root = folder("app"), git = gitIn(root), put = (n,v) => writeFileSync(join(root,n),v);
        git("init","-q"); put("login.ts",Array.from({length:30},(_,i) => "줄 " + i).join("\n") + "\n"); git("add","."); git("commit","-qm","처음 버전");
        git("switch","-qc","feature/login"); put("login.ts",readFileSync(join(root,"login.ts"),"utf8").replace("줄 5","로그인 5")); git("commit","-qam","로그인 추가"); git("switch","-q","main");
        await serve(root);
        const project = (await api("projectList",{})).projects[0].id;
        await open({project,session:randomUUID()});
        await page.locator(".git-graph .subject",{hasText:"처음 버전"}).waitFor();
        put("login.ts",readFileSync(join(root,"login.ts"),"utf8").replace("줄 5","메인 5").replace("줄 25\n","줄 25\n추가 A\n추가 B\n"));
        // The panel notices the change by itself.
        await row("login.ts").first().click();
        await page.locator(".git-code .plus",{hasText:"추가 A"}).locator(".gutter").click();
        await shot("wide-diff");
        await text("선택한 1줄 스테이징").click();
        await until(() => git("diff","--cached").includes("+추가 A"),"staged line");
        assert(!git("diff","--cached").includes("추가 B") && !git("diff","--cached").includes("메인 5"));
        await page.locator(".git-commit textarea").fill("한 줄만 커밋");
        await text(/커밋…$/).click();
        await sheet().getByText("커밋할 파일 1").waitFor();
        put("AI.txt","AI\n"); git("add","AI.txt"); // another program, after the user looked
        await sheet().getByRole("button",{name:"커밋",exact:true}).click();
        await sheet().getByText("새로 포함됨 A AI.txt").waitFor();
        await shot("commit-changed");
        assert.equal(git("rev-list","--count","HEAD"),"1");
        git("rm","-q","--cached","AI.txt");
        await sheet().getByRole("button",{name:"커밋",exact:true}).click();
        await sheet().getByText("빠짐 A AI.txt").waitFor();
        await sheet().getByRole("button",{name:"커밋",exact:true}).click();
        await sheet().waitFor({state:"detached"});
        assert.equal(git("show","--format=%s","--name-only"),"한 줄만 커밋\n\nlogin.ts");
        await page.locator(".git-graph .subject",{hasText:"한 줄만 커밋"}).waitFor();
        assert.equal(await page.locator(".git-commit textarea").inputValue(),"");
        assert(git("diff").includes("추가 B"),"the rest stays in the working file");
        console.log("  staged one line, held back a commit twice, committed one file");

        rmSync(join(root,"AI.txt")); git("commit","-qam","나머지");
        const branch = page.locator(".git-refs .git-row",{hasText:"feature/login"}); await branch.hover(); await branch.getByRole("button",{name:"메뉴"}).click();
        await page.getByRole("menuitem",{name:"main에 병합"}).click();
        await sheet().getByText("충돌이 예상되는 파일: login.ts").waitFor(); await shot("merge-preview");
        await sheet().getByRole("button",{name:"병합",exact:true}).click();
        await page.getByText("병합 진행 중").waitFor();
        await end("SIGKILL"); await serve(root); await page.reload(); await page.waitForFunction(() => window.start); await page.evaluate(s => window.start(s),{project});
        await page.getByText("병합 진행 중").waitFor();
        await row("login.ts").click();
        await page.locator(".git-conflict").getByRole("button",{name:"아래쪽 사용"}).click(); await shot("conflict");
        await text("이 내용으로 해결").click();
        await until(() => git("ls-files","-u") === "","resolved");
        await page.locator(".git-op").getByRole("button",{name:"계속"}).click(); await sheet().getByRole("button",{name:"계속"}).click();
        await until(() => git("log","-1","--format=%P").includes(" "),"merge commit");
        assert(readFileSync(join(root,"login.ts"),"utf8").includes("로그인 5"));
        console.log("  merge conflict, server killed, resolved and continued on a new server");

        git("switch","-qc","topic","HEAD^1"); put("login.ts",readFileSync(join(root,"login.ts"),"utf8").replace("메인 5","토픽 5")); git("commit","-qam","토픽"); const tip = git("rev-parse","HEAD");
        for (const way of ["중단","계속"]) {
            const main = page.locator(".git-refs .git-row",{hasText:/^main/});
            // The list may move under the mouse while it learns about the commands of the terminal.
            await until(async () => {
                await main.hover();
                return main.getByRole("button",{name:"메뉴"}).click({timeout:2000}).then(() => true,() => false);
            },"menu of the branch");
            await page.getByRole("menuitem",{name:/이 위로 rebase/}).click(); await sheet().getByText("다시 적용할 커밋 1").waitFor(); if (way === "중단") await shot("rebase-preview");
            await sheet().getByRole("button",{name:"Rebase",exact:true}).click(); await page.getByText("Rebase 진행 중").waitFor();
            await end("SIGTERM"); await serve(root); await page.reload(); await page.waitForFunction(() => window.start); await page.evaluate(s => window.start(s),{project}); await page.getByText("Rebase 진행 중").waitFor();
            if (way === "계속") { await row("login.ts").click(); await page.locator(".git-side,.side",{hasText:"내 커밋"}).getByRole("button",{name:"이쪽 전체 사용"}).click(); await until(() => git("ls-files","-u") === "","resolved"); }
            await page.locator(".git-op").getByRole("button",{name:way}).click(); await sheet().getByRole("button",{name:way}).click(); await sheet().waitFor({state:"detached"});
            await until(() => !existsSync(join(root,".git/rebase-merge")),"rebase over");
            assert.equal(git("branch","--show-current"),"topic"); if (way === "중단") assert.equal(git("rev-parse","HEAD"),tip); else assert.equal(git("rev-parse","HEAD^"),git("rev-parse","main"));
        }
        console.log("  rebase conflict aborted and, separately, continued, each after a server change");

        // The answer of a commit is lost because the server dies while a hook runs. Git goes on, nobody commits again.
        const hold = join(home,"hold"), begun = join(home,"begun"); writeFileSync(hold,"");
        put("late.txt","x"); git("add","late.txt"); writeFileSync(join(root,".git/hooks/pre-commit"),`#!/bin/sh\n: > ${begun}\nwhile [ -e ${hold} ]; do sleep .1; done\n`); chmodSync(join(root,".git/hooks/pre-commit"),0o755); await allowGit(project);
        const count = Number(git("rev-list","--count","HEAD")), requestId = randomUUID(), request = {kind:"commit",message:"늦은 커밋"};
        const {ids} = await api("gitPreview",{project,request}), sent = api("gitRun",{project,request,requestId,seen:ids}).catch(() => "lost");
        await until(() => existsSync(begun),"the hook runs"); await end("SIGKILL"); assert.equal(await sent,"lost"); await serve(root);
        assert.equal((await api("gitRun",{project,request,requestId,seen:ids}).catch(e => e)).code,"unconfirmed","still running: nobody can tell"); rmSync(hold);
        await until(() => Number(git("rev-list","--count","HEAD")) === count + 1,"commit of the surviving Git");
        assert.equal((await api("gitRun",{project,request,requestId,seen:ids})).head,git("rev-parse","HEAD")); assert.equal(Number(git("rev-list","--count","HEAD")),count + 1);
        rmSync(join(root,".git/hooks/pre-commit"));
        console.log("  server killed during a hook: committed once, answer found again");

        await page.reload(); await page.waitForFunction(() => window.start); await page.evaluate(s => window.start(s),{project});
        await page.locator(".git-graph .changes").waitFor(); await page.locator(".git-graph .git-row",{hasText:"늦은 커밋"}).click({button:"right"});
        await page.getByRole("menuitem",{name:"새 작업 사본에서 열기"}).click(); await sheet().locator("input").fill("work/tree"); await sheet().getByText("app--work-tree",{exact:false}).waitFor(); await sheet().getByRole("button",{name:"만들기"}).click();
        const copy = join(home,"app--work-tree"); await until(() => existsSync(copy),"worktree"); await page.locator(".git-refs .git-row",{hasText:"app--work-tree"}).waitFor();
        writeFileSync(join(copy,"unsaved"),"keep");
        const tree = async () => { const r = page.locator(".git-refs .git-row",{hasText:"app--work-tree"}); await r.hover(); await r.getByRole("button",{name:"메뉴"}).click(); await page.getByRole("menuitem",{name:"제거"}).click(); };
        await tree(); await sheet().getByText("커밋하지 않은 변경 1개").waitFor(); assert(await sheet().getByRole("button",{name:"제거"}).isDisabled()); await shot("worktree-refused"); await sheet().getByRole("button",{name:"닫기"}).click();
        // The repositories panel opens the Git panel for one folder.
        const connected = (await api("projectList",{})).projects[0].checkouts, other = connected.find(c => c.path === copy).id, own = connected.find(c => c.path === root).id;
        await page.evaluate(s => window.panel.setScope(s),{project,checkout:other}); await page.locator(".git-bar .git-branch",{hasText:"work/tree"}).waitFor(); await row("unsaved").waitFor();
        assert.equal(await valueOf(page.locator(".git-bar .ui-select").first()),other); await page.evaluate(s => window.panel.setScope(s),{project,checkout:own}); await page.locator(".git-bar .git-branch",{hasText:"topic"}).waitFor();
        await page.locator(".git-refs .git-row",{hasText:"app--work-tree"}).waitFor();
        rmSync(join(copy,"unsaved")); await tree(); await sheet().getByRole("button",{name:"제거"}).click(); await until(() => !existsSync(copy),"removed");
        console.log("  worktree created and connected, removal refused with a new file, then removed");

        // A command of a plugin, for two commits that were selected in the graph.
        const tools = folder("tools");
        writeKit(tools,{name:"test.git",title:"Git tools",provides:["gitActions"],main:`export function activate(c) { c.register("gitActions",{id:"list",title:"커밋 검사",target:"commit",effect:"write",run:async t => ({text:"검사:" + t.commits.join(",") + ":" + t.path})}); }`});
        await turnOn(api,tools); await until(async () => (await api("pluginContributed",{kinds:["gitActions"]})).contributions.gitActions.length,"plugin command");
        const [upper,lower] = [page.locator(".git-graph .git-row",{hasText:"늦은 커밋"}),page.locator(".git-graph .git-row",{hasText:"나머지"})]; await delay(500); await upper.click(); await lower.click({modifiers:["ControlOrMeta"]});
        await page.getByText(/^비교 /).waitFor(); await lower.click({button:"right"}); await page.getByRole("menuitem",{name:"커밋 검사 (커밋 2개)"}).click();
        await page.locator(".git-notice pre",{hasText:"검사:" + git("rev-parse","HEAD") + "," + git("log","-1","--format=%H","--grep=나머지","main")}).waitFor();
        console.log("  two commits compared and handed to a real plugin command");

        // Keyboard only, in a narrow side panel.
        put("late.txt","y\n"); await open({project},380,760);
        await row("late.txt").waitFor(); await page.locator(".git-work .git-list").focus(); await page.keyboard.press("ArrowDown"); await page.keyboard.press("Enter");
        await page.locator(".git-code .plus").waitFor(); await shot("narrow-work"); await page.locator(".git-work .git-list").focus(); await page.keyboard.press("Space"); await until(() => git("diff","--cached","--name-only") === "late.txt","staged by key");
        await page.getByRole("tab",{name:"기록"}).click(); await page.locator(".git-graph").focus(); await page.keyboard.press("ArrowDown"); await page.keyboard.press("ArrowDown"); await delay(400); await shot("narrow-graph");
        assert(await page.locator(".git-graph").isVisible(),"arrow keys stay in the graph"); await page.keyboard.press("Enter"); await page.locator(".git-detail").waitFor({state:"visible"});
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth),380);
        await page.evaluate(() => window.panel.setVisible(false)); await delay(300); const calls = await page.evaluate(() => window.calls.length); put("late.txt","z\n"); await delay(4500);
        assert.equal(await page.evaluate(() => window.calls.length),calls,"a hidden panel asks nothing");
        await page.evaluate(() => window.panel.dispose()); assert.equal(await page.locator("#panel > *").count(),0);
        console.log("  keyboard in 380 px, silent while hidden");
        await end("SIGTERM");
    },
    async "remote, recovery, stash, recorded points"() {
        const root = folder("remote/app"), bare = folder("remote/원본.git"), other = join(home,"remote/other"), git = gitIn(root), put = (n,v) => writeFileSync(join(root,n),v);
        gitIn(bare)("init","-q","--bare"); git("init","-q"); git("remote","add","origin",bare); put("a.txt","1\n"); git("add","."); git("commit","-qm","첫 커밋");
        await serve(root);
        const project = (await api("projectList",{})).projects.find(p => p.checkouts[0].path === root).id;
        const client = randomUUID(), session = await api("sessionStart",{project,environment:"local",runtime:"shell",client,requestId:randomUUID(),cols:80,rows:24});
        await open({project,session:session.id});
        await until(() => text("Push").isEnabled(),"remote known"); await text("Push").click(); await sheet().getByText("없음 (새 브랜치)").waitFor(); await sheet().getByRole("button",{name:"Push",exact:true}).click(); await sheet().waitFor({state:"detached"});
        assert.equal(gitIn(bare)("rev-parse","main"),git("rev-parse","HEAD")); await page.locator(".git-bar").getByText("↑0 ↓0").waitFor();
        gitIn(home)("clone","-q",bare,other); const mate = gitIn(other); mate("commit","-q","--allow-empty","-m","동료 커밋"); mate("push","-q"); put("a.txt","2\n"); git("commit","-qam","내 커밋"); await page.locator(".git-bar").getByText("↑1 ↓0").waitFor();
        await text("Pull").click(); await sheet().getByText("공통 조상").waitFor(); await pickFrom(sheet().locator(".ui-select"),"rebase"); await sheet().getByText("다시 적용할 커밋 1").waitFor(); await sheet().getByRole("button",{name:"적용"}).click(); await sheet().waitFor({state:"detached"});
        await page.locator(".git-bar").getByText("↑1 ↓0").waitFor(); await text("Push").click(); await page.getByText("커밋 1개를 origin/main에 보냈습니다.").waitFor(); assert.equal(await sheet().count(),0,"nothing to ask"); assert.equal(gitIn(bare)("log","--format=%s","main"),"내 커밋\n동료 커밋\n첫 커밋");
        git("commit","-q","--amend","-m","고친 커밋"); await page.locator(".git-bar").getByText("↑1 ↓1").waitFor(); await text("Push").click(); const both = page.getByRole("dialog",{name:"원격에 새 커밋이 있습니다"}); await pickFrom(both.locator(".ui-select"),"replace"); await both.getByRole("button",{name:"계속"}).click(); await sheet().getByText("사라지는 커밋 1").waitFor(); assert(await sheet().getByRole("button",{name:"Push",exact:true}).isDisabled()); await shot("push-rewrite");
        await sheet().getByText(/이력을 다시 씁니다/).click(); await sheet().getByRole("button",{name:"Push",exact:true}).click(); await sheet().waitFor({state:"detached"}); assert.equal(gitIn(bare)("log","-1","--format=%s","main"),"고친 커밋");
        console.log("  pushed, pulled with rebase, rewrote the remote only after an extra confirmation");

        git("commit","-q","--allow-empty","-m","사라질 커밋"); const lost = git("rev-parse","HEAD"); git("reset","-q","--hard","HEAD^"); await history("복구"); await page.locator(".git-card",{hasText:"어느 브랜치에도 없음"}).getByText("사라질 커밋",{exact:true}).waitFor(); await shot("recovery");
        await page.locator(".git-card",{hasText:"어느 브랜치에도 없음"}).first().getByRole("button",{name:"새 브랜치로 되살리기"}).click(); await sheet().locator("input").first().fill("살린-브랜치"); await sheet().getByRole("button",{name:"만들기"}).click(); await sheet().waitFor({state:"detached"}); await until(() => git("branch","--list","살린-브랜치") !== "","branch"); assert.equal(git("rev-parse","살린-브랜치"),lost);
        put("a.txt","보관\n"); await row("a.txt").waitFor(); await text("Stash…").click(); await sheet().locator("input").first().fill("잠깐"); await sheet().getByRole("button",{name:"Stash"}).click(); await sheet().waitFor({state:"detached"}); assert.equal(readFileSync(join(root,"a.txt"),"utf8"),"2\n");
        await page.locator(".git-pad .git-line",{hasText:"잠깐"}).getByRole("button").click(); await page.getByRole("menuitem",{name:"적용 (stash는 유지)"}).click(); await sheet().getByRole("button",{name:"적용"}).click(); await sheet().waitFor({state:"detached"}); assert.equal(readFileSync(join(root,"a.txt"),"utf8"),"보관\n");
        await text("시점 기록").click(); const point = page.locator("dialog[open]"); await point.getByText("되돌릴 수 없습니다",{exact:false}).waitFor(); await point.locator("input").fill("수정 전"); await point.getByRole("button",{name:"기록",exact:true}).click();
        await page.locator(".git-card",{hasText:"수정 전"}).getByText("커밋하지 않은 파일 1개 (복원 불가)").waitFor(); await shot("points");
        await row("a.txt").first().click(); await text("나란히").click(); await page.locator(".git-code.split .plus",{hasText:"보관"}).waitFor(); await shot("split");
        await api("sessionStop",{project,id:session.id,client}); await end("SIGTERM");
        console.log("  lost commit back as a branch, stash kept and applied, point recorded, side by side");
    },
    async "protection: new content, lost work, two remotes, typed text, surviving Git, commands of the repository"() {
        const root = folder("guard/app"), git = gitIn(root), put = (n,v) => writeFileSync(join(root,n),v), button = name => sheet().getByRole("button",{name,exact:true});
        git("init","-q"); put("a.txt","1\n"); git("add","."); git("commit","-qm","처음"); const first = git("rev-parse","HEAD");
        const remotes = ["origin","upstream"].map(name => { const bare = folder("guard/" + name); gitIn(bare)("init","-q","--bare"); git("remote","add",name,bare); git("push","-q",name,"main"); return gitIn(bare); });
        git("branch","-q","--set-upstream-to=origin/main"); await serve(root);
        const project = (await api("projectList",{})).projects.find(p => p.checkouts[0].path === root).id; await open({project});
        put("a.txt","mine\n"); git("add","a.txt"); await row("a.txt").waitFor(); await page.locator(".git-commit textarea").fill("내 커밋"); await text(/커밋…$/).click(); await sheet().getByText("커밋할 파일 1").waitFor();
        put("a.txt","AI REPLACED\n"); git("add","a.txt"); await button("커밋").click();
        await sheet().getByText("내용이 바뀜 M a.txt").waitFor(); await sheet().locator(".git-change .plus",{hasText:"AI REPLACED"}).waitFor(); await shot("content-changed"); assert.equal(git("rev-parse","HEAD"),first);
        await button("커밋").click(); await sheet().waitFor({state:"detached"}); assert.equal(git("show","HEAD:a.txt"),"AI REPLACED");
        console.log("  staged content replaced under an open sheet: named, shown, and only then committed");

        const news = remotes[1]("commit-tree","-p","main","-m","위쪽 커밋",remotes[1]("rev-parse","main^{tree}")); remotes[1]("update-ref","refs/heads/main",news);
        await text("Fetch").click(); await page.getByRole("menuitem",{name:"upstream"}).click(); await page.getByText("upstream의 브랜치를 새로 읽었습니다.").waitFor(); assert.equal(git("rev-parse","upstream/main"),news);
        console.log("  the second remote fetched from the menu");

        const copy = join(home,"guard/copy"); git("worktree","add","-q","-b","task",copy); gitIn(copy)("commit","-q","--allow-empty","-m","작업 결과"); const task = gitIn(copy)("rev-parse","HEAD"); git("worktree","remove",copy);
        const branch = page.locator(".git-refs .git-row",{hasText:"task"}); await branch.hover(); await branch.getByRole("button",{name:"메뉴"}).click(); await page.getByRole("menuitem",{name:"삭제"}).click(); await sheet().getByText("확인했습니다").click(); await button("삭제").click(); await page.getByText(task).waitFor();
        await page.locator(".git-notice").getByRole("button",{name:"닫기"}).click(); await history("복구"); await text("찾기").click(); const card = page.locator(".git-pad .git-pad .git-card",{hasText:"작업 결과"}); await card.waitFor(); await shot("lost"); await card.getByRole("button",{name:"내용 보기"}).click();
        await page.locator(".git-detail").getByRole("button",{name:"여기서 새 브랜치"}).click(); await sheet().locator("input").first().fill("되살린"); await button("만들기").click(); await sheet().waitFor({state:"detached"}); assert.equal(git("rev-parse","되살린"),task);
        console.log("  commit of a removed copy and deleted branch found and brought back");

        git("switch","-qc","side",first); put("a.txt","side\n"); git("commit","-qam","side"); git("switch","-q","main"); try { git("merge","side"); } catch { /* conflict */ }
        await page.getByText("병합 진행 중").waitFor(); await page.getByLabel("커밋 상세 닫기").click(); await row("a.txt").click(); await page.locator(".git-conflict textarea").fill("long careful hand resolution\n");
        page.removeAllListeners("dialog"); page.once("dialog",d => d.dismiss()); await text("이쪽 전체 사용").first().click(); await delay(500); assert.equal(await page.locator(".git-conflict textarea").inputValue(),"long careful hand resolution\n"); assert.notEqual(git("ls-files","-u"),"");
        page.on("dialog",d => d.accept()); await text("이쪽 전체 사용").first().click(); await page.locator(".git-returned pre",{hasText:"long careful hand resolution"}).waitFor(); assert.equal(git("ls-files","-u"),""); git("merge","--abort");
        console.log("  typed resolution asked about and kept for copying");

        git("switch","-qc","long",first); for (let i = 1; i <= 5; i++) { put("s" + i,"x"); git("add","."); git("commit","-qm","s" + i); }
        writeFileSync(join(root,".git/hooks/post-commit"),"#!/bin/sh\nsleep 1\n"); writeFileSync(join(root,".git/hooks/post-checkout"),"#!/bin/sh\nsleep 5\n"); for (const h of ["post-commit","post-checkout"]) chmodSync(join(root,".git/hooks",h),0o755); await allowGit(project);
        const request = {kind:"rebase",onto:"refs/heads/main"}, {ids} = await api("gitPreview",{project,request}), sent = api("gitRun",{project,request,requestId:randomUUID(),seen:ids}).catch(() => "lost");
        await delay(2000); await end("SIGKILL"); assert.equal(await sent,"lost"); await serve(root); assert.equal((await api("gitStatus",{project})).running,true);
        for (const kind of ["continue","skip","abort"]) assert.equal((await api("gitPreview",{project,request:{kind}})).blocked.code,"running");
        await page.getByText("Git 실행 중").waitFor(); assert.equal(await page.locator(".git-op").getByRole("button").count(),0); await shot("still-running");
        await until(async () => !(await api("gitStatus",{project})).running,"Git ended",40000); assert(!existsSync(join(root,".git/rebase-merge"))); assert.equal(git("log","--reverse","--format=%s","main..long"),"s1\ns2\ns3\ns4\ns5"); await page.locator(".git-op").waitFor({state:"hidden"});
        for (const h of ["post-commit","post-checkout"]) rmSync(join(root,".git/hooks",h));
        console.log("  server killed during a rebase: nothing offered until the surviving Git ended, history right");

        const proof = join(home,"guard/ran"); git("config","filter.x.clean","touch " + proof + "; cat"); writeFileSync(join(root,".git/info/attributes"),"* filter=x\n"); put("a.txt","neu\n");
        await page.getByText("확인 필요").waitFor(); await delay(3500); assert(!existsSync(proof),"polling runs nothing"); await shot("untrusted"); await text("내용 보기…").click(); await page.locator(".git-op").waitFor({state:"hidden"}); await until(() => existsSync(proof),"allowed");
        console.log("  a command in the configuration of the repository ran only after it was allowed");
        await end("SIGTERM");
    },
    async "keyboard: lists, menus, dialogs and reasons"() {
        const root = folder("keys/app"), git = gitIn(root), put = (n,v) => writeFileSync(join(root,n),v);
        git("init","-q"); put("a.txt","1\n"); git("add","."); git("commit","-qm","첫째"); git("commit","-q","--allow-empty","-m","둘째"); git("branch","side"); git("commit","-q","--allow-empty","-m","셋째");
        for (const n of ["a.txt","b.txt","c.txt"]) put(n,"neu\n");
        await serve(root);
        const project = (await api("projectList",{})).projects.find(p => p.checkouts[0].path === root).id;
        await open({project}); await row("c.txt").waitFor(); await page.locator(".git-graph .subject",{hasText:"첫째"}).waitFor();
        const list = page.locator(".git-work .git-list"), graph = page.locator(".git-graph"), press = async (...keys) => { for (const key of keys) await page.keyboard.press(key); };
        const focused = () => page.evaluate(() => document.activeElement.className), active = where => where.evaluate(e => document.getElementById(e.getAttribute("aria-activedescendant"))?.textContent ?? "");
        // A screen reader learns the line that the keys are on.
        await list.focus(); await press("End"); assert.match(await active(list),/스테이징됨 0/); await press("ArrowUp"); assert.match(await active(list),/c\.txt/); await press("ArrowUp"); assert.match(await active(list),/b\.txt/);
        // Staging draws the lines again and moves them. The keys still work on this list.
        await press("Space"); await until(() => git("diff","--cached","--name-only") === "b.txt","staged"); await page.locator(".git-group",{hasText:"스테이징됨 1"}).waitFor(); assert.match(await focused(),/git-list/);
        await page.locator(".git-group",{hasText:"스테이징 안 됨 2"}).getByRole("button").focus(); await press("Enter"); await until(() => git("diff","--cached","--name-only") === "a.txt\nb.txt\nc.txt","all staged"); await until(async () => /git-list/.test(await focused()),"the focus stays in the list although its button is gone");
        // Enter closes and opens a part, and what is below its line goes and comes back.
        await press("Home"); await until(async () => /스테이징 안 됨 0/.test(await active(list)),"on the first part"); await press("ArrowDown"); assert.match(await active(list),/스테이징됨 3/);
        await press("Enter"); await row("c.txt").waitFor({state:"detached"}); await press("Enter"); await row("c.txt").waitFor();
        // A menu opens on its first entry, moves with the arrows, and Escape leads back.
        await graph.focus(); await press("ArrowDown","ArrowDown"); await delay(400); await press("Shift+F10"); const entry = () => page.evaluate(() => document.activeElement.getAttribute("role") + " " + document.activeElement.textContent);
        await until(async () => await entry() === "menuitem 여기서 새 브랜치","menu"); await press("ArrowDown"); assert.equal(await entry(),"menuitem 새 작업 사본에서 열기"); await press("Escape"); await until(async () => /git-graph/.test(await focused()),"back in the graph");
        await graph.locator(".git-row",{hasText:"첫째"}).click({button:"right"}); await page.getByRole("menuitem",{name:"여기서 새 브랜치"}).waitFor(); await delay(300); assert(await page.getByRole("menuitem",{name:"여기서 새 브랜치"}).isVisible(),"a right click leaves the menu open"); await press("Escape");
        // A dialog begins in its first field, Enter runs it, Escape leaves without an effect and leads back.
        await graph.focus(); await press("Shift+F10"); await until(async () => /^menuitem/.test(await entry()),"menu"); await press("Enter"); await sheet().waitFor(); assert.equal(await page.evaluate(() => document.activeElement.tagName),"INPUT");
        await press("Enter"); await delay(300); assert(await sheet().isVisible(),"without a name nothing runs"); assert.match(await sheet().getByRole("button",{name:"만들기"}).getAttribute("aria-description"),/빈 칸/);
        await page.keyboard.type("keys"); await until(() => sheet().getByRole("button",{name:"만들기"}).isEnabled(),"looked at"); await press("Enter"); await sheet().waitFor({state:"detached"}); assert.equal(git("rev-parse","keys"),git("rev-parse","HEAD^"));
        // One thing that cannot be done says why, and is not left out of the way of the keys.
        await page.getByLabel("커밋 상세 닫기").focus(); await press("Enter"); assert.match(await focused(),/git-graph/); const commit = text("확인 후 커밋…"); assert.equal(await commit.getAttribute("aria-description"),"커밋 메시지를 입력하세요."); await commit.focus(); assert(await commit.evaluate(e => e === document.activeElement)); await press("Enter"); assert.equal(await sheet().count(),0);
        await page.locator(".git-commit textarea").fill("키로 커밋"); await commit.focus(); await press("Enter"); await sheet().waitFor(); await press("Escape"); await sheet().waitFor({state:"detached"}); assert(await commit.evaluate(e => e === document.activeElement),"back at the button"); assert.equal(git("log","-1","--format=%s"),"셋째");
        // Closing a commit while the history is read again does not select it once more.
        await graph.locator(".git-row",{hasText:"둘째"}).click(); await page.locator(".git-detail").waitFor();
        await page.route("**/api",async route => { if (route.request().postDataJSON().action === "gitGraph") await delay(1500); await route.continue(); });
        const asked = page.waitForRequest(r => r.url().endsWith("/api") && r.postDataJSON().action === "gitGraph"); git("tag","neu"); await asked; await page.getByLabel("커밋 상세 닫기").click(); await graph.locator('.ref.rest[data-tip~="neu"]').waitFor(); await page.unroute("**/api");
        assert.match(await graph.locator("[aria-selected=true]").textContent(),/작업 중인 변경/);
        await end("SIGTERM");
    },
    async "50000 commits: pages, stable lanes, scrolling, memory"() {
        const root = folder("large"), git = gitIn(root), total = 50000;
        git("init","-q");
        // Forty long-lived branches that are merged again and again.
        let input = "", mark = 0; const heads = [], lines = 40; const at = Math.floor(Date.now() / 1000) - total * 60;
        const commit = (ref,parents,name) => { mark++; input += `commit ${ref}\nmark :${mark}\ncommitter 개발자 <d@example.org> ${at + mark * 60} +0900\ndata ${Buffer.byteLength(name)}\n${name}\n${parents.map((p,i) => (i ? "merge :" : "from :") + p).join("\n")}${parents.length ? "\n" : ""}M 100644 inline f${mark % 100}\ndata 2\n${mark % 10}\n\n`; return mark; };
        heads[0] = commit("refs/heads/main",[],"시작");
        while (mark < total) { const l = 1 + mark % lines; if (!heads[l]) heads[l] = commit("refs/heads/b" + l,[heads[0]],"가지 " + l); else if (mark % 11 === 0) { heads[0] = commit("refs/heads/main",[heads[0],heads[l]],"병합 " + mark); heads[l] = undefined; } else heads[l] = commit("refs/heads/b" + l,[heads[l]],"변경 " + mark); }
        execFileSync("git",["fast-import","--quiet","--force"],{cwd:root,env,input,maxBuffer:1 << 28}); git("reset","-q","--hard","main");
        await serve(root);
        const project = (await api("projectList",{})).projects.find(p => p.checkouts[0].path === root).id;
        const timed = async work => { const t = performance.now(), value = await work(); return [Math.round(performance.now() - t),value]; };
        const rss = () => Math.round(Number(execFileSync("ps",["-o","rss=","-p",String(server.child.pid)],{encoding:"utf8"})) / 1024);
        const before = rss(), [first,one] = await timed(() => api("gitGraph",{project,from:0,count:200}));
        assert.equal(one.total,Number(git("rev-list","--count","--all"))); assert(one.total >= total);
        const next = [], pages = [one]; for (const from of [200,400,25000,49800]) { const [ms,p] = await timed(() => api("gitGraph",{project,graph:one.graph,from,count:200})); next.push(ms); pages.push(p); }
        // A line that leaves the last row of a page must arrive in the first row of the next one.
        for (const [a,b] of [[0,1],[1,2]]) { const x = pages[a].rows.at(-1), y = pages[b].rows[0]; assert.deepEqual([...new Set([...x.through,...x.out])].sort(),[...new Set([...y.through,...y.into])].sort()); }
        const again = await api("gitGraph",{project,from:300,count:200}); assert.deepEqual(again.rows.slice(100),pages[2].rows.slice(0,100),"same lanes however the page is cut");
        const [status] = await timed(() => api("gitStatus",{project})), after = rss();
        await end("SIGKILL"); await serve(root); const [cold,same] = await timed(() => api("gitGraph",{project,graph:one.graph,from:25000,count:200})); assert.equal(same.graph,one.graph); assert.deepEqual(same.rows,pages[3].rows);
        console.log(`  first page ${first} ms, later pages ${next.join("/")} ms, status ${status} ms, page 125 after a server change ${cold} ms, server ${before} -> ${after} MiB`);

        await open({project}); await page.locator(".git-graph .git-row").nth(10).waitFor(); await page.locator(".git-graph .subject",{hasText:/변경|병합/}).first().waitFor();
        const cdp = await page.context().newCDPSession(page), heap = async () => { await cdp.send("HeapProfiler.collectGarbage"); return Math.round((await cdp.send("Runtime.getHeapUsage")).usedSize / 104857.6) / 10; };
        const start = await heap(); await shot("large");
        const frames = await page.evaluate(async () => { const g = document.querySelector(".git-graph"), gaps = []; let last = performance.now(), most = 0; for (let i = 0; i < 400; i++) { g.scrollTop = g.scrollHeight * i / 400; await new Promise(requestAnimationFrame); const now = performance.now(); gaps.push(now - last); last = now; most = Math.max(most,g.querySelectorAll(".git-row").length); } gaps.sort((a,b) => a - b); return {median:gaps[200],p95:gaps[380],worst:gaps[399],most}; });
        await until(() => page.locator(".git-graph .loading").count().then(n => n === 0),"rows at the end");
        const finish = await heap(); assert(frames.most < 80,"only visible rows exist"); assert(finish < start + 25,"pages are dropped again");
        console.log(`  400 jumps over all commits: median ${frames.median.toFixed(1)} ms, p95 ${frames.p95.toFixed(1)} ms, worst ${frames.worst.toFixed(1)} ms, at most ${frames.most} rows, JS heap ${start} -> ${finish} MiB`);
        // New commits above keep the selected one selected and in view.
        await page.locator(".git-search,input[aria-label='커밋 찾기']").fill("변경 25001"); await page.keyboard.press("Enter"); await page.locator(".git-graph .git-row[aria-selected=true]",{hasText:"변경 25001"}).waitFor();
        git("commit","-q","--allow-empty","-m","방금 생긴 커밋"); await delay(6000); await page.locator(".git-graph .git-row[aria-selected=true]",{hasText:"변경 25001"}).waitFor(); await shot("large-selected");
        await end("SIGTERM");
    },
};
try {
    browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
    page = await browser.newPage(); await page.addInitScript(() => { if (window.top === window && location.protocol === "http:" && !localStorage.getItem("ccc-git-level")) localStorage.setItem("ccc-git-level","full"); }); page.setDefaultTimeout(Number(process.env.WAIT ?? 70000));
    page.on("pageerror",e => errors.push(e.message)); page.on("dialog",d => d.accept());
    for (const [name,run] of Object.entries(steps)) { if (process.env.ONLY && !name.includes(process.env.ONLY)) continue; await run(); assert.deepEqual(errors,[]); console.log("PASS " + name); }
} catch (error) { if (page) await shot("failure").catch(() => {}); console.error("FAIL",error.stack.replace(/\/[a-f0-9]{48}/g,"/[key]"),errors); process.exitCode = 1; }
finally {
    await browser?.close(); front.close(); front.closeAllConnections();
    // The owner of the terminals outlives the server, and writes into the folder until it is gone.
    const owner = join(home,".ccc/server/pty/owner.json");
    if (existsSync(owner)) {
        const {pid} = JSON.parse(readFileSync(owner,"utf8")).identity, alive = () => { try { return process.kill(pid,0); } catch { return false; } };
        if (alive()) process.kill(pid,"SIGTERM");
        for (let i = 0; i < 100 && alive(); i++) await delay(100);
    }
    if (server && server.child.exitCode === null && server.child.signalCode === null) server.child.kill("SIGKILL");
    rmSync(home,{recursive:true,force:true,maxRetries:20,retryDelay:200});
}
