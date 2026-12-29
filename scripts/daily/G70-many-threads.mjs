// G70: a whole project at once. The main conversation gives 24 pieces of work to threads of Claude and Codex, as many at a time as may run, and the user
// writes to those that work, that were stopped, that were closed and that are done. Every message is there once and in order, every end is told once.
import { strict as assert } from "node:assert";
import { delay, task, until } from "./kit.mjs";
import { ccc, codex, threadOf, work } from "./thread-work.mjs";

const reports = [], refusals = [], names = Array.from({length:24},(_,i) => [(i % 6 === 5 ? "일" : "오래 일") + String(i + 1).padStart(2,"0"),i % 2 ? "codex" : "claude"]);
const flat = m => typeof m.content === "string" ? [{type:"text",text:m.content}] : m.content;
/** The main conversation starts what fits. The rest it keeps for the news that a thread is done. */
function claude({text,results,request,use}) {
    const all = JSON.stringify(request.messages), known = results.join("\n");
    if (threadOf(all)) { const own = work({all,text,result:known,use:(name,input) => use(ccc + name,input)}); return typeof own === "string" || !own ? own : [own]; }
    const parts = request.messages.flatMap(flat), answers = new Map(parts.filter(p => p.type === "tool_result").map(p => [p.tool_use_id,JSON.stringify(p.content)]));
    const tried = parts.filter(p => p.type === "tool_use" && p.name === ccc + "thread_start"), started = new Set(tried.filter(p => /thread\\*":/.test(answers.get(p.id) ?? "")).map(p => p.input.title));
    const wanted = /모두 맡겨/.test(all) ? names.filter(([title]) => !started.has(title)) : [];
    const start = count => wanted.slice(0,count).map(([title,tool],i) => use(ccc + "thread_start",{title,tool,task:"할 일: " + title,request_id:crypto.randomUUID()},i));
    if (results.length) { for (const r of results) if (!/"thread"/.test(r)) refusals.push(r); return "맡겼습니다. 남은 일 " + wanted.length + "개"; }
    if (text.includes("모두 맡겨")) return start(8);
    if (text.includes("CCC")) {
        const news = JSON.stringify(request.messages.slice(request.messages.findLastIndex(m => m.role === "assistant") + 1)).replaceAll("\\",""), told = news.match(/The thread "[^"]+" \(id [^)]*\) [^"]*/g) ?? ["? " + news];
        reports.push(...told); return wanted.length ? start(told.length + 1) : "들었습니다 " + reports.length;
    }
    if (text.includes("이어서 맡겨")) return wanted.length ? start(8) : "다 맡겼습니다.";
    return undefined;
}

