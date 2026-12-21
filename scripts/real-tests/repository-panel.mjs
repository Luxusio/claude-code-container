// Real server, Git, shell and Chromium from a built checkout, in a temporary HOME. The remote is a local bare repository.
// Only the page around the panel is a stand-in: it passes requests to the server unchanged.
//   PW=<playwright-core> BIN=<chromium> [SHOT=<file.png>] node scripts/real-tests/repository-panel.mjs
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const {chromium} = createRequire(import.meta.url)(process.env.PW || "playwright-core");
const home = realpathSync(mkdtempSync("/tmp/ccc-r-")), at = (...p) => join(home,...p);
const env = {HOME:home,PATH:"/usr/bin:/bin:/usr/sbin:/sbin",SHELL:"/bin/sh",LANG:"en_US.UTF-8",GIT_CONFIG_NOSYSTEM:"1",CCC_DEVICE_BROKER_AUTO_START:"0"};
writeFileSync(at(".gitconfig"),"[user]\n name = T\n email = t@example.invalid\n[init]\n defaultBranch = main\n[commit]\n gpgSign = false\n");
const git = (cwd,...args) => execFileSync("git",args,{cwd,env,encoding:"utf8"}).trim();
const alive = pid => { try { process.kill(pid,0); return true; } catch { return false; } };
let server, browser, web;
async function serve(cwd) {
    server = spawn(process.execPath,[join(process.cwd(),"dist/index.js"),"agent","serve"],{cwd,env,stdio:["ignore","pipe","pipe"]});
    let text = "";
    for (const stream of [server.stdout,server.stderr]) stream.on("data",chunk => { text += chunk; });
    for (let i = 0; i < 200; i++, await delay(50)) { const url = /http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/.exec(text)?.[0]; if (url) return url; }
    throw new Error(text);
}
try {
    for (const name of ["work","origin"]) { mkdirSync(at(name));git(at(name),"init","-q");writeFileSync(at(name,"a.txt"),"one\n");git(at(name),"add",".");git(at(name),"commit","-qm","first"); }
    git(at("origin"),"branch","develop");git(home,"clone","-q","--bare",at("origin"),at("service.git"));
    writeFileSync(at("work/a.txt"),"mine\n");
    let url = await serve(at("work"));
    const post = body => fetch(url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(url).origin},body:JSON.stringify(body)});
    const api = async (action,params = {}) => { const r = await post({action,...params}), value = await r.json(); if (!r.ok) throw Object.assign(new Error(JSON.stringify(value)),value); return value; };
    const project = (await api("projectList")).projects[0].id;
    const original = name => at(".ccc/repositories",readdirSync(at(".ccc/repositories")).find(n => existsSync(at(".ccc/repositories",n,name))),name);

    execFileSync(process.execPath,["node_modules/esbuild-wasm/bin/esbuild","web/repositories/panel.ts","--bundle","--format=esm","--target=es2022","--outfile=" + at("panel.js")],{stdio:"pipe"});
    const html = `<!doctype html><meta charset=utf-8><style>:root{color-scheme:dark}body{margin:0;height:100vh;background:#19191a;color:#d9d9dd;font-family:system-ui}#p{height:100vh}</style><div id=p></div><script type=module>
import {mount} from "/panel.js";
window.asked=[];window.opened=[];
const app={async request(action,params){const r=await fetch("/api",{method:"POST",body:JSON.stringify({action,...params})});const v=await r.json();if(!r.ok)throw Object.assign(new window.Refused(v.message),v);return v},
onEvents(){return()=>{}},open(...a){opened.push(a)},select(){},say(){},async confirm(q){asked.push(q);return true}};
window.panel=mount(document.getElementById("p"),app,{project:${JSON.stringify(project)}});panel.setVisible(true);</script>`;
    // RequestError is part of the page contract. The bundle has its own copy, so the harness hands that one out.
    const code = readFileSync(at("panel.js"),"utf8") + "\nwindow.Refused = class extends RequestError { constructor(m) { super(\"\",m); } };\n";
    web = createServer((req,res) => {
        if (req.url === "/panel.js") return res.writeHead(200,{"Content-Type":"text/javascript"}).end(code);
        if (req.method !== "POST") return res.writeHead(200,{"Content-Type":"text/html"}).end(html);
        let body = "";
        req.on("data",c => { body += c; }).on("end",() => post(JSON.parse(body)).then(async r => res.writeHead(r.status,{"Content-Type":"application/json"}).end(await r.text())));
    }).listen(0,"127.0.0.1");
    await once(web,"listening");
    browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
    const page = await browser.newPage({viewport:{width:460,height:1000}});
    const errors = [];
    page.on("pageerror",e => errors.push(e.message));
    page.setDefaultTimeout(15000);
    await page.goto("http://127.0.0.1:" + web.address().port);
    const status = text => page.locator(".status").getByText(text).waitFor();
    const section = name => page.locator(".repos section").filter({has:page.locator("h3",{hasText:new RegExp("^" + name + "$")})});
    await section("work").getByText("변경 1").waitFor();

    await page.getByLabel("저장소 주소").fill("ext::sh -c id");
    await page.getByRole("button",{name:"추가",exact:true}).click();
    await status(/저장소 주소를 확인하세요/);
    await page.getByLabel("저장소 주소").fill("file://" + at("service.git"));
    await page.getByRole("button",{name:"추가",exact:true}).click();
    await status(/service 저장소를 추가했습니다/);
    await section("service").getByText("CCC 관리").waitFor();

    await section("service").getByRole("button",{name:"따로 작업"}).click();
    await page.getByLabel("기준 브랜치 또는 커밋").fill("develop");
    await page.getByLabel("새 브랜치 이름").fill("feature/login");
    await page.getByRole("button",{name:"작업 사본 만들기"}).click();
    await status(/feature\/login 브랜치로 만들었습니다/);
    const row = section("service").locator(".folder").filter({hasText:"feature/login"});
    await row.getByText(/기준 origin\/develop/).waitFor();
    assert.equal(git(at("work"),"worktree","list").split("\n").length,1,"the user's repository got no worktree");
    assert.equal(readFileSync(at("work/a.txt"),"utf8"),"mine\n");

    // Something outside CCC is in the way for a moment. The same button works once it is gone.
    const lock = join(git(original("service"),"rev-parse","--path-format=absolute","--git-common-dir"),"refs/heads/retry.lock");
    const fork = async (name,base = "") => {
        await section("service").getByRole("button",{name:"따로 작업"}).click();
        await page.getByLabel("기준 브랜치 또는 커밋").fill(base);
        await page.getByLabel("새 브랜치 이름").fill(name);
        await page.getByRole("button",{name:"작업 사본 만들기"}).click();
    };
    writeFileSync(lock,"");
    await fork("retry");
    await status(/Git이 작업을 끝내지 못했습니다.*retry/);
    rmSync(lock);
    await page.getByRole("button",{name:"작업 사본 만들기"}).click();
    await status(/retry 브랜치로 만들었습니다/);
    // Without the remote the last known commit is offered, not taken.
    renameSync(at("service.git"),at("away.git"));
    await fork("offline","develop");
    await status(/원격 저장소를 읽을 수 없습니다/);
    await page.getByRole("button",{name:/마지막으로 받은 origin\/develop/}).click();
    await status(/offline 브랜치로 만들었습니다/);
    renameSync(at("away.git"),at("service.git"));

    // A real shell in the copy, chosen by checkout ID.
    const {folders} = await api("repositoryList",{project}), copy = folders.find(f => f.branch === "feature/login");
    const client = randomUUID(), session = await api("sessionStart",{project,checkout:copy.checkout,environment:"local",runtime:"shell",client,cols:80,rows:24,requestId:randomUUID()});
    await page.getByRole("button",{name:"새로고침"}).click();
    await row.getByText("세션 1").waitFor();
    await row.getByRole("button",{name:"정리"}).click();
    await status(/세션이나 컨테이너를 먼저 종료/);
    if (process.env.SHOT) await page.screenshot({path:process.env.SHOT,fullPage:false});
    await assert.rejects(api("checkoutDisconnect",{project,checkout:copy.checkout}),{code:"in-use"});
    await api("sessionStop",{project,id:session.id,client});

    // Finish the work on this computer without a merge request.
    writeFileSync(join(copy.path,"b.txt"),"two\n");
    await row.getByRole("button",{name:"정리"}).click();
    await status(/커밋하지 않은 변경/);
    git(copy.path,"add",".");git(copy.path,"commit","-qm","<b>feature</b>");
    await row.getByRole("button",{name:"정리"}).click();
    await status(/다른 곳에 없는 커밋.*<b>feature<\/b>/);
    await row.getByRole("button",{name:"로컬에서 합치기"}).click();
    await status(/develop 폴더를 Git에 열었습니다/);
    assert.match((await page.evaluate(() => window.asked)).at(-1).text,/develop 브랜치를 쓰는 폴더가 없습니다.*service--develop/);
    const [[panel,{checkout}]] = await page.evaluate(() => window.opened);
    const target = (await api("repositoryList",{project})).folders.find(f => f.checkout === checkout);
    assert.deepEqual([panel,target.branch],["git","develop"]);
    git(target.path,"merge","-q","feature/login");
    // The merge is not in the remote yet, so the next fork from the same base asks which one is meant.
    await fork("next","develop");
    await status(/서로 다른 커밋을 가리킵니다/);
    await page.getByRole("button",{name:/^develop .*로컬$/}).click();
    await page.getByRole("button",{name:"작업 사본 만들기"}).click();
    await status(/next 브랜치로 만들었습니다/);
    assert.equal(existsSync(join((await api("repositoryList",{project})).folders.find(f => f.branch === "next").path,"b.txt")),true);
    // The server is replaced meanwhile. Records and IDs stay.
    const ended = once(server,"exit");server.kill("SIGKILL");await ended;
    url = await serve(at("work"));
    await row.getByRole("button",{name:"정리"}).click();
    await status(/작업 사본을 정리했습니다/);
    assert.equal(existsSync(copy.path),false);
    assert.match((await page.evaluate(() => window.asked)).at(-1).text,/feature\/login 로컬 브랜치도 지웁니다/);

    // A folder the user connects, moves and connects again.
    mkdirSync(at("notes"));
    await page.getByLabel("폴더 경로").fill(at("notes"));
    await section("내 폴더 연결").getByRole("button",{name:"연결",exact:true}).click();
    await status(/폴더를 연결했습니다/);
    renameSync(at("notes"),at("moved"));
    await page.getByRole("button",{name:"새로고침"}).click();
    await page.getByRole("button",{name:"새 위치 연결"}).click();
    await page.getByLabel("새 위치",{exact:true}).fill(at("moved"));
    await section("옮긴 폴더 다시 연결").getByRole("button",{name:"연결",exact:true}).click();
    await status(/새 위치로 연결했습니다/);
    await section("Git 없는 폴더").getByText(at("moved")).waitFor();
    // A folder inside a repository says so and offers the repository.
    mkdirSync(at("mono"));git(at("mono"),"init","-q");mkdirSync(at("mono/packages"));
    await page.getByLabel("폴더 경로").fill(at("mono/packages"));
    await section("내 폴더 연결").getByRole("button",{name:"연결",exact:true}).click();
    await section("저장소의 하위 폴더").getByRole("button",{name:"저장소 폴더 연결"}).click();
    await section("mono").getByText("내 저장소").waitFor();
    // The shared folder of the managed repository was deleted. Adding it again must not claim success.
    const gone = (await api("repositoryList",{project})).folders.find(f => f.branch === "main" && f.copy);
    rmSync(gone.path,{recursive:true});
    await page.getByLabel("저장소 주소").fill("file://" + at("service.git"));
    await page.getByRole("button",{name:"추가",exact:true}).click();
    await status(/폴더를 찾을 수 없습니다.*정리한 뒤/);
    await section("service").locator(".folder").filter({hasText:"폴더를 찾을 수 없음"}).getByRole("button",{name:"정리"}).click();
    await status(/작업 사본을 정리했습니다/);
    await page.getByRole("button",{name:"추가",exact:true}).click();
    await status(/service 저장소를 추가했습니다/);
    assert.equal(await page.evaluate(() => document.querySelector(".repos").scrollWidth <= document.querySelector(".repos").clientWidth),true,"no sideways scrolling");
    assert.deepEqual(errors,[]);
    assert.equal(readdirSync(at(".ccc/repositories")).length,1);
    console.log("PASS repositories: connect, add, fork, retry, offline, subfolder, session, refusals, local merge, server replacement, cleanup, relink");
} finally {
    await browser?.close();
    web?.close();
    if (server?.exitCode === null && server.signalCode === null) server.kill("SIGKILL");
    const file = at(".ccc/run/pty/owner.json"), pid = existsSync(file) ? JSON.parse(readFileSync(file,"utf8")).identity.pid : undefined;
    if (pid && alive(pid)) { process.kill(pid,"SIGTERM"); for (let i = 0; i < 100 && alive(pid); i++) await delay(50); if (alive(pid)) process.kill(pid,"SIGKILL"); }
    rmSync(home,{recursive:true,force:true});
}
