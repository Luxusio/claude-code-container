// B4: a session as a terminal: a long output, Korean that is composed letter by letter, arrows, Ctrl+C and another size of the window.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { delay, task, until, windows } from "./kit.mjs";

await task("B4","터미널에서 쓰기",async t => {
    // Not every machine of a test has the Korean locale.
    if (process.platform === "linux" && !/ko_KR\.utf-?8/i.test(execFileSync("locale",["-a"],{encoding:"utf8"}))) t.env.LANG = "C.UTF-8";
    const project = t.folder("가게 shop",{git:true,files:{
        "long.js":"for (let i = 1; i <= 30000; i++) console.log(i + ' 가나다라 ' + 'x'.repeat(i % 150)); console.log('끝났습니다');",
        "size.js":"console.log('SIZE ' + process.stdout.columns + 'x' + process.stdout.rows);",
        "wait.js":"process.on('SIGINT',() => { console.log('STOPPED'); process.exit(); }); setInterval(() => {},1000); console.log('WAITING');"}});
    t.settleClaude(project);
    const server = await t.serve(project), {open} = await t.browser(), page = await open(server.url);
    const screen = page.locator('[data-panel="session"] .term-screen:not([hidden])'), keys = await page.context().newCDPSession(page);
    const enter = async text => { await page.keyboard.type(text); await page.keyboard.press("Enter"); };
    const rows = async () => (await t.screen(page)).split("\n").filter(Boolean);
    /** As a Korean keyboard does it: every letter changes the syllable, and the next one ends it. */
    const compose = async syllables => { for (const parts of syllables) {
        if (parts.length === 1 && !/[가-힣ㄱ-ㅎ]/.test(parts[0])) { await page.keyboard.type(parts[0]); continue; }
        for (const text of parts) { await keys.send("Input.imeSetComposition",{text,selectionStart:text.length,selectionEnd:text.length}); await delay(40); }
        await keys.send("Input.insertText",{text:parts.at(-1)}); await delay(30);
    } };
    await t.step("a shell",async () => { await t.session(page,"가게 shop","shell"); await until(async () => /[$#%>]\s*$/.test((await rows()).at(-1) ?? ""),"a prompt",15000); await screen.click(); await t.picture(page,"shell"); });
    await t.also("a long output comes to its end, and the page still answers",async () => {
        const began = Date.now(); await enter("node long.js"); await t.sees(page,"끝났습니다",undefined,30000); t.note("30,000 lines: " + (Date.now() - began) + " ms");
        assert.ok((await rows()).some(r => r.startsWith("30000 가나다라")),"the last lines stand right"); await t.picture(page,"long");
        await screen.hover(); await page.mouse.wheel(0,-3000); await delay(500); assert.ok(!(await t.screen(page)).includes("끝났습니다"),"it can be scrolled back"); await t.picture(page,"scrolled");
    });
    await t.also("composed Korean arrives whole, and typing goes back to the end",async () => {
        await page.keyboard.type("echo "); await compose([["ㅇ","아","안"],["ㄴ","녀","녕"],[" "],["ㄱ","가","값"],["ㅇ","으","을"]]); await delay(400); await t.picture(page,"composed");
        await page.keyboard.press("Enter"); await until(async () => (await rows()).some(r => r.trim() === "안녕 값을"),"the line that echo printed",10000);
    });
    await t.also("arrows bring back and change a line",async () => {
        await page.keyboard.press("ArrowUp"); await delay(300); for (let i = 0; i < 2; i++) await page.keyboard.press("ArrowLeft"); await page.keyboard.type("A"); await page.keyboard.press("Backspace"); await page.keyboard.type("큰"); await delay(300); await t.picture(page,"changed");
        await page.keyboard.press("Enter"); await until(async () => (await rows()).some(r => r.trim() === "안녕 큰값을"),"the changed line",10000);
    });
    await t.also("Ctrl+C ends a program",async () => { await enter("node wait.js"); await t.sees(page,"WAITING"); await page.keyboard.press("Control+c"); await t.sees(page,"STOPPED",undefined,5000); });
    await t.also("a program learns the new size of the window",async () => {
        const size = async () => { await enter(windows ? "cls" : "clear"); await delay(500); await enter("node size.js"); return (await until(async () => /SIZE (\d+)x(\d+)/.exec(await t.screen(page)),"size",10000)).slice(1).map(Number); };
        await page.setViewportSize({width:1360,height:900}); await delay(500); const before = await size(); await page.setViewportSize({width:900,height:600}); await delay(1500); const small = await size(); await t.picture(page,"small");
        assert.ok(small[0] < before[0] && small[1] < before[1],before + " to " + small);
        await page.setViewportSize({width:1360,height:900}); await delay(1500); assert.deepEqual(await size(),before);
    });
    await t.also("a talk with Claude goes on in its terminal",async () => {
        await t.session(page,"가게 shop","claude"); const field = page.locator(".term").getByLabel("세션에 할 말"); await field.waitFor();
        await page.getByRole("button",{name:"터미널로 보기"}).click(); await screen.waitFor(); await screen.click(); await delay(1000);
        await compose([["ㅎ","하","한"],["ㄱ","그","글"],[" "],["ㅁ","마","말"]]); await delay(500); await t.picture(page,"claude typed"); await page.keyboard.press("Enter");
        await t.sees(page,"답: 한글 말"); await t.picture(page,"claude terminal");
        await page.setViewportSize({width:1000,height:700}); await delay(1500); await t.picture(page,"claude small"); assert.ok((await t.screen(page)).includes("답: 한글 말"));
        await page.setViewportSize({width:1360,height:900});
        await enter("오래 걸리는 일"); await delay(2500); await page.keyboard.press("Escape"); 
        // Claude gives back what it had not begun to answer.
        await until(async () => { const now = await t.screen(page); return now.includes("Interrupted") || now.lastIndexOf("오래 걸리는 일") > now.lastIndexOf("답: 한글 말") && !/esc to interrupt/i.test(now); },"Claude stops",8000);
        await page.keyboard.press("Control+c"); await delay(500);
        await page.getByRole("button",{name:"대화로 보기"}).click(); const log = page.getByRole("log",{name:"대화"}); await log.getByText("답: 한글 말").waitFor(); assert.equal(await log.locator(".talk-bubble").getByText("한글 말",{exact:true}).count(),1); await t.picture(page,"claude talk");
    });
});
