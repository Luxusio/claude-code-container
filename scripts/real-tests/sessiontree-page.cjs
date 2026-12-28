// The list on the left and the work of a session in the real page. Projects, server and page are real. The list of sessions is a
// stand-in, answered in the browser: 12 sessions of agents over three levels. No CLI, no agent and no terminal is started.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { join } = require("node:path");
const { sandbox } = require("./web-support.cjs");

const at = Date.UTC(2026,11,22,3,4);
const make = (title, parent, more = {}) => ({id:randomUUID(),title,label:"Claude 1",source:"ccc",mode:"pty",state:"running",createdAt:at,origin:"agent",
    ...(parent ? {parent:parent.id} : {}),...more,refs:{environment:"local",runtime:"claude",...(parent ? {parent:parent.id} : {})}});

sandbox(async t => {
    t.folder("app");
    const server = await t.serve(join(t.home,"app")), [project] = (await server.api("projectList")).projects;
    const root = make("결제 기능",undefined,{origin:"user",fork:"ready",subagents:[{id:"h",type:"Explore",state:"running"}]});
    const fork = make("결제 기능 다른 방법",undefined,{origin:"user",forkOf:root.id,fork:"unknown"}), old = make("예전 세션",root,{origin:undefined});
    const first = Array.from({length:3},(_,i) => make("1단계 " + i,root)), second = Array.from({length:4},(_,i) => make("2단계 " + i,first[i % 3]));
    const third = Array.from({length:5},(_,i) => make("3단계 " + i,second[i % 4]));
    // A task of the user that ended, after the terminal owner dropped it. Its answer is still being read at first.
    const done = make("끝난 작업",root,{origin:"user",source:"external",mode:undefined,state:"exited",createdAt:at - 5 * 3600_000,
        agent:{phase:"completed",job:true,peers:[],queued:0,lost:0}});
    const lost = make("남은 작업",{id:randomUUID()}), list = [root,fork,old,...first,...second,...third,done,lost];
    second[3].state = "exited";
    second[3].exitCode = 0;
    third[0].activity = {state:"waiting",since:at};
    assert.equal(first.length + second.length + third.length,12);
    for (const s of list) s.project = project.id;
    const pins = [], starts = [];
    const {browser} = await t.browser();
    for (const [width,height] of [[1440,900],[700,900],[390,800]]) {
        for (const s of list) delete s.pinned;
        const context = await browser.newContext({viewport:{width,height}});
        let read = false, tell;
        const told = new Promise(next => { tell = next; });
        await context.route("**/api",async route => {
            const {action,...input} = route.request().postDataJSON() ?? {}, answer = value => route.fulfill({json:value});
            if (action === "sessionList") return answer({sessions:list});
            if (action === "delegateResult") return answer(read ? {phase:"completed",result:"THE ANSWER"} : {phase:"completed",reading:true});
            if (action === "eventList" && input.wait && !read) {
                const real = route.fetch().then(response => response.json()), value = await Promise.race([real.catch(() => undefined),told]);
                return value ? answer(value === "told" ? {events:[{sequence:input.after,at,type:"delegate.changed",project:project.id,session:done.id}],
                    sequence:input.after,gap:false} : value) : route.abort();
            }
            if (action === "sessionPin") { pins.push(input); list.find(s => s.id === input.session).pinned = input.pinned || undefined; return answer({}); }
            if (action === "sessionStart") { starts.push(input); return route.fulfill({status:409,json:{code:"conversation-unknown",message:"unknown"}}); }
            if (["sessionRead","sessionSeen","terminalAttach"].includes(action)) return answer({});
            return route.continue();
        });
        const page = await t.page(context,server.url), key = name => page.locator(`[data-key="${name}"]`), menu = page.locator('main>header [data-tip="사이드바"]');
        const side = async () => { if (width <= 830 && !await page.evaluate(() => document.body.classList.contains("menu"))) await menu.click(); };
        const fits = async what => assert.deepEqual(await page.evaluate(() => {
            const wide = document.documentElement.scrollWidth > innerWidth ? ["page"] : [];
            return wide.concat([...document.querySelectorAll(".work-card,.work-actions button,.work-toggle,.work-path")]
                .filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.left < 0 || r.right > innerWidth + 1); }).map(e => e.className));
        }),[],what + " fits " + width);
        await side();
        await t.search(page,"app");
        await key("s:" + root.id).waitFor();
        const rows = await page.locator(".tree .session").evaluateAll(all => all.map(b => [b.dataset.key,b.getAttribute("aria-level")]));
        assert.deepEqual(rows,[["s:" + root.id,"2"],["s:" + fork.id,"3"],["s:" + old.id,"2"],["s:" + lost.id,"3"]]);
        // Eleven of twelve run, and one helper and the old session, which is below it as well.
        assert.equal(await key("w:" + root.id).textContent(),"하위 작업 13답변 필요 1");
        assert.equal(await page.locator(".gone-parent").textContent(),"하위 작업 1");

        // By keyboard: from the row to the list, and down three levels to the one that waits.
        await key("w:" + root.id).focus();
        await page.keyboard.press("Enter");
        for (const s of [first[0],second[0],third[0]]) {
            const card = page.locator(`.work-card[data-session="${s.id}"]`);
            await card.waitFor();
            await fits("the list of work");
            await key("open:" + s.id).focus();
            await page.keyboard.press("Enter");
            await page.locator(".work-path [aria-current]").getByText(s.title,{exact:true}).waitFor();
        }
        assert.deepEqual(await page.locator(".work-path button").allTextContents(),[root.title,first[0].title,second[0].title]);
        assert.equal(await page.locator(".work-strip").isHidden(),true);
        await fits("the path back");
        await page.waitForFunction(k => document.querySelector(`[data-key="${k}"]`)?.getAttribute("aria-current") === "true","s:" + root.id);
        assert.match(await page.title(),/^\(1\) /);
        await key("up:" + root.id).focus();
        await page.keyboard.press("Enter");
        await page.locator(".work-card").first().waitFor();
        assert.equal(await page.locator(".work-card").count(),6);
        // The list of sessions stays the same when the text arrives.
        const ended = page.locator(`.work-card[data-session="${done.id}"]`);
        await ended.locator(".work-result").getByText("결과를 읽는 중입니다.").waitFor();
        assert.match(await ended.locator(".work-since").textContent(),/^시작 /);
        assert.match(await page.locator(".work-card").first().locator(".work-since").textContent(),/^시작 /);
        read = true;
        tell("told");
        await ended.locator(".work-result").getByText("THE ANSWER").waitFor();
        // The one that leads to the question is the first.
        assert.equal(await page.locator(".work-card").first().getAttribute("data-session"),first[0].id);
        assert.equal(await page.locator(".work-card.helper button").count(),0);

        // Closed by the user it stays closed, and its line still says that somebody waits.
        await key("work").focus();
        await page.keyboard.press("Enter");
        await page.locator(".work-card").first().waitFor({state:"detached"});
        assert.match(await key("work").textContent(),/답변 필요 1/);
        assert.equal(await page.evaluate(() => document.activeElement.dataset.key),"work");
        // The line on the left opens it again, also for the session that is on screen.
        await side();
        await key("w:" + root.id).click();
        await page.locator(".work-card").first().waitFor();

        const child = first[1];
        await key("pin:" + child.id).click();
        await key("s:" + child.id).waitFor({state:"attached"});
        await key("pin:" + child.id).getByText("왼쪽에서 빼기").waitFor();
        await key("pin:" + child.id).click();
        await key("s:" + child.id).waitFor({state:"detached"});

        // The page never says who asks, and a refusal stays in the dialog.
        await t.inMenu(page,"fork").click();
        const dialog = page.locator("dialog");
        await dialog.getByText("같은 폴더에서 일합니다").waitFor();
        await dialog.getByRole("button",{name:"포크",exact:true}).click();
        await dialog.locator(".ui-notice").waitFor();
        assert.equal(starts.at(-1).forkOf,root.id);
        assert.ok(!("origin" in starts.at(-1)) && !("parent" in starts.at(-1)));
        await page.keyboard.press("Escape");
        await dialog.waitFor({state:"detached"});
        await side();
        await key("s:" + fork.id).click();
        await t.inMenu(page,"fork").open();
        await page.locator("[data-action=fork][aria-disabled=true]").waitFor();
        await page.keyboard.press("Escape");
        if (process.env.CCC_WEB_TEST_ARTIFACTS) {
            await side();
            await key("s:" + root.id).click();
            await page.locator(".work-card").first().waitFor();
            await page.screenshot({path:join(process.env.CCC_WEB_TEST_ARTIFACTS,"sessiontree-" + width + ".png")});
        }
        await context.close();
        console.log("passed at " + width);
    }
    assert.equal(pins.length,6);
    await server.end("SIGTERM");
});
