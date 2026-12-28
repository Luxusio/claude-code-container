// The automation panel in Chromium against a real server from a built checkout, in a temporary HOME.
// Stand-in: the page around the panel. Env: PW (playwright-core), BIN (Chromium), SHOTS (folder for pictures).
const { offeredBy, pickFrom } = require("./pick.cjs");
const { chromium } = require(process.env.PW || "playwright-core");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { createServer } = require("node:http");
const { mkdirSync, mkdtempSync, realpathSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const { once } = require("node:events");
const { trialHome } = require("./trial-home.cjs");

const harness = `
import "./web/ui/tokens/tokens.css";
import { mount } from "./web/automation/panel";
import { RequestError } from "./web/app/contract";
const request = async (action, params = {}) => { const r = await fetch("/api",{method:"POST",body:JSON.stringify({action,...params})}); const v = await r.json(); window.calls.push(action); if (!r.ok) throw new RequestError(v.code,v.message,v.details,{kind:v.kind,action,original:v.message}); return v; };
Object.assign(window,{calls:[],failures:[],said:[],asked:[],selected:[]});
const app = {request,open() {},select:s => window.selected.push(s),say:t => window.said.push(t),failed:e => window.failures.push(e.code ?? String(e)),confirm:async q => { window.asked.push(q); return true; },
  async change({run}) { return {value:await run((...sent) => this.request(...sent)),told:false}; },
  onEvents(types,handle) { let on = true; (async () => { let after = 0; while (on) { const v = await request("eventList",{after,wait:5000}).catch(() => undefined); if (!v) return; after = v.sequence; const e = v.events.filter(e => types.includes(e.type)); if (e.length || v.gap) handle(e,v.gap); } })(); return () => { on = false; }; }};
// The question for it belongs to the real page.
request("projectList").then(async ({projects}) => { await request("projectTrust",{project:projects[0].id,trusted:true}); window.panel = mount(document.getElementById("panel"),app,{project:projects[0].id}); window.panel.setVisible(true); });
`;
(async () => {
    const home = realpathSync(mkdtempSync("/tmp/ccc-w-")), root = join(home,"app");
    mkdirSync(root);
    const server = spawn(process.execPath,[join(process.cwd(),"dist/index.js"),"agent","serve"],{cwd:root,env:{...trialHome(home),PATH:"/usr/bin:/bin",SHELL:"/bin/sh",LANG:"en_US.UTF-8",CCC_AUTOMATION:"1",CCC_PROFILE:"default",CCC_DEVICE_BROKER_AUTO_START:"0"}});
    let browser, web;
    try {
        const url = await new Promise((done,fail) => { setTimeout(() => fail(Error("no server")),15000).unref(); server.stdout.on("data",c => { const m = /http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/.exec(String(c)); if (m) done(m[0]); }); });
        const { build } = await import("esbuild-wasm"), { pageStyles } = await import("../lib/page-styles.mjs");
        const bundle = (await build({stdin:{contents:harness,resolveDir:process.cwd(),loader:"ts"},bundle:true,plugins:[pageStyles],format:"esm",target:"es2022",write:false})).outputFiles[0].text;
        web = createServer(async (req,res) => {
            if (req.url === "/panel.js") return res.setHeader("Content-Type","text/javascript").end(bundle);
            if (req.url !== "/api") return res.setHeader("Content-Type","text/html").end('<!doctype html><meta charset=utf-8><style>body{margin:0;background:var(--bg);color:var(--text);font:var(--size)/1.5 var(--font)}#panel{height:100vh}</style><div id=panel></div><script type=module src=/panel.js></script>');
            let body = ""; for await (const c of req) body += c;
            const r = await fetch(url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(url).origin},body}).catch(() => undefined);
            res.statusCode = r?.status ?? 502; res.end(r ? await r.text() : "{}");
        }).listen(0,"127.0.0.1");
        await once(web,"listening");
        browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
        const page = await browser.newPage({viewport:{width:1200,height:850}}), errors = [];
        page.on("pageerror",e => errors.push(e.message)); page.setDefaultTimeout(15000);
        const shot = name => process.env.SHOTS ? page.screenshot({path:join(process.env.SHOTS,"automation-" + name + ".png")}) : undefined;
        const click = name => page.getByRole("button",{name,exact:true}).first().click();
        const tab = name => page.getByRole("tab",{name,exact:true}).click();
        const addStep = type => pickFrom(page.getByLabel("단계 추가"),type);
        await page.goto("http://127.0.0.1:" + web.address().port);
        // With no rules the page begins with the first question.
        await click("빈 자동화로 직접 만들기"); await click("고급");
        await page.getByLabel("자동화 이름").fill("셸 열기");
        await pickFrom(page.getByLabel("시작 조건"),"issue.assigned");
        await addStep("ask");
        await page.getByLabel("질문 *",{exact:true}).fill("진행할까요? ");
        await pickFrom(page.getByLabel("질문 * 연결"),"issue.key");
        assert.equal(await page.getByLabel("질문 *",{exact:true}).inputValue(),"진행할까요? 〔이슈 키〕");
        await addStep("session.start");
        // Applying an incomplete rule names the missing values and starts nothing.
        await click("적용하고 켜기");
        await page.getByText("도구: 값이 필요합니다.").waitFor();
        await pickFrom(page.getByLabel("도구 *",{exact:true}),"shell");
        await pickFrom(page.getByLabel("실행 환경 *",{exact:true}),"local");
        await page.getByText("함께 쓸 폴더",{exact:true}).first().scrollIntoViewIfNeeded();
        await shot("step");
        await addStep("session.wait");
        const offered = await offeredBy(page.getByLabel("세션 * 연결"));
        assert(offered.some(o => o.includes("session")) && !offered.some(o => o.includes("dirty")));
        await pickFrom(page.getByLabel("세션 * 연결"),"steps.session-start.session");
        await page.getByText("← 2. 터미널 세션 열기 › session",{exact:true}).waitFor();
        await addStep("code");
        await page.locator(".cm-content").click();
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.insertText("export default async function (ccc: any) { return {한글: 1}; }");
        await shot("editor");
        // The same document in the code view, and back without losing the code step.
        await tab("전체 코드");
        await page.locator(".cm-content").waitFor();
        await tab("화면 편집");
        await page.locator(".cm-content").getByText("한글").waitFor();
        await tab("미리보기");
        await page.getByRole("button",{name:"미리보기",exact:true}).click();
        await page.getByText("쓰기 권한").first().waitFor();
        await shot("preview");
        assert(!(await page.evaluate(() => window.calls)).includes("sessionStart"));
        await click("적용하고 켜기");
        // The code is shown as it was written, and only this answer allows it.
        const review = page.getByRole("dialog",{name:"코드 검토: code"});
        await review.locator("pre").getByText("{ return {한글: 1}; }",{exact:false}).waitFor();
        await shot("review");
        await review.getByRole("button",{name:"검토함"}).click();
        await page.getByText("적용한 버전 1",{exact:false}).waitFor();
        await page.locator("dialog").waitFor({state:"detached"});
        await click("직접 시작");
        const answer = page.getByLabel("답변",{exact:true});
        await answer.waitFor();
        await page.getByText("진행할까요? ABC-123",{exact:true}).waitFor();
        await answer.fill("네");
        await click("답변 보내기");
        await page.getByText("이벤트 대기").first().waitFor();
        await shot("run");
        await click("세션 열기");
        const [target] = await page.evaluate(() => window.selected);
        const api = (action,params) => page.evaluate(async ([action,params]) => (await fetch("/api",{method:"POST",body:JSON.stringify({action,...params})})).json(),[action,params]);
        const client = crypto.randomUUID();
        await api("sessionClaim",{project:target.project,id:target.session,client});
        await api("sessionInput",{project:target.project,id:target.session,client,data:"exit\r"});
        // The end of the session reaches the open page without a click.
        await page.locator(".auto-bar .ui-badge[data-state=done]").waitFor();
        await shot("done");
        // A rule for every project asks for one at the start. Its end reaches the Inbox only because the rule says so.
        await click("새 자동화"); await click("빈 자동화로 직접 만들기"); await click("고급");
        await page.waitForFunction(() => document.querySelector("[aria-label='자동화 이름']")?.value === "새 자동화");
        await page.getByLabel("자동화 이름").fill("모든 프로젝트용");
        await pickFrom(page.getByLabel("프로젝트",{exact:true}),"");
        await pickFrom(page.getByLabel("시작 조건"),"webhook");
        await addStep("session.start");
        await pickFrom(page.getByLabel("도구 *",{exact:true}),"shell");
        await pickFrom(page.getByLabel("실행 환경 *",{exact:true}),"local");
        await click("적용하고 켜기");
        await page.getByText("이 단계에는 프로젝트가 필요합니다.",{exact:false}).first().waitFor();
        await pickFrom(page.getByLabel("시작 조건"),"event");
        await pickFrom(page.getByLabel("이벤트",{exact:true}),"git.changed");
        await page.getByText("30초마다 확인합니다",{exact:false}).waitFor();
        await pickFrom(page.getByLabel("시작 조건"),"manual");
        await page.getByLabel("완료 알림").check();
        await click("적용하고 켜기");
        const place = page.getByLabel("시작할 프로젝트");
        await place.waitFor();
        await click("직접 시작");
        await page.getByText("시작할 프로젝트를 선택하세요.",{exact:true}).waitFor();
        await pickFrom(place,{index:1});
        await click("직접 시작");
        await page.locator(".auto-bar .ui-badge[data-state=done]").waitFor();
        await page.getByText("기록 · 시도 1회").first().click();
        await page.getByText("작업 폴더",{exact:false}).first().waitFor();
        assert.deepEqual((await api("inboxList",{})).notices.filter(n => n.kind === "completed").map(n => n.title),["모든 프로젝트용"]);
        await shot("project");
        await page.setViewportSize({width:380,height:760});
        assert(await page.evaluate(() => {
            const all = document.documentElement, main = document.querySelector(".auto-main");
            return all.scrollWidth <= innerWidth && all.scrollHeight <= innerHeight && main.scrollWidth <= main.clientWidth + 1;
        }),"fits a narrow window");
        await page.waitForTimeout(300);
        await shot("narrow");
        const before = await page.evaluate(() => { window.panel.setVisible(false); return window.calls.filter(c => c !== "eventList").length; });
        await page.waitForTimeout(1500);
        assert.equal(await page.evaluate(() => window.calls.filter(c => c !== "eventList").length),before,"a hidden panel asks nothing");
        await page.evaluate(() => window.panel.dispose());
        assert.equal(await page.evaluate(() => document.getElementById("panel").childElementCount),0);
        assert.deepEqual([errors,await page.evaluate(() => window.failures)],[[],[]]);
        console.log("PASS automation panel");
    } finally {
        await browser?.close(); web?.closeAllConnections(); web?.close();
        server.kill("SIGTERM"); if (server.exitCode === null) await once(server,"exit");
        const file = join(home,".ccc/server/pty/owner.json"), fs = require("node:fs");
        if (fs.existsSync(file)) { const {pid} = JSON.parse(fs.readFileSync(file,"utf8")).identity; try { process.kill(pid,"SIGTERM"); } catch { /* ended */ } await new Promise(r => setTimeout(r,800)); }
        rmSync(home,{recursive:true,force:true});
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
