// Real Chromium, panel, requests, locks and state files. Logins and usage answers are stand-ins.
// Run: PW=<playwright-core> BIN=<chromium> node --import tsx scripts/real-tests/account-panel.mjs [screenshot folder]
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { build } from "esbuild-wasm";

const {chromium} = createRequire(import.meta.url)(process.env.PW || "playwright-core");
const home = realpathSync(mkdtempSync("/tmp/ccc-p-")), shots = process.argv[2];
process.env.HOME = home;
for (const name of ["CCC_PROFILE","CCC_CLAUDE_ACCOUNTS","CCC_CODEX_ACCOUNTS","CCC_AGY_ACCOUNTS"]) delete process.env[name];
const from = path => import("../../src/" + path);
const {standinLogins} = await from("__tests__/helpers/login-standin.ts");
const {accountFeature} = await from("account/presentation/feature.ts");
const {nativeAccountPorts} = await from("account/composition/native.ts");
const {sessionApi} = await from("server/presentation/api.ts");
const {createEvents} = await from("server/application/events.ts");
const {nativeOperations} = await from("server/composition/operations.ts");
const {createProfile} = await from("profile.ts");
const {nativeProjects} = await from("project/composition/native.ts");

const logins = await standinLogins(home,0), hour = Date.now() + 3600_000;
createProfile("company");
logins.codex("mac","A",hour); logins.codex("company","B",hour); logins.claudeProfile("company","C",hour); logins.claude("D",hour);
let lookups = 0;
const ask = async (provider,profile) => {
    lookups++;
    if (profile === "company") return {provider,profile,windows:[],state:provider === "claude" ? "limited" : "failed"};
    return {provider,profile,state:"ready",windows:[{label:"5시간",remaining:72,reset:hour},{label:"주간",remaining:0,reset:hour}]};
};
const projects = nativeProjects(), starts = [];
mkdirSync(join(home,"app"));
const project = projects.open(join(home,"app")).project.id;
const sessions = {start:async input => { starts.push(input); return {id:crypto.randomUUID()}; }};
const events = createEvents(Date.now,console.error), context = {events,operations:nativeOperations(),services:{}};
const api = sessionApi({projects,sessions,events,features:[accountFeature(changed => nativeAccountPorts(changed,logins.host,ask))(context)],changed:async () => {}});
const bundle = await build({entryPoints:["web/accounts/panel.ts"],bundle:true,write:false,format:"esm",target:"es2022"});
const harness = `<!doctype html><html lang="ko"><meta charset="utf-8"><style>body{margin:0;background:#19191a;color:#e8e8ea;font:14px system-ui}#root{height:100vh}</style><div id="root"></div><script type="module">
import {mount} from "/panel.js";
class RequestError extends Error{constructor(code,message,details){super(message);this.code=code;this.details=details}}
window.calls=[];window.said=[];window.selected=[];window.handlers=[];
const app={async request(action,input={},signal){calls.push(action);const r=await fetch("/api",{method:"POST",signal,body:JSON.stringify({action,...input})});const b=await r.json();if(!r.ok)throw Object.assign(new window.RequestErrorOfPanel(b.code,b.message,b.details));return b},
 onEvents(types,f){handlers.push(f);return()=>{handlers=handlers.filter(x=>x!==f)}},open(){},select(s){selected.push(s)},say(t){said.push(t)},confirm:async()=>true};
window.panel=mount(document.querySelector("#root"),app,{});panel.setVisible(true);
</script></html>`;
// The page shell shares one RequestError class with the panels. The harness takes it from the same bundle.
const code = bundle.outputFiles[0].text.replace(/export\s*{/,"window.RequestErrorOfPanel = RequestError;\nexport {");
const server = createServer((req,res) => void (async () => {
    if (req.url === "/panel.js") return res.writeHead(200,{"Content-Type":"text/javascript"}).end(code);
    if (req.url !== "/api") return res.writeHead(200,{"Content-Type":"text/html"}).end(harness);
    let text = "";
    for await (const part of req) text += part;
    const {status,body} = await api(JSON.parse(text));
    res.writeHead(status,{"Content-Type":"application/json"}).end(JSON.stringify(body));
})());
server.listen(0,"127.0.0.1");
await once(server,"listening");
const browser = await chromium.launch({executablePath:process.env.BIN});
try {
    const page = await browser.newPage({viewport:{width:1000,height:1100}}), problems = [];
    page.on("pageerror",error => problems.push(error.message));
    await page.goto("http://127.0.0.1:" + server.address().port);
    const company = page.locator("section",{has:page.getByRole("heading",{name:"company",exact:true})}), preview = page.locator(".acct-preview");
    const shot = async name => { if (shots) await page.screenshot({path:join(shots,name + ".png"),fullPage:true}); };
    await page.getByText("마지막 확인").first().waitFor();
    await page.getByText("조회 횟수 제한").waitFor();
    await page.getByText("조회 실패. 한도에 도달했다는 뜻은 아닙니다").waitFor();

    await company.getByLabel("company에 연결할 로그인").selectOption("codex:mac");
    await company.getByLabel("계정 별칭").fill("<b>개인</b>");
    await company.getByRole("button",{name:"계정 연결"}).click();
    await preview.getByText("아직 적용하지 않았습니다.").waitFor();
    assert.equal(await page.evaluate(() => panel.dirty()),true);
    await shot("preview");
    assert.equal(await company.locator(".acct-item").count(),0);
    await preview.getByRole("button",{name:"적용"}).click();
    await company.getByText("<b>개인</b>").waitFor();
    assert.equal(await page.evaluate(() => panel.dirty()),false);
    console.log("ok connect after a preview, alias shown as text");

    await company.getByLabel("company에 연결할 로그인").selectOption("codex:company");
    await company.getByLabel("계정 별칭").fill("회사");
    await company.getByRole("button",{name:"계정 연결"}).click();
    await preview.getByText("로그인 파일(auth.json)을 컨테이너가 볼 수 없는").waitFor();
    await shot("move");
    logins.codex("company","E",hour);
    await preview.getByRole("button",{name:"적용"}).click();
    await page.waitForFunction(() => calls.filter(c => c === "accountPreview").length === 3);
    assert.equal(await company.locator(".acct-item").count(),1);
    await preview.getByRole("button",{name:"적용"}).click();
    await company.getByText("회사",{exact:true}).waitFor();
    console.log("ok a changed login needs a new look at the preview");

    await company.getByRole("button",{name:"먼저 선택"}).click();
    await preview.getByRole("button",{name:"적용"}).click();
    await page.waitForFunction(() => document.querySelector("section .acct-item b")?.textContent === "회사");
    await company.getByRole("button",{name:"설정 분리"}).click();
    await preview.getByRole("button",{name:"적용"}).click();
    await company.getByText("별도 설정").waitFor();
    await page.getByLabel("새 Profile 이름").fill("mac");
    await page.getByRole("button",{name:"Profile 만들기"}).click();
    await page.getByRole("alert").getByText("이미 쓰는 Profile 이름입니다.").waitFor();
    await page.getByText("대화를 이어갈 수 있는 범위").click();
    await page.getByRole("button",{name:"사용량 확인"}).click();
    await page.waitForTimeout(300);
    await company.getByText("한도에 도달해 자동 선택에서 제외").waitFor();
    await shot("accounts");
    console.log("ok order, separation, name conflict");

    const office = company.locator(".acct-item",{has:page.locator("b",{hasText:"회사"})});
    await office.getByText("로그인 저장됨").waitFor();
    const {readLogin,loginIdentity,takeLogin} = await from("credentials/adapters/login.ts");
    logins.fail(true);
    logins.codex("company","E",Date.now() - 1000);
    takeLogin("company",loginIdentity("E","E"));
    await readLogin("codex",loginIdentity("E","E"),["company"],logins.host);
    createProfile("other"); logins.claudeProfile("other","O",hour);
    process.env.CCC_CODEX_ACCOUNTS = "default,company";
    await page.evaluate(() => { panel.setVisible(false); panel.setVisible(true); });
    await office.getByText(/갱신 실패 \(/).waitFor();
    await page.getByText("환경 변수 CCC_CODEX_ACCOUNTS가 계정을 고릅니다").waitFor();
    await company.getByText("여기에 연결할 수 없음: Claude · Profile other의 로그인").waitFor();
    await shot("problems");
    await office.getByRole("button",{name:"로그인",exact:true}).click();
    await page.waitForFunction(() => selected.length === 1);
    assert.deepEqual({...starts[0],client:0,requestId:0},{project,environment:"docker",runtime:"codex",profile:"company",signIn:true,client:0,requestId:0,cols:100,rows:30});
    logins.codex("company","E",hour);
    await page.evaluate(() => { panel.setVisible(false); panel.setVisible(true); });
    await office.getByRole("button",{name:"새 로그인 사용"}).click();
    await preview.getByRole("button",{name:"적용"}).click();
    await office.getByText("로그인 저장됨").waitFor();
    console.log("ok failed renewal, missing login with sign-in, pool variable and a login that cannot be connected");

    await page.evaluate(() => { panel.setVisible(false); calls.length = 0; handlers[0]([],false); });
    await page.waitForTimeout(300);
    assert.deepEqual(await page.evaluate(() => calls),[]);
    await page.evaluate(() => panel.setVisible(true));
    await page.waitForFunction(() => calls.includes("accountList"));
    await page.setViewportSize({width:360,height:800});
    await shot("narrow");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
    await page.evaluate(() => panel.dispose());
    assert.equal(await page.evaluate(() => document.querySelector("#root").childElementCount + handlers.length),0);
    assert.deepEqual(problems,[]);
    console.log("ok hidden panel is silent, narrow width, clean removal; usage lookups: " + lookups);
} finally {
    await browser.close();
    server.closeAllConnections(); server.close(); logins.close();
    rmSync(home,{recursive:true,force:true});
}
