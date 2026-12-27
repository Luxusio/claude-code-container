// The list on the left with more sessions than fit: the open one stays in sight, and a user who scrolled away is left alone.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/web-list.cjs
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { sandbox } = require("./web-support.cjs");

sandbox(async t => {
    const client = randomUUID(), server = await t.serve(t.folder("alpha"));
    for (const name of ["beta","gamma"]) await server.api("projectOpen",{path:t.folder(name)});
    const {projects} = await server.api("projectList"), sessions = new Map();
    const start = async (project,title) => {
        const {id} = await server.api("sessionStart",{project:project.id,environment:"local",runtime:"shell",client,requestId:randomUUID(),cols:80,rows:24});
        await server.api("sessionRename",{project:project.id,session:id,title});
        sessions.set(title,id);
    };
    for (const project of projects) for (let i = 0; i < 6; i++) await start(project,project.name + " " + i);
    const {browser} = await t.browser(), page = await browser.newPage({viewport:{width:1280,height:640}});
    await page.goto(server.url);
    // With a search the sessions of every project stand in the list.
    const all = "a";
    await t.search(page,all);
    const last = projects.at(-1).name + " 5", tree = page.locator(".tree"), row = title => tree.locator(`[data-key="s:${sessions.get(title)}"]`);
    const seen = title => row(title).evaluate(e => {
        const own = e.getBoundingClientRect(), list = e.closest(".tree").getBoundingClientRect();
        return own.top >= list.top - 1 && own.bottom <= list.bottom + 1;
    });
    const shown = title => t.until(() => seen(title),title + " in sight",3000);
    const open = async title => {
        await page.keyboard.press("ControlOrMeta+k");
        await page.locator("dialog[open] input").fill(title);
        await page.keyboard.press("Enter");
        await page.locator(`[data-key="s:${sessions.get(title)}"][aria-current]`).waitFor({state:"attached"});
    };
    await row(last).waitFor();
    assert.equal(await seen(last),false,"the list must be longer than its place for this check");

    await open(last);
    await shown(last);
    console.log("PASS a session opened by search comes into sight in the list");

    await page.reload();
    await t.search(page,all);
    await row(last).waitFor();
    await shown(last);
    await t.delay(1500);
    assert.equal(await seen(last),true,"the lists of the other projects came later and pushed it away");
    console.log("PASS the open session is in sight after loading the page anew");

    await tree.evaluate(e => { e.scrollTop = 0; });
    await server.api("sessionRename",{project:projects[0].id,session:sessions.get(projects[0].name + " 0"),title:"다른 이름"});
    await tree.getByText("다른 이름").waitFor();
    assert.equal(await tree.evaluate(e => e.scrollTop),0);
    await page.locator(".filter input").fill("다른 이름");
    await row(last).waitFor({state:"detached"});
    await t.search(page,all);
    await shown(last);
    console.log("PASS news about sessions does not move a list that the user scrolled");

    const collapse = page.getByRole("button",{name:"사이드바 접기"});
    await open(projects[0].name + " 1");
    await shown(projects[0].name + " 1");
    await collapse.click();
    await tree.waitFor({state:"hidden"});
    await open(last);
    await collapse.click();
    await shown(last);
    console.log("PASS a session opened while the list was closed is in sight when the list comes back");
    await tree.evaluate(e => { e.scrollTop = 0; });
    await t.delay(200);
    await collapse.click();
    await tree.waitFor({state:"hidden"});
    await collapse.click();
    await t.delay(500);
    assert.equal(await seen(last),false,"the user had scrolled away from it");
    console.log("PASS closing the list does not move it for a user who had scrolled away");

    const phone = await browser.newPage({viewport:{width:390,height:640}});
    await phone.goto(page.url());
    await t.search(phone,all);
    await phone.locator(`.tree [data-key="s:${sessions.get(last)}"][aria-current]`).waitFor({state:"attached"});
    await t.delay(500);
    const moved = await phone.evaluate(() => [...document.querySelectorAll("*")].filter(e => e.scrollLeft).map(e => e.tagName + "." + e.className));
    assert.deepEqual(moved,[]);
    console.log("PASS the closed list of a narrow window moves nothing sideways");
});
