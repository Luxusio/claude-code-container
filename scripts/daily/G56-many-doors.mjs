// G56: the same conversation through many doors: the bare `claude` and `codex` in a terminal of the user, the page, its terminal and a second browser window,
// by turns and by accident at once. Whatever was said stays, arrives once and in the conversation that was meant, and nobody is left to think that the AI
// knows what it does not know.
import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { delay, task, until } from "./kit.mjs";

await task("G56","여러 문으로 드나드는 대화",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}}), at = join(t.home,".claude/projects");
    t.settleClaude(project); t.settleCodex(project);
    let shots = 0; const shot = (page, name) => t.picture(page,String(++shots).padStart(2,"0") + "-" + name);
    /** The conversations of Claude in which somebody said this. */
    const holding = text => readdirSync(at).flatMap(d => readdirSync(join(at,d)).filter(f => f.endsWith(".jsonl")).filter(f => readFileSync(join(at,d,f),"utf8").split("\n").some(l => l.startsWith('{"parentUuid"') && JSON.parse(l).type === "user" && l.includes(JSON.stringify(text)))).map(f => f.slice(0,-6)));
    const given = text => t.said.claude.filter(s => s.raw.at(-1)?.trim() === text).length;
    const own = t.terminal(project,{cols:120}), quit = async () => { own.interrupt(); await delay(300); own.interrupt(); await delay(1500); };
    const type = async (text, answer = "답: " + text) => { own.type(text); await delay(500); own.enter(); await own.sees(answer,15000); await delay(500); };
    /** Claude offers its auto mode at the second start. */
    const starts = async command => { await own.run("clear"); own.enter(command); await own.sees(/❯|›/,20000); await delay(2500); if (own.screen().includes("Make auto mode")) { own.type("\x1b"); await delay(1000); } };
    await t.step("a conversation with the bare claude in a terminal of the user",async () => { await starts("claude"); await type("밖에서 시작한 말"); });
    const [first] = holding("밖에서 시작한 말"), server = await t.serve(project), one = await (await t.browser()).open(server.url);
    const threads = page => { const side = page.locator(".thread-open"), log = side.getByRole("log",{name:"대화"}); return {side,log,field:side.getByLabel("세션에 할 말"),
        async open(title) { await page.locator(".tree .project",{hasText:"가게 shop"}).click(); if (await side.isVisible()) await side.locator("[data-action=thread-list]").click(); await page.locator(".thread-list .thread-row").filter({hasText:title}).first().locator(".thread-main-button").click(); },
        async say(text) { await side.getByLabel("세션에 할 말").click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); await log.getByText("답: " + text,{exact:true}).waitFor({timeout:15000}); },
        /** Everything that was said and answered, and the marks between. */
        entries:async () => (await log.locator(".talk-own, .talk-answer, .talk-mark").allInnerTexts()).map(e => e.trim())}; };
    const a = threads(one), pair = text => [text,"답: " + text];
    await t.also("while it is open there, the page shows it, says so and takes no words",async () => {
        await a.open("밖에서 시작한 말"); await a.log.getByText("답: 밖에서 시작한 말").waitFor(); await a.side.getByText("다른 프로그램에서 열려 있는 대화입니다.",{exact:false}).waitFor({timeout:10000}); await shot(one,"elsewhere");
        await type("밖에서 둘째 말"); await a.log.getByText("답: 밖에서 둘째 말").waitFor({timeout:10000});
    });
    await t.also("once it is closed there, it goes on in the page and knows everything",async () => {
        await quit(); await a.field.waitFor({timeout:10000}); await a.say("화면에서 한 말"); assert.deepEqual(holding("화면에서 한 말"),[first]);
        for (const text of ["밖에서 시작한 말","밖에서 둘째 말"]) assert(t.models.claude.knows(text),text);
    });
    await t.also("opened outside once more while the page has it, nothing is lost, and the page says what Claude does not know",async () => {
        await starts("claude --resume " + first); await type("다시 밖에서"); await a.log.getByText("답: 다시 밖에서").waitFor({timeout:10000}); await a.say("화면에서 둘째 말"); await shot(one,"two-at-once"); await quit();
        assert.equal(t.models.claude.knows("다시 밖에서"),false,"the bare program would not know it either");
        assert.deepEqual((await a.entries()).slice(-7),[...pair("화면에서 한 말"),...pair("다시 밖에서"),"‘화면에서 한 말’까지의 대화로 돌아가 이어 갑니다. 그 뒤부터 여기까지의 대화는 AI가 기억하지 않습니다.",...pair("화면에서 둘째 말")]);
    });
    const talk = one.locator(".term").getByRole("log",{name:"대화"}), screen = one.locator(".term-screen:not([hidden])");
    const toTerminal = async () => { await one.getByRole("button",{name:"터미널로 보기"}).click(); await screen.waitFor(); }, toTalk = async () => { await one.getByRole("button",{name:"대화로 보기"}).click(); await talk.waitFor(); };
    const types = async text => { await screen.click(); await one.keyboard.type(text,{delay:30}); await t.sees(one,text); await one.keyboard.press("Enter"); };
    await t.also("a step back with /rewind in the terminal of the page is told in the conversation",async () => {
        await one.locator(".thread-open [data-action=thread-more]").click(); await one.getByRole("menuitem",{name:"터미널로 보기"}).click(); await types("잘못한 말"); await t.sees(one,"답: 잘못한 말"); await types("/rewind"); await t.sees(one,"(current)");
        await one.keyboard.press("ArrowUp"); await delay(400); await one.keyboard.press("Enter"); await t.sees(one,"Restore conversation"); await one.keyboard.press("Enter"); await until(async () => !(await t.screen(one)).includes("답: 잘못한 말"),"the conversation is back",10000); await delay(500);
        await one.keyboard.press("Control+u"); await types("고친 말"); await t.sees(one,"답: 고친 말"); await toTalk(); await talk.getByText("답: 고친 말").waitFor(); await talk.getByText("‘화면에서 둘째 말’까지의 대화로 돌아가 이어 갑니다.",{exact:false}).waitFor(); await shot(one,"rewound");
        assert.equal(t.models.claude.knows("잘못한 말"),false);
    });
    const other = await (await t.browser({other:true})).open(server.url), b = threads(other), rows = other.locator(".thread-list .thread-row"), back = async () => { await b.side.locator("[data-action=thread-list]").click(); await other.locator(".thread-list").first().waitFor(); };
    const field = one.locator(".term").getByLabel("세션에 할 말"), says = async text => { await field.click(); await one.keyboard.insertText(text); await one.keyboard.press("Enter"); await talk.getByText("답: " + text,{exact:true}).waitFor({timeout:15000}); };
    await t.also("after /clear in one window both conversations are in the list of the other one, each with its own words",async () => {
        await b.open("밖에서 시작한 말"); await b.log.getByText("답: 고친 말").waitFor(); await b.field.fill("쓰다 만 말");
        await toTerminal(); await types("/clear"); await until(async () => !(await t.screen(one)).includes("고친 말"),"an empty terminal",10000); await toTalk(); await says("새 대화의 말"); await shot(one,"cleared");
        await b.log.getByText("답: 고친 말").waitFor({timeout:10000}); await shot(other,"cleared-in-second"); assert.equal(await b.field.inputValue(),"쓰다 만 말"); assert.equal(await b.log.getByText("새 대화의 말").count(),0);
        await back(); await until(async () => await rows.count() === 2,"both conversations",10000); await shot(other,"list"); t.note("list: " + JSON.stringify(await rows.allInnerTexts()));
    });
    await t.also("the old conversation goes on from the list while the new one runs, each in its own",async () => {
        await rows.filter({hasText:"답: 고친 말"}).locator(".thread-main-button").click(); await b.log.getByText("답: 고친 말").waitFor(); assert.equal(await b.field.inputValue(),"쓰다 만 말"); await b.field.fill(""); await b.say("옛 대화의 말"); await shot(other,"old-goes-on");
        assert.deepEqual(holding("옛 대화의 말"),[first]); assert.equal(t.models.claude.knows("새 대화의 말"),false); assert(t.models.claude.knows("고친 말")); assert.equal(await talk.getByText("옛 대화의 말").count(),0);
        await says("새 대화의 둘째 말"); const [second] = holding("새 대화의 말"); assert.notEqual(second,first); assert.deepEqual(holding("새 대화의 둘째 말"),[second]); assert.equal(t.models.claude.knows("옛 대화의 말"),false);
    });
    await t.also("/resume in the first window to the one that runs in the second: both go on in it, and the conversation says what the AI does not know",async () => {
        await toTerminal(); await types("/resume"); await t.sees(one,"Resume session"); await delay(1500); await shot(one,"picker"); await one.keyboard.press("Enter"); await t.sees(one,"답: 옛 대화의 말"); await toTalk(); await talk.getByText("답: 옛 대화의 말").waitFor({timeout:10000});
        await says("같이 연 첫 창"); await b.say("같이 연 둘째 창"); await talk.getByText("답: 같이 연 둘째 창").waitFor({timeout:10000}); await shot(other,"both");
        assert.deepEqual(holding("같이 연 첫 창"),[first]); assert.deepEqual(holding("같이 연 둘째 창"),[first]);
        assert.deepEqual((await b.entries()).slice(-5),[...pair("같이 연 첫 창"),"‘옛 대화의 말’까지의 대화로 돌아가 이어 갑니다. 그 뒤부터 여기까지의 대화는 AI가 기억하지 않습니다.",...pair("같이 연 둘째 창")]);
        await back(); await until(async () => (await rows.filter({hasText:"답: 새 대화의 둘째 말"}).count()) === 1,"the other one is still there",10000); await shot(other,"list-two"); t.note("list: " + JSON.stringify(await rows.allInnerTexts()));
    });
    await t.also("a conversation of the bare codex is held as long as Codex says so, and nothing said there is missing",async () => {
        await starts("codex"); await delay(2000); await type("코덱스 밖"); const row = rows.filter({hasText:"코덱스 밖"}); let from = Date.now(); await row.waitFor({timeout:70000}); t.note("the list shows a new one of another program after " + Math.round((Date.now() - from) / 1000) + " s");
        await row.locator(".thread-main-button").click(); await b.log.getByText("답: 코덱스 밖").waitFor(); await b.side.getByRole("button",{name:"사본으로 이어가기"}).waitFor({timeout:10000}); await shot(other,"codex-elsewhere");
        await type("코덱스 밖 둘째"); await b.log.getByText("답: 코덱스 밖 둘째").waitFor({timeout:10000}); await quit(); await b.side.getByRole("button",{name:"사본으로 이어가기"}).click(); await b.say("코덱스 사본에서"); await shot(other,"codex-copy");
        for (const text of ["코덱스 밖","코덱스 밖 둘째"]) assert.equal(await b.log.getByText("답: " + text,{exact:true}).count(),1,text);
    });
    for (const text of ["화면에서 한 말","화면에서 둘째 말","고친 말","새 대화의 말","옛 대화의 말","새 대화의 둘째 말","같이 연 첫 창","같이 연 둘째 창"]) assert.equal(given(text),1,text + " was sent once");
    await server.stop();
});
