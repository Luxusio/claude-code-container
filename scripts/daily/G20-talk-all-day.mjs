// G20: a developer talks with Claude in the conversation all day: commands, stopping, words that wait, long answers, questions, plans, work in the
// background, and the terminal in between. The page always says what is really so, also after `/clear` and after the computer went off.
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { delay, mod, task, until, windows } from "./kit.mjs";

const code = "// 할인은 한 번만\nexport const total = (items, 할인 = 0) => items.reduce((sum, item) => sum + item.price * item.count, 0) - 할인; // 이 줄은 화면보다 깁니다\n\n\tif (a < b) return \"<b>\";";
const long = "## 할인 계산 정리\n\n**장바구니**의 합계는 `total(items)`가 냅니다. [문서](https://example.com/가게/할인?a=1)와 https://example.com/docs 를 보세요.\n\n| 상품 | 값 | 까닭 |\n|---|--:|---|\n| 사과 | 1,000원 | `a \\| b` |\n\n```js\n"
    + code + "\n```\n\n1. 먼저 `npm test`\n2. 그다음 배포\n   - 시험 서버\n\n끝입니다.";
const slow = Array.from({length:40},(_,i) => i + 1 + "번째 줄입니다.").join("\n\n");
const plan = "# 할인 고치기\n\n1. `cart.js`를 고칩니다\n2. **시험**을 더합니다\n";
const questions = [["어디에 배포할까요?",false,["시험 서버","운영 서버"]],["무엇을 켤까요?",true,["할인, 쿠폰","알림","검색"]],["이름은 무엇으로 할까요?",false,["가게","상점"]]]
    .map(([question,multiSelect,labels]) => ({question,header:question.slice(0,5),multiSelect,options:labels.map(label => ({label,description:label + "입니다"}))}));
