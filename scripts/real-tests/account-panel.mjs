// Real Chromium, panel, requests, locks and state files. Logins and usage answers are stand-ins.
// Run: PW=<playwright-core> BIN=<chromium> node --import tsx scripts/real-tests/account-panel.mjs [screenshot folder]
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { pageStyles } from "../lib/page-styles.mjs";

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
    assert.notEqual(provider,"claude","CCC asks nobody about a Claude account");
    lookups++;
    if (profile === "company") return {provider,profile,windows:[],state:"failed"};
    return {provider,profile,state:"ready",windows:[{label:"5시간",remaining:72,reset:hour},{label:"주간",remaining:0,reset:hour}]};
};
const projects = nativeProjects(), starts = [];
mkdirSync(join(home,"app"));
const project = projects.open(join(home,"app")).project.id;
const sessions = {start:async input => { starts.push(input); return {id:crypto.randomUUID()}; }};
const events = createEvents(Date.now,console.error), context = {events,operations:nativeOperations(),services:{}};
const api = sessionApi({projects,sessions,events,features:[accountFeature(changed => nativeAccountPorts(changed,logins.host,ask))(context)],changed:async () => {}});
const entry = `import "./web/app/tokens.css";export {mount} from "./web/accounts/panel";export {RequestError} from "./web/app/contract";`;
const bundle = await build({stdin:{contents:entry,resolveDir:process.cwd(),loader:"ts"},bundle:true,write:false,format:"esm",target:"es2022",plugins:[pageStyles]});
const harness = `<!doctype html><html lang="ko"><meta charset="utf-8"><style>[hidden]{display:none!important}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:var(--size)/1.5 var(--font)}#root{height:100vh}</style><div id="root"></div><script type="module">
import {mount,RequestError} from "/panel.js";
window.calls=[];window.said=[];window.selected=[];window.handlers=[];window.failures=[];
const app={async request(action,input={},signal){calls.push(action);if(window.slow===action)await new Promise(done=>{window.release=()=>{window.slow=window.release=undefined;done()}});if(action==="settingsRead")return{};const r=await fetch("/api",{method:"POST",signal,body:JSON.stringify({action,...input})});const b=await r.json();
 if(window.lost===action){window.lost=undefined;throw new RequestError("unconfirmed","",undefined,{kind:"unsure",action})}
 window.edit?.(action,b);
 if(!r.ok)throw new RequestError(b.code,b.message,b.details,{kind:b.kind,original:b.message,action});return b},
 async change({run}) { return {value:await run((...sent) => this.request(...sent)),told:false}; },
 onEvents(types,f){handlers.push(f);return()=>{handlers=handlers.filter(x=>x!==f)}},open(...where){window.opened=where;panel.setVisible(true)},select(s){selected.push(s)},say(t){said.push(t)},failed(e,next){failures.push({code:e.code,next:Object.keys(next??{})});window.offered=next},confirm:async question=>{window.asked=question;return true}};
window.panel=mount(document.querySelector("#root"),app,{});panel.setVisible(true);
</script></html>`;
const code = bundle.outputFiles[0].text;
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
    // The other rows show a login of the profile itself.
    const connected = '.acct-item:has([data-key^="menu:"])';
    const company = page.locator("section",{has:page.getByRole("heading",{name:"company",exact:true})}), preview = page.locator(".acct-preview");
    const shot = async name => { if (shots) await page.screenshot({path:join(shots,name + ".png"),fullPage:true}); };
    const dialog = page.locator("dialog"), button = name => dialog.getByRole("button",{name,exact:true});
    const choose = async (where, menu, entry) => { await where.getByRole("button",{name:menu,exact:true}).click(); await page.getByRole("menuitem",{name:entry,exact:true}).click(); };
    const connect = async (login, alias) => {
        await company.getByRole("button",{name:"계정 연결"}).click();
        await dialog.getByLabel("연결할 로그인").selectOption(login);
        assert.equal(await button("계속").getAttribute("aria-disabled"),"true","an alias is needed first");
        await dialog.getByLabel("계정 별칭").fill(alias);
        await button("계속").click();
        await preview.waitFor();
    };
    // Claude says itself what is left, once it runs.
    await page.getByText("첫 답 뒤에 표시").first().waitFor();
    await page.getByText("조회 실패").first().waitFor();
    // The same answer, as a service gives it that was asked too often.
    const often = await browser.newPage();
    await often.addInitScript(() => { window.edit = (action,answer) => { if (/^account(List|Usage)$/.test(action)) for (const row of [...answer.accounts ?? [],...answer.real ?? [],...answer.logins ?? []])
        if (row.usage?.state === "failed") row.usage.state = "limited"; }; });
    await often.goto(page.url());
    await often.getByText("조회가 잠시 제한됨").first().waitFor();
    await often.close();
    // Profiles are for few users, so they are folded away.
    await page.locator(".acct > details > summary").click();

    await connect("codex:mac","<b>개인</b>");
    assert.equal(await page.evaluate(() => panel.dirty()),true);
    await shot("preview");
    assert.equal(await company.locator(connected).count(),0);
    await button("취소").click();
    assert.equal(await page.evaluate(() => calls.includes("accountApply")),false,"cancelling applies nothing");
    await connect("codex:mac","<b>개인</b>");
    await button("적용").click();
    await company.getByText("<b>개인</b>").waitFor();
    assert.equal(await page.evaluate(() => panel.dirty()),false);
    console.log("ok connect after a preview, alias shown as text");

    await connect("codex:company","회사");
    await preview.getByText("로그인 파일을 컨테이너가 볼 수 없는").waitFor();
    await shot("move");
    logins.codex("company","E",hour);
    const looks = await page.evaluate(() => calls.filter(c => c === "accountPreview").length);
    await button("적용").click();
    await dialog.getByText("미리 본 뒤 상태가 바뀌었습니다").waitFor();
    assert.equal(await page.evaluate(() => calls.filter(c => c === "accountPreview").length),looks + 1);
    assert.equal(await company.locator(connected).count(),1);
    await button("적용").click();
    await company.getByText("회사",{exact:true}).waitFor();
    console.log("ok a changed login needs a new look at the preview");

    await choose(company,"회사 메뉴","먼저 선택");
    // It happened, but the answer is lost. Nothing repeats it, and the user can look at the present state.
    await page.evaluate(() => { window.lost = "accountApply"; });
    await button("적용").click();
    await page.waitForFunction(() => document.querySelector('section .acct-item:has([data-key^="menu:"]) b')?.textContent === "회사");
    assert.equal(await dialog.count(),0);
    assert.deepEqual(await page.evaluate(() => failures),[{code:"unconfirmed",next:["check"]}]);
    await choose(company,"company 프로필 메뉴","설정 분리");
    await button("적용").click();
    await company.getByText("Plugin, Skill, MCP 설정을 따로 씁니다.").waitFor();
    await choose(page,"회사 계정 메뉴","이름 변경");
    await dialog.getByLabel("계정 별칭").fill("큰 회사");
    await button("저장").click();
    await company.getByText("큰 회사",{exact:true}).waitFor();
    await choose(page,"큰 회사 계정 메뉴","이름 변경");
    await dialog.getByLabel("계정 별칭").fill("회사");
    await button("저장").click();
    await company.getByText("회사",{exact:true}).waitFor();
    await page.getByRole("button",{name:"프로필 만들기"}).click();
    for (const [name,reason] of [["Not Allowed","소문자, "],["mac","이미 쓰는 프로필 이름입니다."]]) {
        await dialog.getByLabel("이름").fill(name);
        await button("계속").click();
        await dialog.locator(".ui-problem",{hasText:reason}).waitFor();
    }
    assert.equal(await dialog.locator(".ui-notice").count(),0,"the field says it, and only once");
    await shot("name");
    await button("취소").click();
    await page.getByText("대화를 이어갈 수 있는 범위").click();
    // How it is used stands with the profile, how it is stands above.
    const office = company.locator(".acct-item",{has:page.locator("b",{hasText:"회사"})}), real = page.locator(".account-row",{hasText:"회사"});
    await page.getByRole("button",{name:"사용량 새로 고침"}).click();
    await page.waitForTimeout(300);
    await office.waitFor();
    await shot("accounts");
    console.log("ok order with a lost answer, separation, new alias, name conflict");

    // A login that works is not mentioned.
    await office.waitFor();
    assert.equal(await page.locator(".acct .ui-badge",{hasText:/로그인/}).count(),0);
    const {readLogin,loginIdentity,takeLogin} = await from("credentials/adapters/login.ts");
    logins.fail(true);
    logins.codex("company","E",Date.now() - 1000);
    takeLogin("company",loginIdentity("E","E"));
    await readLogin("codex",loginIdentity("E","E"),["company"],logins.host);
    createProfile("other"); logins.claudeProfile("other","O",hour);
    process.env.CCC_CODEX_ACCOUNTS = "default,company";
    await page.evaluate(() => { panel.setVisible(false); panel.setVisible(true); });
    await office.getByText("로그인 갱신 실패").waitFor();
    await page.getByText("터미널에서 정한 계정을 씁니다").first().waitFor();
    await company.getByRole("button",{name:"계정 연결"}).click();
    const other = dialog.locator("option",{hasText:"Claude · 프로필 other의 로그인"});
    assert.match(await other.textContent(),/자기 프로필에서만 쓸 수 있음/);
    assert.equal(await other.evaluate(o => o.disabled),true);
    await button("취소").click();
    await shot("problems");
    // The projects are listed after the user left. Nothing is asked or started.
    await page.evaluate(() => { window.slow = "projectList"; });
    await real.getByRole("button",{name:"로그인",exact:true}).click();
    await page.waitForFunction(() => window.release);
    await page.evaluate(() => { panel.setVisible(false); release(); });
    await page.waitForTimeout(300);
    assert.equal(starts.length,0);
    await page.evaluate(() => panel.setVisible(true));
    await real.getByRole("button",{name:"로그인",exact:true}).click();
    await page.waitForFunction(() => selected.length === 1);
    assert.deepEqual({...starts[0],client:0,requestId:0},{project,environment:"docker",runtime:"codex",profile:"company",signIn:true,client:0,requestId:0,cols:100,rows:30,origin:"user"});
    logins.codex("company","E",hour);
    assert.equal(await page.evaluate(() => asked.signal.aborted),false);
    await page.evaluate(() => { panel.setVisible(false); panel.setVisible(true); });
    assert.equal(await page.evaluate(() => asked.signal.aborted),true,"the question before a sign-in goes with the page");
    await office.getByRole("button",{name:"새 로그인 사용"}).click();
    await button("적용").click();
    await office.getByText("로그인 갱신 실패").waitFor({state:"detached"});
    console.log("ok failed renewal, missing login with sign-in, pool variable and a login that cannot be connected");

    // The folder of the profile with the login is away. A sign-in cannot help, so none is offered.
    const elsewhere = page.locator("section",{has:page.getByRole("heading",{name:"other",exact:true})}), folder = join(home,".ccc/profiles/company");
    await elsewhere.getByRole("button",{name:"계정 연결"}).click();
    await dialog.getByLabel("연결할 로그인").selectOption("codex:company");
    // It is known already and keeps its name.
    await dialog.getByLabel("계정 별칭").fill("other");
    await button("계속").click();
    await preview.waitFor();
    await button("적용").click();
    const borrowed = elsewhere.locator(".acct-item",{has:page.locator("b",{hasText:"회사"})});
    const again = () => page.evaluate(() => { panel.setVisible(false); panel.setVisible(true); });
    await borrowed.getByText("프로필 폴더 없음").waitFor({state:"detached"});
    renameSync(folder,folder + ".away");
    await again();
    await borrowed.getByText("프로필 폴더 없음",{exact:true}).waitFor();
    await real.getByText(/프로필 company의 폴더를 찾을 수 없습니다.*디스크를 연결하세요/).waitFor();
    assert.equal(await borrowed.getByText("로그인 필요").count() + await real.getByRole("button",{name:"로그인",exact:true}).count(),0);
    await shot("missing-folder");
    renameSync(folder + ".away",folder);
    await again();
    await borrowed.getByText("프로필 폴더 없음").waitFor({state:"detached"});
    await choose(elsewhere,"회사 메뉴","연결 해제");
    await button("연결 해제").click();
    await borrowed.waitFor({state:"detached"});
    console.log("ok a missing profile folder is named, and signing in is not offered for it");

    // The list changes while a menu or a dialog is open.
    const focused = () => page.evaluate(() => document.activeElement.ariaLabel ?? document.activeElement.textContent);
    const sessions = n => page.evaluate(n => {
        window.edit = (action, b) => { if (b.accounts) for (const a of b.accounts) a.sessions = n; };
        calls.length = 0;
        handlers[0]([],false);
    },n);
    const listed = async () => { await page.waitForFunction(() => calls.includes("accountList")); await page.waitForTimeout(300); };
    await page.getByRole("button",{name:"회사 계정 메뉴",exact:true}).click();
    await page.getByRole("menuitem",{name:"이름 변경"}).waitFor();
    await sessions(3);
    await listed();
    assert.equal(await page.getByRole("menuitem",{name:"이름 변경"}).isVisible(),true,"an open menu stays");
    assert.notEqual(await focused(),"");
    await page.keyboard.press("Escape");
    await real.getByText(/세션 3개 실행 중/).waitFor();
    assert.equal(await focused(),"회사 계정 메뉴");
    await company.getByRole("button",{name:"계정 연결"}).focus();
    await page.keyboard.press("Enter");
    await dialog.waitFor();
    await sessions(4);
    await real.getByText(/세션 4개 실행 중/).waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"detached"});
    assert.equal(await focused(),"계정 연결","the focus returns to the button that was drawn again");
    // The user tries to cancel a change that is already being sent.
    await choose(page,"회사 계정 메뉴","이름 변경");
    await dialog.getByLabel("계정 별칭").fill("새 회사");
    await page.evaluate(() => { window.slow = "accountPreview"; });
    await button("저장").click();
    await button("취소").click({force:true});
    await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
    assert.equal(await dialog.count(),1,"it does not look cancelled while it happens");
    await page.evaluate(() => release());
    await company.getByText("새 회사",{exact:true}).waitFor();
    // The preview or the list of projects comes after the user left.
    for (const fails of [false,true]) {
        await page.evaluate(() => { window.slow = "accountPreview"; failures.length = 0; });
        await choose(company,"새 회사 메뉴","연결 해제");
        await page.waitForFunction(() => window.release);
        await page.evaluate(fails => { if (fails) window.lost = "accountPreview"; panel.setVisible(false); release(); },fails);
        await page.waitForTimeout(300);
        assert.equal(await dialog.count(),0,"no question over another page");
        assert.deepEqual(await page.evaluate(() => failures),[]);
        await page.evaluate(() => panel.setVisible(true));
    }
    await page.evaluate(() => { window.edit = undefined; });
    // Only the browser tab is hidden. The user comes back to the question or to the failure.
    const tab = hidden => page.evaluate(hidden => {
        Object.defineProperty(document,"hidden",{configurable:true,get:() => hidden});
        panel.setVisible(!hidden);
        document.dispatchEvent(new Event("visibilitychange"));
    },hidden);
    const late = async (action, press, fails = false) => {
        await page.evaluate(action => { window.slow = action; failures.length = 0; },action);
        await press();
        await page.waitForFunction(() => window.release);
        await tab(true);
        await page.evaluate(lost => { window.lost = lost; release(); },fails ? action : undefined);
        await page.waitForTimeout(300);
        await tab(false);
    };
    const disconnect = () => choose(company,"새 회사 메뉴","연결 해제");
    await late("accountPreview",disconnect,true);
    assert.deepEqual(await page.evaluate(() => failures.map(f => f.next)),[["again"]]);
    await page.evaluate(() => { panel.setVisible(false); void offered.again(); });
    await preview.waitFor();
    assert.deepEqual(await page.evaluate(() => opened),["accounts"],"trying again leads back");
    await button("취소").click();
    await late("accountPreview",disconnect);
    await preview.waitFor();
    await page.evaluate(() => panel.setVisible(false));
    await dialog.waitFor({state:"detached"});
    await page.evaluate(() => panel.setVisible(true));
    // The account and its menu are gone afterwards. An event of the change itself reads nothing before its answer.
    for (const early of [false,true]) {
        await disconnect();
        await preview.waitFor();
        const remaining = await company.locator(connected).count();
        if (early) {
            // The change is done and its event is here, but the answer is still on its way.
            await page.route("**/api",async route => {
                const response = await route.fetch();
                if (route.request().postDataJSON().action === "accountApply") {
                    await page.evaluate(() => handlers[0]([],false));
                    await page.waitForTimeout(500);
                    assert.equal(await company.locator(connected).count(),remaining);
                }
                await route.fulfill({response});
            });
        }
        await button("연결 해제").click();
        await dialog.waitFor({state:"detached"});
        await company.locator(".acct-item b",{hasText:"새 회사"}).waitFor({state:"detached"});
        await page.waitForTimeout(200);
        assert.equal(await focused(),"계정 연결","the focus stays in the card of the profile");
        assert.equal(await company.locator(connected).count(),remaining - 1);
        if (early) await page.unroute("**/api");
        else {
            await connect("codex:company","새 회사");
            await button("적용").click();
            await company.getByText("새 회사",{exact:true}).waitFor();
        }
    }
    console.log("ok a hidden tab keeps the question, it goes when the user leaves, and the focus stays in the card after disconnecting");
    console.log("ok an open menu, the focus and a running change survive updates; a late preview does not open elsewhere");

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