process.env.STAND_IN_LONG = "14000";
await task("G70","한꺼번에 스레드 스물네 개",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}});
    t.settleClaude(project); t.settleCodex(project);
    const server = await t.serve(project), {open} = await t.browser(), page = await open(server.url); let shots = 0;
    const main = page.getByLabel("메인 대화",{exact:true}).first(), field = main.getByRole("textbox").first();
    const side = page.getByLabel("스레드",{exact:true}).first(), list = side.locator(".thread-list").first(), beside = side.locator(".thread-open"), its = beside.getByRole("log",{name:"대화"}), words = beside.getByLabel("세션에 할 말");
    const shot = async name => { await delay(400); await t.picture(page,String(++shots).padStart(2,"0") + "-" + name); };
    const type = async (where, text) => { await where.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); }, say = text => type(field,text);
    const toolOf = Object.fromEntries(names), said = Object.fromEntries(names.map(([title]) => [title,["할 일: " + title]]));
    const row = title => list.locator("[data-thread]").filter({hasText:title}).first();
    const back = async () => { if (await beside.isVisible()) await beside.locator('[data-action="thread-list"]').click(); await list.waitFor(); };
    const find = async title => {
        await back(); const done = list.locator('[data-action="done-threads"][aria-expanded="false"]');
        await until(async () => await row(title).isVisible() || await done.isVisible() && (await done.click(),false),"the thread " + title,10000);
    };
    const show = async title => { await find(title); await row(title).click(); await words.waitFor({timeout:10000}); };
    const given = (title, text) => t.said[toolOf[title]].filter(s => (toolOf[title] === "claude" ? s.raw.at(-1) ?? "" : s).trim().split("\n").includes(text)).length;
    const write = async (title, text) => { await show(title); await type(words,text); said[title].push(text); };
    const toldOf = title => reports.filter(r => r.startsWith('The thread "' + title + '"')).length;
    const works = title => given(title,"할 일: " + title) === 1 && !toldOf(title);
    const working = async not => until(() => names.map(([title]) => title).findLast(title => title.startsWith("오래") && works(title) && !not.includes(title) && given(title,"할 일: " + title)),"a thread at work",60000);
    const used = [];

    await page.getByText("가게 shop").first().click(); await field.waitFor();
    await t.step("the user lets eight work at a time, and gives all the work at once",async () => {
        await say("안녕"); await page.getByRole("button",{name:"이 컴퓨터에서 실행"}).click(); await main.getByText("답: 안녕").waitFor();
        await side.getByRole("tab",{name:"정보"}).click(); await side.getByLabel("메인 대화가 동시에 맡기는 스레드").click(); await page.getByRole("option",{name:"8개"}).click(); await shot("eight");
        await side.getByRole("tab",{name:"스레드"}).click(); await say("모두 맡겨"); await until(() => names.filter(([title]) => given(title,"할 일: " + title)).length >= 6,"six began",40000); await shot("begun");
    });
    await t.step("words to two that work wait, and are answered when they are done",async () => {
        for (let i = 0; i < 2; i++) { const title = await working(used); used.push(title); await write(title,title + " 급해요"); }
        await shot("busy"); for (const title of used) await until(() => given(title,title + " 급해요") === 1,title + " got it",60000);
    });
    let stopped, closed;
    await t.step("one is stopped, one is closed while it works, and both go on with new words",async () => {
        stopped = await working(used); used.push(stopped); await show(stopped); await beside.getByRole("button",{name:"멈추기"}).click(); await beside.getByRole("button",{name:"멈추기"}).waitFor({state:"hidden"}); await shot("stopped");
        await write(stopped,"이어서 해 줘"); await until(() => given(stopped,"이어서 해 줘") === 1,"the stopped one got it");
        closed = await working(used); used.push(closed); await find(closed); await row(closed).click({button:"right"}); await page.locator('[data-action="close"]:visible').last().click(); await delay(500);
        if (await page.locator("dialog[open]").isVisible()) { await shot("asks"); await page.locator("dialog[open]").getByRole("button",{name:"닫기",exact:true}).last().click(); }
        await find(closed); await row(closed).click(); await shot("closing");
        // Its program ends 30 s after the close, unless the user takes that back.
        await until(async () => await words.isVisible() && await words.isEnabled(),"it takes words again",45000); await shot("closed"); await write(closed,"이어서 해 줘"); 
        // Another thread may have its place by now. Then CCC says so, and the user sends it again when one of the others is done.
        const again = beside.getByRole("button",{name:"다시 보내기"});
        await until(async () => given(closed,"이어서 해 줘") === 1 || await again.isVisible() && (await shot("full"),await beside.getByText("8개가 실행 중").waitFor({timeout:1000}),await delay(3000),await again.click(),await delay(1500),false),"the closed one got it",60000);
    });
    await t.step("all of the work is done, whatever had to wait for a place",async () => {
        let last = 0, since = Date.now();
        await until(async () => {
            const done = names.filter(([title]) => toldOf(title)).length; if (done !== last) { last = done; since = Date.now(); }
            // It works twenty times by itself. Then only the user gets it going, as the page says.
            if (Date.now() - since > 15000 && done < names.length) { await shot("quiet"); await say("이어서 맡겨"); since = Date.now(); }
            return done === names.length;
        },"24 ends",200000); await back(); await shot("done");
    });
    await t.step("an old one goes on, and everything is there once and in order",async () => {
        const old = names[0][0]; await write(old,"처음 것 다시"); await its.getByText("답: 처음 것 다시",{exact:true}).waitFor();
        for (const [title] of names) {
            await show(title); await delay(300);
            const bubbles = (await its.locator(".talk-bubble").allInnerTexts()).map(b => b.trim().split("\n")[0]);
            assert.deepEqual(bubbles,said[title],title); assert.equal(await beside.getByText(/보내는 중|보내지 못했습니다|끝나면 전달|확인하지 못했습니다/).count(),0,title);
            for (const text of said[title]) assert.equal(given(title,text),1,title + ": " + text);
            // That the user closed it is news of its own. What it did after that is told if the main conversation still waits for it.
            const ends = reports.filter(r => r.startsWith('The thread "' + title + '"')).map(r => r.includes("was closed by the user"));
            assert.ok(title === closed ? ends.length > 0 && new Set(ends).size === ends.length : ends.length === 1,"the ends of " + title + "\n" + reports.filter(r => r.includes(title)).join("\n"));
        }
        await back(); assert.equal(await list.locator("[data-thread]").count(),24); await shot("end");
        // Those to which the user said more afterwards are at work for the user again.
        const [,done] = /완료 (\d+)/.exec(await list.innerText()) ?? []; assert.ok(Number(done) >= 24 - new Set([...used,names[0][0]]).size,done + " of 24 are done");
        // CCC keeps the last sixteen sessions of a project. The threads keep their names and that they are done.
        for (const [title] of names) if (title !== closed) assert.equal((await row(title).innerText()).split("\n")[0],title);
    });
    await server.stop();
},{claude,codex});
