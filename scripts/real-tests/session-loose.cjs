/** Sessions without a project: from the empty start, from the list, after a closed dialog and after a restart of the server.
 *  Real page and shells in a temporary home. Optional: folder for pictures. */
const assert = require("node:assert/strict");
const { readdirSync, existsSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox } = require("./web-support.cjs");

const pictures = process.argv[2];
sandbox(async t => {
    const folders = () => { try { return readdirSync(join(t.home,"ccc-sessions")).sort(); } catch { return []; } };
    const shop = t.folder("shop");
    let server = await t.serve(shop);
    const [{id:first}] = (await server.api("projectList")).projects;
    await server.api("projectArchive",{project:first,archived:true});
    const {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1440,height:900},deviceScaleFactor:Number(process.env.SCALE ?? 1)});
    let page = await t.page(context,server.url,{git:"simple"});
    const l = (...how) => page.locator(...how), dialog = l("dialog[open]"), shot = name => pictures ? page.screenshot({path:join(pictures,name + ".png")}) : undefined;
    const until = (work,what) => t.until(work,what,15000), rows = () => l(".tree .session");
    const plus = () => page.getByRole("button",{name:"프로젝트 없이 새 세션"});
    const begin = async () => {
        await dialog.locator("select[name=runtime]").selectOption("shell");
        await dialog.locator("select[name=environment]").selectOption("local");
        await dialog.locator("button[type=submit]").click();
        await dialog.waitFor({state:"detached"});
        await l("[data-panel=session] .stage[data-owner=true]").waitFor();
    };
    // Nobody has to choose a folder to begin.
    await shot("start");
    await page.getByRole("button",{name:"폴더 없이 시작"}).click();
    await dialog.getByText("ccc-sessions",{exact:false}).waitFor();
    await shot("dialog");
    assert.equal(folders().length,1);
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"detached"});
    // A closed dialog leaves one unused folder at most, and nothing on the page.
    assert.equal(await rows().count(),0);
    await page.getByRole("button",{name:"폴더 없이 시작"}).click();
    await begin();
    assert.equal(folders().length,1);
    await until(async () => await rows().count() === 1,"the session is listed");
    assert.equal(await l(".tree .project").count(),0);
    await t.line(page,"pwd > here.txt; echo done-$((1+1))");
    await t.sees(page,"done-2");
    assert(existsSync(join(t.home,"ccc-sessions",folders()[0],"here.txt")));
    await until(() => l('[data-tool="git"]').isHidden(),"nothing about Git in a folder without it");

    // Beside projects, each session with a folder of its own.
    await server.api("projectArchive",{project:first,archived:false});
    await l(".tree .project",{hasText:"shop"}).waitFor();
    await plus().click();
    await begin();
    assert.equal(folders().length,2);
    await until(async () => await rows().count() === 2,"two sessions");
    await t.create(page,"shop");
    await until(async () => await rows().count() === 3,"and one of the project");
    const order = await l(".tree > *").evaluateAll(all => all.map(e => e.classList.contains("group") ? "최근" : e.classList.contains("project") ? "shop" : "·").join(" "));
    assert.match(order,/^shop ·+( ·)* 최근 ·( ·)*$/,order);
    await shot("list");
    await page.keyboard.press("Control+Shift+k").catch(() => undefined);
    await l("input[type=search]").fill("ccc-sessions-nothing");
    await until(async () => await rows().count() === 0,"nothing found");
    await l("input[type=search]").fill("");
    await until(async () => await rows().count() === 3,"all again");

    // After a restart it is still a session without a project.
    const url = new URL(page.url()).hash;
    await server.end("SIGTERM");
    server = await t.serve(shop);
    page = await t.page(context,server.url + url,{git:"simple"});
    await until(async () => await rows().count() === 3,"the list after a restart");
    assert.equal(await l(".tree .project").count(),1);
});
