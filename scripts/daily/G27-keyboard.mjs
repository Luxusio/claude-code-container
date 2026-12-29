// G27: a whole piece of work with the keyboard, and how people really handle the window: history, reload, a second tab, sizes, Korean, and a list that changes under the hand.
import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { delay, mod, task, until } from "./kit.mjs";

await task("G27","키보드로 하는 하루와 창 다루기",async t => {
    t.env.DOCKER_HOST = "tcp://127.0.0.1:9";
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n","a.txt":"하나\n"}});
    t.settleClaude(project);
    const server = await t.serve(project), {open} = await t.browser(), page = await open(server.url);
    const press = async (...keys) => { for (const key of keys) await page.keyboard.press(key); }, type = text => page.keyboard.insertText(text);
    const field = page.locator(".term").getByLabel("세션에 할 말"), main = page.getByRole("region",{name:"메인 대화"}).getByLabel("세션에 할 말"), log = page.getByRole("log",{name:"대화"});
    const box = page.locator("dialog[open]"), finder = page.locator("dialog.commands[open]"), hash = () => page.evaluate(() => location.hash);
    /** Where the keys go now, in words that tell a failure. */
    const at = () => page.evaluate(() => { const e = document.activeElement; return e.tagName + " " + (e.getAttribute("aria-label") ?? e.textContent.slice(0,40)); });
    const has = async (target, what) => { await until(() => target.evaluate(e => e === document.activeElement).catch(() => false),"the keyboard is in " + what,3000).catch(async e => { throw new Error(e.message + ", but in " + await at()); }); };
    const find = async words => { await press(mod === "Meta" ? "Meta+k" : "Control+Shift+P"); await finder.waitFor(); await type(words); await press("Enter"); await finder.waitFor({state:"detached"}); };
    /** Tab until the keyboard is there, as somebody without a mouse does. */
    const tabTo = async (target, what) => { for (let i = 0; i < 40; i++) { if (await target.evaluate(e => e === document.activeElement).catch(() => false)) return; await press("Tab"); } throw new Error("Tab does not lead to " + what); };
    const go = async where => { await page.evaluate(h => { location.hash = h; },where); await delay(400); };

    let first, second;
    const start = async () => {
        await find("새 스레드");
        await box.locator("input[name=runtime]").first().waitFor();
        if (!await box.locator(".further").evaluate(e => e.open)) { await tabTo(box.locator(".further summary"),"where it runs"); await press("Enter"); }
        const place = box.locator(".ui-select[name=environment]");
        await tabTo(place,"the place");
        if (!(await place.innerText()).includes("이 컴퓨터")) { await press("Enter"); await box.getByRole("option",{name:"이 컴퓨터"}).waitFor(); await delay(200); await press("Home","Enter"); }
        await until(async () => (await place.innerText()).includes("이 컴퓨터"),"this computer",3000);
        await tabTo(box.locator("button[type=submit]"),"the button that starts");
        await press("Enter");
        await box.waitFor({state:"detached"});
        await has(field,"the message box");
    };
    await t.step("two sessions begin without the mouse, and the first words go at once",async () => {
        await has(main,"the message box of the project");
        await start(); await type("하나"); await press("Enter"); await log.getByText("답: 하나",{exact:true}).waitFor(); first = await hash();
        await start(); await type("둘"); await press("Enter"); await log.getByText("답: 둘",{exact:true}).waitFor(); second = await hash();
        assert.notEqual(first,second);
        await t.picture(page,"1-talk");
    });
    await t.also("Escape in the search and in a dialog gives the keyboard back",async () => {
        await press("Control+k"); await finder.waitFor(); await press("Escape"); await has(field,"the message box after the search");
        await find("프로젝트 만들기"); await box.getByLabel("프로젝트 이름").waitFor(); await press("Escape"); await has(field,"the message box after the dialog");
    });
    await t.also("unsent words stay with their session: back, forward, settings, reload",async () => {
        await type("둘째에 쓰다 만 글");
        await find("하나"); await until(async () => await hash() === first,"the first session"); assert.equal(await field.inputValue(),""); await type("첫째에 쓰다 만 글");
        await page.goBack(); await until(async () => await field.inputValue() === "둘째에 쓰다 만 글","the words of the second"); await has(field,"the message box after going back");
        await find("일반 설정"); await page.getByText("화면 테마").waitFor(); await page.goBack(); await field.waitFor(); assert.equal(await field.inputValue(),"둘째에 쓰다 만 글");
        // Until the words are on the disk the browser asks whether to leave them. Playwright would say yes by itself, a person would not.
        const asks = []; page.on("dialog",d => { asks.push(d.type()); void d.accept(); }); await delay(1000); await page.reload(); assert.deepEqual(asks,[],"a second later the words are kept"); page.removeAllListeners("dialog");
        await has(field,"the message box after a reload"); assert.equal(await field.inputValue(),"둘째에 쓰다 만 글"); await field.fill("");
        await go(first); assert.equal(await field.inputValue(),"첫째에 쓰다 만 글"); await field.fill("");
    });
    await t.also("Korean: a syllable that is not finished is neither sent nor lost",async () => {
        const keys = await page.context().newCDPSession(page), process = code => keys.send("Input.dispatchKeyEvent",{type:"rawKeyDown",key:"Process",code,windowsVirtualKeyCode:229});
        const compose = async text => { await process("KeyG"); await keys.send("Input.imeSetComposition",{text,selectionStart:text.length,selectionEnd:text.length}); };
        await field.focus(); await compose("가"); await process("Enter"); await keys.send("Input.insertText",{text:"가"}); await delay(300);
        assert.equal(await field.inputValue(),"가");
        await compose("나"); await page.locator(".tree .project button").first().click(); await main.waitFor(); assert.equal(await main.inputValue(),"");
        await page.goBack(); await field.waitFor(); assert.equal(await field.inputValue(),"가나"); await field.fill("");
    });
    await t.also("every tool opens from the search, and closing it gives the keyboard back to the talk",async () => {
        for (const name of ["저장소","메시지","파일","에디터","변경"]) {
            await field.focus(); await find("도구 " + name);
            const close = page.getByRole("button",{name:name + " 닫기",exact:true});
            await close.waitFor(); await close.focus(); await press("Enter");
            await close.waitFor({state:"detached"}); await has(field,"the message box after closing " + name);
        }
    });
    const message = page.getByPlaceholder("무엇을 바꿨는지 적어 두세요"), graph = page.locator(".git-graph");
    await t.also("changes are saved and taken back with the keyboard, which is never lost",async () => {
        writeFileSync(join(project,"a.txt"),"하나\n둘\n");
        await find("도구 변경"); await page.getByText("작업 중인 변경 1개").waitFor();
        await tabTo(graph,"the history"); await press("Home","Enter"); await tabTo(message,"the message");
        await type("둘을 더함"); await press("Control+Enter");
        await until(() => t.git(project,"log","-1","--format=%s") === "둘을 더함","the commit",10000); await has(graph,"the history after saving"); await t.picture(page,"2-saved");
        const undo = page.getByRole("button",{name:"마지막 저장 취소"}); await undo.focus();
        // It is grey, and says why, until the new state was read. That takes longer on Windows, and nobody presses a grey button.
        const from = Date.now(); await until(async () => await undo.getAttribute("aria-disabled") !== "true","the way back can be pressed",3000); t.note("the way back was grey for " + (Date.now() - from) + " ms more"); await press("Enter");
        await until(() => t.git(project,"log","-1","--format=%s") === "처음","the commit is taken back",10000); await has(graph,"the history after taking back");
        assert.equal(await message.inputValue(),"둘을 더함"); assert.equal(readFileSync(join(project,"a.txt"),"utf8"),"하나\n둘\n");
        await page.locator(".git-notice").getByRole("button",{name:"닫기"}).focus(); await press("Enter"); await has(graph,"the history after closing the note");
        await page.getByRole("button",{name:"변경 닫기",exact:true}).focus(); await press("Enter");
        // Its message is not lost with the panel, so CCC may ask first.
        if (await box.count()) await box.getByRole("button",{name:"변경을 버리고 닫기"}).click();
        await has(field,"the message box after closing the changes");
    });

    const overview = first.split("/").slice(0,2).join("/"), lines = page.locator(".thread-list .thread-row"), line = name => lines.filter({hasText:name}).locator("[data-thread]"), more = name => lines.filter({hasText:name}).locator("[data-action=thread-more]");
    const other = await open(server.url + second), there = other.locator(".term").getByLabel("세션에 할 말");
    /** Another tab gives a thread work, and the list here shows it. */
    const work = async text => { await there.fill(text); await there.press("Enter"); await page.bringToFront(); await page.locator(".thread-row[data-state=working]").waitFor({timeout:5000}); };
    const rested = () => page.locator(".thread-row[data-state=working]").waitFor({state:"detached",timeout:20000});
    await t.also("leaving a thread leads back to its line",async () => {
        await go(overview); await line("하나").focus(); await press("Enter");
        await has(page.locator(".thread-open").getByLabel("세션에 할 말"),"the message box of the thread");
        await page.locator("[data-action=thread-list]").focus(); await press("Enter"); await has(line("하나"),"the line of the thread");
    });
    await t.also("the menu of a thread stays open while the list changes",async () => {
        await more("하나").hover(); await more("하나").click();
        const entry = page.locator("[data-action=archive]:visible"); await entry.waitFor();
        await work("오래 걸리는 일"); await delay(1000); await t.picture(page,"3-menu");
        assert.equal(await entry.count(),1,"the menu is still there");
        await press("Escape"); await entry.waitFor({state:"detached"}); await has(more("하나"),"the button of the menu");
        await rested();
    });
    await t.also("a click on a thread counts although the list changes while the button is held",async () => {
        await line("하나").hover({position:{x:40,y:8}}); await page.mouse.down();
        await there.fill("오래 걸리는 다른 일"); await there.press("Enter"); await page.bringToFront(); await delay(1500);
        await page.mouse.up();
        await page.locator(".thread-open strong",{hasText:"하나"}).waitFor({timeout:3000});
        await page.locator("[data-action=thread-list]").click(); await rested();
    });
    await t.also("a thread that is marked as done takes no keyboard with it",async () => {
        await more("하나").focus(); await press("Enter"); await page.locator("[data-action=done]:visible").waitFor(); await delay(200); await press("Enter");
        const done = page.locator("[data-action=done-threads]"); await done.waitFor(); assert(!(await at()).startsWith("BODY"),"the keyboard is in the list");
        // Whoever is not sure that it counted presses again. That is not meant for the next thread.
        for (let i = 0; i < 3; i++) { await press("Enter"); await delay(300); }
        assert.match(await done.innerText(),/ 1$/); assert.equal(await line("둘").count(),1,"the other thread is still there");
        await done.focus(); await press("Enter"); await until(async () => await done.getAttribute("aria-expanded") === "true","the folded part opens",3000); await has(done,"the heading that was pressed");
    });
    await other.close();
    await t.also("selected text stays selected while an answer arrives",async () => {
        await go(first); await field.fill("오래 걸리는 일"); await field.press("Enter"); await delay(500);
        await log.getByText("답: 하나",{exact:true}).click({clickCount:3}); await log.getByText("답: 오래 걸리는 일",{exact:true}).waitFor(); assert.equal((await page.evaluate(() => getSelection().toString())).trim(),"답: 하나");
    });
    await t.also("nothing is cut from 500 to 2560 pixels, also dark and without motion",async () => {
        await page.emulateMedia({colorScheme:"dark",reducedMotion:"reduce"});
        for (const [width,height] of [[2560,1300],[1100,760],[850,600],[680,450],[500,450]]) {
            await page.setViewportSize({width,height});
            for (const where of [overview,first,"#v/home","#v/dashboard","#v/tasks","#v/inbox","#v/settings","#v/accounts","#v/environments"]) {
                await go(where);
                const cut = await page.evaluate(() => [...document.querySelectorAll("button,input,textarea,h1,h2")].filter(e => {
                    if (e.ariaHidden === "true" || !e.checkVisibility() || !e.getBoundingClientRect().width) return false;
                    const {left,right} = e.getBoundingClientRect();
                    for (let p = e.parentElement; p; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowX) && p.scrollWidth > p.clientWidth) return false;
                    return right > innerWidth + 1 || left < innerWidth && right < 0;
                }).map(e => e.ariaLabel || e.textContent || e.outerHTML));
                assert.deepEqual([cut,await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)],[[],true],width + " px " + where);
            }
            if (width === 500) { await go(first); await t.picture(page,"4-narrow"); }
        }
        await page.setViewportSize({width:1360,height:900}); await page.emulateMedia({colorScheme:"light",reducedMotion:"no-preference"});
    });
    await t.also("an old bookmark says what is wrong or leads somewhere",async () => {
        await go(overview + "/00000000-0000-4000-8000-000000000000"); await page.getByText("이 세션은 목록에 없습니다").waitFor();
        await go("#p/00000000-0000-4000-8000-000000000000"); await page.getByText("이 프로젝트를 찾을 수 없습니다").first().waitFor();
        await go("#v/nichts"); await page.getByText("무엇을 도와드릴까요?").waitFor();
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
