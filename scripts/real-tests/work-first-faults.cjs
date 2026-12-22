// The work-first page while answers are slow, fail or come late: folders, the dialog of a new session, tools that are
// not installed, the command list, Git and the settings. Every part tells its own result.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/work-first-faults.cjs
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { chmodSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, center } = require("./web-support.cjs");

sandbox(async t => {
    const work = t.folder("work"), root = t.folder("work/shop-api"), closed = t.folder("closed");
    const env = {PATH:"/usr/bin:/bin",HOME:t.home,GIT_AUTHOR_NAME:"t",GIT_AUTHOR_EMAIL:"t@example.com",
        GIT_COMMITTER_NAME:"t",GIT_COMMITTER_EMAIL:"t@example.com"};
    const git = (...args) => execFileSync("git",args,{cwd:root,encoding:"utf8",env});
    git("init","-qb","main");
    for (const n of [1,2,3]) { writeFileSync(join(root,"order.ts"),"value " + n + "\n"); git("add","."); git("commit","-qm","commit " + n); }
    const server = await t.serve(t.home), {browser} = await t.browser();
    const context = await browser.newContext({viewport:{width:1440,height:900}});
    const failed = [], extra = new Set();
    /** Goes on after a failure, so that one run shows everything that is wrong. */
    async function check(name, run) {
        try { await run(); console.log("PASS " + name); }
        catch (error) { failed.push(name); console.error("FAIL " + name + "\n    " + String(error.message).split("\n").slice(0,6).join("\n    ")); }
        // Every open page holds a connection, and a browser has only a few for one server.
        for (const page of extra) await page.close();
        extra.clear();
    }
    /** Answers of one action go through `how` until `stop` is called. */
    async function meddle(page, action, how) {
        const handler = route => {
            const input = route.request().method() === "POST" && route.request().postDataJSON();
            return input?.action === action ? how(route,input) : route.fallback();
        };
        await page.route("**/api",handler);
        return () => page.unroute("**/api",handler);
    }
    const slow = ms => async route => { await t.delay(ms); await route.continue().catch(() => undefined); };
    const refuse = route => route.fulfill({status:409,json:{code:"invalid",message:"stand-in"}});
    const opened = async (how, prepare) => {
        const page = await context.newPage();
        page.setDefaultTimeout(4000);
        extra.add(page);
        page.on("pageerror",error => t.problems.push(error.stack));
        if (how) await meddle(page,"folderBrowse",how);
        await prepare?.(page);
        await page.goto(server.url);
        return page;
    };
    const submit = ".start button[type=submit]", rows = ".folders li button";
    const row = (page, name) => page.locator(rows,{hasText:name});
    const answered = (page, text) => page.locator(submit).getByText(text,{exact:true}).waitFor();

    await check("the first listing can be read again",async () => {
        let times = 0;
        const page = await opened(route => times++ ? route.continue() : refuse(route));
        const again = page.locator(".folders").getByRole("button",{name:"다시 시도"});
        await again.waitFor();
        assert.equal(await page.getByLabel("상위 폴더").isDisabled(),true,"nothing is above a folder that was not read");
        await again.click();
        await row(page,"work").waitFor();
        assert.equal(await again.isVisible(),false);
    });
    await check("the first listing is read again after the connection was lost",async () => {
        let times = 0;
        const page = await opened(route => times++ ? route.continue() : route.abort());
        await row(page,"work").waitFor();
    });
    await check("typing does not lose the first listing",async () => {
        const page = await opened(slow(1000));
        await page.locator(".folders input").fill("w");
        await row(page,"work").waitFor();
        assert.equal(await page.locator(".folders input").inputValue(),"w");
    });
    await check("a path below ~ works, and a relative one says why not",async () => {
        const page = await opened(), path = page.locator(".folders input");
        await row(page,"work").waitFor();
        await path.fill("work/shop-api");
        await page.locator(".folders .ui-problem").getByText(/전체 경로/).waitFor();
        assert.equal(await page.locator(submit).isDisabled(),true);
        await path.fill("~/work");
        await answered(page,"work에서 시작");
        await row(page,"shop-api").waitFor();
        const asked = page.waitForResponse(r => r.request().method() === "POST" && r.request().postDataJSON()?.action === "projectOpen");
        const stop = await meddle(page,"projectOpen",refuse);
        await page.locator(submit).click();
        assert.equal((await asked).request().postDataJSON().path,work);
        await stop();
    });
    await check("a folder that cannot be read says so, and the earlier choice stays",async () => {
        chmodSync(closed,0);
        try {
            const page = await opened(), path = page.locator(".folders input");
            await path.fill(work);
            await row(page,"shop-api").waitFor();
            await page.getByLabel("상위 폴더").click();
            await row(page,"closed").click();
            await page.locator(".folders").getByText(/이 폴더를 읽을 수 없습니다/).waitFor();
            assert.equal(await path.inputValue(),t.home);
            assert.equal(await page.locator(rows + "[aria-busy=true]").count(),0);
        } finally { chmodSync(closed,0o700); }
    });

    const page = await opened(async (route, {path}) => { if (path === root) await t.delay(1500); await route.continue().catch(() => undefined); });
    extra.clear();
    const l = (s, how) => page.locator(s,how), press = async (...keys) => { for (const key of keys) await page.keyboard.press(key); };
    const connected = async () => (await server.api("projectList")).projects;
    const dialogs = () => l("dialog").count();
    /** The browser reports a closed dialog a moment later. Only then it leaves the page. */
    const escaped = async () => { await press("Escape"); await l("dialog").waitFor({state:"detached"}); };
    const unslow = await meddle(page,"environmentList",slow(3000));
    await check("a click on a folder counts at once",async () => {
        await row(page,"work").click();
        await row(page,"shop-api").click();
        assert.equal(await l(submit).textContent(),"shop-api에서 시작");
        assert.equal(await l(rows + "[aria-busy=true]").count(),1);
        await l(submit).click();
        const projects = await t.until(async () => { const all = await connected(); return all.length && all; },"a project");
        assert.deepEqual(projects.map(p => p.checkouts[0].path),[root]);
    });
    // The rest needs this project, also if the part above failed.
    if (!(await connected()).some(p => p.checkouts[0].path === root)) { await server.api("projectOpen",{path:root}); await page.reload(); }
    const create = l(".project").getByLabel("shop-api에 새 세션");

    await check("the start leads to a dialog at once",async () => {
        await l("dialog").waitFor({timeout:1200});
        assert.equal(await l("dialog button[type=submit]").isDisabled(),true,"nothing to start yet");
        await l("dialog select[name=runtime]").waitFor();
        await escaped();
    });
    await check("one dialog, however often it is asked for",async () => {
        await create.waitFor();
        await create.evaluate(button => { button.click(); button.click(); button.click(); });
        await t.delay(700);
        assert.equal(await dialogs(),1);
        await create.evaluate(button => button.click());
        await t.delay(3500);
        assert.equal(await dialogs(),1);
        await escaped();
        // Closed before its choices came. They must not open anything later.
        await create.click();
        await l("dialog").waitFor();
        await escaped();
        await t.delay(3300);
        assert.equal(await dialogs(),0);
    });
    await unslow();
    const clear = async () => { if (await dialogs()) await escaped(); };
    await clear();

    const tool = l("dialog select[name=runtime]"), place = l("dialog select[name=environment]"), accept = l("dialog button[type=submit]");
    await check("a tool that is not installed is not the first choice, and cannot be started",async () => {
        await create.click();
        await l("dialog .why").getByText(/이 컴퓨터를 골랐습니다/).waitFor();
        assert.equal(await tool.inputValue(),"shell");
        await l("dialog").getByText(/Claude가 없어/).waitFor();
        assert.equal(await accept.isEnabled(),true);
        assert.match(await tool.locator("option[value=claude]").textContent(),/설치되지 않음/);
        await tool.selectOption("claude");
        assert.equal(await accept.isDisabled(),true);
        await l("dialog .ui-problem").getByText(/Claude가 이 컴퓨터에 설치되어 있지 않습니다/).waitFor();
        // The reason takes a second line in a narrow window, not the buttons.
        await page.setViewportSize({width:390,height:800});
        assert((await accept.boundingBox()).height < 40);
        await page.setViewportSize({width:1440,height:900});
        // A container brings its own tools.
        await place.selectOption("docker");
        assert.equal(await tool.locator("option[value=claude]").textContent(),"Claude");
        await escaped();
        t.program("codex","setInterval(() => {},1000);");
        await create.click();
        await l("dialog .why").getByText(/이 컴퓨터를 골랐습니다/).waitFor();
        assert.equal(await tool.inputValue(),"codex");
        if (process.env.SHOTS) await page.screenshot({path:join(process.env.SHOTS,"tool-instead.png")});
        await escaped();
    });
    await clear();
    await t.start(page,"shop-api");
    const typing = () => page.evaluate(() => !!document.activeElement?.closest(".term-screen"));
    const terminal = async () => { await l(center + " .xterm-helper-textarea").focus(); };
    const found = () => l(".commands li").allTextContents();

    await check("a dialog of the command list gives the focus back to the terminal",async () => {
        for (const name of ["새 세션","프로젝트 추가"]) {
            await terminal();
            await press("Meta+k");
            await l(".commands input").fill(name);
            await press("Enter");
            await l("dialog:not(.commands)").waitFor();
            await press("Escape");
            await l("dialog").waitFor({state:"detached"});
            assert.equal(await typing(),true,name);
        }
    });
    await check("the command list opens while a syllable is being composed, and keeps the syllable",async () => {
        await terminal();
        await t.compose(Object.assign(page,{cdp:await context.newCDPSession(page)}),["ㅎ","하","한"]);
        await press("Meta+k");
        await l(".commands input").waitFor();
        await press("Escape");
        await l(".commands").waitFor({state:"detached"});
        await t.sees(page,"한");
        assert.equal((await t.screen(page)).split("한").length,2,"once");
        await press("Backspace");
    });
    await check("no terminal in the command list without a session",async () => {
        await l(".tree .project > button, .tree .project button",{hasText:"shop-api"}).first().click();
        await t.until(() => l('[data-tool="terminal"]').isDisabled(),"the overview");
        await press("Control+k");
        await l(".commands input").fill("터미널");
        assert.equal((await found()).some(text => text.includes("도구")),false,"" + await found());
        await l(".commands input").fill("Git");
        assert.equal((await found()).some(text => text.includes("도구")),true);
        await press("Escape");
    });

    const tab = name => page.getByRole("tab",{name,exact:true}), front = async name => await tab(name).getAttribute("aria-selected") === "true";
    writeFileSync(join(root,"order.ts"),"changed\n");
    await l(".tree .session").first().click();
    await l('[data-tool="git"]').click();
    await tab("기록").click();
    await l(".git-graph .subject",{hasText:"commit 1"}).waitFor();
    await check("a late commit does not take the user from the changes",async () => {
        const stop = await meddle(page,"gitCommitDetail",slow(1000));
        await l(".git-graph .subject",{hasText:"commit 2"}).click();
        await tab("변경").click();
        await t.delay(1500);
        assert.equal(await front("변경"),true);
        // It waits where it was asked for.
        await tab("기록").click();
        await l(".git-chosen").getByText("commit 2").waitFor();
        // Working on a change drops the question, so its lines stay.
        await l(".git-graph .subject",{hasText:"commit 1"}).click();
        await tab("변경").click();
        await l(".git-work .git-row",{hasText:"order.ts"}).click();
        await l(".git-code .plus",{hasText:"changed"}).waitFor();
        await t.delay(1500);
        assert.equal(await front("변경"),true);
        assert.equal(await l(".git-code .plus",{hasText:"changed"}).isVisible(),true);
        await stop();
    });
    await check("a late search does not take the user from the changes",async () => {
        const stop = await meddle(page,"gitSearch",slow(1000));
        await tab("기록").click();
        await page.locator(".git-history input").fill("commit 3");
        await press("Enter");
        await tab("변경").click();
        await t.delay(1600);
        assert.equal(await front("변경"),true);
        await stop();
    });

    await check("a setting can still be taken back after a look at another window",async () => {
        await page.goto(server.url + "#v/settings");
        const seconds = l(".general input[type=number]").first(), back = l(".general").getByRole("button",{name:"되돌리기"});
        await t.until(async () => await seconds.isEnabled(),"the settings");
        const before = await seconds.inputValue(), look = async () => { await t.hidden(page,true); await t.hidden(page,false); await t.delay(400); };
        await seconds.fill("20"); await press("Enter");
        await back.waitFor();
        await look();
        assert.equal(await back.isVisible(),true);
        await l(".general").getByText(before + "초 → 20초").waitFor();
        // A number that is being typed is not taken away, so leave the field.
        await l(".general h2").click();
        // Someone else set it meanwhile. Going back would undo that instead.
        const now = await server.api("pageSettings");
        await server.api("pageSettingsApply",{expected:now,candidate:{...now,inbox:{...now.inbox,refreshSeconds:25}}});
        await look();
        await t.until(async () => await seconds.inputValue() === "25","the value of the other window");
        assert.equal(await back.isVisible(),false);
    });
    if (failed.length) throw new Error(failed.length + " failed: " + failed.join("; "));
});
