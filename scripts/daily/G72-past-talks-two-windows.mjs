// G72: talks that the user had in plain terminals go on as threads, in two windows of the same browser on the same project, also over a new start of the server.
// Every message is there once and in the same order in both windows and in what the model got, and unsent words stay in the window in which they were typed.
import { strict as assert } from "node:assert";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { delay, task, until } from "./kit.mjs";

const ccc = "mcp__ccc_agent__", /** By the mark in the first words of a talk: every user message of its last request, in order. */ got = {}, /** The same requests, whole. */ whole = {}, marks = ["첫째","둘째","셋째","긴"];
const clean = text => text.split("\n\n(From the main conversation of this project")[0].replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g,"").replace(/<\/?pasted_content[^>]*>/g,"").trim();
/** What a talk is told apart by is said in its second message, as the first ones are equal. */
const keep = (texts, request) => { const all = texts.map(clean).filter(x => x && !/^<|^# AGENTS/.test(x)), mark = marks.find(m => all.includes(m + " 이야기야")); if (mark) { (got[mark] ??= []).push(all); whole[mark] = JSON.stringify(request); } };
function claude({text,results,request,use}) {
    const texts = request.messages.filter(m => m.role === "user").flatMap(m => typeof m.content === "string" ? [m.content] : m.content.filter(c => c.type === "text").map(c => c.text));
    if (request.tools?.length) keep(texts,request.messages);
    const known = results.join("\n"), [,to] = /전해: ([^:]+): (.+)/.exec(text) ?? [];
    if (to) return [use(ccc + "thread_list",{search:to})];
    if (known.includes('"last_active"')) {
        const [,more] = [...JSON.stringify(request.messages).matchAll(/전해: [^:"]+: ([^"\\]+)/g)].at(-1), [,thread] = /"id":"([^"]+)"/.exec(known) ?? [];
        return thread ? [use(ccc + "thread_message",{thread,text:more,message_id:crypto.randomUUID()})] : "그런 스레드가 없습니다.";
    }
    if (known.includes('"state":"sent')) return "전했습니다.";
    if (known) return "결과: " + known.slice(0,200);
    return undefined;
}
const codex = ({request}) => { keep(request.input.filter(i => i.role === "user").map(i => i.content.map(c => c.text ?? "").join("\n")),request.input); return undefined; };

