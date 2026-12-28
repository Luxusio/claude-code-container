// The way from an empty installation to the first session, and the page around it: mostly with the keyboard only.
// Run it from a built checkout, see web-support.cjs. SHOTS names a folder for pictures.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, center, choose } = require("./web-support.cjs");
const { trialHome } = require("./trial-home.cjs");

sandbox(async t => {
    const root = t.folder("work/shop-api");
    for (const name of ["work/notes","Documents",".hidden"]) t.folder(name);
    const git = (...args) => execFileSync("git",args,{cwd:root,encoding:"utf8",env:{
        PATH:"/usr/bin:/bin",...trialHome(t.home),GIT_AUTHOR_NAME:"t",GIT_AUTHOR_EMAIL:"t@example.com",
        GIT_COMMITTER_NAME:"t",GIT_COMMITTER_EMAIL:"t@example.com"}});
    git("init","-qb","main");
    for (const n of [1,2,3]) { writeFileSync(join(root,"order.ts"),"value " + n + "\n"); git("add","."); git("commit","-qm","commit " + n); }
    const server = await t.serve(t.home), {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1440,height:900}});
    const page = await t.page(context,server.url), l = (s, how) => page.locator(s,how);
    const press = async (...keys) => { for (const key of keys) await page.keyboard.press(key); };
    const picture = async name => { if (process.env.SHOTS) await page.screenshot({path:join(process.env.SHOTS,name + ".png")}); };
    const focused = () => page.evaluate(() => { const e = document.activeElement; return e === document.body ? "" : e.textContent || e.getAttribute("name"); });
    const tabTo = async what => {
        for (let i = 0; i < 25; i++) {
            if ((await focused())?.includes(what)) return;
            await press("Tab");
        }
        throw new Error("not reachable with Tab: " + what + ", at " + await focused());
    };
    const fits = async () => {
        for (const width of [1440,1024,700,390]) {
            await page.setViewportSize({width,height:800});
            await t.delay(120);
            assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),"nothing wider than " + width);
        }
        await page.setViewportSize({width:1440,height:900});
    };

    // No project: the start screen, not an empty Inbox. Folder and first session with the keyboard only.
    await l(".start").waitFor();
    assert.equal(await l(".tools").isVisible(),false);
    assert.equal(await l(".start button[type=submit]").isDisabled(),true);
    await l(".folders li button .clip").first().waitFor();
    assert.deepEqual(await l(".folders li button .clip").allTextContents(),["bin","Documents","work"],"no hidden folder");
    await fits();
    await tabTo("bin"); // one stop of the Tab key, the arrows do the rest
    await press("End");
    assert.match(await focused(),/work/);
    await press("Enter");
    await l(".folders li button",{hasText:"shop-api"}).waitFor();
    await tabTo("notes");
    await press("ArrowDown","Enter");
    await l(".start button[type=submit]").getByText("shop-api에서 시작").waitFor();
    // A path that does not exist says so and connects nothing.
    const path = l(".folders input"), chosen = await path.inputValue();
    await path.fill(join(t.home,"nowhere"));
    await l(".start button[type=submit]").click();
    await l(".start .ui-notice").getByText(/경로에 폴더가 없습니다/).waitFor();
    await t.delay(600); // the list looks for the typed folder too
    assert.equal(await l(".start .ui-notice").count(),1);
    assert.deepEqual((await server.api("projectList")).projects,[]);
    await path.fill(chosen);
    assert.equal(await l(".start .ui-notice").count(),0,"it was about the other path");
    await tabTo("shop-api에서 시작");
    await press("Enter");
    // The main conversation is there at once, and takes what is typed.
    await l(".thread-main").waitFor();
    await t.until(() => page.evaluate(() => !!document.activeElement.closest(".thread-main") && document.activeElement.matches("textarea")),"the focus in the main conversation");
    assert.equal(await l("dialog").count(),0);
    await t.newSession(page,"shop-api");
    await l("dialog").waitFor();
    await l("dialog .why").getByText(/이 컴퓨터를 골랐습니다/).waitFor();
    assert.equal(await l("dialog .further").evaluate(e => e.open),false,"one line says where it runs, nobody has to choose");
    await choose(page,{runtime:"shell"});
    await tabTo("취소");
    await press("Tab","Enter");
    await l(center + " .stage[data-owner=true]").waitFor();
    const project = (await server.api("projectList")).projects[0], session = (await server.api("sessionList",{project:project.id})).sessions[0];
    console.log("PASS from nothing to the first session with the keyboard");

    // The page opens where the user was. The Inbox opens if the address says so.
    await t.show(page,session.id);
    const again = await t.page(context,server.url);
    await t.until(() => again.evaluate(id => location.hash.endsWith(id),session.id),"the last session");
    await again.goto(server.url + "#v/inbox");
    await again.reload();
    await again.locator(".page[data-page=inbox]").waitFor();
    await again.close();
    console.log("PASS opens at the last session");

    // Tools have names, and Git the number of changed files. A hidden page does not ask for it.
    const count = l('[data-tool="git"] .count');
    assert.equal(await count.isVisible(),false);
    writeFileSync(join(root,"order.ts"),"changed\n");
    writeFileSync(join(root,"new.ts"),"new\n");
    // A slow repository is asked less often, at most once a minute.
    await count.getByText("2").waitFor({timeout:65000});
    assert.equal(await l('[data-tool="git"]').getAttribute("data-tip"),"변경: 바뀐 파일 2개");
    assert.deepEqual(await l(".tools > .tool .ui-label").allTextContents(),["변경","파일","터미널","더보기"]);
    await l(".tools > button").last().focus();
    await press("Enter");
    await t.until(async () => await focused() === "이름 변경","what can be done with the session comes first");
    await press("ArrowDown"); assert.equal(await focused(),"보관");
    await press("ArrowDown");
    assert.match(await focused(),/에서 열기$|^폴더 열기$/);
    await press("ArrowDown");
    assert.equal(await focused(),"저장소");
    await press("Escape");
    await t.until(async () => await focused() === "더보기","the focus comes back");
    // Only icons in a narrow window, all large enough and inside it.
    await page.setViewportSize({width:390,height:800});
    const small = await page.evaluate(() => [...document.querySelectorAll(".tools > .tool")].map(b => b.getBoundingClientRect())
        .filter(r => r.width < 28 || r.height < 28 || r.right > innerWidth));
    assert.deepEqual(small,[]);
    await page.setViewportSize({width:1440,height:900});
    console.log("PASS named tools and the number of changes");

    // Everything is one search away, also while a Korean word is being composed.
    await t.show(page,session.id);
    await l(center + " .xterm-helper-textarea").focus();
    await press("Meta+k");
    const found = () => l(".commands li .clip").allTextContents(), field = l(".commands input");
    await field.waitFor();
    await t.compose(page,["ㅍ","프","플"]);
    await t.until(async () => (await found()).includes("프로젝트 만들기"),"a word that is not finished");
    await press("Escape");
    if (await field.isVisible()) await press("Escape");
    await field.waitFor({state:"detached"});
    await t.until(() => page.evaluate(() => !!document.activeElement?.closest(".term-screen")),"back in the terminal");
    await press("Meta+k");
    await page.keyboard.type("설정 파일");
    await press("Enter");
    await t.until(() => page.evaluate(() => location.hash === "#v/settings-file"),"a page by its name");
    await l(".settings").first().waitFor();
    await t.until(() => page.evaluate(() => !document.activeElement.closest(".term-screen")),"the hidden terminal gives up the focus");
    await press("Control+k");
    await page.keyboard.type("shop");
    await press("ArrowDown","ArrowUp");
    assert.equal(await l(".commands li[aria-selected=true]").count(),1);
    await picture("commands");
    await press("Escape");
    await press("Meta+k");
    await page.keyboard.type("없는 이름");
    await l(".commands .none").waitFor();
    await press("Enter","Escape");
    await field.waitFor({state:"detached"});
    // Going to a session leads straight into its terminal.
    await press("Control+k");
    await page.keyboard.type("터미널");
    await press("Enter");
    await t.until(() => page.evaluate(() => !!document.activeElement.closest(".term-screen")),"typing goes to the chosen session");
    console.log("PASS the command list");

    // A commit opens below the list in a narrow panel and beside it in a wide one. The tab stays.
    await t.show(page,session.id);
    await l('[data-tool="git"]').click();
    await page.getByRole("tab",{name:"기록"}).click();
    await l(".git-graph .subject",{hasText:"commit 1"}).waitFor();
    await l(".git-graph").focus();
    await press("Home","ArrowDown","ArrowDown"); // the working changes, commit 3, commit 2
    const details = l(".git-chosen"), graph = l(".git-graph");
    await details.getByText("commit 2").waitFor();
    const box = async e => await e.boundingBox();
    assert((await box(details)).y >= (await box(graph)).y + (await box(graph)).height - 1,"below the list");
    assert.equal(await page.getByRole("tab",{name:"기록"}).getAttribute("aria-selected"),"true");
    await l(".git-chosen .git-row").first().click();
    await l(".git-code .plus",{hasText:"value 2"}).waitFor();
    assert(await graph.isVisible());
    // The working changes keep their own list and do not show lines of the commit.
    await page.getByRole("tab",{name:"변경",exact:true}).click();
    await l(".git-work .git-row",{hasText:"new.ts"}).waitFor();
    assert.equal(await l(".git-diff").isVisible(),false);
    await page.getByRole("tab",{name:"기록"}).click();
    await page.getByLabel("커밋 상세 닫기").click();
    assert.equal(await details.isVisible(),false);
    const divider = await l(".dv-sash:not(.dv-disabled)").first().boundingBox();
    await page.mouse.move(divider.x + 2,300);
    await page.mouse.down();
    await page.mouse.move(420,300,{steps:12});
    await page.mouse.up();
    await l(".git-graph .subject",{hasText:"commit 2"}).click();
    await details.getByText("commit 2").waitFor();
    assert((await box(details)).x >= (await box(graph)).x + (await box(graph)).width - 1,"beside the list");
    await picture("commit-wide");
    console.log("PASS details of a commit");

    // From wide to narrow the open panel stays in view.
    await page.setViewportSize({width:390,height:800});
    await t.until(async () => {
        const b = await box(l('[data-panel="git"]'));
        return b && b.y > 40 && b.y < 120 && b.height > 400;
    },"the panel in a narrow window");
    console.log("PASS from a wide to a narrow window");

    // The side bar goes away for whatever the user chooses, and the keys go on to it.
    await l('main>header [data-tip="사이드바"]').click();
    await l("body.menu>aside").waitFor();
    await press("Control+k");
    await page.keyboard.type("설정 파일");
    await press("Enter");
    await t.until(() => page.evaluate(() => location.hash === "#v/settings-file"),"a page by its name");
    await l("body.menu").waitFor({state:"detached"});
    assert.equal(await page.evaluate(() => !!document.activeElement.closest(".content")),true);
    console.log("PASS a choice from the command list in a narrow window");

    // Going back shows something else too, so the side bar goes away for it.
    await l('main>header [data-tip="사이드바"]').click();
    await l("body.menu>aside").waitFor();
    await page.goBack();
    await l("body.menu").waitFor({state:"detached"});
    console.log("PASS going back in a narrow window");

    // The keys move what the command shows: a panel beside the session, and the part of a page that scrolls.
    await page.setViewportSize({width:1440,height:260});
    await t.show(page,session.id);
    await press("Meta+k");
    await field.waitFor();
    await page.keyboard.type("Git");
    await press("Enter");
    await t.until(() => page.evaluate(() => !!document.activeElement.closest('.dock-panel[data-panel="git"]')),"the keys are in the opened panel");
    await press("Meta+k");
    await field.waitFor();
    await page.keyboard.type("일반 설정");
    await press("Enter");
    await t.until(() => page.evaluate(() => !!document.activeElement.closest(".content .page")),"the keys are in the page");
    await t.until(() => page.evaluate(() => [...document.querySelectorAll(".section-panel")].some(e => e.checkVisibility() && e.scrollHeight > e.clientHeight)),"settings that do not fit");
    await press("PageDown");
    await t.until(() => page.evaluate(() => [...document.querySelectorAll(".section-panel")].some(e => e.scrollTop > 0)),"the page moves");
    console.log("PASS the keys after a choice from the command list");
});
