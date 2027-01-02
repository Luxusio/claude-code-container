// B18: the user reads what the asked AIs said wherever CCC shows it: in the cards of their work, in the finished run itself and below a thread. Beside that they
// write while the AI still works, and look on 홈 at what is going on.
import { strict as assert } from "node:assert";
import { task } from "./kit.mjs";

const answer = "## 결론\n\n**서버**에 `cart.json`으로 저장하세요.\n\n- 기기를 바꿔도 남습니다\n- [안내](https://example.com/cart) 참고", plain = "결론 서버에 cart.json으로 저장하세요. · 기기를 바꿔도 남습니다 · 안내 참고";
/** The line as the user sees it, without a mark of the text or of its program. */
const isPlain = text => { assert.ok(text.includes(plain),text); assert.doesNotMatch(text,/\*\*|##|`|\]\(|[{}]/); };
await task("B18","물어본 AI의 답을 읽기",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}});
    t.settleClaude(project); t.settleCodex(project);
    const server = await t.serve(project), {open} = await t.browser(), page = await open(server.url), main = page.getByLabel("메인 대화",{exact:true}).first(), log = main.getByRole("log",{name:"대화"}), field = main.getByRole("textbox").first();
    const say = async (box, text) => { await box.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    const home = page.getByRole("button",{name:"홈",exact:true}).first(), all = page.getByRole("button",{name:"작업 모두 보기"}), work = page.locator("[data-part=work]");
    await t.step("the main conversation asks two AIs and tells what they said",async () => {
        await page.getByText("가게 shop").first().click(); await field.waitFor();
        await say(field,"장바구니를 다른 AI한테 물어보고 정리해 줘"); await page.getByRole("button",{name:"이 컴퓨터에서 실행"}).click();
        await log.getByText("정리했습니다.").waitFor();
    });
    await t.step("what the user says while it works waits, and no conversation begins for it",async () => {
        await say(field,"천천히 세어 줘"); await main.getByText("생각하는 중").waitFor();
        await page.evaluate(() => { globalThis.begins = false; new MutationObserver(() => { globalThis.begins ||= document.body.innerText.includes("대화를 시작하는 중"); }).observe(document.body,{subtree:true,childList:true,characterData:true}); });
        await say(field,"다음은 색도 정해 줘");
        await log.getByText("지금 하는 일이 끝나면 전달합니다").waitFor(); await t.picture(page,"1-waits");
        await log.getByText("답: 다음은 색도 정해 줘").waitFor();
        assert.equal(await page.evaluate(() => globalThis.begins),false,"it said that a conversation begins");
    });
    await t.step("홈 names what goes on, and no list of tasks while there is none",async () => {
        await home.click(); await work.getByText("메인 대화").waitFor(); await t.picture(page,"2-home");
        assert.equal(await all.isVisible(),false,"a way to an empty list");
    });
    const cards = page.locator(".work-card"), result = page.getByRole("region",{name:"답",exact:true});
    await t.step("the cards below that work show each answer as one plain line",async () => {
        await work.getByText("메인 대화").click(); await page.locator(".work-toggle").click();
        for (const at of [0,1]) { const line = cards.nth(at).locator(".work-result"); await line.getByText("결론").waitFor(); isPlain(await line.innerText()); }
        await t.picture(page,"3-cards");
    });
    await t.step("a finished run shows its answer, and what its program wrote is one press away",async () => {
        const from = page.url();
        for (const at of [0,1]) {
            await cards.nth(at).getByRole("button",{name:/열기$/}).click();
            await result.locator("strong",{hasText:"서버"}).waitFor(); await t.picture(page,"4-run-" + at);
            assert.doesNotMatch(await page.locator('[data-panel="session"]').innerText(),/\{"|\*\*/);
            await page.getByRole("button",{name:"터미널로 보기"}).click(); await t.sees(page,'{"'); assert.equal(await result.isVisible(),false);
            await page.getByRole("button",{name:"대화로 보기"}).click(); await result.waitFor();
            await page.goBack(); await page.waitForURL(from); await cards.first().waitFor();
        }
    });
    await t.step("홈 leads to the list of tasks once there is one",async () => {
        await page.getByText("가게 shop").first().click(); await say(field,"할 일로 적어 줘"); await log.getByText("적어 두었습니다.").waitFor();
        await home.click(); await all.click(); await page.locator(".tasks").getByText("장바구니 만들기").waitFor(); await t.picture(page,"5-tasks");
    });
    await t.step("the list of threads shows the last answer as one plain line",async () => {
        await t.session(page,"가게 shop","claude"); const box = page.locator(".term").getByLabel("세션에 할 말"); await box.waitFor();
        await say(box,"스레드에서 봐 줘"); await page.locator(".term").getByRole("log").locator("strong",{hasText:"서버"}).waitFor();
        await page.getByText("가게 shop").first().click(); const line = page.locator(".thread-list").getByText("마지막 답:"); await line.waitFor(); await t.picture(page,"6-threads"); isPlain(await line.innerText());
    });
    await server.stop();
},{claude:({text,results,use}) => {
    if (text.includes("Delegated task:")) return answer;
    if (text.includes("CCC delivered a message")) return "정리했습니다.";
    if (text.includes("물어보고")) return [use("mcp__ccc_agent__ask_agents",{agents:["codex","claude"],question:"장바구니를 어디에 저장할까요?",request_id:crypto.randomUUID()})];
    if (text.includes("천천히")) return [{type:"text",text:Array.from({length:12},(_,i) => "줄 " + i).join("\n"),slow:true}];
    if (text.includes("적어 줘")) return [use("mcp__ccc_agent__task_add",{title:"장바구니 만들기",steps:["저장","화면"]})];
    if (results.some(r => r.includes("장바구니 만들기") || r.includes("revision"))) return "적어 두었습니다.";
    if (text.includes("스레드에서")) return answer;
    return undefined;
},codex:({text}) => text.includes("Delegated task:") ? answer : undefined});
