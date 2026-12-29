// B15: a long day with one main conversation and ten threads, Claude and Codex mixed. Every message is there once and in order, every end is told once.
import { leaveNone } from "./containers.mjs";
import { strict as assert } from "node:assert";
import { delay, task, until } from "./kit.mjs";

const ccc = "mcp__ccc_agent__", reports = [];
/** What a model does in a thread, the same behind both tools: it adds a task, reports it as done and says so. `all`: the whole conversation. `result`: what a tool said last. */
function work({all,text,result,use}) {
    const given = all.lastIndexOf("할 일: "), isNew = given > all.lastIndexOf('"steps\\":') && given > all.lastIndexOf('"steps":'), [,title] = /할 일: ([^"\\\n]+)/.exec(all.slice(given)) ?? [];
    const task = [...(result || all).matchAll(/"id\\*":\\*"([0-9a-f-]{36})\\*"[^{}]*?revision\\*":(\d+)/g)].at(-1);
    const finish = () => use("task_update",{id:task[1],revision:Number(task[2]),finished_steps:["s1"],state:"done",result:title + " 끝",evidence:["확인함"]});
    if (/state\\*":\\*"done/.test(result)) return "끝: " + title;
    if (result) return task ? finish() : "이상한 결과: " + result.slice(0,200);
    if (isNew && title.includes("보고 없이")) return "끝: " + title;
    if (isNew) return use("task_add",{title,steps:["하기"]});
    return text.includes("이어서") && task ? finish() : undefined;
}
const threadOf = all => all.includes("From the main conversation of this project");
function codex({text,request,use}) {
    const all = JSON.stringify(request.input), last = request.input.at(-1);
    return threadOf(all) ? work({all,text,result:last.type === "function_call_output" ? JSON.stringify(last.output) : "",use:(name,input) => use(name,input,"mcp__ccc_agent")}) : undefined;
}
/** What the main conversation does. It starts one thread for each name, and writes to one that is there. */
function claude({text,results,request,use}) {
    const all = JSON.stringify(request.messages), known = results.join("\n"), start = (title,tool,i) => use(ccc + "thread_start",{title,tool,task:"할 일: " + title,request_id:crypto.randomUUID()},i);
    if (threadOf(all)) { const own = work({all,text,result:known,use:(name,input) => use(ccc + name,input)}); return typeof own === "string" || !own ? own : [own]; }
    const [,both] = /둘에 맡겨: (.+)/.exec(text) ?? [];
    if (both) return both.split(" + ").map((one,i) => { const [title,tool] = one.split(" = "); return start(title,tool,i); });
    const [,to,words] = /전해: ([^:]+): (.+)/.exec(text) ?? [];
    if (to) return [use(ccc + "thread_list",{search:to})];
    if (known.includes('"last_active"')) {
        const [,more] = [...all.matchAll(/전해: [^:"]+: ([^"\\]+)/g)].at(-1), [,thread] = /"id":"([^"]+)"/.exec(known) ?? [];
        return thread ? [use(ccc + "thread_message",{thread,text:"할 일: " + more,message_id:crypto.randomUUID()})] : "그런 스레드가 없습니다.";
    }
    if (known.includes('"state":"sent')) return "전했습니다.";
    if (known.includes('"thread"')) return "맡겼습니다.";
    if (known) return "안 됐습니다: " + known.slice(0,200);
    if (text.includes("CCC")) {
        // The news itself comes beside the words that wake it.
        const news = JSON.stringify(request.messages.slice(request.messages.findLastIndex(m => m.role === "assistant") + 1)).replaceAll("\\","");
        reports.push(...news.match(/The thread "[^"]+" \(id [^)]*\) [^"]*/g) ?? ["? " + news]); return "들었습니다 " + reports.length; }
    return undefined;
}