// Time enough to write three messages in two windows while a thread works.
process.env.STAND_IN_LONG = "20000";
await task("G72","지난 대화와 창 두 개",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}}), first = "결제 오류를 찾아 줘";
    t.settleClaude(project); t.settleCodex(project);
    const picture = join(t.home,"오류 화면.png"), pasted = Array.from({length:30},(_,i) => `기록 ${i + 1}: 결제 실패`).join("\n");
    writeFileSync(picture,Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==","base64"));
    const terminals = {}, talk = async (mark, tool, more = []) => {
        const terminal = terminals[mark] = t.terminal(project,{cols:120});
        terminal.enter(tool); const [prompt] = await terminal.sees(tool === "claude" ? /❯|Make auto mode your default/ : /›/); await delay(2000);
        if (prompt.startsWith("Make")) { terminal.type("\x1b"); await delay(1000); }
        for (const [i,words] of [first,mark + " 이야기야",...more].entries()) {
            const last = words.split("\n").at(-1);
            if (words.includes("\n")) terminal.type("\x1b[200~" + words + "\x1b[201~"); else terminal.type(words);
            await delay(i > 1 && more.length > 10 ? 120 : 500); terminal.enter();
            // Codex overlooks an Enter while it is still starting: people press it again.
            if (!i) try { await terminal.sees("답: " + last,8000); continue; } catch { terminal.enter(); }
            // Claude Code puts its own marks around what was pasted, and the stand-in repeats the last line.
            await terminal.sees(words.includes("\n") ? /답: (?:<\/pasted_content|기록 30)/ : "답: " + last.slice(0,40));
        }
        await delay(500);
    };
    const leave = async mark => { const terminal = terminals[mark]; terminal.interrupt(); await delay(300); terminal.interrupt(); await delay(1500); terminal.close(); };
    const long = Array.from({length:62},(_,i) => `긴 이야기 ${i + 1}번째`);
    await t.step("four talks in terminals, without CCC",async () => {
        await Promise.all([talk("첫째","claude",["이 그림을 봐 " + picture,pasted]),talk("둘째","claude"),talk("셋째","codex",[pasted]),talk("긴","claude",long)]);
        for (const mark of ["첫째","셋째","긴"]) await leave(mark);
    });
    let server = await t.serve(project), shots = 0;
    const user = await t.browser();
    /** One window, with what a person uses in it. */
    const windowOf = async (name, page) => {
        // What the user waits for longer than a moment. All windows of a browser share six connections to the server.
        page.on("requestfinished",async request => {
            const action = /"action":"(\w+)"/.exec(request.postData() ?? "")?.[1], {startTime,responseEnd} = request.timing(), ms = Math.round(responseEnd);
            if (startTime > 0 && ms > 1500 && action && !/"wait":[1-9]/.test(request.postData())) t.note(`${name}: ${action} took ${ms} ms`);
        });
        const main = page.getByLabel("메인 대화",{exact:true}).first(), side = page.getByLabel("스레드",{exact:true}).first(), list = side.locator(".thread-list").first(), beside = side.locator(".thread-open");
        const w = {name,page,main,list,beside,its:beside.getByRole("log",{name:"대화"}),words:beside.getByLabel("세션에 할 말"),
            async open() { await page.getByText("가게 shop").first().click(); await main.getByRole("textbox").first().waitFor(); },
            async toList() { if (await beside.isVisible()) await beside.locator('[data-action="thread-list"]').click(); await list.waitFor(); },
            row:mark => list.locator(`[data-thread="${ids[mark]}"]`),
            async find(mark) { await w.toList(); const done = list.locator('[data-action="done-threads"][aria-expanded="false"]'); await until(async () => await w.row(mark).isVisible() || await done.isVisible() && (await done.click({timeout:2000}).catch(() => undefined),false),name + ": the thread " + mark,10000); },
            async show(mark) { await w.find(mark); await w.row(mark).click(); await beside.waitFor(); },
            async doing(mark, action) { await w.find(mark); await w.row(mark).click({button:"right"}); await page.locator(`[data-action="${action}"]:visible`).last().click(); },
            async type(text) { await w.words.click(); await page.keyboard.insertText(text); },
            async say(text) { await w.type(text); await page.keyboard.press("Enter"); },
            bubbles:async () => (await w.its.locator(".talk-bubble").allInnerTexts()).map(b => b.trim()),
            answered:text => w.its.getByText("답: " + text,{exact:true}).first().waitFor({timeout:12000}),
            async has(text) { await until(async () => await w.words.inputValue() === text,name + " still has the unsent words " + text + ", not " + await w.words.inputValue().catch(String),5000); },
        };
        return w;
    };
    const ids = {}, shot = async (name, ...all) => { await delay(400); shots++; for (const w of all) await t.picture(w.page,String(shots).padStart(2,"0") + "-" + name + "-" + w.name); };
    const a = await windowOf("a",await user.open(server.url)); let b = await windowOf("b",await user.open(server.url));
    const said = {}, tell = (mark, ...texts) => (said[mark] ??= []).push(...texts), last = mark => got[mark]?.at(-1) ?? [], arrived = (mark, text) => until(() => last(mark).includes(text),text + " reaches the model",15000);
    const quiet = async w => until(async () => await w.beside.getByText(/보내는 중|보내지 못했습니다|끝나면 전달|확인하지 못했습니다/).count() === 0,w.name + ": nothing is on its way",10000);
    await t.step("each of them is one thread, in both windows",async () => {
        for (const w of [a,b]) { await w.open(); const done = w.list.locator('[data-action="done-threads"][aria-expanded="false"]'); await w.list.locator("[data-thread]").first().waitFor(); if (await done.isVisible()) await done.click(); }
        await until(async () => await a.list.locator("[data-thread]").count() >= 4,"four threads",10000).catch(() => undefined); await shot("list",a,b);
        for (const w of [a,b]) assert.equal(await w.list.locator("[data-thread]").count(),4,w.name);
        // The user tells them apart by what was said in them.
        const all = await a.list.locator("[data-thread]").evaluateAll(e => e.map(x => x.dataset.thread));
        for (const id of all) { await a.list.locator(`[data-thread="${id}"]`).click(); await a.its.locator(".talk-bubble").first().waitFor(); const text = await a.its.innerText(), mark = marks.find(m => text.includes(m === "긴" ? "긴 이야기 62번째" : m + " 이야기야")); assert.ok(mark && !ids[mark],id + " " + text.slice(0,300)); ids[mark] = id; await shot("before-" + mark,a); await a.toList(); }
    });
    await t.step("the user goes on in three of them at once",async () => {
        for (const mark of ["첫째","셋째","긴"]) {
            await a.show(mark);
            // Codex's own server in the background keeps the talk for a while after the terminal closed it. The copy is what goes on.
            const copy = mark === "셋째" && a.beside.getByRole("button",{name:"사본으로 이어가기"}); if (copy && await copy.isVisible()) { await copy.click(); await copy.waitFor({state:"detached"}); await a.words.waitFor(); }
            await a.say(mark + " 이어서"); tell(mark,mark + " 이어서");
            if (copy) { await a.answered(mark + " 이어서"); await a.toList(); ids[mark] = await a.list.locator("[data-thread]").filter({hasText:mark + " 이어서"}).first().getAttribute("data-thread"); }
        }
        for (const mark of ["첫째","셋째","긴"]) { await a.show(mark); await a.answered(mark + " 이어서"); await quiet(a); await shot("goes-on-" + mark,a); }
    });
    await t.step("one whose terminal is open says so and goes on as a copy, and by itself once the terminal is closed",async () => {
        await b.show("둘째"); await b.beside.getByText("다른 프로그램에서 열려 있는 대화입니다").waitFor(); await shot("open-elsewhere",b);
        await b.beside.getByRole("button",{name:"사본으로 이어가기"}).click(); await b.words.waitFor(); await b.say("사본에서 하는 말"); await b.answered("사본에서 하는 말"); await quiet(b); await shot("copy",b);
        terminals["둘째"].type("터미널에서 더"); await delay(400); terminals["둘째"].enter(); await terminals["둘째"].sees("답: 터미널에서 더"); await leave("둘째");
        await b.show("둘째"); const again = b.beside.getByRole("button",{name:"다시 확인"}); if (await again.isVisible()) await again.click(); await b.words.waitFor({timeout:10000}); await b.answered("터미널에서 더");
        await b.say("이제 여기서"); tell("둘째","터미널에서 더","이제 여기서"); await b.answered("이제 여기서"); await quiet(b); await shot("after-terminal",b);
        assert.ok(!last("둘째").includes("사본에서 하는 말") || got["둘째"].some(all => !all.includes("사본에서 하는 말") && all.includes("이제 여기서")),"the copy is another talk");
    });
    await t.step("the main conversation finds one by its words and writes to it",async () => {
        const field = a.main.getByRole("textbox").first(); await field.click(); await a.page.keyboard.insertText("전해: 긴 이어서: 메인이 전하는 말"); await a.page.keyboard.press("Enter");
        await a.page.getByRole("button",{name:"이 컴퓨터에서 실행"}).click(); await until(() => whole["긴"].includes("메인이 전하는 말"),"the thread reads it",15000);
        await a.show("긴"); await b.show("긴"); for (const w of [a,b]) await w.its.getByText("다른 대화의 소식을 읽었습니다").waitFor({timeout:10000}); await a.main.getByText("전했습니다.").first().waitFor(); await shot("main-wrote",a,b);
    });
    await t.also("unsent words in both windows: one sends, the other keeps its own",async () => {
        await a.show("첫째"); await b.show("첫째"); await b.type("나중에 보낼 말"); await a.type("창 a에서"); await delay(700); await b.has("나중에 보낼 말"); await a.has("창 a에서");
        await a.page.keyboard.press("Enter"); tell("첫째","창 a에서"); for (const w of [a,b]) await w.answered("창 a에서"); await b.has("나중에 보낼 말"); await a.has(""); await shot("unsent",a,b);
        await a.show("셋째"); await a.say("다른 스레드에서"); tell("셋째","다른 스레드에서"); await a.answered("다른 스레드에서"); await b.has("나중에 보낼 말");
        await a.show("첫째"); await a.has(""); await b.words.click(); await b.page.keyboard.press("Enter"); tell("첫째","나중에 보낼 말"); for (const w of [a,b]) { await w.answered("나중에 보낼 말"); await quiet(w); }
    });
    for (const mark of ["첫째","셋째"]) await t.also("both windows write to a busy thread at nearly the same moment: " + mark,async () => {
        await a.show(mark); await b.show(mark); await a.say("오래 할 일: " + mark); tell(mark,"오래 할 일: " + mark); await arrived(mark,"오래 할 일: " + mark);
        await a.type(mark + " 왼쪽"); await b.type(mark + " 오른쪽"); await Promise.all([a.page.keyboard.press("Enter"),b.page.keyboard.press("Enter")]);
        const both = Date.now(), two = [mark + " 왼쪽",mark + " 오른쪽"]; for (const w of [a,b]) await until(async () => { const all = await w.bubbles(); return two.every(x => all.includes(x)); },w.name + " shows both",7000);
        t.note(mark + ": both windows show both after " + (Date.now() - both) + " ms"); await delay(500); await shot("busy-" + mark,a,b); const [left,right] = [await a.bubbles(),await b.bubbles()]; assert.deepEqual(left.slice(-2),right.slice(-2),"the same order while they wait");
        await a.say(mark + " 지울 말"); await b.its.getByText(mark + " 지울 말",{exact:true}).waitFor({timeout:5000}); await shot("three-wait-" + mark,a,b);
        await b.its.locator("article").filter({hasText:mark + " 지울 말"}).getByRole("button",{name:"지우기"}).click();
        for (const w of [b,a]) await w.its.getByText(mark + " 지울 말",{exact:true}).waitFor({state:"detached",timeout:5000}); await shot("deleted-" + mark,a,b);
        for (const w of [a,b]) for (const text of [mark + " 왼쪽",mark + " 오른쪽"]) await until(async () => (await w.its.innerText()).includes("답: ") && last(mark).includes(text),text,40000);
        tell(mark,...left.slice(-2)); await delay(1500); for (const w of [a,b]) await quiet(w); await shot("after-busy-" + mark,a,b);
        assert.ok(!got[mark].some(all => all.includes(mark + " 지울 말")),"the model never got the deleted one");
    });
    for (const [mark,action] of [["첫째","close"],["셋째","close"],["첫째","done"]]) await t.also(`${action} in one window while the other one types in it: ${mark}`,async () => {
        const text = mark + " 쓰다가 " + action; await b.show(mark); await b.type(text); await a.doing(mark,action); await delay(600);
        if (await a.page.locator("dialog[open]").isVisible()) await a.page.locator("dialog[open]").getByRole("button",{name:"닫기",exact:true}).last().click();
        await delay(1500); await shot(action + "-" + mark,a,b); await b.has(text);
        if (action === "close") {
            // Its program goes on for half a minute. The page says so, and the user takes it back or waits for the end.
            await b.beside.getByText("닫은 스레드입니다").waitFor({timeout:3000}); const back = b.beside.getByRole("button",{name:"되살리기"});
            if (mark === "첫째") await back.click(); await back.waitFor({state:"detached",timeout:mark === "첫째" ? 5000 : 45000}); await b.has(text); await shot("closed-" + mark,b);
        }
        await b.words.click(); await b.page.keyboard.press("Enter"); tell(mark,text); await b.answered(text); await quiet(b); await a.show(mark); await a.answered(text); await quiet(a);
    });
    await t.also("archived in one window while the other one types in it: the words stay, and it goes on once it is back",async () => {
        await b.show("셋째"); await b.type("보관할 때 쓰던 말"); await a.doing("셋째","archive"); await b.beside.getByText("이 스레드는 닫혔거나 보관되었습니다").waitFor({timeout:10000}); await b.has("보관할 때 쓰던 말"); await shot("archived",a,b);
        await a.page.getByText("계정 및 설정").click(); await a.page.getByText("보관한 대화").first().click(); await a.page.getByRole("button",{name:"보관 해제"}).first().click(); await shot("unarchived",a,b);
        await a.page.locator("dialog[open] [data-action=close], dialog[open] button[aria-label=닫기]").first().click({timeout:2000}).catch(() => undefined); await a.page.locator(".tree .project",{hasText:"가게 shop"}).click();
        await until(async () => !await b.beside.getByText("이 스레드는 닫혔거나 보관되었습니다").isVisible(),"b sees that it is back",10000); await b.has("보관할 때 쓰던 말"); await shot("back-again",b);
        await b.words.click(); await b.page.keyboard.press("Enter"); tell("셋째","보관할 때 쓰던 말"); await b.answered("보관할 때 쓰던 말"); await a.show("셋째"); await a.answered("보관할 때 쓰던 말");
    });
    await t.also("one window is loaded anew and one is closed in the middle of the work",async () => {
        await a.show("첫째"); await b.show("첫째"); await a.say("오래 새로 읽기"); tell("첫째","오래 새로 읽기"); await arrived("첫째","오래 새로 읽기");
        await b.say("닫기 전에 보낸 말"); tell("첫째","닫기 전에 보낸 말"); await b.its.getByText("끝나면 전달").waitFor({timeout:5000}); await b.type("닫힌 창의 글"); await a.type("a의 글"); await delay(700);
        await a.page.reload(); await a.main.waitFor(); await b.page.close(); await a.show("첫째"); await shot("reloaded",a); const kept = await a.words.inputValue(); t.note("a after b was closed: " + JSON.stringify(kept)); assert.ok(kept.includes("a의 글"),"its own words are there: " + kept);
        await a.answered("닫기 전에 보낸 말"); await quiet(a);
        b = await windowOf("b",await user.open(server.url)); await b.open(); await b.show("첫째"); await b.answered("닫기 전에 보낸 말"); await delay(800); const other = await b.words.inputValue(); t.note("the new window has: " + JSON.stringify(other)); await shot("new-window",a,b);
        assert.equal([kept,other].join().split("닫힌 창의 글").length,2,"the words of the closed window are in one place"); assert.equal([kept,other].join().split("a의 글").length,2);
        await a.words.fill(""); await b.words.fill("");
    });
    await t.also("the server starts again with both windows open",async () => {
        await a.show("첫째"); await b.show("셋째"); await a.say("오래 서버 너머로"); tell("첫째","오래 서버 너머로"); await arrived("첫째","오래 서버 너머로"); await a.type("a가 쓰던 글"); await b.type("b가 쓰던 글"); await delay(700);
        const port = new URL(server.url).port; await server.stop(); await shot("server-away",a,b); server = await t.serve(project); t.note("same port: " + (new URL(server.url).port === port) + ", same address: " + (server.url === a.page.url().split("#")[0]));
        await delay(6000); await shot("server-back",a,b);
        await a.has("a가 쓰던 글"); await b.has("b가 쓰던 글");
        await a.words.click(); await a.page.keyboard.press("Enter"); await b.words.click(); await b.page.keyboard.press("Enter"); tell("첫째","a가 쓰던 글"); tell("셋째","b가 쓰던 글");
        await a.answered("오래 서버 너머로"); await a.answered("a가 쓰던 글"); await b.answered("b가 쓰던 글"); await shot("after-restart",a,b);
    });
    for (const mark of marks) await t.also("the same in both windows and for the model: " + mark,async () => {
        await a.show(mark); await b.show(mark); await delay(1000); await quiet(a); await quiet(b); await shot("end-" + mark,a,b);
        const [left,right] = [await a.bubbles(),await b.bubbles()], model = last(mark), mine = said[mark];
        assert.deepEqual(left,right,"both windows"); assert.deepEqual(left.slice(-mine.length),mine,"what the user said");
        // Claude tells the model in one turn what came while it was stopped, so only the order of the words counts.
        const norm = texts => texts.map(x => x.replace(/\s+/g," ")); for (const text of mine) assert.equal(norm(model).filter(x => x === text).length,1,"the model got once: " + text + "\n" + JSON.stringify(norm(model).slice(-mine.length - 3)));
        assert.deepEqual(norm(model).filter(x => mine.includes(x)),mine,"the order for the model");
    });
    await server.stop();
},{claude,codex});