/** What the tools told the model, in order. */
const told = [];
function claude({text,results,request,use}) {
    const last = text.split("\n").at(-1), known = results.join("\n"), file = [...JSON.stringify(request.messages).matchAll(/((?:[A-Z]:(?:\\\\[^"\\:]+)*\\\\|[^"\\ ]*\/)plans(?:\\\\|\/)[\w-]+\.md)/g)].at(-1)?.[1].replaceAll("\\\\","\\");
    if (results.length) told.push(known);
    if (/plans[\\/][\w-]+\.md/.test(known) && /created|updated/.test(known)) return [use("ExitPlanMode",{})];
    if (results.length) return "결과를 받았습니다 " + told.length;
    if (last.includes("길게 정리")) return long;
    if (last.includes("천천히")) return [{type:"text",text:slow,slow:true}];
    if (last.includes("계획 세워")) return [use("EnterPlanMode",{})];
    if (last.includes("계획 보여")) return [use("Write",{file_path:file,content:plan})];
    if (last.includes("여러 가지")) return [use("AskUserQuestion",{questions})];
    if (last.includes("빌드 지워")) return [use("Bash",{command:"rm -rf build",description:"빌드 폴더 지우기"})];
    if (last.includes("뒤에서")) return [use("Bash",{command:"sleep 5; echo ok > background-done",description:"개발 서버 켜기",run_in_background:true})];
    return undefined;
}

await task("G20","종일 Claude와 이야기하기",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n","build/a.txt":"a\n",".claude/skills/shop-rule/SKILL.md":"---\nname: shop-rule\ndescription: 가게의 규칙\n---\n가게 규칙을 지키세요.\n"}});
    t.settleClaude(project);
    let server = await t.serve(project), page = await (await t.browser()).open(server.url), shots = 0;
    const log = () => page.getByRole("log",{name:"대화"}), field = () => page.locator(".term").getByLabel("세션에 할 말"), stop = () => page.getByRole("button",{name:"멈추기"}), button = name => log().getByRole("button",{name,exact:true});
    const shot = async name => { await delay(300); await t.picture(page,String(++shots).padStart(2,"0") + "-" + name); };
    const say = async text => { await field().click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    const idle = () => stop().waitFor({state:"hidden"}), sees = text => log().getByText(text,{exact:true}).waitFor(), answered = async text => { await sees("답: " + text); await idle(); };
    const entries = () => log().locator(".talk-entry").allInnerTexts(), given = text => t.said.claude.filter(s => s.raw.at(-1)?.trim() === text).length;
    /** What the user said and the answers, without the words around them. */
    const after = async text => { const all = (await entries()).map(e => e.trim()); return all.slice(all.lastIndexOf(text) + 1); };
    const terminal = async () => { await page.getByRole("button",{name:"터미널로 보기"}).click(); await page.locator(".term-screen:not([hidden])").waitFor(); }, talk = async () => { await page.getByRole("button",{name:"대화로 보기"}).click(); await field().waitFor(); };
    const types = async text => { await terminal(); await page.locator(".term-screen:not([hidden])").click(); await page.keyboard.type(text,{delay:30}); await t.sees(page,text); await page.keyboard.press("Enter"); };

    await t.step("a first word is answered",async () => { await t.session(page,"가게 shop","claude"); await field().waitFor(); await say("안녕"); await answered("안녕"); });
    await t.also("commands are not sent, and the page says where they go",async () => {
        for (const [i,text] of ["/compact","/clear","/model","/resume","/help","/nonsense","/shop-rule 사과"].entries()) { await say(text); await until(async () => await button("터미널 열기").count() === i + 1,"what to do about " + text); }
        await shot("commands"); assert.equal(await log().getByText("Claude의 명령은 터미널에서만 실행됩니다.").count(),7);
        for (let left = 7; left; left--) { await button("지우기").first().click(); await until(async () => await button("지우기").count() === left - 1,"one less"); }
        assert.equal(t.said.claude.some(s => /compact|nonsense|shop-rule 사과/.test(s.raw.at(-1))),false);
    });
    await t.also("a path in front of the words stays as the user wrote it",async () => {
        await say("/tmp/shop.log 봐 줘"); await answered("Message: /tmp/shop.log 봐 줘"); await sees("/tmp/shop.log 봐 줘"); await delay(1000); await shot("path");
        assert.equal((await entries()).filter(e => e.includes("/tmp/shop.log 봐 줘")).length,2,"the words and the answer, once each");
    });
    await t.also("an answer that is stopped in the middle keeps what is there and says that it was stopped",async () => {
        // On Windows Claude Code draws an answer only once it is whole. Until then its terminal counts what came.
        await say("천천히 말해 줘"); await stop().waitFor(); await terminal(); await t.sees(page,windows ? /↓ \d{2,} tokens/ : "3번째 줄입니다."); await talk(); await stop().click(); await idle();
        await sees("멈췄습니다"); await log().getByText("3번째 줄입니다.").waitFor(); await shot("stopped");
        assert.equal(await log().getByText("40번째 줄입니다.").count(),0); await say("다른 말"); await answered("다른 말");
    });
    await t.also("words that wait go in their order, and one that was taken back does not",async () => {
        await say("오래 걸리는 일"); await stop().waitFor(); for (const text of ["하나","둘","셋"]) await say(text);
        await until(async () => await button("지우기").count() === 3,"three wait"); await shot("queue"); await button("지우기").nth(1).click(); await answered("셋");
        assert.deepEqual((await after("오래 걸리는 일")).slice(0,5),["답: 오래 걸리는 일","하나","답: 하나","셋","답: 셋"]); assert.deepEqual(["하나","둘","셋"].map(given),[1,0,1]);
    });
    await t.also("after a stop the words that wait are next",async () => {
        await say("오래 걸리는 둘째 일"); await stop().waitFor(); await until(() => given("오래 걸리는 둘째 일"),"the work"); await say("넷"); await button("지우기").waitFor(); await stop().click(); await log().getByText("답: 넷").waitFor(); await idle(); await shot("stopped-queue");
        assert.deepEqual((await after("오래 걸리는 둘째 일")).slice(0,2),["멈췄습니다","넷"]);
    });
    await t.also("a long answer with a table, code and links is whole, and its code is copied as it is",async () => {
        await say("길게 정리해 줘"); await sees("끝입니다."); await idle(); await shot("long");
        const pre = log().locator(".talk-answer pre").last(), wide = await pre.evaluate(e => ({more:e.scrollWidth > e.clientWidth,scrolls:getComputedStyle(e).overflowX,page:document.documentElement.scrollWidth <= innerWidth}));
        assert.deepEqual(wide,{more:true,scrolls:"auto",page:true}); assert.deepEqual(await log().locator(".talk-table").last().locator("td").allInnerTexts(),["사과","1,000원","a | b"]);
        assert.deepEqual(await log().locator(".talk-answer a").evaluateAll(all => all.map(a => decodeURI(a.href))),["https://example.com/가게/할인?a=1","https://example.com/docs"]);
        await pre.evaluate(e => { getSelection().selectAllChildren(e); }); await page.keyboard.press(mod + "+c"); assert.equal((await page.evaluate(() => navigator.clipboard.readText())).replaceAll("\r","").trimEnd(),code);
    });
    await t.also("several questions are answered at once, with a look at the terminal in between",async () => {
        await say("여러 가지 물어봐"); await button("답하기").waitFor();
        await log().getByRole("button",{name:/운영 서버/}).click(); for (const name of [/할인, 쿠폰/,/검색/]) await log().getByRole("button",{name}).click(); await log().getByLabel(/이름은.*직접 쓰기/).fill("우리 가게");
        await terminal(); await t.sees(page,"어디에 배포할까요?"); await talk(); await shot("questions"); await button("답하기").click(); await button("답하기").waitFor({state:"detached"}); await idle();
        for (const part of ['"어디에 배포할까요?"="운영 서버"','"무엇을 켤까요?"="할인, 쿠폰, 검색"','"이름은 무엇으로 할까요?"="우리 가게"']) assert(told.at(-1).includes(part),told.at(-1));
    });
    await t.also("a command is refused, and the reason that was written meanwhile goes right after it",async () => {
        await say("빌드 지워 줘"); await button("거절").waitFor(); await say("그 폴더는 두고 dist만"); await button("지우기").waitFor(); await shot("refuse"); await button("거절").click(); await answered("그 폴더는 두고 dist만");
        assert(existsSync(join(project,"build/a.txt"))); assert.match(told.at(-1),/declined/); assert.equal(given("그 폴더는 두고 dist만"),1);
    });
    await t.also("a command goes on in the background while the talk goes on, and its end is told",async () => {
        await say("뒤에서 켜 줘"); await button("허락").click(); await button("허락").waitFor({state:"detached"}); await idle(); await say("그동안 이거"); await answered("그동안 이거"); assert.equal(existsSync(join(project,"background-done")),false,"it still runs");
        await log().getByText(/백그라운드 작업 완료/).waitFor(); assert(existsSync(join(project,"background-done"))); await shot("background");
    });
    await t.also("a plan can be read, refused and approved",async () => {
        await say("계획 세워 줘"); await log().getByText("계획 세우기").first().waitFor(); await idle();
        await say("계획 보여 줘"); await log().getByText("이 계획대로 할까요?").waitFor(); await shot("plan"); const card = await log().locator(".talk-ask").innerText();
        assert.match(card,/할인 고치기[\s\S]*시험을 더합니다/); assert.doesNotMatch(card,/ExitPlanMode|planFilePath|\*\*/);
        await button("거절").click(); await button("거절").waitFor({state:"detached"}); await idle(); assert.match(told.at(-1),/declined/);
        await say("고친 계획 보여 줘"); await button("허락").waitFor(); await terminal(); await t.sees(page,"Would you like to proceed?"); await talk(); await button("허락").click(); await button("허락").waitFor({state:"detached"}); await idle();
        assert.match(told.at(-1),/approved your plan/); await terminal(); await until(async () => !/plan mode on/.test(await t.screen(page)),"the plan mode is over"); await talk();
    });
    await t.also("words said while a list is open in the terminal say what they wait for",async () => {
        await types("/model"); await t.sees(page,"Select model"); await talk(); await say("모델을 고르는 중에 한 말"); await log().getByText("거기 열려 있는 목록이나 창을 닫으면 전달됩니다.",{exact:false}).waitFor({timeout:10000}); await shot("held");
        await button("터미널 열기").click(); await page.locator(".term-screen:not([hidden])").click(); await page.keyboard.press("Escape"); await talk(); await answered("모델을 고르는 중에 한 말"); assert.equal(given("모델을 고르는 중에 한 말"),1);
    });
    await t.also("words said while a command of the user works in the terminal say that they wait for its end, and come after it",async () => {
        await terminal(); await page.locator(".term-screen:not([hidden])").click(); await page.keyboard.type("!sleep 15",{delay:30}); await t.sees(page,"! sleep 15"); await page.keyboard.press("Enter"); await talk(); await say("잠깐 자는 동안 한 말"); await log().getByText("터미널에서 하는 일이 끝나거나",{exact:false}).waitFor({timeout:10000}); await shot("command-works");
        await log().getByText("답: 잠깐 자는 동안 한 말").waitFor(); await idle(); assert.equal(given("잠깐 자는 동안 한 말"),1);
    });
    await t.also("the conversation is shortened in the terminal, and no helper appears that nobody called",async () => {
        await types("/compact"); await t.sees(page,/Compacted|compacted/); await talk(); await sees("앞의 대화를 요약했습니다"); await delay(1000); await shot("compact");
        assert.equal(await page.locator(".work-toggle").isVisible(),false); await say("요약 뒤의 말"); await answered("요약 뒤의 말");
    });
    await t.also("after /clear the page shows the new conversation, not the one that Claude has forgotten",async () => {
        await types("/clear"); await until(async () => !(await t.screen(page)).includes("요약 뒤의 말"),"an empty terminal"); await talk();
        await until(async () => !(await entries()).join().includes("요약 뒤의 말"),"the page shows the new conversation",5000); await shot("clear");
    });
    await t.also("the computer goes off right after that, and the talk goes on",async () => {
        await t.crash(); server = await t.serve(project); page = await (await t.browser()).open(server.url); await page.locator(".tree .project",{hasText:"가게 shop"}).click(); await shot("after-crash");
        await page.locator(".threads [data-thread]").first().click(); const words = page.getByLabel("세션에 할 말").filter({visible:true}).last(); await words.click(); await page.keyboard.insertText("새로 시작"); await page.keyboard.press("Enter");
        await page.getByText("답: 새로 시작",{exact:true}).filter({visible:true}).first().waitFor(); assert.equal(await page.getByText("요약 뒤의 말",{exact:true}).filter({visible:true}).count(),0); await shot("again");
    });
    await server.stop();
},{claude});
