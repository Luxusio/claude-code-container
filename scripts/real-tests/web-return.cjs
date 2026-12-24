// What the page said while the server was away can still be on screen when it is back, and must be true then too.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/web-return.cjs
const assert = require("node:assert/strict");
const { sandbox } = require("./web-support.cjs");

sandbox(async t => {
    const folder = t.folder("one");
    let server = await t.serve(folder);
    const {browser} = await t.browser(), page = await browser.newPage();
    await page.goto(server.url);
    const project = page.locator(".tree .project button",{hasText:"one"}).first(), toast = page.locator(".ui-toast");
    const online = page.locator("body:not(:has(footer .line:not([hidden])))"), dialog = page.locator("dialog[open]");
    await project.click();
    await online.waitFor();
    await page.locator('.tools > [data-action="more"]').click();
    assert.deepEqual(await page.locator("#more [data-action=rename], #more [data-action=archive]").allInnerTexts(),["이름 변경","보관"]);
    await page.locator("#more").getByRole("button",{name:"보관",exact:true}).click();
    await dialog.waitFor();
    await server.end("SIGKILL");
    await page.locator("footer").getByText(/다시 연결하는 중/).waitFor();
    await dialog.getByRole("button",{name:"보관",exact:true}).click();
    await toast.getByText("서버 연결이 끊겼습니다").waitFor();

    server = await t.serve(folder);
    await online.waitFor();
    await t.delay(1000);
    // Nothing else tells that the project was not archived, so it stays.
    const text = await toast.innerText();
    assert.match(text,/요청을 보내지 못했습니다/);
    assert.doesNotMatch(text,/있지 않습니다|하는 중/);
    assert.equal((await server.api("projectList")).projects[0].archived ?? false,false);
    console.log("PASS a message from the time without a server is still true when it is back");
});
