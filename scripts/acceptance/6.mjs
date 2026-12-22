// Acceptance scenario 6: one issue event, one run, one session. One user, one page, one temporary HOME, from the first
// connection to the merge request, over six server deaths and two nights.
//   node scripts/acceptance/6.mjs          (from a built checkout; PW, BIN and SHOTS=<folder> are optional)
// Real: page in Chromium, server, terminal owner, processes, Git with a local bare remote.
// Stand-ins: Jira, GitLab (loopback servers), the `claude` program, the next day (the clock of the server and of the page is moved at a restart).
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gitlab, jira } from "../real-tests/integration-standins.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)),"../..");
process.env.PW ??= "/opt/homebrew/lib/node_modules/openclaw/node_modules/playwright-core";
process.env.BIN ??= join(homedir(),"Library/Caches/ms-playwright/chromium-1247/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
const {sandbox,accept,center,alive} = createRequire(import.meta.url)("../real-tests/web-support.cjs");
const began = Date.now(), token = "test-" + randomUUID();

// Clauses ----------------------------------------------------------------------------------------------------------
const results = new Map();
/** Work that a clause needs but does not claim. Its failure leaves the clauses that build on it unverified. */
async function clause(id, text, needs, check) {
    const missing = needs.filter(n => results.get(n)?.state !== "PASS");
    let state = "PASS", note = "";
    if (missing.length) { state = "NOT VERIFIED"; note = "needs " + missing.join(", "); }
    else try { note = await check() ?? ""; } catch (error) { state = "FAIL"; note = String(error.message).replace(/http:\/\/127\.0\.0\.1:\d+\/\w+/g,"[page]").replaceAll(token,"[token]").replace(/\u001b\[\d+m/g,"").replace(/\nCall log:\n([^\n]*)[^]*/,"$1").slice(0,900); await shot("failed-" + id); }
    results.set(id,{state,text});
    console.log(state + "  " + id + "  " + text + (note ? "  -- " + note : ""));
}
let page, shot = async () => undefined, folder;
const programs = new Set();

await sandbox(async t => {
    const {home,until} = t; folder = home;
    const app = t.folder("app"), bare = join(home,"remote.git"), day = 26 * 3600000;
    const issue = (n, more = {}) => ({key:"AB-" + n,title:"이슈 " + n,versions:["TMF 5.1"],cycle:"정기",...more});
    const tracker = await jira(token,[]), lab = await gitlab(token);
    const env = {HOME:home,CCC_PROFILE:"default",PATH:join(home,"bin") + ":/usr/bin:/bin:/usr/sbin:/sbin",SHELL:"/bin/sh",LANG:"en_US.UTF-8",GIT_CONFIG_NOSYSTEM:"1",CCC_DEVICE_BROKER_AUTO_START:"0"};
    const git = (cwd, ...args) => execFileSync("/usr/bin/git",args,{cwd,env,encoding:"utf8"}).trim();
    let server, offset = 0;
    try {
        // The user's repository. Its remote has the address of GitLab, and Git reaches a real bare repository there.
        writeFileSync(join(home,".gitconfig"),`[user]\n\tname = T\n\temail = t@example.invalid\n[init]\n\tdefaultBranch = main\n[url "${bare}"]\n\tinsteadOf = ${lab.url}/group/sub/app.git\n`);
        mkdirSync(bare); git(bare,"init","-q","--bare"); git(app,"init","-q");
        writeFileSync(join(app,"readme.txt"),"demo\n"); git(app,"add","."); git(app,"commit","-qm","처음");
        git(app,"branch","develop"); git(app,"remote","add","origin",lab.url + "/group/sub/app.git"); git(app,"push","-q","origin","main","develop");
        // Notes how it was started, leaves two changed files and stays open like the real CLI.
        writeFileSync(join(home,"bin/claude"),'#!/bin/sh\nfor last; do :; done\nprintf \'%s|%s\\n\' "$PWD" "$last" >> "$HOME/argv"\necho "$last" > result.txt; echo note > note.txt\necho "claude stand-in [$last]"\nexec /bin/cat\n',{mode:0o755});
        // AB-9 does not match the condition of the user. Only the webhook reports it.
        const hidden = issue(9);
        const assign = list => { list.find = f => [...list,hidden].find(f); tracker.issues = list; };
        assign([issue(1),issue(2),issue(3,{versions:["QMS 2"]}),issue(4),issue(5)]);

        // Server and observation ------------------------------------------------------------------------------------
        async function serve() {
            const clock = join(home,"clock.mjs");
            writeFileSync(clock,`const R = Date, by = ${offset}; globalThis.Date = class Date extends R { constructor(...a) { if (a.length) super(...a); else super(R.now() + by); } static now() { return R.now() + by; } };`);
            const child = spawn(process.execPath,["--import",clock,join(root,"dist/index.js"),"agent","serve"],{cwd:app,env,stdio:["ignore","pipe","pipe"]});
            let text = "";
            for (const stream of [child.stdout,child.stderr]) stream.on("data",chunk => { text += chunk; });
            programs.add(child.pid);
            const url = await until(() => { if (child.exitCode !== null) throw new Error("Server failed: " + text); return /http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/.exec(text)?.[0]; },"server");
            const origin = new URL(url).origin;
            server = {child,url,origin,text:() => text,async api(action, params = {}) {
                const response = await fetch(url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:origin},body:JSON.stringify({action,...params})}), value = await response.json();
                if (!response.ok) throw Object.assign(new Error(action + " " + value.code + " " + value.message),{code:value.code});
                return value;
            }};
        }
        const api = (action, params) => server.api(action,params);
        /** Dies without a word. The page is opened again at the new address. */
        async function replace(after = 0) {
            const closed = once(server.child,"exit");
            server.child.kill("SIGKILL"); await closed;
            offset += after;
            await serve();
            if (after) await context.addInitScript(by => { const R = Date; globalThis.Date = class Date extends R { constructor(...a) { if (a.length) super(...a); else super(R.now() + by); } static now() { return R.now() + by; } }; },offset);
            await page.goto(server.url);
            await page.locator(".dot.running").first().waitFor();
        }
        const project = async () => (await api("projectList")).projects[0].id;
        const sessions = async () => (await api("sessionList",{project:await project()})).sessions;
        const rules = async () => Object.fromEntries((await api("automationList")).rules.map(r => [r.name,r.id]));
        const runs = async name => { const rule = (await rules())[name]; return rule ? (await api("automationRuns",{rule})).runs : []; };
        const detail = run => api("automationRun",{run});
        /** Runs of the main rule by issue, as the user sees them. */
        async function state() {
            const all = await Promise.all((await runs("이슈 개발")).map(r => detail(r.id)));
            return Object.fromEntries(all.map(r => [r.event.data.issue.key,r]).sort(([a],[b]) => a < b ? -1 : 1));
        }
        const brief = async () => Object.fromEntries(Object.entries(await state()).map(([key,r]) => [key,r.status + (r.wait?.cause ? "/" + r.wait.cause : "")]));
        const settled = async (wanted, what) => { let now; await until(async () => { now = await brief(); return Object.entries(wanted).every(([k,v]) => now[k] === v); },what).catch(() => { throw new Error(what + ": wanted " + JSON.stringify(wanted) + ", got " + JSON.stringify(now)); }); return now; };
        const records = async () => Object.fromEntries((await api("integrationState")).records.map(r => [r.key,r]));
        const starts = () => existsSync(join(home,"argv")) ? readFileSync(join(home,"argv"),"utf8").trim().split("\n").map(l => l.split("|")) : [];
        const startsOf = key => starts().filter(([,prompt]) => prompt === "/talos:develop " + key).length;
        const posts = () => lab.requests.filter(r => r.method === "POST").length;
        const writes = () => [...tracker.requests.filter(r => r.method !== "GET" && !r.path.endsWith("/search")),...lab.requests.filter(r => r.method !== "GET")].length;
        const copies = () => git(app,"worktree","list","--porcelain").split("\n").filter(l => l.startsWith("worktree ")).length;
        /** Programs below the server and the terminal owner. */
        function processes() {
            const rows = execFileSync("/bin/ps",["-axo","pid=,ppid="],{encoding:"utf8"}).trim().split("\n").map(l => l.trim().split(/\s+/).map(Number)), found = new Set([server.child.pid,t.ownerPid()].filter(Boolean)), first = found.size;
            for (let size = 0; size !== found.size;) { size = found.size; for (const [pid,parent] of rows) if (found.has(parent)) found.add(pid); }
            return {below:found.size - first,owner:first - 1};
        }
        const world = async () => ({sessions:(await sessions()).length,...processes(),copies:copies(),branches:git(app,"branch","--list").split("\n").length,folders:readdirSync(home).filter(n => n.startsWith("app")).length,cli:starts().length,
            runs:(await api("automationRuns",{})).runs.length,records:Object.keys(await records()).length,notices:(await api("inboxList")).notices.length,writes:writes()});

        await serve();
        const {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1360,height:900}});
        page = await t.page(context,server.url);
        shot = async name => { if (process.env.SHOTS) await page.screenshot({path:join(process.env.SHOTS,name + ".png")}).catch(() => undefined); };
        const l = s => page.locator(s), auto = l(".auto"), press = name => auto.getByRole("button",{name,exact:true}).first().click();
        const show = id => l(`aside [data-key="v:${id}"]`).click();
        const settings = async (section, tab) => { await l("#settings").click(); await l(`[data-section="${section}"]`).click(); if (tab) await page.getByRole("tab",{name:tab,exact:true}).click(); };
        const issues = l(".ccc-integrations section:not([hidden])"), item = text => issues.locator(".ig-item").filter({hasText:text}).first();
        const notice = text => l("article.inbox-card").filter({hasText:text}).first();
        const agree = async () => { await l(accept).click(); await l("dialog").waitFor({state:"detached"}); };
        /** Opens one run of the main rule in the page. */
        async function openRun(key) {
            await show("automation");
            await l(".auto-rule").filter({hasText:"이슈 개발"}).click();
            await auto.getByRole("tab",{name:"실행 기록",exact:true}).click();
            await l(".auto-runs button").filter({hasText:key + " 이슈"}).click();
            await l(".auto-main").getByText("이벤트 내용과 실행 ID").waitFor();
        }
        async function answer(key, text) {
            await show("inbox");
            const card = notice(key + " 개발을 시작할까요?");
            await card.locator("textarea").fill(text);
            await card.getByRole("button",{name:"답변 보내기"}).click();
            await until(async () => (await state())[key].steps[0].activity.state === "done","answer of " + key);
        }

        // 1. Connect services, map solutions ------------------------------------------------------------------------
        await clause("setup","Jira, GitLab, mapping and limit are set in the page",[],async () => {
            await settings("integrations","연결");
            for (const [kind,name,url] of [["jira-server","Jira",tracker.url],["gitlab","GitLab",lab.url]]) {
                await issues.getByRole("button",{name:"연결 추가"}).click();
                await issues.getByLabel(/^서비스/).selectOption(kind);
                await issues.getByLabel(/^주소/).fill(url);
                await issues.getByLabel(/^토큰/).fill(token);
                await issues.getByRole("button",{name:"저장",exact:true}).click();
                await item(name).getByText("토큰 저장됨").waitFor();
                await item(name).getByRole("button",{name:"연결 확인"}).click();
                await page.getByText(name + ": Me 계정으로 연결했습니다.").waitFor();
            }
            await page.getByRole("tab",{name:"솔루션 매핑"}).click();
            await issues.getByLabel(/^시작 명령/).first().fill("/talos:develop {{issue.key}}");
            await addSolution("TMF","TMF *");
            await issues.getByRole("button",{name:"매핑 저장"}).click();
            await page.getByText(/매핑을 저장했습니다/).waitFor();
            await page.getByRole("tab",{name:"이슈",exact:true}).click();
            await issues.getByRole("button",{name:"새 조건 저장"}).click();
            await page.getByText("조건을 저장했습니다.").waitFor();
            await issues.getByLabel("동시에 개발할 이슈 수").fill("2");
            await issues.getByRole("button",{name:"적용"}).click();
            await issues.getByText("개발 중 0 / 2").waitFor();
            await issues.getByRole("button",{name:"조회"}).click();
            await item("AB-3").getByText("매핑 후 시작").waitFor();
            await shot("1-issues");
        });
        async function addSolution(name, match) {
            await issues.getByRole("button",{name:"솔루션 추가"}).click();
            const card = l(".ccc-integrations section:not([hidden]) > .ig-card").last();
            await card.getByLabel("솔루션",{exact:true}).fill(name);
            await card.getByLabel(/fixVersions 값/).fill(match);
            await card.getByLabel(/^프로젝트/).selectOption({label:"app"});
            await card.getByRole("button",{name:"저장소 추가"}).click();
            await card.getByLabel(/^저장소/).selectOption({label:"app"});
            await card.getByLabel("기준 브랜치",{exact:true}).fill("develop");
        }

        // 2. The rule, looked at before it is used -------------------------------------------------------------------
        const card = id => l(`.auto-main .auto-card[data-step="${id}"]`);
        const addStep = async type => { await auto.getByLabel("단계 추가").selectOption(type); await card(type.replace(".","-")).waitFor(); };
        let before;
        await clause("preview","previews of mapping and rule start nothing (sessions, programs, copies, runs, outside writes)",["setup"],async () => {
            await until(async () => (await records())["AB-1"] === undefined,"nothing started yet");
            // No session yet, so a program below the server is one of its short looks at folders and tools, and it ends.
            before = await until(async () => { const now = await world(); return !now.below && now; },"a server at rest");
            await page.getByRole("tab",{name:"솔루션 매핑"}).click();
            await issues.getByLabel("솔루션 필드 값").fill("TMF 5.1");
            await issues.getByRole("button",{name:"미리보기",exact:true}).click();
            await item("TMF 5.1").getByText(/app ← develop/).waitFor();
            await issues.getByRole("button",{name:"실제 이슈로 확인"}).click();
            await item("AB-1").getByText(/talos:develop AB-1/).waitFor();
            await item("AB-3").getByText(/대기/).waitFor();
            await shot("2-mapping-preview");
            await show("automation");
            await press("새 자동화");
            await auto.getByLabel("자동화 이름").fill("이슈 개발");
            await auto.getByLabel("프로젝트",{exact:true}).selectOption("");
            await auto.getByLabel("시작 조건").selectOption("issue.assigned");
            await auto.getByLabel("연결 이름",{exact:true}).fill("Jira");
            await auto.getByLabel("조건 (JQL 또는 검색식)",{exact:true}).fill("assignee = currentUser()");
            await auto.getByLabel("확인 간격 (초)",{exact:true}).fill("30");
            await addStep("ask");
            await card("ask").getByLabel("질문 *",{exact:true}).fill("{{issue.key}} 개발을 시작할까요?");
            await addStep("issue.start");
            await card("issue-start").getByLabel("이슈 키 * 연결").selectOption("issue.key");
            await card("issue-start").getByLabel("연결 이름",{exact:true}).fill("Jira");
            await addStep("session.wait");
            await card("session-wait").getByLabel("세션 * 연결").selectOption("steps.issue-start.session");
            await addStep("approve");
            await card("approve").getByLabel("승인할 내용 *",{exact:true}).fill("{{issue.key}} 병합 요청을 만들까요?");
            await addStep("issue.merge-requests");
            await card("issue-merge-requests").getByLabel("이슈 키 * 연결").selectOption("issue.key");
            await card("issue-merge-requests").getByLabel("연결 이름",{exact:true}).fill("Jira");
            await shot("3-rule");
            await auto.getByRole("tab",{name:"미리보기",exact:true}).click();
            const sample = auto.getByLabel("예시 이벤트 내용");
            await sample.fill(JSON.stringify({issue:{key:"AB-1",title:"이슈 1",url:"",status:"Open",fields:{}},connection:""}));
            const read = tracker.requests.length;
            await auto.getByRole("button",{name:"미리보기",exact:true}).click();
            await l(".auto-main .auto-card").filter({hasText:"issue-start"}).getByText("실행 예정").waitFor();
            await shot("4-rule-preview");
            await t.delay(700);
            await until(async () => JSON.stringify(await world()) === JSON.stringify(before),"unchanged world").catch(async () => assert.deepEqual(await world(),before));
            return JSON.stringify(before) + ", Jira was only read (" + (tracker.requests.length - read) + " requests)";
        });

        // 3. Five issues at once -------------------------------------------------------------------------------------
        await clause("limit-runs","five assigned issues: three runs open, two wait for a place",["preview"],async () => {
            await press("적용하고 켜기");
            await auto.getByText("적용한 버전 1",{exact:false}).waitFor();
            const now = await settled({"AB-1":"answer","AB-2":"answer","AB-3":"answer","AB-4":"queued","AB-5":"queued"},"three questions and two in the queue");
            assert.equal((await sessions()).length,0,"no session before an answer");
            await auto.getByRole("tab",{name:"실행 기록",exact:true}).click();
            await until(async () => await l(".auto-runs").getByText("동시 실행 한도로 대기").count() === 2,"the page shows the queue");
            await shot("5-runs");
            return JSON.stringify(now);
        });

        // 4. The same event twice -----------------------------------------------------------------------------------
        let deliver, webhookRun;
        await clause("twice","the same webhook delivery sent twice at the same moment: one run, one session, one CLI",["setup"],async () => {
            await show("automation");
            await press("새 자동화");
            await until(async () => await auto.getByLabel("자동화 이름").inputValue() === "새 자동화","new form");
            await auto.getByLabel("자동화 이름").fill("이슈 알림");
            await auto.getByLabel("프로젝트",{exact:true}).selectOption("");
            await auto.getByLabel("시작 조건").selectOption("webhook");
            await addStep("issue.start");
            await card("issue-start").getByLabel("이슈 키 *",{exact:true}).fill("{{issue.key}}");
            await card("issue-start").getByLabel("연결 이름",{exact:true}).fill("Jira");
            await addStep("delay");
            await card("delay").getByLabel("분 *",{exact:true}).fill("60");
            await press("적용하고 켜기");
            await auto.getByText("적용한 버전 1",{exact:false}).waitFor();
            await press("비밀 값 만들기");
            const secret = /Bearer (\S+)/.exec(await l(".auto-main pre").filter({hasText:"Bearer"}).textContent())[1], rule = (await rules())["이슈 알림"];
            deliver = async id => { const r = await fetch(server.origin + "/hooks/automation/" + rule,{method:"POST",headers:{"X-CCC-Delivery":id,Authorization:"Bearer " + secret},body:JSON.stringify({issue:{key:"AB-9"}})}); assert.equal(r.status,202); return (await r.json()).runs; };
            const [a,b] = await Promise.all([deliver("event-1"),deliver("event-1")]);
            assert.deepEqual(a,b); [webhookRun] = a;
            await until(async () => (await detail(webhookRun)).status === "time","started issue");
            await until(() => startsOf("AB-9"),"CLI");
            assert.deepEqual([(await runs("이슈 알림")).length,(await sessions()).length,startsOf("AB-9"),copies()],[1,1,1,2]);
        });
        await clause("twice-other","a second, different delivery for the same issue finds the same session",["twice"],async () => {
            const [run] = await deliver("event-2");
            await until(async () => (await detail(run)).status === "time","second delivery");
            assert.equal((await detail(run)).steps[0].activity.output.session,(await detail(webhookRun)).steps[0].activity.output.session);
            assert.deepEqual([(await sessions()).length,startsOf("AB-9")],[1,1]);
        });

        // 5. The night ----------------------------------------------------------------------------------------------
        await clause("restart-answer","server killed while runs wait for an answer, a place or a time: same runs, same questions, the repeated events add nothing",["limit-runs","twice"],async () => {
            const was = await state(), session = (await sessions())[0], polls = tracker.requests.filter(r => r.path.endsWith("/search")).length;
            await replace(day);
            await until(() => tracker.requests.filter(r => r.path.endsWith("/search")).length > polls,"Jira reports the same assignments again");
            assert.deepEqual(await deliver("event-1"),[webhookRun]);
            await t.delay(1000);
            const now = await state();
            assert.deepEqual(Object.values(now).map(r => [r.id,r.status,r.wait?.id]),Object.values(was).map(r => [r.id,r.status,r.wait?.id]));
            assert.deepEqual((await sessions()).map(s => [s.id,s.state,s.pid]),[[session.id,"running",session.pid]]);
            // The hour of the webhook runs passed in the night. Their first step is not done again.
            await until(async () => (await runs("이슈 알림")).every(r => r.status === "done"),"end of the timed wait");
            assert.deepEqual([(await runs("이슈 개발")).length,(await runs("이슈 알림")).length,startsOf("AB-9"),(await detail(webhookRun)).steps[0].activity.attempts.length],[5,2,1,1]);
        });
        await clause("next-day","the question is answered in the Inbox on the next day and the run goes on",["restart-answer"],async () => {
            await show("inbox");
            await notice("AB-1 개발을 시작할까요?").waitFor();
            await shot("6-inbox-next-day");
            await answer("AB-1","네");
            await until(async () => (await records())["AB-1"]?.state === "started","session of AB-1");
            const run = (await state())["AB-1"], asked = run.createdAt, replied = run.steps[0].activity.attempts.at(-1).endedAt;
            assert(replied - asked > 24 * 3600000,"answered " + (replied - asked) / 3600000 + " h later");
            await until(() => startsOf("AB-1"),"CLI");
            assert.equal(startsOf("AB-1"),1);
            return "the clock of server and page was moved by 26 h at the restart; answered after " + ((replied - asked) / 3600000).toFixed(1) + " h";
        });
        await clause("limit-issues","with two issues in development the next one waits for a place",["next-day"],async () => {
            await answer("AB-2","네");
            await settled({"AB-1":"event","AB-2":"limit/places"},"AB-2 waits");
            const open = Object.values(await records()).filter(r => r.main === "running").map(r => r.key).sort();
            assert.deepEqual(open,["AB-1","AB-9"]);
            assert.equal(startsOf("AB-2"),0);
            await settings("integrations","이슈");
            await issues.getByText("개발 중 2 / 2").waitFor();
            await item("AB-2").getByText("자리 대기").waitFor();
        });
        await clause("mapping","an issue without a mapping starts nothing, says why, and gives its place to the next",["limit-issues"],async () => {
            await answer("AB-3","네");
            await settled({"AB-3":"time/setup","AB-4":"answer","AB-5":"queued"},"AB-3 waits for the mapping and AB-4 asks");
            const {wait} = (await state())["AB-3"], record = (await records())["AB-3"];
            assert.match(wait.question,/이 값에 연결된 솔루션이 없습니다.*매핑/); assert.deepEqual([record.state,record.reason,record.session],["waiting","mapping",undefined]);
            await openRun("AB-3");
            await l(".auto-main").getByText("설정 대기").first().waitFor();
            await l(".auto-main").getByText(/연결된 솔루션이 없습니다/).first().waitFor();
            await shot("7-run-mapping");
            await show("inbox");
            await notice("AB-3 시작 대기").getByText(/연결된 솔루션이 없습니다/).waitFor();
            await shot("8-inbox-mapping");
            await notice("AB-3 시작 대기").getByRole("button",{name:"연동 설정 열기"}).click();
            await page.getByRole("tab",{name:"이슈",exact:true}).click();
            await item("AB-3").getByText("매핑 필요").waitFor();
            await item("AB-3").getByRole("button",{name:"매핑 설정"}).waitFor();
            await shot("9-issue-mapping");
            return wait.question;
        });

        // 6. Dies while every other kind of wait is open ------------------------------------------------------------
        await clause("restart-waits","server killed with a running session, a place, a mapping, a pause and the queue open: nothing starts twice",["mapping"],async () => {
            await openRun("AB-4");
            await press("일시정지");
            const wanted = {"AB-1":"event","AB-2":"limit/places","AB-3":"time/setup","AB-4":"paused","AB-5":"queued"};
            await settled(wanted,"all waits");
            const was = await state(), open = (await sessions()).map(s => [s.id,s.pid,s.state]).sort(), begun = starts().length;
            await replace();
            await t.delay(1500);
            await settled(wanted,"all waits after the restart");
            const now = await state();
            assert.deepEqual(Object.values(now).map(r => r.id),Object.values(was).map(r => r.id));
            assert.deepEqual((await sessions()).map(s => [s.id,s.pid,s.state]).sort(),open);
            assert.equal(starts().length,begun);
            await openRun("AB-4");
            await press("계속");
            await settled({"AB-4":"answer"},"AB-4 asks again");
            return JSON.stringify(wanted);
        });

        // 7. The user commits the work of AB-1. The answers get lost -------------------------------------------------
        const panel = l('[data-panel="git"]'), sheet = panel.locator(".git-sheet"), copy = join(home,"app--feature-AB-1");
        const count = () => Number(git(copy,"rev-list","--count","develop..HEAD"));
        async function openWork(key) {
            const {session} = (await records())[key];
            await l(`.tree [data-key="s:${session}"]`).click();
            await l(center + " .stage").waitFor();
            if (!await panel.isVisible()) await l('[data-tool="git"]').click();
            await panel.locator(".git-branch").filter({hasText:"feature/" + key}).waitFor();
        }
        /** The narrow panel shows changes and history one at a time. */
        async function history(subject) {
            await panel.getByRole("tab",{name:"기록",exact:true}).click();
            const row = panel.locator(".git-graph .subject",{hasText:subject});
            await row.first().waitFor();
            assert.equal(await row.count(),1);
            await panel.getByRole("tab",{name:"변경",exact:true}).click();
        }
        async function commit(file, message) {
            const row = panel.locator(".git-work .git-row",{hasText:file});
            await row.hover();
            await row.getByRole("button",{name:"스테이징",exact:true}).click();
            await until(() => git(copy,"diff","--cached","--name-only") === file,"staged " + file);
            await panel.locator(".git-commit textarea").fill(message);
            await panel.getByRole("button",{name:"커밋…"}).click();
            await sheet.getByText("커밋할 파일 1").waitFor();
            await sheet.getByRole("button",{name:"커밋",exact:true}).click();
        }
        await clause("git-screen","the Git panel is readable after the Inbox was used in the same page (no control is cut off)",["next-day"],async () => {
            await openWork("AB-1");
            await shot("10-git");
            const cut = await panel.locator(".git-bar button:visible, .git-commit button:visible").evaluateAll(all => all.filter(b => b.scrollWidth > b.clientWidth + 1 && getComputedStyle(b).textOverflow !== "ellipsis").map(b => b.textContent + " " + b.clientWidth + "/" + b.scrollWidth + " px"));
            assert.equal(cut.join(", "),"","controls narrower than their text");
        });
        await clause("commit-lost","the answer of a commit is lost on the way: one commit, the page says so and sends nothing again",["next-day"],async () => {
            await openWork("AB-1");
            let sent = 0;
            await page.route("**/api",async route => {
                const body = route.request().postDataJSON();
                if (body.action !== "gitRun" || body.request?.kind !== "commit") return route.continue();
                sent++;
                await route.fetch(); await route.abort("connectionreset");
            });
            await commit("result.txt","AB-1 결과");
            await panel.getByText(/연결이 끊겼지만 커밋된 것을 확인했습니다/).waitFor({timeout:15000});
            await shot("11-commit-lost");
            await t.delay(1500);
            await page.unroute("**/api");
            assert.deepEqual([sent,count()],[1,1]);
            // What the user would press next finds nothing left to commit, and no message for it.
            assert.deepEqual([await sheet.count(),await panel.locator(".git-commit textarea").inputValue()],[0,""]);
            assert(await panel.getByRole("button",{name:"커밋…"}).isDisabled(),"nothing is staged any more");
            await shot("12-commit-after");
            await history("AB-1 결과");
        });
        await clause("commit-killed","the server dies while the commit is under way: one commit after the restart",["commit-lost"],async () => {
            const hook = join(app,".git/hooks/post-commit");
            writeFileSync(hook,"#!/bin/sh\nsleep 1.5\n"); chmodSync(hook,0o755);
            const waits = await brief();
            await commit("note.txt","AB-1 메모");
            await until(() => count() === 2,"commit whose hook still runs");
            await replace();
            rmSync(hook);
            await openWork("AB-1");
            await t.delay(1500);
            await history("AB-1 메모");
            assert.deepEqual([count(),git(copy,"status","--porcelain")],[2,""]);
            assert.deepEqual(await brief(),waits);
            await until(async () => await panel.getByRole("button",{name:"Push",exact:true}).isEnabled(),"push possible");
            await panel.getByRole("button",{name:"Push",exact:true}).click();
            await sheet.getByRole("button",{name:"Push",exact:true}).click();
            await sheet.waitFor({state:"detached"});
            assert.equal(git(bare,"rev-parse","feature/AB-1"),git(copy,"rev-parse","HEAD"));
            await shot("12b-pushed");
        });

        // 8. The work ends, the next issue takes the place ------------------------------------------------------------
        await clause("place-free","the session of AB-1 ends: its run asks for approval and AB-2 starts once",["restart-waits","commit-killed"],async () => {
            if (await l(center + " [data-action=claim]").isVisible()) await t.claim(page,center);
            await l(center + " .xterm:visible").click();
            await page.keyboard.press("Control+d");
            await settled({"AB-1":"approval"},"approval");
            await until(() => startsOf("AB-2"),"CLI of AB-2");
            assert.deepEqual([startsOf("AB-1"),startsOf("AB-2"),(await records())["AB-2"].main],[1,1,"running"]);
            await t.delay(1500);
            return "1.5 s later the run of AB-2 says " + (await brief())["AB-2"];
        });
        await clause("inbox-screen","the Inbox is readable after the Git panel was used in the same page (cards below each other)",["place-free"],async () => {
            await show("inbox");
            await notice("AB-1 병합 요청을 만들까요?").waitFor();
            await shot("13a-inbox-after-git");
            const places = await l("article.inbox-card").evaluateAll(all => all.map(c => c.getBoundingClientRect()).map(b => [b.x,b.y,b.width].map(Math.round)));
            assert(places.every(([x],i) => x === places[0][0] && (!i || places[i][1] > places[i - 1][1])),"cards at [x, y, width]: " + JSON.stringify(places));
        });
        await clause("restart-approval","server killed while the approval is open, second night: the same approval, no merge request yet",["place-free"],async () => {
            const was = (await state())["AB-1"].wait.id;
            await replace(day);
            await settled({"AB-1":"approval","AB-2":"event"},"after the restart");
            assert.deepEqual([(await state())["AB-1"].wait.id,lab.merges.length,posts()],[was,0,0]);
        });

        // 9. GitLab creates the merge request, then nobody can say so -------------------------------------------------
        await clause("merge-unclear","the answer of the merge request is lost and GitLab cannot be asked: the run waits, nothing is sent again",["restart-approval"],async () => {
            // The search before the creation still works, every later one does not.
            lab.faults.push({match:"POST",lose:true},...Array.from({length:60},() => ({get match() { return posts() ? "GET /api/v4/projects/" : "nothing yet"; },status:503})));
            await show("inbox");
            const card = notice("AB-1 병합 요청을 만들까요?");
            await shot("13-approval");
            await card.getByRole("button",{name:"승인",exact:true}).click();
            await until(() => posts() === 1,"creation");
            await settled({"AB-1":"unconfirmed"},"unclear merge request");
            assert.deepEqual([lab.merges.length,posts()],[1,1]);
            await openRun("AB-1");
            await shot("14-unconfirmed");
        });
        await clause("merge-restart","server killed in that state, then checked again: the existing merge request is adopted",["merge-unclear"],async () => {
            await replace();
            await t.delay(1000);
            await settled({"AB-1":"unconfirmed"},"after the restart");
            assert.equal(posts(),1);
            lab.faults.length = 0;
            await show("inbox");
            await l("article.inbox-card").filter({hasText:"실행됐는지 확인할 수 없습니다"}).getByRole("button",{name:"다시 확인"}).click();
            await settled({"AB-1":"done"},"finished run");
            const step = (await state())["AB-1"].steps.at(-1).activity;
            assert.deepEqual([lab.merges.length,posts(),lab.merges[0].source,lab.merges[0].target,step.how,step.output.requests[0].id],[1,1,"feature/AB-1","develop","reconciled","1"]);
            await openRun("AB-1");
            await shot("15-done");
        });
        await clause("merge-page","a merge request made by hand whose answer is lost exists once, and the rule adopts it later",["merge-restart"],async () => {
            await settings("integrations","이슈");
            await item("AB-2").getByRole("button",{name:"병합 요청"}).click();
            await item("AB-2").getByText(/새로 만들기/).click();
            lab.faults.push({match:"POST",lose:true});
            await item("AB-2").getByRole("button",{name:"MR 만들기"}).click();
            await item("AB-2").getByRole("link",{name:"MR !2"}).waitFor();
            await shot("16-merge-by-hand");
            assert.deepEqual([lab.merges.length,posts()],[2,2]);
            await l(`.tree [data-key="s:${(await records())["AB-2"].session}"]`).click();
            await l(center + " .stage").waitFor();
            if (await l(center + " [data-action=claim]").isVisible()) await t.claim(page,center);
            await l(center + " .xterm:visible").click();
            await page.keyboard.press("Control+d");
            await settled({"AB-2":"approval"},"approval of AB-2");
            await show("inbox");
            await notice("AB-2 병합 요청을 만들까요?").getByRole("button",{name:"승인",exact:true}).click();
            await settled({"AB-2":"done"},"finished AB-2");
            assert.deepEqual([lab.merges.length,posts()],[2,2]);
        });

        // 10. The missing mapping is added ---------------------------------------------------------------------------
        await clause("mapping-added","adding the mapping from the waiting issue starts it once, without another answer",["mapping","merge-page"],async () => {
            await settings("integrations","이슈");
            await item("AB-3").getByRole("button",{name:"매핑 설정"}).click();
            assert.equal(await issues.getByLabel("솔루션 필드 값").inputValue(),"QMS 2");
            await addSolution("QMS","QMS *");
            await issues.getByRole("button",{name:"매핑 저장"}).click();
            await until(() => startsOf("AB-3"),"CLI of AB-3");
            assert.equal((await records())["AB-3"].main,"running");
            await t.delay(1500);
            await openRun("AB-3"); await shot("16b-run-after-mapping");
            const late = (await brief())["AB-3"];
            // The run itself looks again after five minutes. One more death takes the clock there.
            await replace(6 * 60000);
            await settled({"AB-3":"event"},"the run of AB-3 follows its session");
            return "1.5 s after the session opened its run says " + late;
        });
        await clause("totals","at the end every issue has one run and at most one session, whatever happened in between",["mapping-added"],async () => {
            await t.delay(500);
            const by = starts().map(([,p]) => p.split(" ")[1]).sort(), all = await sessions();
            assert.deepEqual(by,["AB-1","AB-2","AB-3","AB-9"]);
            assert.deepEqual([all.length,new Set(all.map(s => s.id)).size,(await runs("이슈 개발")).length,(await runs("이슈 알림")).length,copies(),lab.merges.length,posts()],[4,4,5,2,5,2,2]);
            assert(!server.text().includes(token));
            for (const p of [t.ownerPid(),...all.map(s => s.pid)]) if (p) programs.add(p);
            await show("automation"); await press("전체 기록"); await l(".auto-runs button").first().waitFor(); await shot("17-end");
            return JSON.stringify(await brief());
        });
        const unread = "a restart while a run waits for the limit or the login of an account";
        results.set("restart-account",{state:"NOT VERIFIED",text:unread});
        console.log("NOT VERIFIED  restart-account  " + unread + "  -- an agent on this computer has no known account, so only a Docker session can wait for one");
        // A request that this script cut on purpose is no fault of the page.
        for (let i = t.problems.length; i--;) if (/ERR_CONNECTION_RESET|Failed to load resource/.test(t.problems[i])) t.problems.splice(i,1);
        await clause("page","no error in the page during the whole flow",[],() => { const found = t.problems.splice(0); assert.deepEqual(found,[]); });
    } finally {
        if (server && server.child.exitCode === null && server.child.signalCode === null) { const closed = once(server.child,"exit"); server.child.kill("SIGKILL"); await closed; }
        tracker.close(); lab.close();
    }
});
await clause("clean","the script leaves no program and no folder",[],() => { assert.deepEqual([...programs].filter(alive),[]); assert(!existsSync(folder)); return programs.size + " programs ended"; });
const states = [...results.values()].map(r => r.state), of = s => states.filter(x => x === s).length;
console.log(`${of("PASS")} passed, ${of("FAIL")} failed, ${of("NOT VERIFIED")} not verified, ${Math.round((Date.now() - began) / 1000)} s`);
if (!states.length || of("FAIL")) process.exitCode = 1;
