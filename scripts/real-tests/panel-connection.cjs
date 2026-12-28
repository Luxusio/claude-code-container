// The connection to the server breaks while each panel is open, and before it was opened for the first time. Afterwards every
// panel has to read again by itself, and nothing may go on saying that the server is away. Real page, server and shells. Only the
// break is a stand-in: the browser gets no answer, as if the server were gone.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/panel-connection.cjs [panel ...]
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, center } = require("./web-support.cjs");
const { trialHome } = require("./trial-home.cjs");

/** What each panel asks for when it reads. */
const pages = {inbox:"inboxList",graph:"dashboardQuery",dashboard:"dashboardList",automation:"automationList",accounts:"accountList",
    environments:"environmentList",plugins:"pluginList",integrations:"integrationState"};
const tools = {git:"gitStatus",files:"fileList",repositories:"repositoryList",messages:"messageList"};
/** What is there once the panel has read. The page itself also asks for some of it, so the request alone does not tell. */
const contents = {git:"변경된 파일이 없습니다",files:"a.txt",messages:"주고받은 메시지가 없습니다."};
const wanted = process.argv.slice(2);

sandbox(async t => {
    const one = t.folder("one"), git = (...args) => execFileSync("/usr/bin/git",args,{cwd:one,env:{...trialHome(t.home),PATH:"/usr/bin:/bin"},stdio:"ignore"});
    writeFileSync(join(one,"a.txt"),"a\n");
    git("init","-b","main");
    git("add",".");
    git("-c","user.name=T","-c","user.email=t@example.invalid","commit","-m","one");
    const server = await t.serve(one), {browser} = await t.browser();
    const context = await browser.newContext({viewport:{width:1360,height:860}});
    const project = (await server.api("projectList")).projects[0].id;
    const failed = [];
    let checked = 0;
    async function check(name, run) {
        if (wanted.length && !wanted.some(w => name.startsWith(w))) return;
        checked++;
        try { await run(); console.log("PASS " + name); }
        catch (error) { failed.push(name); console.error("FAIL " + name + "\n    " + String(error.message).split("\n").slice(0,8).join("\n    ")); }
    }
    async function opened(hash) {
        const page = await t.page(context,server.url + hash);
        let away = false;
        // Opening a panel saves the arrangement. A save without an answer is told to the user, and rightly so, but it is not what is checked here.
        const saves = new Set(), saving = r => r.method() === "POST" && (r.postData() ?? "").includes('"dashboardSave"');
        page.on("request",r => { if (saving(r)) saves.add(r); });
        for (const end of ["requestfinished","requestfailed"]) page.on(end,r => saves.delete(r));
        await page.route(url => !url.pathname.startsWith("/assets/"),route => away && route.request().method() === "POST" ? route.abort("connectionrefused") : route.fallback());
        const line = page.locator("footer .line");
        return Object.assign(page,{
            /** The page looks again when its tab comes to the front, so every panel asks in vain. */
            async cut() {
                await t.until(() => !saves.size,"the arrangement is saved");
                away = true;
                await t.hidden(page,true);
                await t.hidden(page,false);
                await line.getByText(/연결 끊김/).waitFor();
            },
            async restore() {
                page.calls.length = 0;
                away = false;
                await line.waitFor({state:"hidden",timeout:20000});
            },
        });
    }
    /** Every notice that is on the page, also those that belong to no panel. */
    const notices = page => page.evaluate(() => [...document.querySelectorAll(".ui-notice,.panel-failed,.git-notice,#alert")]
        .filter(e => e.checkVisibility() && e.textContent.trim()).map(e => e.innerText.trim()));
    /** `before`: what the panel said while all was well. Nothing else may be left. */
    async function settled(page, root, action, before, content) {
        await t.until(() => page.calls.includes(action),action + " is asked again");
        const left = async () => (await notices(page)).filter(text => !before.includes(text));
        await t.until(async () => !(await left()).length,"no old notice").catch(async () => assert.deepEqual(await left(),[]));
        // Not only for a moment.
        await t.delay(700);
        assert.deepEqual(await left(),[]);
        await t.until(async () => await root.innerText() === content,"the panel shows the same as before")
            .catch(async () => assert.equal(await root.innerText(),content));
    }
    /** What a panel shows when nothing changes there any more. */
    async function steady(root) {
        let last = "";
        await t.until(async () => {
            const now = await root.innerText();
            const same = now === last && now.trim() !== "" && !/불러오는 중|확인하는 중/.test(now);
            last = now;
            if (!same) await t.delay(400);
            return same;
        },"the panel is read");
        return last;
    }
    /** `show` opens the panel in a page that was at another place until then. */
    async function both(name, action, start, ready, show, root) {
        let before = [], content = "";
        await check(name + ": open while the connection breaks",async () => {
            const page = await opened(start);
            await ready(page);
            const read = page.waitForResponse(r => (r.request().postData() ?? "").includes('"' + action + '"'));
            await show(page);
            await read;
            if (contents[name]) await root(page).getByText(contents[name]).first().waitFor();
            content = await steady(root(page));
            before = await notices(page);
            await page.cut();
            await t.delay(600);
            await page.restore();
            await settled(page,root(page),action,before,content);
            await page.close();
        });
        await check(name + ": first opened without a connection",async () => {
            const page = await opened(start);
            await ready(page);
            await page.cut();
            await show(page);
            await t.until(async () => (await notices(page)).length,"it says why there is nothing");
            await page.restore();
            await settled(page,root(page),action,before,content);
            await page.close();
        });
    }

    for (const [id,action] of Object.entries(pages)) await both(id,action,id === "inbox" ? "#v/graph" : "#v/inbox",
        page => page.locator(".page:not([hidden])>.panel-body").waitFor(),
        page => page.evaluate(hash => { location.hash = hash; },"#v/" + id),
        page => page.locator(".page:not([hidden])>.panel-body,.page:not([hidden]) .section-panel:not([hidden])>.panel-body").first());

    const {id:session} = await server.api("sessionStart",{project,environment:"local",runtime:"shell",client:crypto.randomUUID(),
        requestId:crypto.randomUUID(),cols:80,rows:24});
    const place = "#p/" + project + "/" + session;
    for (const [id,action] of Object.entries(tools)) await both(id,action,place,
        page => page.locator(center + " .stage[data-owner]").waitFor(),page => t.tool(page,id),page => page.locator(`[data-panel="${id}"]`));

    await check("line: a narrow window says it in words",async () => {
        const page = await opened("#v/inbox");
        await page.setViewportSize({width:390,height:780});
        await page.cut();
        const line = page.locator("footer .line");
        assert.equal(await line.evaluate(e => [e,...e.children].some(c => c.scrollWidth > c.clientWidth + 1 || c.getBoundingClientRect().right > innerWidth)),false);
        if (process.env.SHOTS) await page.screenshot({path:join(process.env.SHOTS,"line.png")});
        await page.close();
    });
    await check("session: the terminal goes on",async () => {
        const page = await opened("#v/inbox");
        // A session of its own: this page has the input from the start, and does not wait until another window counts as closed.
        await t.start(page,"one");
        await page.locator(center + " .term-screen:not([hidden]) .xterm-screen").click();
        await t.line(page,"echo before-$((1+1))");
        await t.sees(page,"before-2");
        const before = await notices(page);
        await page.cut();
        await page.restore();
        await t.until(async () => (await notices(page)).every(text => before.includes(text)),"no old notice");
        await page.locator(center + " .term-screen:not([hidden]) .xterm-screen").click();
        await t.line(page,"echo after-$((2+2))");
        await t.sees(page,"after-4");
        await page.close();
    });
    assert(checked > 0,"no such panel");
    assert.deepEqual(failed,[]);
});
