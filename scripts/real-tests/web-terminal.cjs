// A terminal keeps what the user sees and types: after its place became smaller behind another session, after the page
// was hidden, in a window that only watches, without the server or the terminal owner, and while a syllable is composed.
// Composition comes from the browser protocol, not from the input method of macOS. "Hidden" is only told to the page.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/web-terminal.cjs [picture folder]
const assert = require("node:assert/strict");
const { join } = require("node:path");
const { sandbox, center } = require("./web-support.cjs");
const pictures = process.argv[2];

sandbox(async t => {
    const one = t.folder("one");
    let server = await t.serve(one);
    const {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1360,height:860}});
    const page = await t.page(context,server.url);
    const picture = async (from, name) => { if (pictures) await from.screenshot({path:join(pictures,name + ".png")}); };
    const click = selector => page.evaluate(s => document.querySelector(s).click(),selector);
    const focus = () => page.locator(center + " .term-screen:not([hidden]) textarea").focus();
    const rows = async (from = page) => (await t.screen(from)).split("\n").map(r => r.trim()).filter(Boolean);
    /** The last row with text lies completely inside of the visible part. */
    const end = (from = page) => from.evaluate(where => {
        const screen = document.querySelector(where + " .term-screen:not([hidden])"), row = [...screen.querySelectorAll(".xterm-rows > div")].filter(r => r.textContent.trim()).at(-1);
        const a = screen.getBoundingClientRect(), b = row.getBoundingClientRect(), under = document.elementFromPoint(b.left + 5,b.top + b.height / 2);
        return {text:row.textContent.trim(),whole:b.top >= a.top - 1 && b.bottom <= a.bottom + 1 && screen.contains(under)};
    },center);
    const session = n => page.locator(".tree .session").nth(n);

    // 1. Its place becomes smaller while another session is shown.
    await t.start(page,"one");
    await t.start(page,"one");
    for (const again of [false,true]) {
        if (again) { await t.tool(page,"layout"); await page.reload(); await page.locator(".dot.running").first().waitFor(); }
        await session(0).click();
        await page.locator(center + " .stage[data-owner=true]").waitFor();
        await focus();
        await t.line(page,"seq 1 60; (sleep 3; seq -f late-%g 1 200) &");
        await t.sees(page,"60");
        await session(1).click();
        await t.delay(300);
        await page.locator('[data-tool="terminal"]').click();
        await t.delay(400);
        await session(0).click();
        await t.delay(300);
        assert((await rows()).includes("60"),"the end is shown after the return: " + (await rows()).slice(-2));
        await t.sees(page,"late-200");
        assert((await end()).whole);
    }
    console.log("PASS a terminal that became smaller behind another one follows its output");

    // 2. Another tab of the browser covers the page.
    await focus();
    for (let round = 0; round < 3; round++) {
        await page.keyboard.type("echo re");
        await t.hidden(page,true);
        await t.delay(200);
        await t.hidden(page,false);
        await page.keyboard.type("turned-" + round);
        await page.keyboard.press("Enter");
        await t.sees(page,"\nreturned-" + round);
    }
    console.log("PASS typing goes on after the page was hidden");

    // 3. No syllable is lost, doubled or sent in another order.
    await t.line(page,"cat >> $HOME/typed");
    await t.delay(300);
    const set = text => t.compose(page,[text]), ins = text => t.commit(page,text), meta = {windowsVirtualKeyCode:91,key:"Meta",code:"MetaLeft",modifiers:4};
    const busy = async run => { const blocked = page.evaluate(() => { for (const end = performance.now() + 150; performance.now() < end;); }); await t.delay(20); await Promise.all([blocked,...run()]); };
    const command = async () => { await page.cdp.send("Input.dispatchKeyEvent",{type:"rawKeyDown",...meta}); await page.cdp.send("Input.dispatchKeyEvent",{type:"keyUp",...meta}); await t.delay(50); };
    const back = async () => { await t.delay(300); await click(".tree .session"); await t.delay(300); await focus(); };
    const cases = {
        "text without a key after the syllable":["글 x",() => busy(() => [ins("글"),ins(" x")])],
        "the next syllable at once":["글이",() => busy(() => [ins("글"),set("ㅇ"),set("이"),ins("이")])],
        "a letter at once":["글a",() => busy(() => [ins("글"),page.keyboard.press("a")])],
        "the command key":["글씨",async () => { await command(); await ins("글"); await set("씨"); await ins("씨"); }],
        "leaving with the command key":["글",async () => { await command(); await page.evaluate(() => document.activeElement.blur()); await t.delay(100); await focus(); }],
        "another session":["글",async () => { await session(1).click(); await back(); }],
        "another page without a click":["글",async () => { await click('[data-key="v:inbox"]'); await back(); }],
        "a new panel without a click":["글",async () => { await click('[data-tool="files"]'); await t.delay(500); }],
        "another arrangement":["글",async () => { await click('#more [data-action="layout"]'); await t.delay(500); }],
        "a narrow window":["글",async () => { await page.setViewportSize({width:700,height:700}); await t.delay(500); }],
        "a wide window":["글",async () => { await page.setViewportSize({width:1360,height:860}); await t.delay(500); }],
        "a hidden page":["글씨",async () => { await t.hidden(page,true); await t.delay(200); await t.hidden(page,false); await ins("글"); await set("씨"); await ins("씨"); }],
    };
    const typed = () => (t.content("typed") ?? "").split("\n").filter(Boolean);
    for (const [name,[wanted,run]] of Object.entries(cases)) {
        const before = typed().length;
        await set("그"); await set("글");
        await run();
        await t.delay(150);
        assert.equal(await page.evaluate(() => document.activeElement.className),"xterm-helper-textarea",name + ": the terminal keeps the focus");
        await page.keyboard.press("Enter");
        await t.until(() => typed().length > before,name);
        assert.equal(typed().at(-1),wanted,name);
    }
    await page.keyboard.press("Control+d");
    console.log("PASS " + Object.keys(cases).length + " ways to leave or continue a syllable keep it");

    // 4. A window that only watches keeps the rows of the other one, but has a note below.
    await t.line(page,"seq 1 80");
    await t.sees(page,"80");
    const other = await t.page(await browser.newContext({viewport:{width:1360,height:860}}),server.url);
    await other.locator(".tree .session").first().click();
    await other.locator(center + " .note").getByText("읽기 전용입니다.").waitFor();
    await t.sees(other,"80");
    await t.delay(300);
    await picture(other,"watching");
    assert.deepEqual(await end(other),await end());
    assert((await end(other)).whole,"the prompt is in view: " + (await end(other)).text);
    await t.line(page,"seq 101 180");
    await t.sees(other,"180");
    assert((await end(other)).whole);
    // The rows above can be reached.
    assert(await other.evaluate(where => { const s = document.querySelector(where + " .term-screen:not([hidden])"); s.scrollTop = -1000; const up = s.scrollHeight === s.clientHeight || s.scrollTop < 0; s.scrollTop = 0; return up; },center));
    console.log("PASS a window that only watches shows the last line");

    // A program that prints without pause, after a reload. Old questions in its output are not answered, keys arrive.
    await page.bringToFront();
    await t.line(page,"printf '\\033[c\\033[6n\\033[?1004h\\033]11;?\\007'; sleep 1; printf '\\033[?1004l'; yes");
    await t.sees(page,"\ny\ny");
    await page.reload();
    await page.locator(center + " .stage[data-owner=true]").waitFor();
    await focus();
    await t.delay(1000);
    const sent = [];
    const listen = r => { const body = r.postDataJSON?.(); if (body?.action === "sessionInput") sent.push(body.data); };
    page.on("request",listen);
    await page.keyboard.press("Control+c");
    await t.until(async () => !/\ny$/.test((await t.screen(page)).trimEnd()),"Ctrl+C ends the flood",20000);
    await t.line(page,"echo ab''ove");
    await t.sees(page,"above");
    page.off("request",listen);
    assert.equal(sent.join(""),"\x03echo ab''ove\r");
    // Copied cells carry a picture of themselves.
    await page.evaluate(() => {
        const data = new DataTransfer();
        data.setData("text/plain","echo ce''lls");
        data.items.add(new File([new Uint8Array(8)],"image.png",{type:"image/png"}));
        document.activeElement.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));
    });
    await page.keyboard.press("Enter");
    await t.sees(page,"cells");
    console.log("PASS Ctrl+C after a reload of a flooding session, and text of a copy with a picture");

    // Another theme changes the terminal while it is open.
    const colors = () => page.evaluate(where => getComputedStyle(document.querySelector(where + " .term-screen:not([hidden]) .xterm-rows")).color,center);
    const dark = await colors();
    await page.evaluate(() => { const {style} = document.documentElement; style.setProperty("--terminal","#ffffff"); style.setProperty("--terminal-text","#112233"); });
    await t.until(async () => await colors() === "rgb(17, 34, 51)","the colors of the other theme");
    await page.evaluate(() => document.documentElement.removeAttribute("style"));
    await t.until(async () => await colors() === dark,"the colors of before");
    console.log("PASS an open terminal follows the theme");

    // 5. Without the server, then without the terminal owner.
    await t.line(page,"while :; do echo tick; sleep .05; done");
    await t.sees(page,"tick");
    await server.end("SIGKILL");
    const note = from => from.locator(center + " .note");
    for (const from of [page,other]) {
        await note(from).getByText("서버 연결이 끊겼습니다",{exact:true}).waitFor();
        await note(from).getByText("프로그램은 아직 실행 중일 수 있습니다. 다시 연결되면 확인합니다.",{exact:true}).waitFor();
        await t.delay(300);
        await picture(from,from === page ? "no-server" : "no-server-watching");
        assert((await end(from)).whole,"the last line without the server");
    }
    server = await t.serve(one);
    await note(page).waitFor({state:"hidden",timeout:15000});
    // The terminal owner does not answer. Nobody may read that as the end of the session.
    process.kill(t.ownerPid(),"SIGSTOP");
    try {
        const blind = await browser.newPage({viewport:{width:1360,height:860}});
        await blind.goto(page.url().replace(/^[^#]*/,server.url));
        await blind.locator(".tree .project").waitFor();
        await blind.getByText("세션 목록을 불러오는 중입니다.").waitFor();
        await blind.getByText("세션은 아직 실행 중일 수 있습니다.").first().waitFor({timeout:40000});
        assert.equal(await blind.getByText("종료 후 제거되었습니다").count(),0);
        process.kill(t.ownerPid(),"SIGCONT");
        await blind.locator(center + " .term-screen:not([hidden])").waitFor({timeout:40000});
        await blind.close();
        console.log("PASS an unreadable list is not taken for removed sessions");
    } finally { process.kill(t.ownerPid(),"SIGCONT"); }
    await note(page).waitFor({state:"hidden",timeout:30000});
    process.kill(t.ownerPid(),"SIGKILL");
    await note(page).getByText("연결 유실").waitFor();
    await t.delay(2500);
    await picture(page,"no-owner");
    assert.match(await note(page).innerText(),/^연결 유실\s+터미널을 맡던 프로세스가 사라져 이 세션도 끝났습니다\. 자동으로 다시 시작하지 않습니다\.$/);
    assert.equal(await note(page).getByRole("button").count(),0);
    console.log("PASS the last line and one clear note without the server and without the terminal owner");
});
