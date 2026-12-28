// B7: the main conversation gives work to threads, hears once that they are done, and the user goes on in a thread.
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { task, until } from "./kit.mjs";

const ccc = "mcp__ccc_agent__", reports = [];
/** What a model would do. A thread keeps a task for its work, and one of them needs a command that asks first. */
function answers({text,results,request,use}) {
    const all = JSON.stringify(request.messages), known = results.join("\n");
    if (!all.includes("From the main conversation of this project")) {
        const [,title] = /맡겨: (.+)/.exec(text) ?? [];
        if (title) return [use(ccc + "thread_start",{title,task:"할 일: " + title,request_id:crypto.randomUUID()})];
        if (known.includes('"thread"')) return "스레드에 맡겼습니다. 끝나면 알려 드리겠습니다.";
        if (text.includes("CCC")) { reports.push(text); return "보고를 받았습니다. 잘 끝났습니다."; }
        return undefined;
    }
    const [,work] = /할 일: (.+)/.exec(text) ?? [];
    if (work) return [use(ccc + "task_add",{title:work.split("\\n")[0],steps:["하기"]})];
    if (!known.includes('"revision"') && !known.includes("made-by-thread") && !results.length) return undefined;
    if (known.includes('"state":"done"')) return "다 했습니다.";
    if (all.includes("할 일: 파일 만들기") && !all.includes("made-by-thread")) return [use("Bash",{command:"touch made-by-thread",description:"파일 만들기"})];
    const task = /"id\\*":\\*"([0-9a-f-]{36})\\*".*?revision\\*":(\d+)/.exec(all);
    return task ? [use(ccc + "task_update",{id:task[1],revision:Number(task[2]),finished_steps:["s1"],state:"done",result:"고쳤습니다",evidence:["시험 12개 통과"]})] : undefined;
}
await task("B7","메인 대화와 스레드",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}});
    t.settleClaude(project);
    let server = await t.serve(project);
    const {open} = await t.browser(), page = await open(server.url);
    const main = page.getByLabel("메인 대화",{exact:true}).first(), log = main.getByRole("log",{name:"대화"}), field = main.getByRole("textbox").first();
    const say = async text => { await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    await t.step("the project opens in its main conversation",async () => { await page.getByText("가게 shop").first().click(); await field.waitFor(); await t.picture(page,"1-start"); });
    await t.step("without Docker the message stays and the way to go on is named",async () => {
        await say("맡겨: 장바구니 고치기");
        await t.picture(page,"2-no-docker");
        await page.getByRole("button",{name:"이 컴퓨터에서 실행"}).click(); await t.picture(page,"3-here");
    });
    const threads = page.getByLabel("스레드",{exact:true}).first();
    await t.step("a thread does the work, and the main conversation hears of it once",async () => {
        await log.getByText("스레드에 맡겼습니다.").waitFor();
        await log.getByText("보고를 받았습니다.").waitFor();
        await page.waitForTimeout(4000);
        assert.equal(reports.length,1); assert.equal(await log.getByText("보고를 받았습니다.").count(),1);
        assert.equal(await log.getByText("맡겨: 장바구니 고치기").count(),1);
        await t.picture(page,"5-done");
    });
    await t.step("what a thread asks can be answered in the main conversation",async () => {
        await say("맡겨: 파일 만들기");
        await main.getByText("touch made-by-thread").first().waitFor();
        await t.picture(page,"6-asks"); assert.equal(existsSync(join(project,"made-by-thread")),false);
        await main.getByRole("button",{name:"허락",exact:true}).click();
        await until(() => existsSync(join(project,"made-by-thread")),"the command of the thread");
        await until(() => reports.length === 2,"the second report"); await until(async () => await log.getByText("보고를 받았습니다.").count() === 2,"its answer");
        await t.picture(page,"7-allowed");
    });
    await t.step("the user goes on in the thread itself",async () => {
        await log.getByRole("button",{name:/파일 만들기/}).last().click(); await page.waitForTimeout(1500); await t.picture(page,"8-thread");
        const beside = page.getByRole("textbox").last(); await beside.click(); await page.keyboard.insertText("하나 더 물어볼게"); await page.keyboard.press("Enter");
        await page.getByText("답: 하나 더 물어볼게").waitFor(); assert.equal(await page.getByText("답: 하나 더 물어볼게").count(),1); await t.picture(page,"9-said");
    });
    await t.step("everything is there after a restart of the server, and goes on",async () => {
        await server.stop(); await page.waitForTimeout(1500); await t.picture(page,"10-away");
        server = await t.serve(project); await page.goto(server.url); await page.getByText("가게 shop").first().click();
        await log.getByText("보고를 받았습니다.").first().waitFor(); assert.equal(await log.getByText("보고를 받았습니다.").count(),2);
        await say("아직 거기 있어?"); await log.getByText("답: 아직 거기 있어?").waitFor(); await t.picture(page,"11-again");
        assert.equal(reports.length,2);
    });
    await server.stop();
},{claude:answers});