// Time enough to reach both of two threads on a slow machine.
process.env.STAND_IN_LONG = process.platform === "linux" ? "16000" : "40000";
await task("B15","스레드 열 개와 보내는 하루",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}});
    t.settleClaude(project); t.settleCodex(project);
    let server = await t.serve(project), shots = 0;
    const {open} = await t.browser(), page = await open(server.url);
    const main = page.getByLabel("메인 대화",{exact:true}).first(), log = main.getByRole("log",{name:"대화"}), field = main.getByRole("textbox").first();
    const side = page.getByLabel("스레드",{exact:true}).first(), list = side.locator(".thread-list"), beside = side.locator(".thread-open"), its = beside.getByRole("log",{name:"대화"}), words = beside.getByLabel("세션에 할 말");
    const shot = async name => { await delay(400); await t.picture(page,String(++shots).padStart(2,"0") + "-" + name); };
    const type = async (where, text) => { await where.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); }, say = text => type(field,text);
    const toolOf = {}, said = {}, tell = (title, text) => { (said[title] ??= []).push(text); };
    const row = title => list.locator("[data-thread]").filter({hasText:title}).first();
    const back = async () => { if (await beside.isVisible()) await beside.locator('[data-action="thread-list"]').click(); await list.first().waitFor(); };
    const find = async title => {
        await back();
        const done = list.locator('[data-action="done-threads"][aria-expanded="false"]');
        await until(async () => await row(title).isVisible() || await done.isVisible() && (await done.click(),false),"the thread " + title);
    };
    const show = async title => { await find(title); await row(title).click(); await words.waitFor(); };
    const doing = async (title, action) => { await find(title); await row(title).click({button:"right"}); await page.locator(`[data-action="${action}"]:visible`).last().click(); };
    /** How often the model was asked with these words. Claude repeats those before them that were stopped without an answer. */
    const given = (title, text) => t.said[toolOf[title]].filter(s => (toolOf[title] === "claude" ? s.raw.at(-1) ?? "" : s).trim().split("\n").includes(text)).length;
    const give = async (...pair) => {
        await say("둘에 맡겨: " + pair.map(([title,tool]) => title + " = " + tool).join(" + "));
        for (const [title,tool] of pair) { toolOf[title] = tool; tell(title,"할 일: " + title); }
        for (const [title] of pair) await until(() => given(title,"할 일: " + title) === 1,title + " began");
    };
    const goOn = async (title, text) => { await show(title); await type(words,text); tell(title,text); await until(() => given(title,text) === 1,text + " arrived"); };
    const answered = async (title, text) => { await its.getByText("답: " + text,{exact:true}).first().waitFor(); };
    const toldOf = title => reports.join("\n").split('The thread "' + title + '"').length - 1;

    const ended = (...titles) => until(() => titles.every(toldOf),"the main conversation hears the end of " + titles,120000);
    const stop = beside.getByRole("button",{name:"멈추기"});
    await page.getByText("가게 shop").first().click(); await field.waitFor();
    await t.step("two threads at once, one with Claude and one with Codex",async () => {
        for (const [title,tool] of [["장바구니","claude"],["결제","codex"]]) { toolOf[title] = tool; tell(title,"할 일: " + title); }
        await say("둘에 맡겨: 장바구니 = claude + 결제 = codex"); await page.getByRole("button",{name:"이 컴퓨터에서 실행"}).click();
        await ended("장바구니","결제"); await shot("two");
    });
    await t.step("the user goes on in one while two others work, and words to a busy thread wait",async () => {
        await give(["오래 배송","claude"],["오래 쿠폰","codex"]);
        await goOn("장바구니","색은 파랑으로"); await answered("장바구니","색은 파랑으로");
        for (const title of ["오래 배송","오래 쿠폰"]) { await show(title); await type(words,title + " 급해요"); tell(title,title + " 급해요"); await shot("waits"); }
        await ended("오래 배송","오래 쿠폰");
        for (const title of ["오래 배송","오래 쿠폰"]) { await show(title); await answered(title,title + " 급해요"); }
    });
    await t.step("two are stopped in the middle of their work and go on later",async () => {
        await give(["오래 검색","codex"],["오래 후기","claude"]);
        for (const title of ["오래 검색","오래 후기"]) { await show(title); await stop.click(); await stop.waitFor({state:"hidden"}); }
        await shot("stopped");
        for (const title of ["오래 검색","오래 후기"]) await goOn(title,"이어서 해 줘");
        await ended("오래 검색","오래 후기");
    });
    await t.step("the server starts again while two threads work",async () => {
        await give(["오래 환불","claude"],["오래 알림","codex"]);
        await server.stop(); await shot("away"); server = await t.serve(project); await page.goto(server.url); await page.getByText("가게 shop").first().click(); await field.waitFor();
        await ended("오래 환불","오래 알림"); await shot("back");
    });
    await t.step("two are archived and taken up again",async () => {
        for (const title of ["장바구니","오래 쿠폰"]) { await doing(title,"archive"); await until(async () => !await row(title).isVisible(),title + " left the list"); await shot("left"); }
        await shot("archived");
        await page.getByText("계정 및 설정").click(); await page.getByText("보관한 대화").first().click(); await shot("archive");
        for (const title of ["장바구니","오래 쿠폰"]) await page.locator(`xpath=//*[normalize-space(text())="${title}"]/following::button[normalize-space()="보관 해제"][1]`).click();
        await shot("restored"); await page.locator("dialog[open] [data-action=close], dialog[open] button[aria-label=닫기]").first().click().catch(() => undefined);
        await page.locator(".tree .project",{hasText:"가게 shop"}).click();
        for (const title of ["장바구니","오래 쿠폰"]) { await goOn(title,"다시 왔어요"); await answered(title,"다시 왔어요"); }
        await shot("again");
    });
    await t.step("the page is loaded anew while two threads work, and one ends without a report",async () => {
        await give(["오래 정산","codex"],["보고 없이 포장","claude"]); await page.reload(); await field.waitFor(); await ended("오래 정산");
        await until(() => toldOf("보고 없이 포장"),"the end without a report",75000); await shot("reloaded");
    });
    await t.step("the main conversation gives an old thread more work",async () => {
        const before = toldOf("결제"); await say("전해: 결제: 금액 고치기");
        await until(() => toldOf("결제") === before + 1,"its second end"); await shot("more");
    });
    // The program that a session consists of. That of Codex is the one of CCC, which starts an app server and a screen.
    const program = {claude:/(?:^|[/\\ ])claude(?:\.exe)?"?(?: |$)/,codex:/[/\\]codex-link[/\\]run\.mjs/};
    for (const title of ["오래 후기","오래 검색"]) await t.also("the program of " + title + " ends right after its start: the message says so and can be sent again",async () => {
        const text = title + " 다시 볼까요", tools = () => t.programs().filter(p => program[toolOf[title]].test(p.command)).map(p => p.pid);
        const all = tools().length; await doing(title,"close"); await delay(500);
        // It asks only if something of the session was not looked at yet.
        if (await page.locator("dialog[open]").isVisible()) await page.locator("dialog[open]").getByRole("button",{name:"닫기",exact:true}).last().click();
        // With this many threads its program may have made room for another one before.
        await until(() => tools().length < all,"its program ends",35000).catch(() => undefined); await show(title); await shot("closed"); const before = new Set(tools());
        await type(words,text); tell(title,text);
        const [pid] = await until(() => { const fresh = tools().filter(p => !before.has(p)); return fresh.length && fresh; },"its program"); process.kill(pid,"SIGKILL");
        const again = beside.getByRole("button",{name:"다시 보내기"}); await again.waitFor(); await shot("died"); await beside.getByText(/프로그램이 끝났습니다 \(종료 코드 \d+\)/).waitFor({timeout:1000});
        assert.equal(await beside.getByText("보내는 중").count(),0); await again.click(); await answered(title,text); await shot("said-again");
    });
    await t.also("the app server of Codex ends beside its screen: the session ends too, and the next words go on with the conversation",async () => {
        const title = "오래 검색", text = "서버가 죽은 뒤에도 되나요", of = words => t.programs().filter(p => words.test(p.command)).map(p => p.pid), servers = () => of(/[\\/]codex(?:\.exe)?"? app-server .*--ws-auth/), screens = () => of(/[\\/]codex(?:\.exe)?"? .*--remote-auth-token-env/);
        // The one of this thread is started anew.
        const all = servers().length; await doing(title,"close"); await delay(500); if (await page.locator("dialog[open]").isVisible()) await page.locator("dialog[open]").getByRole("button",{name:"닫기",exact:true}).last().click();
        await until(() => servers().length < all,"its server ends",35000).catch(() => undefined); const before = new Set([...servers(),...screens()]), fresh = pids => pids.filter(p => !before.has(p));
        await goOn(title,"잘 되나요"); await answered(title,"잘 되나요"); await stop.waitFor({state:"hidden"});
        assert.equal(fresh(servers()).length,1); assert.ok(fresh(screens()).length); process.kill(fresh(servers())[0],"SIGKILL");
        await until(() => !fresh(screens()).length,"its screen ends too",10000); await delay(1000); await shot("server-died"); assert.equal(await side.getByText(/답변 필요|승인이나 답변/).count(),0);
        await goOn(title,text); await answered(title,text); await shot("goes-on");
    });
    await t.step("everything is there once and in order, and nothing is on its way",async () => {
        for (const [title,texts] of Object.entries(said)) {
            await show(title); await its.locator(".talk-bubble").first().waitFor({timeout:10000}); await delay(500);
            const bubbles = (await its.locator(".talk-bubble").allInnerTexts()).map(b => b.trim().split("\n")[0]);
            assert.deepEqual(bubbles,texts,title); assert.equal(await beside.getByText(/보내는 중|보내지 못했습니다|끝나면 전달/).count(),0,title);
            for (const text of texts) assert.equal(given(title,text),1,title + ": " + text);
        }
        assert.equal(await main.getByText(/보내는 중|보내지 못했습니다|끝나면 전달/).count(),0); await shot("end");
        for (const title of Object.keys(said)) assert.equal(toldOf(title),title === "결제" ? 2 : 1,"the ends of " + title + "\n" + reports.join("\n---\n"));
    });
    await server.stop(); leaveNone(t.home);
},{claude,codex});
