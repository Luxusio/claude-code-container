// A page without an address chooses a place itself. Whatever the user says meanwhile counts more.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/web-first-address.cjs
const assert = require("node:assert/strict");
const { sandbox } = require("./web-support.cjs");

sandbox(async t => {
    const server = await t.serve(t.folder("one")), [{id:project}] = (await server.api("projectList")).projects;
    const {browser} = await t.browser();
    /** A page at the moment before it can choose: it knows the projects and waits for their sessions. */
    async function early(run) {
        const context = await browser.newContext({viewport:{width:1360,height:860}});
        await context.addInitScript(id => { if (window.top === window && location.protocol === "http:") localStorage.setItem("ccc-last",JSON.stringify({project:id})); },project);
        let release;
        const held = new Promise(done => { release = done; });
        await context.route("**/api",async route => {
            if (route.request().postDataJSON()?.action === "sessionList") await held;
            await route.continue();
        });
        const page = await t.page(context,server.url);
        page.setDefaultTimeout(8000);
        await page.locator(".tree .ui-skeleton").waitFor();
        await page.getByText("프로젝트를 불러오는 중").waitFor({state:"attached"});
        await run(page,() => release());
        await context.close();
    }
    const home = page => page.getByPlaceholder("할 일을 말해 주세요"), address = page => page.evaluate(() => location.hash);

    await early(async (page,release) => {
        release();
        await page.locator(".thread-overview").waitFor();
        assert.equal(await address(page),"#p/" + project);
    });
    console.log("PASS a page without an address opens where the user was");
    await early(async (page,release) => {
        await page.evaluate(() => { location.hash = "#v/home"; });
        await home(page).waitFor();
        release();
        await page.waitForTimeout(500);
        assert(await home(page).isVisible());
    });
    console.log("PASS an address that comes meanwhile is shown at once");
    await early(async (page,release) => {
        await page.locator("aside [data-key='v:home']").click();
        await home(page).waitFor();
        release();
        await page.waitForTimeout(500);
        assert(await home(page).isVisible());
        assert.equal(await address(page),"#v/home");
    });
    console.log("PASS a click on 홈 meanwhile is not lost");
    await early(async (page,release) => {
        release();
        await page.locator(".thread-overview").waitFor();
        await page.evaluate(id => { location.replace("#v/home"); location.replace("#p/" + id); document.querySelector("aside [data-key='v:home']").click(); },project);
        await home(page).waitFor();
        assert.equal(await address(page),"#v/home");
    });
    console.log("PASS a click counts more than an address whose event is still on its way");
    assert.deepEqual(t.problems,[]);
});
