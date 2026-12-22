// A key whose answer is lost, and one that reaches the terminal long after the page gave it up: nothing is typed twice or in
// another order, and the page says what happened. A real server, terminal owner, shell and Chromium.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/terminal-input.cjs
const assert = require("node:assert/strict");
const { sandbox, center } = require("./web-support.cjs");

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
    const fences = [];
    await page.route("**/api",async route => {
        const body = route.request().postDataJSON();
        if (body.action === "sessionFence") {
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
    const held = lost;
    await note.getByText("마지막 입력이 전달되지 않았습니다.").waitFor();
    await assert.rejects(server.api("sessionInput",held),error => error.code === "stale-lease");
    await page.keyboard.press("d");
    await page.keyboard.press("Enter");
    await assert.rejects(server.api("sessionInput",held),error => error.code === "stale-lease");
    await page.keyboard.press("Control+d");
    await t.sees(page,"all-42");
    assert.equal(t.content("app/typed"),"ab\nd\n");
    console.log("PASS a key that was called undelivered is never typed, however late it arrives");
});
