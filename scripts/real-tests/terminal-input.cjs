// A key whose answer is lost, and one that reaches the terminal long after the page gave it up: nothing is typed twice or in
// another order, and the page says what happened. A real server, terminal owner, shell and Chromium.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/terminal-input.cjs
const assert = require("node:assert/strict");
const { sandbox, center, alive } = require("./web-support.cjs");

void sandbox(async t => {
    const server = await t.serve(t.folder("app")), {browser} = await t.browser();
    const page = await t.page(await browser.newContext({viewport:{width:1280,height:900}}),server.url);
    await t.start(page,"app");
    const screen = page.locator(center + " .term-screen:not([hidden])"), note = page.locator(center + " .note");
    await screen.click();
    await t.line(page,"cat > typed; echo all-$((40+2))");
    // The fault below is for the next key, not for the end of this line.
    await t.until(() => t.content("app/typed") === "","cat waits for the keys");

    /** What happens to the next key: its answer is lost, or it does not even arrive. */
    let fault, lost;
    /** Holds up the question of the page about the last key. */
    let held = Promise.resolve();
    const fences = [];
    let asked = 0;
    await page.route("**/api",async route => {
        const body = route.request().postDataJSON();
        if (body.action === "sessionFence") {
            asked++;
            await held;
            const response = await route.fetch();
            fences.push(await response.json());
            return route.fulfill({response});
        }
        if (body.action !== "sessionInput" || !fault) return route.fallback();
        const now = fault;
        fault = undefined;
        lost = body;
        if (now === "answer") await route.fetch();
        return route.abort("connectionreset");
    });
    const lose = async (what, key) => {
        const before = fences.length;
        fault = what;
        await page.keyboard.press(key);
        await t.until(() => fences.length > before,"the page asks what became of the key");
        assert.equal(lost.data,key);
        await t.delay(300);
        return fences.at(-1);
    };

    assert.equal((await lose("answer","a")).arrived,true);
    assert.equal(await note.textContent(),"");
    await page.keyboard.press("b");
    await page.keyboard.press("Enter");
    await t.until(() => t.content("app/typed") === "ab\n","the first line");
    console.log("PASS a key whose answer was lost is typed once, and the next one follows it");

    assert.equal((await lose("request","c")).arrived,false);
    const late = lost;
    await note.getByText("마지막 입력이 전달되지 않았습니다.").waitFor();
    await assert.rejects(server.api("sessionInput",late),error => error.code === "stale-lease");
    await page.keyboard.press("d");
    await page.keyboard.press("Enter");
    await assert.rejects(server.api("sessionInput",late),error => error.code === "stale-lease");
    await page.keyboard.press("Control+d");
    await t.sees(page,"all-42");
    assert.equal(t.content("app/typed"),"ab\nd\n");
    console.log("PASS a key that was called undelivered is never typed, however late it arrives");

    const holdUp = async key => {
        let release;
        held = new Promise(done => { release = done; });
        const before = asked;
        fault = "answer";
        await page.keyboard.press(key);
        await t.until(() => asked > before,"the page asks what became of the key");
        await note.getByText("마지막 입력이 전달되었는지 확인하는 중입니다.").waitFor();
        return release;
    };
    await t.line(page,"cat > more; echo more-$((40+2))");
    await t.until(() => t.content("app/more") === "","cat waits for the keys");
    const answer = await holdUp("e"), before = fences.length;
    await page.keyboard.press("f");
    await note.getByText("연결이 끊겨 입력을 보내지 않았습니다.").waitFor();
    answer();
    await t.until(() => fences.length > before,"the answer about the key");
    assert.equal(fences.at(-1).arrived,true);
    await note.getByText("마지막 입력이 전달되지 않았습니다.").waitFor();
    await t.delay(300);
    assert.match(await note.textContent(),/마지막 입력이 전달되지 않았습니다/);
    await page.keyboard.press("g");
    await page.keyboard.press("Enter");
    await t.until(() => t.content("app/more") === "eg\n","the line without the dropped key");
    console.log("PASS a key that was dropped during the check is reported, although the key before it arrived");

    await page.keyboard.press("Control+d");
    await t.sees(page,"more-42");
    // The program wants to know about the focus. xterm reports it without a key.
    await t.line(page,"stty raw -echo; printf '\\033[?1004h'; cat > focus");
    await t.until(() => t.content("app/focus") === "\x1b[I","the first report about the focus");
    const typed = () => t.content("app/focus").replace(/\x1b\[[IO]/g,"");
    const leave = await holdUp("i"), earlier = fences.length;
    await page.evaluate(() => document.activeElement.blur());
    await t.delay(300);
    assert.match(await note.textContent(),/확인하는 중/);
    leave();
    await t.until(() => fences.length > earlier,"the answer about the key");
    assert.equal(fences.at(-1).arrived,true);
    await t.delay(300);
    assert.equal(await note.textContent(),"");
    await screen.click();
    await page.keyboard.press("j");
    await t.until(() => typed() === "ij","both keys, once");
    console.log("PASS a report about the focus during the check is not taken for a dropped key");

    const absent = await holdUp("h");
    const owner = t.ownerPid();
    process.kill(owner,"SIGKILL");
    await t.until(() => !alive(owner),"the terminal owner is gone");
    absent();
    await note.getByText("마지막 입력이 전달되었는지 알 수 없습니다.").waitFor();
    assert.doesNotMatch(await note.textContent(),/확인하는 중/);
    console.log("PASS nobody claims to check a key any more after the terminal is lost");
});
