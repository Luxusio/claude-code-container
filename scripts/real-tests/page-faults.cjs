// What the page says while something goes wrong around it, in the real page: a session that waits, notices that come and
// go, a session list that cannot be read, and messages beside an open dialog. Every part tells its own result.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/page-faults.cjs
const assert = require("node:assert/strict");
const { sandbox } = require("./web-support.cjs");

sandbox(async t => {
    const server = await t.serve(t.folder("shop")), {browser} = await t.browser();
    const context = await browser.newContext({viewport:{width:1000,height:760}});
    const project = (await server.api("projectList")).projects[0].id;
    const failed = [];
    async function check(name, run) {
        try { await run(); console.log("PASS " + name); }
        catch (error) { failed.push(name); console.error("FAIL " + name + "\n    " + String(error.message).split("\n").slice(0,6).join("\n    ")); }
    }
    /** Answers of one action go through `how`. */
    const meddle = (page, action, how) => page.route("**/api",route => {
        const input = route.request().method() === "POST" && route.request().postDataJSON();
        return input?.action === action ? how(route) : route.fallback();
    });
    const session = (id, state) => ({id,project,source:"ccc",title:"세션 " + id,state:"running",activity:{state,since:1},refs:{runtime:"claude"}});
    /** The page with `lists` as its sessions. `poll` reads them again, like the timer does. */
    async function open(hash, lists, notices) {
        const page = await context.newPage();
        page.setDefaultTimeout(30000);
        page.on("pageerror",error => t.problems.push(error.stack));
        const events = [];
        await meddle(page,"sessionList",route => route.fulfill(lists.failure ?? {json:{sessions:lists.sessions ?? []}}));
        if (notices) await meddle(page,"inboxList",route => route.fulfill({json:{notices,attention:notices.length}}));
        await meddle(page,"eventList",async route => {
            await t.delay(50);
            const now = events.splice(0);
            sequence += now.length;
            await route.fulfill({json:{events:now.map(type => ({sequence,at:1,type,project})),sequence,gap:false}});
        });
        let sequence = 1;
        await page.goto(server.url + hash);
        await page.locator("body>footer .line").waitFor({state:"hidden"});
        await t.delay(300);
        return Object.assign(page,{tell:type => events.push(type)});
    }
    const place = "#p/" + project;

    await check("a session that waits changes only its own mark",async () => {
        const lists = {sessions:[session("a","idle")]}, page = await open(place,lists);
        await t.search(page,"shop");
        const look = () => page.evaluate(() => {
            const side = document.querySelector(".session .name"), at = side.getBoundingClientRect();
            return {name:[at.left,at.top,at.height],page:getComputedStyle(document.body).color,row:side.closest(".session-row").getBoundingClientRect().height};
        });
        const before = await look();
        lists.sessions = [session("a","waiting")];
        page.tell("agent.activity");
        await page.locator("body.waiting .tree .session .dot.waiting").waitFor();
        await page.locator(".tree .session").locator('[data-tip="답변 필요"]').waitFor();
        assert.deepEqual(await look(),before);
        await page.close();
    });

    const question = id => ({id,kind:"question",state:"open",title:"질문 " + id,
        reply:true,feature:"agent",at:1,revision:1,read:false,answerable:true,attention:true});
    await check("a reply goes on while a notice above it disappears",async () => {
        const notices = ["a","b","c"].map(question), page = await open("#v/inbox",{},notices);
        const field = page.locator('.inbox-card[data-id="b"] textarea');
        await field.click();
        await page.keyboard.type("abc");
        const cdp = await context.newCDPSession(page);
        await cdp.send("Input.imeSetComposition",{text:"하",selectionStart:1,selectionEnd:1});
        await page.evaluate(() => {
            window.left = 0;
            document.activeElement.addEventListener("blur",() => window.left++);
        });
        notices.shift();
        page.tell("inbox.changed");
        await page.locator('.inbox-card[data-id="a"]').waitFor({state:"detached"});
        await cdp.send("Input.insertText",{text:"한"});
        // A new one above it moves nothing either.
        notices.unshift(question("d"));
        page.tell("inbox.changed");
        await page.locator('.inbox-card[data-id="d"]').waitFor();
        await page.keyboard.type("def");
        assert.equal(await field.inputValue(),"abc한def");
        assert.equal(await page.evaluate(() => window.left),0,"the field never lost the focus");
        assert.deepEqual(await page.locator(".inbox-card").evaluateAll(cards => cards.map(c => c.dataset.id)),["d","b","c"]);
        await page.close({runBeforeUnload:false});
    });

    await check("the reason of a blocked button goes away with the button",async () => {
        // Not the ones above: what was written there comes back, and then the answer is not blocked.
        const notices = ["e","f"].map(question), page = await open("#v/inbox",{},notices);
        const send = id => page.locator(`.inbox-card[data-id="${id}"]`).getByRole("button",{name:"답변 보내기"});
        const tip = page.locator(".ui-tip:popover-open");
        await send("f").hover();
        await tip.getByText("답변을 먼저 입력하세요.").waitFor();
        // Something else changes. The button is still there, and so is the pointer.
        page.tell("session.changed");
        await page.evaluate(() => document.body.append(document.createElement("p")));
        await t.delay(200);
        assert.equal(await tip.count(),1);
        notices.pop();
        page.tell("inbox.changed");
        await send("f").waitFor({state:"detached"});
        await tip.waitFor({state:"detached",timeout:1000});
        // The next one appears as usual.
        await send("e").hover();
        await tip.waitFor();
        await page.close();
    });

    const broken = code => ({status:502,json:{code,kind:"outside",message:"stand-in"}});
    const message = page => page.locator(".ui-toast:not(.leaving)");
    await check("a list that cannot be read is told once, and taken back when it can be read",async () => {
        const lists = {sessions:[session("a","idle")],failure:broken("owner-unresponsive")}, page = await open(place,lists);
        const reads = [];
        page.on("requestfinished",r => { if (r.postDataJSON?.()?.action === "sessionList") reads.push(r); });
        const again = async () => {
            const before = reads.length;
            page.tell("session.changed");
            await t.until(() => reads.length > before,"another read");
            await t.delay(150);
        };
        await message(page).waitFor();
        await message(page).getByLabel("메시지 닫기").click();
        await again();
        await again();
        assert.equal(await message(page).count(),0,"a message that was closed does not come back");
        await page.locator(".tree").getByText("세션 미확인").waitFor();
        delete lists.failure;
        await again();
        assert.equal(await page.locator(".tree").getByText("세션 미확인").count(),0);
        lists.failure = broken("owner-unresponsive");
        await again();
        assert.equal(await message(page).count(),1,"a new failure is told");
        delete lists.failure;
        await again();
        assert.equal(await message(page).count(),0,"a message that is no longer true goes away");
        await page.close();
    });

    await check("the buttons of a message work beside an open dialog",async () => {
        const lists = {sessions:[session("a","idle")]}, page = await open(place,lists);
        const fail = async () => {
            lists.failure = broken("owner-unresponsive");
            page.tell("session.changed");
            await message(page).waitFor();
        };
        const recover = async () => {
            delete lists.failure;
            page.tell("session.changed");
            await page.locator(".tree").getByText("세션 미확인").waitFor({state:"detached"});
        };
        await page.keyboard.press("ControlOrMeta+k");
        const list = page.locator("dialog[open]");
        await list.waitFor();
        await fail();
        await message(page).getByLabel("메시지 닫기").click();
        await message(page).waitFor({state:"detached"});
        assert(await list.isVisible(),"the dialog stays");
        await recover();
        await fail();
        // Its keys do not run what is chosen in the list.
        await message(page).getByLabel("메시지 닫기").focus();
        await page.keyboard.press("Enter");
        await message(page).waitFor({state:"detached"});
        assert(await list.isVisible(),"neither does the list take its keys");
        await recover();
        await fail();
        await page.keyboard.press("Escape");
        await list.waitFor({state:"detached"});
        await t.delay(100);
        assert(await message(page).isVisible(),"the message outlives the dialog");
        await message(page).getByLabel("메시지 닫기").click();
        await message(page).waitFor({state:"detached"});
        await page.close();
    });
    if (failed.length) throw new Error(failed.length + " failed");
});
