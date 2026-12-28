// F8: B7 and F1 in the window of the desktop app: the user closes it while a message is on its way and while an AI works, and opens it again.
import { strict as assert } from "node:assert";
import { answers, reports } from "./delegating.mjs";
import { alive, delay, task, until } from "./kit.mjs";

await task("F8","앱에서 대화하고 닫았다 열기",async t => {
    if (!process.env.DAILY_APP) return t.skip("all","needs DAILY_APP, see app.mjs");
    const {openApp} = await import("./app.mjs"), project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}});
    t.settleClaude(project);
    let {page,close} = await openApp(t), id;
    const reopen = async () => { ({page,close} = await openApp(t)); await page.locator(".tree .project",{hasText:"가게 shop"}).click(); await main().getByRole("textbox").first().waitFor(); };
    const main = () => page.getByLabel("메인 대화",{exact:true}).first(), log = () => main().getByRole("log",{name:"대화"}), field = () => main().getByRole("textbox").first();
    const api = (action, params = {}) => page.evaluate(body => fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}).then(r => r.json()),{...params,action});
    const type = async text => { await field().click(); await page.keyboard.insertText(text); }, say = async text => { await type(text); await page.keyboard.press("Enter"); };
    const once = async text => { await log().getByText(text,{exact:true}).waitFor(); assert.equal(await log().getByText(text,{exact:true}).count(),1,"once: " + text); };
    await t.step("the project opens in the app",async () => { ({id} = await api("projectOpen",{path:project})); assert(id); await page.locator(".tree .project",{hasText:"가게 shop"}).click(); await field().waitFor(); await t.picture(page,"1-start"); });
    await t.also("a message that was on its way and typed words are there after the app was closed",async () => {
        await say("컨테이너를 준비하는 동안 보낸 말"); await main().getByText(/^(보내는 중|시작하면 전달합니다\.|대화를 시작하는 중입니다.*)$/).first().waitFor(); await type("아직 안 보낸 말"); await delay(300);
        const server = t.server(), asked = await close(); console.log("     asked: " + JSON.stringify(asked) + ", server " + (alive(server.identity.pid) ? "goes on" : "ended"));
        await delay(1500); await reopen(); await t.picture(page,"2-again"); console.log("     port " + server.port + " -> " + t.server().port);
        await once("컨테이너를 준비하는 동안 보낸 말"); assert.equal(await field().inputValue(),"아직 안 보낸 말");
        await main().getByRole("button",{name:"지우기"}).click(); await field().fill("");
    });
    await t.step("a main conversation on this computer hands work to a thread",async () => {
        const chosen = await api("environmentChoose",{project:id,choice:{environment:"local"}}); console.log("     " + JSON.stringify(chosen).slice(0,200));
        await say("맡겨: 장바구니 고치기"); await log().getByText("스레드에 맡겼습니다.").waitFor(); await log().getByText("보고를 받았습니다.").waitFor(); assert.equal(reports.length,1); await t.picture(page,"3-done");
    });
    await t.also("work goes on without the app",async () => {
        await say("오래 걸리는 일"); await until(() => t.said.claude.some(s => s.text === "오래 걸리는 일"),"the long work"); await type("다음에 할 말"); await delay(500);
        const asked = await close(0); console.log("     asked: " + JSON.stringify(asked)); await delay(9000); await reopen();
        await once("답: 오래 걸리는 일"); await once("오래 걸리는 일"); assert.equal(await field().inputValue(),"다음에 할 말"); await t.picture(page,"4-again");
        await field().click(); await page.keyboard.press("Enter"); await once("답: 다음에 할 말");
    });
    await t.also("ending the sessions with the app keeps the conversation",async () => {
        await type("끝내기 전에 쓴 말"); await delay(500);
        const asked = await close(2); console.log("     asked: " + JSON.stringify(asked)); await delay(1500); await reopen(); await t.picture(page,"5-ended");
        await log().getByText("답: 다음에 할 말",{exact:true}).waitFor(); assert.equal(await field().inputValue(),"끝내기 전에 쓴 말");
        await field().click(); await page.keyboard.press("Enter"); await once("답: 끝내기 전에 쓴 말"); await t.picture(page,"6-on");
    });
    await close(2);
},{claude:answers});
