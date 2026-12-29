// The work-first page while answers are slow, fail or come late: folders, the dialog of a new session, tools that are
// not installed, the command list, questions while the server is away, Git and the settings. Every part tells its own result.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/work-first-faults.cjs
const { valueOf } = require("./pick.cjs");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { chmodSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, center, choose, chosen, section } = require("./web-support.cjs");
const { trialHome } = require("./trial-home.cjs");

sandbox(async t => {
    const work = t.folder("work"), root = t.folder("work/shop-api"), closed = t.folder("closed");
    const env = {PATH:"/usr/bin:/bin",...trialHome(t.home),GIT_AUTHOR_NAME:"t",GIT_AUTHOR_EMAIL:"t@example.com",
        GIT_COMMITTER_NAME:"t",GIT_COMMITTER_EMAIL:"t@example.com"};
    const git = (...args) => execFileSync("git",args,{cwd:root,encoding:"utf8",env});
    git("init","-qb","main");
    for (const n of [1,2,3]) { writeFileSync(join(root,"order.ts"),"value " + n + "\n"); git("add","."); git("commit","-qm","commit " + n); }
    let server = await t.serve(t.home);
    const {browser} = await t.browser();
    const context = await browser.newContext({viewport:{width:1440,height:900},reducedMotion:"reduce"});
    await context.addInitScript(() => { if (window.top === window && location.protocol === "http:" && !localStorage.getItem("ccc-git-level")) localStorage.setItem("ccc-git-level","full"); });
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
        page.setDefaultTimeout(30000);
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
        assert.equal(await valueOf(page.locator(".folders input")),"w");
    });
    await check("a typed folder stays when the projects cannot be read once",async () => {
        const page = await opened(), path = page.locator(".folders input");
        await path.fill(work);
        await answered(page,"work에서 시작");
        const stop = await meddle(page,"projectList",refuse);
        const failed = page.waitForResponse(r => r.request().postDataJSON()?.action === "projectList" && r.status() === 409);
        // Whoever comes back to the page wants the present state.
        await t.hidden(page,true);
        await t.hidden(page,false);
        await failed;
        await stop();
        await page.waitForResponse(r => r.request().postDataJSON()?.action === "projectList" && r.ok());
        await t.delay(200);
        assert.equal(await valueOf(path),work);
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
            assert.equal(await valueOf(path),t.home);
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
    const create = l(".thread-overview [data-action=new-session]");

    await check("the start leads to the main conversation, and a new session to a dialog at once",async () => {
        await l(".thread-main").waitFor();
        await t.delay(300);
        assert.equal(await dialogs(),0);
        await create.click();
        await l("dialog").waitFor({timeout:1200});
        assert.equal(await l("dialog button[type=submit]").isDisabled(),true,"nothing to start yet");
        await l("dialog input[name=runtime]").first().waitFor({state:"attached"});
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
        await t.newSession(page,"shop-api");
        await l("dialog").waitFor();
        await escaped();
        await t.delay(3300);
        assert.equal(await dialogs(),0);
    });
    await unslow();
    const clear = async () => { if (await dialogs()) await escaped(); };
    await clear();

    const claude = l("dialog .ui-choice label:has(input[value=claude])"), place = l("dialog .ui-select[name=environment]"), accept = l("dialog button[type=submit]");
    await check("a tool that is not installed is not the first choice, and cannot be started",async () => {
        await t.newSession(page,"shop-api");
        await l("dialog .why").getByText(/이 컴퓨터를 골랐습니다/).waitFor();
        assert.equal(await chosen(page,"runtime"),"shell");
        await l("dialog").getByText(/Claude가 없어/).waitFor();
        assert.equal(await accept.isEnabled(),true);
        assert.match(await claude.getAttribute("data-tip"),/설치되지 않음/);
        await choose(page,{runtime:"claude"});
        assert.equal(await accept.isDisabled(),true);
        await l("dialog .start-state").getByRole("button",{name:/Claude.* 설치/}).waitFor();
        // The reason takes a second line in a narrow window, not the buttons.
        await page.setViewportSize({width:390,height:800});
        assert((await accept.boundingBox()).height < 40);
        await page.setViewportSize({width:1440,height:900});
        // A container brings its own tools.
        await choose(page,{environment:"docker"});
        assert.equal(await claude.getAttribute("data-tip"),null);
        await escaped();
        t.program("codex","setInterval(() => {},1000);");
        await t.newSession(page,"shop-api");
        await l("dialog .why").getByText(/이 컴퓨터를 골랐습니다/).waitFor();
        assert.equal(await chosen(page,"runtime"),"codex");
        if (process.env.SHOTS) await page.screenshot({path:join(process.env.SHOTS,"tool-instead.png")});
        await escaped();
    });
    await clear();
    await t.start(page,"shop-api");
    const typing = () => page.evaluate(() => !!document.activeElement?.closest(".term-screen"));
    const terminal = async () => { await l(center + " .xterm-helper-textarea").focus(); };
    const found = () => l(".commands li").allTextContents();

    await check("a dialog of the command list gives the focus back to the terminal",async () => {
        for (const name of ["새 세션","프로젝트 만들기"]) {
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
    const defect = route => route.fulfill({status:500,json:{code:"internal",kind:"defect",message:"stand-in",incident:"1234-5678"}});
    await check("an internal error of the container has its number, whoever chose Docker",async () => {
        const stop = await meddle(page,"environmentReady",defect);
        const told = async where => {
            const shown = l("dialog " + where + " .ui-notice.defect");
            await shown.getByText("CCC 내부 오류").waitFor();
            await shown.getByText("1234-5678").waitFor();
            await shown.getByRole("button",{name:"오류 정보 복사"}).waitFor();
        };
        // Like the first time. Otherwise the dialog starts with this computer, where the last session was.
        await page.evaluate(() => localStorage.removeItem("ccc-last-start"));
        await t.newSession(page,"shop-api");
        await told(".why");
        assert.equal(await valueOf(place),"local");
        await choose(page,{environment:"docker"});
        await told(".container-state");
        assert.equal(await l("dialog .why").isVisible(),false);
        if (process.env.SHOTS) await page.screenshot({path:join(process.env.SHOTS,"container-defect.png")});
        for (const name of ["다시 확인","이 컴퓨터에서 실행"]) await l("dialog .container-state").getByRole("button",{name}).waitFor();
        await stop();
        await l('dialog .container-state [data-action="check"]').click();
        await l("dialog .container-state .ui-notice").waitFor({state:"detached"});
        await escaped();
    });
    await clear();

    const end = page => t.inMenu(page,"close").entry, menu = page => page.locator(".tools > [data-action=more]"), pencil = page => page.locator(".tree .session-row [data-key^='e:']").first();
    /** Another page of the same session. */
    const another = async () => {
        const other = await context.newPage();
        other.setDefaultTimeout(30000);
        extra.add(other);
        await other.goto(page.url());
        await menu(other).waitFor();
        await t.search(other,"shop");
        return other;
    };
    // Closing asks only while a program works.
    {
        const [,project,id] = /#p\/([^/]+)\/([^/]+)/.exec(page.url()), client = require("node:crypto").randomUUID();
        await server.api("sessionClaim",{project,id,client});
        await server.api("sessionInput",{project,id,client,data:"printf '\\033]7501;state=working\\007'\r"});
        await t.until(async () => (await server.api("sessionList",{project})).sessions.find(s => s.id === id).activity,"the shell says that it works");
    }
    await check("a double click asks one question, also right after the page was opened",async () => {
        for (const [name,button] of [["end",end],["pencil",pencil]]) {
            const other = await another();
            // As soon as the button is there.
            if (button === end) await menu(other).click();
            await button(other).dblclick({force:true});
            await other.locator("dialog").first().waitFor();
            await t.delay(500);
            assert.equal(await other.locator("dialog").count(),1,name);
            await other.keyboard.press("Escape");
            await other.locator("dialog").waitFor({state:"detached"});
            await t.delay(200);
            assert.equal(await other.locator("dialog").count(),0,name);
            await other.close();
        }
    });
    await check("questions open while the server is away, on every page, and still after it is back",async () => {
        const other = await another(), system = await another(), off = page => page.locator(".sys-panel").getByRole("button",{name:"서버 끄기"});
        await system.goto(server.url + "#v/system");
        await off(system).waitFor();
        // Nobody has touched these pages. What asks comes by itself soon after the first screen.
        for (const opened of [other,system]) await opened.waitForFunction(() => performance.getEntriesByType("resource").some(e => /\/acting-/.test(e.name) && e.responseEnd));
        await server.end("SIGTERM");
        for (const [where,button] of [[other,end],[other,pencil],[system,off]]) {
            if (button === end) await menu(where).click();
            await button(where).click();
            await where.locator("dialog").waitFor({timeout:1000});
            await where.keyboard.press("Escape");
            await where.locator("dialog").waitFor({state:"detached"});
        }
        server = await t.serve(t.home);
        await system.locator("footer .line").waitFor({state:"hidden",timeout:20000});
        await off(system).click();
        await system.locator("dialog").getByText("서버를 끌까요?").waitFor();
        await other.locator("footer .line").waitFor({state:"hidden",timeout:20000});
        await other.locator("#settings").click();
        await section(other,"system");
        await off(other).click();
        await other.locator("dialog").getByText("서버를 끌까요?").waitFor();
    });
    await l("footer .line").waitFor({state:"hidden",timeout:20000});
    await l(center + " .stage[data-owner=true]").waitFor();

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
        // An app on the live screen gets this key itself.
        await page.evaluate(() => { const field = document.createElement("textarea"); field.className = "live-keys"; document.body.append(field); field.focus(); });
        await press("Control+k");
        await t.delay(300);
        assert.equal(await l(".commands").count(),0);
        await page.evaluate(() => document.querySelector("body > .live-keys").remove());
        await press("Control+k");
        await l(".commands input").fill("터미널");
        assert.equal((await found()).some(text => text.includes("도구")),false,"" + await found());
        await l(".commands input").fill("Git");
        assert.equal((await found()).some(text => text.includes("도구")),true);
        await press("Escape");
    });

    const tab = name => page.getByRole("tab",{name,exact:true}), front = async name => await tab(name).getAttribute("aria-selected") === "true";
    writeFileSync(join(root,"order.ts"),"changed\n");
    await t.show(page,(await t.sessions(page))[0].id);
    await l('[data-tool="git"]').click();
    await tab("기록").click();
    await l(".git-graph .subject",{hasText:"commit 1"}).waitFor();
    await check("a late commit does not take the user from the changes",async () => {
        const stop = await meddle(page,"gitCommitDetail",slow(1000));
        await l(".git-graph .subject",{hasText:"commit 2"}).click();
        await tab("변경").click();
        await t.delay(1500);
        assert.equal(await front("변경"),true);
        // Going to the changes ended the question (doc/git/GUIDE__git-panel.md). A click asks again.
        await tab("기록").click();
        assert.equal(await l(".git-chosen").getByText("commit 2").isVisible(),false);
        await l(".git-graph .subject",{hasText:"commit 2"}).click();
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
        await l(".general summary").filter({hasText:"고급"}).click();
        const seconds = l(".general").getByLabel(/^목록을 새로 읽는 간격/), back = l(".general").getByRole("button",{name:"되돌리기"});
        await t.until(async () => await seconds.isEnabled(),"the settings");
        const before = await valueOf(seconds), look = async () => { await t.hidden(page,true); await t.hidden(page,false); await t.delay(400); };
        await seconds.fill("20"); await press("Enter");
        await back.waitFor();
        await look();
        assert.equal(await back.isVisible(),true);
        await l(".general").getByText(before + "초 → 20초").waitFor();
        // A number that is being typed is not taken away, so leave the field.
        await l(".section-panel:not([hidden]) h2").click();
        // Someone else set it meanwhile. Going back would undo that instead.
        const now = await server.api("pageSettings");
        await server.api("pageSettingsApply",{expected:now,candidate:{...now,inbox:{...now.inbox,refreshSeconds:25}}});
        await look();
        await t.until(async () => await valueOf(seconds) === "25","the value of the other window");
        assert.equal(await back.isVisible(),false);
    });
    if (failed.length) throw new Error(failed.length + " failed: " + failed.join("; "));
});
