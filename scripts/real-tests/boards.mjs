// A list of issues on 홈: made with two choices, a start for each issue, and its progress in the same row.
// Real server, page, terminal owner and Git. Jira and the Claude CLI are stand-ins.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/boards.mjs [screenshot folder]
import { pickFrom } from "./pick.cjs";
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { jira } from "./integration-standins.mjs";
import { sandbox, terminals, until } from "./messages-support.mjs";

const {chromium} = createRequire(import.meta.url)(process.env.PW ?? "playwright-core");
await sandbox(async ({serve,home,root,env,stored}) => {
    const git = (...args) => execFileSync("git",args,{cwd:root,encoding:"utf8",env:{...env,GIT_AUTHOR_NAME:"T",GIT_AUTHOR_EMAIL:"t@example.invalid",GIT_COMMITTER_NAME:"T",GIT_COMMITTER_EMAIL:"t@example.invalid"}});
    git("init","-q","-b","main"); writeFileSync(join(root,"a.txt"),"a\n"); git("add","."); git("commit","-qm","first");
    // If a title ever became a command, it would only leave this empty file in the temporary home.
    const marker = join(home,"title-was-run"), title = "--help; touch " + marker;
    const token = "tok-SECRET-boards", tracker = await jira(token,[{key:"AB-1",title:"로그인 버튼이 눌리지 않음"},{key:"AB-2",title},{key:"AB-3",title:"목록 정렬"}]);
    let server = await serve();
    const project = (await server.api("projectList")).projects[0].id, runs = async () => (await server.api("automationRuns")).runs;
    await server.api("projectTrust",{project,trusted:true});
    await server.api("environmentChoose",{project,choice:{environment:"local",profile:"default"}});
    const browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
    let page;
    try {
        page = await browser.newPage({viewport:{width:1360,height:1000},deviceScaleFactor:Number(process.env.SCALE ?? 1)});
        const errors = [];
        page.setDefaultTimeout(30000);
        page.on("pageerror",e => errors.push(e.message));
        const shot = async name => { if (process.argv[2]) await page.screenshot({path:join(process.argv[2],name + ".png")}); };
        const part = page.locator(".tile[data-part=issues]"), box = page.locator("dialog[open]"), row = key => page.locator(`.tile .ui-row:has([data-issue="${key}"])`);
        await page.goto(server.url + "#v/home");
        const make = part.getByRole("button",{name:"목록 만들기"});
        await make.click();
        await box.getByText("먼저 연결해야").waitFor();
        await box.getByRole("button",{name:"취소"}).click();
        console.log("PASS without a connection the way to it is offered");

        const {id} = await server.api("integrationConnectionSave",{kind:"jira-server",name:"회사 Jira",baseUrl:tracker.url});
        await server.api("integrationTokenSet",{id,token,baseUrl:tracker.url});
        await make.click();
        await box.getByLabel("보여 줄 이슈").waitFor();
        await shot("board-form");
        assert.equal(await box.locator(".ui-select:visible").count(),2,"which issues, and what a press does");
        assert.equal(await box.locator("textarea:visible").count(),0,"no query and no prompt before the user asks for them");
        await box.getByRole("button",{name:"만들기"}).click();
        await row("AB-1").getByRole("button",{name:"개발 시작"}).waitFor();
        await make.waitFor({state:"detached"});
        await shot("board");
        const doc = JSON.stringify((await server.api("dashboardList",{kind:"dashboard"})).items.filter(i => !i.builtin));
        assert.ok(doc.includes("회사 Jira") && !doc.includes(token) && !doc.includes(tracker.url));
        console.log("PASS a list is made with the choices as they stand, and its document names the connection without address or token");

        await row("AB-1").getByRole("button",{name:"개발 시작"}).dblclick();
        await row("AB-1").getByText("진행 중").waitFor();
        const rule = (await server.api("automationList")).rules[0].id;
        await Promise.all([1,2].map(() => server.api("boardStart",{connection:"회사 Jira",key:"AB-1",automation:rule})));
        await assert.rejects(server.api("automationStart",{rule,requestId:randomUUID()}),/no-match/,"without an issue there is nothing to start");
        assert.equal((await runs()).length,1);
        const at = await until(async () => (await server.api("boardProgress",{connection:"회사 Jira",keys:["AB-1"]})).progress["AB-1"].session,"the session");
        const opened = (await server.api("sessionList",{project})).sessions.find(s => s.id === at.session);
        assert.notEqual(opened.refs.cwd,root,"it works in its own copy");
        const claude = await terminals(() => server,project).attach(opened.id,"claude");
        await claude.wait(/<<ready \w+>>/);
        console.log("PASS a double press and two more starts make one run with one session in its own working copy");

        await claude.tool("task_add",{title:"로그인 버튼 고치기",steps:["원인 찾기","고치기","시험하기","기록하기"]});
        const task = async () => (await server.api("taskList",{project})).tasks[0];
        await claude.tool("task_update",{id:(await task()).id,revision:1,finished_steps:["s1","s2"]});
        await row("AB-1").getByText("시험하기 · 2/4 단계").waitFor();
        await shot("board-progress");
        await claude.tool("task_update",{id:(await task()).id,revision:2,state:"blocked",reason:"결정 필요"});
        await row("AB-1").getByText("확인 필요").waitFor();
        await row("AB-1").getByRole("button",{name:"확인",exact:true}).click();
        await page.locator(".item-needs").getByText("결정 필요").waitFor();
        await page.locator(".item-needs").getByRole("button",{name:"세션 열기"}).click();
        await page.locator(".xterm:visible").first().waitFor();
        await page.goto(server.url + "#v/home");
        console.log("PASS the row shows the steps and that the agent needs the user, and leads to the work and its session");

        await row("AB-2").getByRole("button",{name:"개발 시작"}).click();
        await until(async () => (await server.api("boardProgress",{connection:"회사 Jira",keys:["AB-2"]})).progress["AB-2"]?.session,"the second session");
        await row("AB-2").getByText("진행 중").waitFor();
        assert.equal(existsSync(marker),false);
        console.log("PASS a title that looks like options and commands is only text");

        await claude.tool("task_update",{id:(await task()).id,revision:3,finished_steps:["s3","s4"],state:"done",result:"고쳤습니다"});
        await page.locator(".tile .board summary").click();
        await row("AB-1").getByText("완료 · 4/4 단계 · 고쳤습니다").waitFor();
        assert.equal(await row("AB-1").getByRole("button",{name:"다시 시작"}).count(),0,"its session is still open");
        await claude.stop();
        await row("AB-1").getByRole("button",{name:"다시 시작"}).waitFor();
        await shot("board-done");
        await server.end("SIGTERM");
        server = await serve();
        await page.goto(server.url + "#v/home");
        // The tiles are made anew when the layout of the home arrives, and that can come after the click.
        await until(async () => {
            if (await row("AB-1").getByText("완료 · 4/4 단계").isVisible()) return true;
            await page.locator(".tile .board summary").click();
            await page.waitForTimeout(500);
        },"the finished issue");
        await row("AB-1").getByRole("button",{name:"다시 시작"}).click();
        await box.getByRole("button",{name:"다시 시작"}).click();
        await until(async () => (await runs()).length === 3,"the second start");
        await row("AB-1").getByText("진행 중").waitFor();
        console.log("PASS finished work stays known after a restart, and only an own button starts it again");

        await page.locator('.tile[data-part^="widget:"]').getByRole("button",{name:"목록 메뉴"}).click();
        await page.getByRole("menuitem",{name:"목록 설정"}).click();
        await pickFrom(box.getByLabel("보여 줄 이슈"),"own");
        await box.getByLabel("JQL").fill("broken");
        await shot("board-settings");
        await box.getByRole("button",{name:"저장"}).click();
        await page.locator(".tile").getByText(/JQL|broken/).first().waitFor();
        await shot("board-wrong");
        console.log("PASS a query of the user is taken, and what the service says about it is shown");
        assert.deepEqual(stored("title-was-run").filter(f => f.includes("/board/")),[]);
        assert.deepEqual(errors,[]);
    } catch (error) {
        if (process.argv[2]) await page?.screenshot({path:join(process.argv[2],"failed.png")});
        throw error;
    } finally { await browser.close(); tracker.close(); }
});
