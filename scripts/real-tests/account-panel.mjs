// Real Chromium, panel, requests, locks and state files. Logins are stand-ins that nobody may open.
// Run: PW=<playwright-core> BIN=<chromium> node --import tsx scripts/real-tests/account-panel.mjs [screenshot folder]
import { pickFrom } from "./pick.cjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { pageStyles } from "../lib/page-styles.mjs";
import { trialHome } from "./trial-home.cjs";

const {chromium} = createRequire(import.meta.url)(process.env.PW || "playwright-core");
const home = realpathSync(mkdtempSync("/tmp/ccc-p-")), shots = process.argv[2];
Object.assign(process.env,trialHome(home));
for (const name of ["CCC_PROFILE","CCC_CLAUDE_ACCOUNTS","CCC_CODEX_ACCOUNTS","CCC_AGY_ACCOUNTS"]) delete process.env[name];
const from = path => import("../../src/" + path);
const {standinLogins} = await from("__tests__/helpers/login-standin.ts");
const {accountFeature} = await from("account/presentation/feature.ts");
const {sessionApi} = await from("server/presentation/api.ts");
const {createEvents} = await from("server/application/events.ts");
const {nativeOperations} = await from("server/composition/operations.ts");
const {createProfile} = await from("profile.ts");
const {nativeProjects} = await from("project/composition/native.ts");

