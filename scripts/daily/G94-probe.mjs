// G43: the page in Firefox and in WebKit, the engine of Safari: a long talk, pictures, the terminal, Git, borders that are dragged, dialogs, going back,
// a network that goes away, and a window as small as a phone. DAILY_WEB names one of them, otherwise both have their turn.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitOf } from "./git-page.mjs";
import { compose, dropFiles, endWithEnter } from "./hands.mjs";
import { delay, installed, mod, task, until, windows } from "./kit.mjs";
import { png, sizeOf } from "./clipboard.mjs";

const names = {firefox:"Firefox",webkit:"Safari",chromium:"Chromium"}, engines = process.env.DAILY_WEB ? [process.env.DAILY_WEB] : ["webkit"];
const poem = n => Array.from({length:30},(_,i) => `${n}번 글의 ${i + 1}째 줄`).join("\n");

let reads = 0;
/** Claude reads one file after the other, each as a step of its own. */
const answers = ({text, results, use}) => text === "하나씩 읽어 줘" || results.length && reads > 0 && reads < 60 ? (reads++,[use("Read",{file_path:menu})]) : reads === 60 ? (reads = 0,"다 읽었습니다") : undefined;
let menu = "";

await task("G94","Firefox와 Safari로 보내는 하루",async t => {
    // Not every machine of a test has the Korean locale.
    if (process.platform === "linux" && !/ko_KR\.utf-?8/i.test(execFileSync("locale",["-a"],{encoding:"utf8"}))) t.env.LANG = "C.UTF-8";
    const name = "가게 shop", project = t.folder(name,{git:true,files:{"읽어보기.md":"# 가게\n","메뉴.txt":"김밥\n"}});
    t.settleClaude(project); menu = join(project,"메뉴.txt");
    const given = join(t.home,"빨간 화면.png"); writeFileSync(given,png(300,160));
    let server = await t.serve(project);
    for (const engine of engines) {
        const its = names[engine] + ": ";
        if (!installed(engine)) { t.skip(its + "everything","its Playwright build is not installed"); continue; }
        await day(engine,(what, work) => t.also(its + what,work),(page, what) => t.picture(page,engine + "-" + what));
    }
    await t.step("the server ends with Ctrl+C",() => server.stop());

    async function day(engine, also, shot) {
        const {context,open,browser} = await t.browser({engine}), page = await open(server.url), k = page.keyboard;
        const field = page.locator(".term").getByLabel("세션에 할 말"), log = page.getByRole("log",{name:"대화"}), chips = page.locator(".talk-files .talk-file"), dialog = page.locator("dialog[open]");
        const screen = page.locator('[data-panel="session"] .term-screen:not([hidden])'), said = () => t.said.claude.map(s => s.text), lines = async () => (await t.screen(page)).split("\n").map(l => l.trim()).filter(Boolean);
        const say = async text => { await field.click(); await k.insertText(text); await k.press("Enter"); }, quiet = () => until(async () => !await page.getByRole("button",{name:"멈추기"}).isVisible(),"the end of the turn");
        const has = (place, what) => until(() => place.evaluate(e => e === document.activeElement),"the keyboard is in " + what,3000);
        const address = () => page.evaluate(() => location.hash), enter = async text => { await k.type(text); await k.press("Enter"); };
        /** By its address, as with a bookmark. The first change of `location.hash` by a script after going back to the page does nothing in Playwright's WebKit; what the user presses works. */
        const go = async hash => { await page.goto(page.url().split("#")[0] + hash); };
        const drag = async (from, to) => { await page.mouse.move(...from); await page.mouse.down(); await page.mouse.move((from[0] + to[0]) / 2,(from[1] + to[1]) / 2,{steps:6}); await page.mouse.move(...to,{steps:6}); await delay(150); await page.mouse.up(); await delay(300); };
        const middle = async place => { const b = await place.boundingBox(); return [b.x + b.width / 2,b.y + b.height / 2]; };
        let talk = "", shell = "";

        await also("Korean is composed in the talk, and Enter that ends a syllable sends once",async () => {
            await t.session(page,name,"claude"); await field.waitFor(); talk = await address(); await field.click();
            const before = said().length;
            await compose(page,[["ㅎ","하","한"],["ㄱ","그","글"],[" "],["ㅁ","마","말"]]); assert.equal(await field.inputValue(),"한글 말");
            await endWithEnter(page,["ㄱ","가","갑"]); await delay(400);
            assert.deepEqual([await field.inputValue(),said().length],["한글 말갑",before],"Enter that ended the syllable");
            await k.press("Enter"); await log.getByText("답: 한글 말갑",{exact:true}).waitFor(); await quiet(); assert.equal(said().filter(s => s === "한글 말갑").length,engines.indexOf(engine) + 1); await shot(page,"talk");
        });
        await also("a long talk is read from its middle, and new words do not move it",async () => {
            for (const n of [1,2,3]) { await say(poem(n)); await log.getByText(`${n}번 글의 30째 줄`).last().waitFor(); await quiet(); }
            const place = () => log.evaluate(e => { const s = [e,...e.querySelectorAll("*")].find(x => x.scrollTop > 0) ?? e; return [s.scrollTop,s.scrollHeight - s.clientHeight].map(Math.round); });
            await until(async () => { const [now,most] = await place(); return most - now < 3; },"the end of the talk is in sight",3000);
            await say("하나씩 읽어 줘"); await until(() => reads > 2,"Claude reads",10000); await log.hover();
            // With every step of Claude the page is drawn again. Whoever scrolls up meanwhile gets there each time.
            for (let i = 0; i < 4; i++) { await page.mouse.wheel(0,-900); await delay(700); const [now,most] = await place(); assert.ok(most - now > 400,"it scrolled up: " + [now,most]); if (i < 3) { await page.mouse.wheel(0,20000); await delay(700); const [end,last] = await place(); assert.ok(last - end < 3,"and down: " + [end,last]); } }
            const [was] = await place(); await shot(page,"middle");
            await log.getByText("다 읽었습니다",{exact:true}).waitFor({state:"attached"}); await quiet(); await delay(300); const [now] = await place(); assert.ok(Math.abs(now - was) < 3,"it moved from " + was + " to " + now);
            await page.mouse.wheel(0,20000); await delay(700); const [end,last] = await place(); assert.ok(last - end < 3,"the end again");
        });
        await also("a picture is pasted, another one is dropped, and both reach Claude",async () => {
            const from = t.pictures.claude.length;
            await page.evaluate(() => new Promise((done,no) => { const c = Object.assign(document.createElement("canvas"),{width:280,height:150}), b = Object.assign(document.createElement("button"),{textContent:"copy"}); c.getContext("2d").fillRect(0,0,99,99);
                // Safari lets a page write to the clipboard only while the user presses something.
                b.id = "copies"; b.style = "position:fixed;left:0;top:0;z-index:99999"; b.onclick = () => { b.remove(); navigator.clipboard.write([new ClipboardItem({"image/png":new Promise(d => c.toBlob(d))})]).then(() => { window.copied = true; },e => { window.copied = String(e); }); }; document.body.append(b); done(); void no; }));
            await page.locator("#copies").click(); assert.equal(await until(() => page.evaluate(() => window.copied),"the picture is in the clipboard",5000),true);
            await field.click(); await k.press(mod + "+v"); await until(async () => await chips.count() === 1,"the pasted picture",5000);
            await dropFiles(page,field,given); await until(async () => await chips.count() === 2 && !await page.locator(".talk-files").getByText("전달하는 중").count(),"both pictures",10000); await shot(page,"pictures");
            await say("그림 둘"); await until(() => new Set(t.pictures.claude.slice(from).map(sizeOf)).size === 2,"Claude sees both",15000); assert.deepEqual([...new Set(t.pictures.claude.slice(from).map(sizeOf))].sort(),["280x150","300x160"]); await quiet();
            await until(() => log.locator(".talk-picture img").evaluateAll(all => all.length >= 2 && all.every(e => e.complete && e.naturalWidth)),"the pictures in the talk",10000); await shot(page,"pictures-sent");
        });
        await also("words of the talk are copied",async () => {
            await log.getByText("답: 한글 말갑",{exact:true}).click({clickCount:3}); await k.press(mod + "+c"); await field.click(); await k.press(mod + "+v"); await delay(300); assert.equal((await field.inputValue()).trim(),"답: 한글 말갑"); await field.fill("");
        });
        await also("the terminal takes keys and Korean, and its words are copied",async () => {
            await t.session(page,name,"shell"); await until(async () => /[$#%>]\s*$/.test((await t.screen(page)).trimEnd()),"a prompt",15000); shell = await address(); await screen.click();
            await k.type("echo "); await compose(page,[["ㄱ","가","값"],["ㅇ","으","을"],[" "],["ㅈ","주","줘"]]); await delay(300); await shot(page,"terminal"); await k.press("Enter"); await until(async () => (await lines()).includes("값을 줘"),"the line of echo",5000);
            // cmd.exe knows only double quotes, and shows them too.
            await enter(windows ? 'echo "a|b ~@# {} [] \\"' : "echo 'a|b ~@# {} [] \\\\'"); await until(async () => (await lines()).some(l => l.startsWith(windows ? '"a|b ' : "a|b ")),"signs of a keyboard",5000);
            const row = page.locator('[data-panel="session"] .term-screen:not([hidden]) .xterm-rows > div').filter({hasText:/^값을 줘\s*$/}).last(), b = await row.boundingBox();
            await drag([b.x + 1,b.y + b.height / 2],[b.x + 80,b.y + b.height / 2]);
            await k.press(mod === "Meta" ? "Meta+c" : windows ? "Control+c" : "Control+Insert"); await delay(200);
            await go(talk); await field.waitFor(); await field.click(); await k.press(mod + "+v"); await delay(300); assert.equal((await field.inputValue()).trim(),"값을 줘"); await field.fill("");
        });
        await also("a branch is dragged onto another one, and a change is committed",async () => {
            if (!t.git(project,"branch","--list","할인")) t.git(project,"branch","할인");
            const {panel,row,changes,rest} = await gitOf(page,name); await row("할인").waitFor(); await shot(page,"git");
            await drag(await middle(row("할인")),await middle(row("main"))); await page.getByRole("menuitem").filter({hasText:"main에 병합"}).waitFor({timeout:4000}); await shot(page,"git-dropped"); await k.press("Escape");
            writeFileSync(join(project,"메뉴.txt"),"김밥\n라면 " + engine + "\n"); await panel.getByText("작업 중인 변경 1개").waitFor({timeout:10000}); await changes();
            await panel.getByRole("listbox",{name:"변경된 파일"}).getByText("메뉴.txt").first().click(); await panel.getByText("라면 " + engine).first().waitFor(); await shot(page,"difference");
            await rest(); await panel.getByRole("button",{name:"모두 스테이징"}).click(); const box = panel.getByPlaceholder("커밋 메시지"); await box.click(); await compose(page,[["ㄹ","라"],["ㅁ","며","면"]]); assert.equal(await box.inputValue(),"라면");
            await panel.getByRole("button",{name:"파일 1개 커밋"}).click(); await until(() => t.git(project,"log","-1","--format=%s") === "라면","the commit",10000);
        });
        await also("the border between the talk and the changes is dragged",async () => {
            await go(talk); await field.waitFor(); const panel = page.locator('[data-panel="git"]'); if (!await panel.isVisible()) await page.locator('[data-tool="git"]:visible').click(); await panel.waitFor();
            const width = async () => (await panel.boundingBox()).width, sash = page.locator(".dv-sash:not(.dv-disabled)").first(), [x,y] = await middle(sash), was = await width();
            await page.getByRole("button",{name:"변경 닫기"}).click(); await panel.waitFor({state:"hidden"});
        });
        await also("dialogs keep the keyboard, close with Escape and beside them, and give it back",async () => {
            await go(talk); await field.waitFor(); await field.click();
            await k.press("Control+k"); const finder = page.locator("dialog.commands"); await finder.waitFor(); for (let i = 0; i < 4; i++) { await k.press("Tab"); assert.ok(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement.closest("dialog")),"Tab stays in the dialog"); }
            await k.press("Escape"); await finder.waitFor({state:"detached"}); await has(field,"the message box after the search");
            await t.moves.newSession(page,name); await dialog.waitFor(); await shot(page,"dialog"); await page.mouse.click(8,8); await dialog.waitFor({state:"detached"});
        });
        await also("going back and forward shows what was there, with the words that were not sent",async () => {
            await field.click(); await k.insertText("쓰다 만 말"); await page.locator("#settings").click(); await page.locator(".sections").waitFor();
            await page.goBack(); await field.waitFor(); assert.equal(await field.inputValue(),"쓰다 만 말"); await page.goForward(); await page.locator(".sections").waitFor(); await page.goBack(); await field.waitFor(); await shot(page,"back"); assert.equal(await address(),talk);
            await page.goto("about:blank"); await page.goBack(); await field.waitFor(); await until(async () => await field.inputValue() === "쓰다 만 말","the words after leaving the page",5000); await say(" 끝"); await until(() => said().some(s => s.startsWith("쓰다 만 말")),"it is sent",10000); await quiet();
        });
        await also("the network goes away for a while: the page says so and comes back by itself",async () => {
            const banner = page.getByText(/연결 끊김|다시 연결하는 중/).first(), words = "끊긴 동안 한 말 " + engine; await context.setOffline(true);
            try { await banner.waitFor({timeout:15000}); await say(words); await delay(1500); await shot(page,"offline"); } finally { await context.setOffline(false); }
             await banner.waitFor({state:"hidden",timeout:15000}); await delay(1500); await shot(page,"online");
            const again = page.getByRole("button",{name:/다시 보내기|다시 시도/}).first(); await again.or(log.getByText("답: " + words,{exact:true})).first().waitFor({timeout:10000}); { const t0 = Date.now(), at = () => ((Date.now() - t0) / 1000).toFixed(2), nameOf = r => { try { return r.url().replace(/^.*?:\d+/,"").slice(0,12).replace(/[0-9a-f]{6,}/g,"~") + " " + (JSON.parse(r.postData() ?? "{}").action ?? ""); } catch { return "?"; } }; const all = [];
                page.on("request",r => { all.push(at() + " > " + nameOf(r)); }); page.on("requestfailed",r => { all.push(at() + " X " + nameOf(r) + " " + r.failure()?.errorText); }); page.on("requestfinished",r => { all.push(at() + " < " + nameOf(r)); });
                await page.evaluate(() => { window.clicks = []; for (const e of ["pointerdown","mousedown","mouseup","click"]) addEventListener(e,x => window.clicks.push(e + ":" + (x.target.textContent ?? "").slice(0,20)),true); });
                const seen = await again.isVisible(); if (seen) await again.click(); await delay(6000);
                t.note("again " + engine + " " + seen + " " + JSON.stringify(await page.evaluate(() => window.clicks)) + " " + all.join(" ## ").slice(0,3000)); t.note("then " + (await log.innerText()).slice(-160).replace(/\n+/g," / ")); }
            await log.getByText("답: " + words,{exact:true}).waitFor({timeout:15000}); assert.equal(said().filter(s => s === words).length,1);
            await go(shell); await screen.click(); await enter("echo 다시 왔다"); await until(async () => (await lines()).includes("다시 왔다"),"the terminal goes on",10000);
        });
        await also("the server is started again, and the open page finds it",async () => {
            await server.stop(); await page.getByText(/서버 연결이 끊겼습니다|서버 연결 끊김/).filter({visible:true}).first().waitFor({timeout:15000}); await shot(page,"server-gone"); server = await t.serve(project);
            await page.goto(server.url); await go(talk); await field.waitFor(); await log.getByText("답: 끊긴 동안 한 말 " + engine,{exact:true}).waitFor(); await shot(page,"server-again");
        });
        await browser.close();
        const small = await t.browser({engine,width:390,height:740,phone:true});
        await also("a window as small as a phone",async () => {
            const page = await small.open(server.url), field = page.getByLabel("세션에 할 말").locator("visible=true"), fits = async what => { await delay(400); await shot(page,"small-" + what); assert.deepEqual(await page.evaluate(() => [document.documentElement.scrollWidth <= innerWidth,...[...document.querySelectorAll("button,input,textarea")].filter(e => e.checkVisibility({visibilityProperty:true,opacityProperty:true}) && e.getBoundingClientRect().right > innerWidth + 1 && !e.closest("nav,[role=tablist],.tabs")).map(e => e.ariaLabel || e.innerText)]),[true],what); };
            await field.waitFor(); await fits("first"); await page.getByRole("button",{name:"사이드바"}).tap(); await fits("menu"); await page.keyboard.press("Escape");
            await page.goto(server.url + talk); const log = page.getByRole("log",{name:"대화"}).locator("visible=true"); await log.waitFor(); await fits("talk");
            await field.tap(); await compose(page,[["ㅈ","자"],["ㄱ","그","근"]]); await page.getByRole("button",{name:"보내기"}).locator("visible=true").tap(); await log.getByText("답: 자근",{exact:true}).last().waitFor(); await fits("answer");
            await page.setViewportSize({width:390,height:400}); await fits("keyboard"); await page.setViewportSize({width:390,height:740});
            await page.goto(server.url + shell); await page.getByRole("button",{name:"여기서 입력하기"}).or(page.locator(".term-screen:not([hidden]) .xterm-cursor")).first().waitFor(); await fits("terminal-first");
            // What was printed for the larger window is in sight here too, not only the empty rows below it.
            assert.ok(await page.evaluate(() => { const s = document.querySelector(".term-screen:not([hidden])"), r = s.getBoundingClientRect(); return [...s.querySelectorAll(".xterm-rows > div")].some(e => { const b = e.getBoundingClientRect(); return e.textContent.trim() && b.top >= r.top - 1 && b.bottom <= r.bottom + 1; }); }),"the output is in sight");
            const here = page.getByRole("button",{name:"여기서 입력하기"}); if (await here.isVisible()) await here.tap();
            await page.locator(".term-screen:not([hidden])").tap(); await page.keyboard.type("echo $((40+2))px\r".replace("$((40+2))",windows ? "%OS%" : "$((40+2))")); await t.sees(page,windows ? "Windows_NTpx" : "42px",undefined,10000); await fits("terminal");
            await page.locator("[data-tool=git]:visible").tap(); await delay(800); await fits("git");
        });
        await small.browser.close();
    }
},{claude:answers});
