/** Sessions without a project: from the empty start, from the list, after a closed dialog and after a restart of the server.
 *  Real page and shells in a temporary home. Optional: folder for pictures. */
const assert = require("node:assert/strict");
const { readdirSync, existsSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, choose, unfold } = require("./web-support.cjs");

const pictures = process.argv[2];
sandbox(async t => {
    const folders = () => { try { return readdirSync(join(t.home,".ccc/sessions")).sort(); } catch { return []; } };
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
        await choose(page,{runtime:"shell",environment:"local"});
        await dialog.locator("button[type=submit]").click();
        await dialog.waitFor({state:"detached"});
        await l("[data-panel=session] .stage[data-owner=true]").waitFor();
    };
    // Nobody has to choose a folder to begin.
    await shot("start");
    await page.getByRole("button",{name:"폴더 없이 시작"}).click();
    await unfold(page);
    await dialog.getByText(/^만든 파일은 .*\.ccc\/sessions/).waitFor();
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
    assert(existsSync(join(t.home,".ccc/sessions",folders()[0],"here.txt")));
    await until(async () => await l('.tools [data-tool="git"]').getAttribute("data-tip") === "변경: 아직 기록하지 않는 폴더입니다","the button knows that there is no Git");

    // Beside projects, each session with a folder of its own.
    await server.api("projectArchive",{project:first,archived:false});
    await l(".tree .project",{hasText:"shop"}).waitFor();
    await plus().click();
    await begin();
    assert.equal(folders().length,2);
    await until(async () => await rows().count() === 2,"two sessions");
    await t.create(page,"shop");
    await until(async () => (await server.api("sessionList",{project:first})).sessions.length === 1,"and one of the project, which stands on its page");
    assert.equal(await rows().count(),2);
    const order = await l(".tree > *").evaluateAll(all => all.map(e => e.classList.contains("group") ? "최근" : e.classList.contains("project") ? "shop" : "·").join(" "));
    assert.match(order,/^shop 최근 · ·$/,order);
    await shot("list");
    await l("input[type=search]").fill("sessions-nothing");
    await until(async () => await rows().count() === 0,"nothing found");
    await l("input[type=search]").fill("");
    await until(async () => await rows().count() === 2,"all again");

    // After a restart it is still a session without a project.
    const url = new URL(page.url()).hash;
    await server.end("SIGTERM");
    server = await t.serve(shop);
    page = await t.page(context,server.url + url,{git:"simple"});
    await until(async () => await rows().count() === 2,"the list after a restart");
    assert.equal(await l(".tree .project").count(),1);

    // Without its session the folder leaves the page, and what was written into it stays.
    const looseOf = async () => (await server.api("projectList",{archived:true})).projects.filter(p => p.loose), [one] = (await looseOf()).filter(p => p.checkouts[0].path.endsWith(folders()[0]));
    const [session] = (await server.api("sessionList",{project:one.id})).sessions;
    await page.evaluate(hash => { location.hash = hash; },"#p/" + one.id + "/" + session.id);
    // The tab from before the restart may still have the input.
    await t.owns(page,"[data-panel=session]");
    await t.line(page,"exit");
    await until(async () => (await server.api("sessionList",{project:one.id})).sessions[0].state === "exited","its shell ended");
    await server.api("sessionForget",{project:one.id,id:session.id});
    assert.equal((await looseOf()).find(p => p.id === one.id).archived,true);
    await until(async () => await rows().count() === 1,"it left the list");
    assert(existsSync(join(one.checkouts[0].path,"here.txt")));

    // The other one becomes a project as soon as its folder is opened as one.
    const [other] = (await looseOf()).filter(p => !p.archived);
    await server.api("projectOpen",{path:other.checkouts[0].path});
    await until(async () => await l(".tree .project").count() === 2 && await rows().count() === 0,"a project with its session");
});