const logins = standinLogins(home), hour = Date.now() + 3600_000;
createProfile("company"); createProfile("spare");
logins.codex("mac"); logins.codex("company"); logins.claudeProfile("company","C"); logins.claude("D");
const projects = nativeProjects(), starts = [];
mkdirSync(join(home,"app"));
const project = projects.open(join(home,"app")).project.id;
const sessions = {start:async input => { starts.push(input); return {id:crypto.randomUUID()}; }};
const events = createEvents(Date.now,console.error), context = {events,operations:nativeOperations(),services:{}};
const api = sessionApi({projects,sessions,events,features:[accountFeature()(context)],changed:async () => {}});
const entry = `import "./web/ui/tokens/tokens.css";export {mount} from "./web/accounts/panel";export {RequestError} from "./web/app/contract";export {setPage} from "./web/app/page";`;
const bundle = await build({stdin:{contents:entry,resolveDir:process.cwd(),loader:"ts"},bundle:true,write:false,format:"esm",target:"es2022",plugins:[pageStyles]});
const harness = `<!doctype html><html lang="ko"><meta charset="utf-8"><style>[hidden]{display:none!important}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:var(--size)/1.5 var(--font)}#root{height:100vh}</style><div id="root"></div><script type="module">
import {mount,RequestError,setPage} from "/panel.js";
setPage({terminal:{client:crypto.randomUUID()}});
window.calls=[];window.said=[];window.selected=[];window.handlers=[];window.failures=[];
const app={async request(action,input={},signal){calls.push(action);if(window.slow===action)await new Promise(done=>{window.release=()=>{window.slow=window.release=undefined;done()}});if(action==="settingsRead")return{};if(action==="environmentReady")return{ready:true};const r=await fetch("/api",{method:"POST",signal,body:JSON.stringify({action,...input})});const b=await r.json();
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
        await pickFrom(dialog.getByLabel("연결할 로그인"),login);
        assert.equal(await button("계속").getAttribute("aria-disabled"),"true","an alias is needed first");
        await dialog.getByLabel("계정 별칭").fill(alias);
        await button("계속").click();
        await preview.waitFor();
    };
    // A CLI says itself what is left, once it answered.
    await page.getByText("첫 답 뒤에 표시").first().waitFor();
    const tell = async remaining => { context.services.accounts.reported({profile:"company",runtime:"codex"},[{label:"5시간",remaining:72,reset:hour},{label:"주간",remaining,reset:hour}],"team@example.com"); await page.evaluate(() => handlers[0]([],false)); };
    await tell(41);
    await page.getByText("41% 남음").waitFor();
    await page.getByText("team@example.com").first().waitFor();
    console.log("ok the limits and the address appear once the CLI told them");
    // Profiles are for few users, so they are folded away.
    await page.locator(".acct > details > summary").click();

    await connect("codex","<b>개인</b>");
    assert.equal(await page.evaluate(() => panel.dirty()),true);
    await shot("preview");
    assert.equal(await company.locator(connected).count(),0);
    await button("취소").click();
    assert.equal(await page.evaluate(() => calls.includes("accountApply")),false,"cancelling applies nothing");
    await connect("codex","<b>개인</b>");
    await button("적용").click();
    await company.getByText("<b>개인</b>").waitFor();
    await dialog.waitFor({state:"detached"});
    assert.equal(await page.evaluate(() => panel.dirty()),false);
    console.log("ok connect after a preview, alias shown as text");

    await connect("claude","회사");
    await preview.getByText("로그인은 건드리지 않습니다").waitFor();
    await shot("claude");
    logins.claudeProfile("company","E");
    const looks = await page.evaluate(() => calls.filter(c => c === "accountPreview").length);
    await button("적용").click();
    await dialog.getByText("미리 본 뒤 상태가 바뀌었습니다").waitFor();
    assert.equal(await page.evaluate(() => calls.filter(c => c === "accountPreview").length),looks + 1);
    assert.equal(await company.locator(connected).count(),1);
    await button("적용").click();
    await company.getByText("회사",{exact:true}).waitFor();
    assert.equal(await company.getByRole("button",{name:"계정 연결"}).getAttribute("aria-disabled"),"true","every login of the profile has its name");
    console.log("ok a changed login needs a new look at the preview");

    await choose(company,"<b>개인</b> 메뉴","연결 해제");
    // It happened, but the answer is lost. Nothing repeats it, and the user can look at the present state.
    await page.evaluate(() => { window.lost = "accountApply"; });
    await button("연결 해제").click();
    await company.getByText("<b>개인</b>").waitFor({state:"detached"});
    await dialog.waitFor({state:"detached"});
    assert.deepEqual(await page.evaluate(() => failures),[{code:"unconfirmed",next:["check"]}]);
    await choose(company,"company 프로필 메뉴","설정 분리");
    await button("적용").click();
    await company.getByText("플러그인, Skill, MCP 설정을 따로 씁니다.").waitFor();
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
    const office = company.locator(".acct-item",{has:page.locator("b",{hasText:"회사"})}), real = page.locator(".account-row",{hasText:"회사"});
    await office.waitFor();
    await shot("accounts");
    console.log("ok a disconnect with a lost answer, separation, new alias, name conflict");

    // A login that works is not mentioned.
    assert.equal(await page.locator(".acct .ui-badge",{hasText:/로그인/}).count(),0);
    const again = () => page.evaluate(() => { panel.setVisible(false); panel.setVisible(true); });
    logins.claudeProfile("company","F");
    await again();
    await office.getByText("다른 계정으로 바뀜").waitFor();
    await real.getByRole("button",{name:"새 프로필에 로그인"}).waitFor();
    await shot("changed");
    logins.claudeProfile("company","E");
    await again();
    await office.getByText("다른 계정으로 바뀜").waitFor({state:"detached"});
    // Codex tells nobody whose login it is, so only a missing one is seen.
    await connect("codex","팀");
    await button("적용").click();
    await company.getByText("팀",{exact:true}).waitFor();
    logins.noCodex("company");
    await again();
    const team = page.locator(".account-row",{hasText:"팀"});
    await team.getByText("로그인 필요").waitFor();
    await shot("problems");
    // The projects are listed after the user left. Nothing is asked or started.
    await page.evaluate(() => { window.slow = "projectList"; });
    await team.getByRole("button",{name:"로그인",exact:true}).click();
    await page.waitForFunction(() => window.release);
    await page.evaluate(() => { panel.setVisible(false); release(); });
    await page.waitForTimeout(300);
    assert.equal(starts.length,0);
    await page.evaluate(() => panel.setVisible(true));
    await team.getByRole("button",{name:"로그인",exact:true}).click();
    await button("열기").click();
    await page.waitForFunction(() => selected.length === 1);
    assert.deepEqual({...starts[0],client:0,requestId:0},{project,environment:"docker",runtime:"codex",profile:"company",signIn:true,client:0,requestId:0,cols:100,rows:30,origin:"user"});
    await team.getByRole("button",{name:"로그인",exact:true}).click();
    await button("열기").waitFor();
    await again();
    await button("열기").waitFor({state:"detached"});
    logins.codex("company");
    await again();
    await team.getByText("로그인 필요").waitFor({state:"detached"});
    await choose(company,"팀 메뉴","연결 해제");
    await button("연결 해제").click();
    await company.getByText("팀",{exact:true}).waitFor({state:"detached"});
    console.log("ok another account in the profile, a missing login with sign-in, and its return");

    // The list changes while a menu or a dialog is open.
    const focused = () => page.evaluate(() => document.activeElement.ariaLabel ?? document.activeElement.textContent);
    const percent = n => page.evaluate(n => {
        window.edit = (action, b) => { if (action === "accountList") for (const a of b.real) if (a.runtime === "claude" && a.account) a.usage = {state:"ready",windows:[{label:"5시간",remaining:n}]}; };
        calls.length = 0;
        handlers[0]([],false);
    },n);
    const listed = async () => { await page.waitForFunction(() => calls.includes("accountList")); await page.waitForTimeout(300); };
    await page.getByRole("button",{name:"회사 계정 메뉴",exact:true}).click();
    await page.getByRole("menuitem",{name:"이름 변경"}).waitFor();
    await percent(33);
    await listed();
    assert.equal(await page.getByRole("menuitem",{name:"이름 변경"}).isVisible(),true,"an open menu stays");
    assert.notEqual(await focused(),"");
    await page.keyboard.press("Escape");
    await real.getByText(/33% 남음/).waitFor();
    assert.equal(await focused(),"회사 계정 메뉴");
    await company.getByRole("button",{name:"계정 연결"}).focus();
    await page.keyboard.press("Enter");
    await dialog.waitFor();
    await percent(44);
    await real.getByText(/44% 남음/).waitFor();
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
        assert.equal(await company.evaluate(e => document.activeElement?.dataset.card === "p:company" && document.activeElement.contains(e)),true,"the card of the profile has the focus, no other button of it");
        assert.equal(await company.locator(connected).count(),remaining - 1);
        if (early) await page.unroute("**/api");
        else {
            await connect("claude","새 회사");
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
    assert.equal(logins.untouched(),true,"nobody opened or changed a login");
    await page.evaluate(() => panel.dispose());
    assert.equal(await page.evaluate(() => document.querySelector("#root").childElementCount + handlers.length),0);
    assert.deepEqual(problems,[]);
    console.log("ok hidden panel is silent, narrow width, clean removal");
} finally {
    await browser.close();
    server.closeAllConnections(); server.close();
    rmSync(home,{recursive:true,force:true});
}
