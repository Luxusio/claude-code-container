// Panels in the browser: files of two projects, saving, outside changes, late answers, layout,
// narrow windows, settings, quota without a known account. Measures transfer, memory and requests.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/web-panels.cjs
const assert = require("node:assert/strict");
const { readFileSync, symlinkSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, center } = require("./web-support.cjs");

sandbox(async t => {
    const one = t.folder("one"), two = t.folder("two");
    t.folder("one/src");
    writeFileSync(join(one,"src/demo.ts"),"\uFEFFconst text = \"한글\";\r\n");
    writeFileSync(join(two,"same.txt"),"two");
    writeFileSync(join(one,"same.txt"),"one");
    symlinkSync(join(two,"same.txt"),join(one,"link.txt"));
    t.program("codex","process.stdout.write('codex ready\\n');setInterval(()=>{},1000)");
    const server = await t.serve(one);
    await server.api("projectOpen",{path:two});
    const {projects} = await server.api("projectList");
    const id = name => projects.find(p => p.name === name).id;
    const {browser} = await t.browser();
    const context = await browser.newContext({viewport:{width:1360,height:860}});
    const page = await t.page(context,server.url + "#v/inbox");
    const l = s => page.locator(s), kb = n => (n / 1024).toFixed(1) + " KiB";
    const files = () => page.evaluate(() => performance.getEntriesByType("resource").map(e => e.name.split("/").pop()).filter(n => /\.(js|css)$/.test(n)));
    const tab = name => l(`.dv-default-tab[data-tab="${name}"]`);
    const chosen = () => page.evaluate(() => document.querySelector(".tree [aria-current]")?.dataset.key);

    // First screen: no arrangement, terminal or editor code.
    await page.waitForLoadState("networkidle").catch(() => undefined);
    await t.delay(300);
    const {first} = await t.opening(page), firstHeap = await t.heap(page);
    assert(!(await files()).some(n => /^(screen|dock|view|editor|surface|terminal|messages|attention)/.test(n)));
    assert.equal(await l("nav.tools").isVisible(),false);
    console.log("first screen",kb(first),"JS heap",firstHeap.toFixed(1),"MiB");

    // 홈 also brings the lists, but no terminal, editor, arrangement or widgets.
    const home = await t.page(await browser.newContext({viewport:{width:1360,height:860}}),server.url + "#v/home");
    await home.waitForLoadState("networkidle").catch(() => undefined);
    await t.delay(300);
    const {first:homeSize} = await t.opening(home);
    await home.waitForFunction(() => performance.getEntriesByType("resource").some(e => /\/acting-/.test(e.name)));
    await t.delay(500);
    const {later} = await t.opening(home);
    console.log("home",kb(homeSize),"later",kb(later));
    const parts = await home.evaluate(() => performance.getEntriesByType("resource").map(e => e.name.split("/").pop()));
    assert.deepEqual(parts.filter(n => /^(screen|dock|view|editor|surface|terminal|messages|attention|live)/.test(n)),[]);
    await home.context().close();

    // The settings entry stays at the end of the side bar while the tree scrolls.
    const fixed = async () => page.evaluate(() => {
        const tree = document.querySelector(".tree"), extra = document.createElement("div"), button = document.getElementById("settings"), side = document.querySelector("aside").getBoundingClientRect();
        extra.style.height = "2000px"; tree.append(extra);
        const top = button.getBoundingClientRect(); tree.scrollTop = 500;
        const ok = tree.scrollTop > 0 && button.getBoundingClientRect().top === top.top && side.bottom - top.bottom < 12 && top.left - side.left < 20;
        extra.remove(); tree.scrollTop = 0; return ok;
    });
    assert(await fixed());

    const select = async name => { await l(`.tree [data-key="p:${id(name)}"]`).click(); await page.locator(".tree .project button[aria-current]").getByText(name,{exact:true}).waitFor(); };
    await select("one");
    // A question opens at once also while the server is away, and says why nothing was saved.
    await page.getByRole("tab",{name:"정보"}).click();
    await page.route("**/*",route => route.abort("connectionrefused"));
    await l(".overview h1 button").click();
    await l("dialog").getByLabel("이름").fill("uno");
    await page.keyboard.press("Enter");
    await l("dialog .ui-notice").waitFor();
    await page.keyboard.press("Escape");
    await page.unroute("**/*");
    await l("footer .line[hidden]").waitFor({state:"attached"});
    assert.equal((await server.api("projectList")).projects.find(p => p.id === id("one")).name,"one");

    // Files open on the right, the editor in the middle. A link is listed and not followed.
    await l('[data-tool="files"]').click();
    await l('.file-list [data-path="src"]').click();
    const middle = await l(center).boundingBox(), right = await l('[data-panel="files"]').boundingBox();
    assert(right.x >= middle.x + middle.width - 1,"files open on the right");
    assert.match(await l(".file-list .link").textContent(),/link\.txt/);
    assert(!(await files()).some(n => /^editor-(?!panel)/.test(n)),"the editor is loaded with the first file");
    await l('.file-list [data-path="src/demo.ts"]').click();
    await l(".cm-content").click();
    const withEditor = await t.transfer(page);
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.insertText("// 변경");
    await page.keyboard.press("ControlOrMeta+s");
    await l(".file-status").getByText(/디스크 내용을 확인/).waitFor();
    const demo = () => readFileSync(join(one,"src/demo.ts"),"utf8");
    assert.equal(demo(),"\uFEFFconst text = \"한글\";\r\n// 변경");
    // Unchanged here, changed outside: read again. Changed on both sides: the user decides.
    writeFileSync(join(one,"src/demo.ts"),"outside 1\n");
    await l(".cm-content").getByText("outside 1").waitFor();
    await l(".cm-content").click();
    await page.keyboard.insertText("mine ");
    writeFileSync(join(one,"src/demo.ts"),"outside 2\n");
    await page.keyboard.press("ControlOrMeta+s");
    await l(".file-status").getByText(/다른 프로그램이/).waitFor();
    assert.equal(demo(),"outside 2\n");
    assert.match(await l(".cm-content").innerText(),/mine/);

    // Another project: its own files, no text of the first one, and the unsaved text waits.
    await select("two");
    await l('.file-list [data-path="same.txt"]').click();
    await page.waitForFunction(() => document.querySelector(".document:not([hidden]) .cm-content")?.textContent === "two");
    await select("one");
    await tab("editor").click();
    assert.match(await l(".document:not([hidden]) .cm-content").innerText(),/mine/);
    await l('[data-action="keep"]').click();
    await l(".file-status").getByText(/디스크 내용을 확인/).waitFor();
    assert.match(demo(),/mine/);

    // A late file list of the project that was left must not appear in the next one.
    let release;
    const held = new Promise(done => { release = done; });
    await select("two");
    await page.route("**/api",async route => {
        const body = route.request().postDataJSON();
        if (body.action === "fileList" && body.project === id("one")) { const response = await route.fetch(); await held; await route.fulfill({response}).catch(() => undefined); }
        else await route.continue();
    });
    const asked = page.waitForRequest(r => r.postDataJSON()?.action === "fileList" && r.postDataJSON().project === id("one"));
    await select("one"); await asked;
    await select("two");
    await l('.file-list [data-path="same.txt"]').waitFor();
    release();
    await t.delay(200);
    assert.equal(await l('.file-list [data-path="src"]').count(),0);
    await page.unroute("**/api");
    // The server itself refuses a checkout of another project.
    const checkout = name => projects.find(p => p.name === name).checkouts[0].id;
    await assert.rejects(server.api("fileRead",{project:id("one"),checkout:checkout("two"),path:"same.txt"}),{code:"unknown-checkout"});
    await assert.rejects(server.api("fileRead",{project:id("one"),path:"link.txt"}),{code:"file-link"});
    console.log("PASS files of two projects, saving, outside changes, late answers");

    // Closing a tab with unsaved text asks. Resetting the arrangement keeps the text.
    await l('.file-list [data-path="same.txt"]').click();
    await l(".document:not([hidden]) .cm-content").click();
    await page.keyboard.insertText("unsaved ");
    await tab("editor").getByRole("button").click();
    await l("dialog").getByText(/저장하지 않은 변경/).first().waitFor();
    await page.keyboard.press("Escape");
    await t.tool(page,"layout");
    assert.equal(await l("#docks .dv-tab").count(),1);
    await t.tool(page,"editor");
    assert.match(await l(".document:not([hidden]) .cm-content").innerText(),/unsaved/);
    await page.keyboard.press("ControlOrMeta+s");
    await l(".document:not([hidden]) .cm-content").click();
    await page.keyboard.press("ControlOrMeta+s");
    await l(".file-status").getByText(/디스크 내용을 확인/).waitFor();

    // A smaller and then larger window gives every panel its share again, also after a panel opened beside two others.
    const sizes = () => page.evaluate(() => [...document.querySelectorAll(".dv-groupview")].map(g => { const {width,height} = g.getBoundingClientRect(); return [width,height]; }));
    const shares = async () => {
        await t.delay(300);
        const all = await sizes(), area = await l("#docks").boundingBox();
        for (const height of [500,600,860]) {
            await page.setViewportSize({width:1360,height});
            await t.delay(200);
            const factor = (await l("#docks").boundingBox()).height / area.height;
            for (const [i,[width,tall]] of (await sizes()).entries()) assert(Math.abs(width - all[i][0]) < 3 && Math.abs(tall - all[i][1] * factor) < 3,`${height}: ${tall} of ${all[i][1]}`);
        }
        return all;
    };

    // Drag the editor below the files, then reload: same arrangement, same view.
    await l('[data-tool="files"]').click();
    await t.delay(100); // a new panel gets its size with the next frame
    const from = await tab("editor").boundingBox(), to = await l('[data-panel="files"]').boundingBox();
    await page.mouse.move(from.x + 12,from.y + 12);
    await page.mouse.down();
    await page.mouse.move(to.x + 100,to.y + to.height - 24,{steps:25});
    await page.mouse.move(to.x + 101,to.y + to.height - 23);
    await t.delay(250);
    await page.mouse.up();
    await t.until(async () => await l(".dv-groupview").count() === 3,"three groups");
    // Files and editor share a column now. The server keeps that, whatever browser asks.
    await t.until(async () => (await server.api("dashboardList",{kind:"layout"})).items[0].doc.root.children?.some(c => c.split === "column"),"the server keeps the arrangement");
    await shares();
    const view = await chosen();
    await page.reload();
    await l('.file-list [data-path="same.txt"]').waitFor();
    assert.equal(await l(".dv-groupview").count(),3);
    assert.equal(await chosen(),view);
    console.log("PASS arrangement by drag, kept over a reload");

    // Without an account and without a number the line has nothing to say, so it is not there.
    const quota = page.waitForResponse(r => r.request().postDataJSON()?.action === "pageUsage");
    await t.start(page,"one","codex");
    await quota;
    await t.delay(200);
    assert.equal(await l("#usage").isVisible(),false);

    // Memory over 150 switches between a terminal, files and another project.
    const agent = (await server.api("sessionList",{project:id("one")})).sessions[0].id;
    const start = await t.heap(page), heaps = [];
    for (let n = 1; n <= 150; n++) {
        if (n % 3 === 1) await t.show(page,agent);
        else await l(n % 3 === 0 ? `.tree [data-key="p:${id("two")}"]` : "#settings").first().click();
        if (n % 50 === 0) { await t.delay(150); heaps.push((await t.heap(page)).toFixed(1)); }
    }
    console.log("JS heap before / after 50, 100, 150 switches",start.toFixed(1),heaps.join(" "),"MiB; loaded with editor",kb(withEditor));
    assert(heaps[2] - heaps[0] < 3,"memory does not grow with every switch");
    assert((await l(".xterm").count()) <= 6);

    // Requests of an idle page for ten seconds, visible and hidden.
    await t.show(page,agent);
    const idle = async () => { await t.delay(1200); const from = page.calls.length; await t.delay(10000); return page.calls.slice(from); };
    const seen = await idle();
    await t.hidden(page,true);
    const unseen = await idle();
    await t.hidden(page,false);
    await l(center + ' .stage[data-owner]').waitFor();
    const count = list => JSON.stringify(list.reduce((n,a) => ({...n,[a]:(n[a] ?? 0) + 1}),{}));
    console.log("requests in 10 s: visible",seen.length,count(seen),"hidden",unseen.length,count(unseen));
    assert.equal(unseen.length,0);

    // A setting applies at once, and can be taken back.
    await l("#settings").click();
    await l(".general summary").click();
    const every = l(".general").getByLabel(/^목록을 새로 읽는 간격/);
    await every.fill("20");
    await page.keyboard.press("Enter");
    await l(".general").getByText("10초 → 20초").waitFor();
    assert.equal((await server.api("pageSettings")).inbox.refreshSeconds,20);
    await l(".general").getByRole("button",{name:"되돌리기"}).click();
    await t.until(async () => (await server.api("pageSettings")).inbox.refreshSeconds === 10,"the former setting");
    await t.until(async () => await every.inputValue() === "10","the field shows it");

    // Narrow window: one group of tabs, side bar as a drawer, nothing wider than the screen.
    await page.setViewportSize({width:390,height:780});
    await page.getByLabel("사이드바",{exact:true}).click();
    assert(await fixed());
    await t.show(page,agent);
    await t.until(async () => await l(".dv-groupview").count() === 1,"tabs on a narrow screen");
    await l('[data-tool="files"]').click();
    await l('.file-list [data-path="same.txt"]').waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.setViewportSize({width:1360,height:860});
    await t.until(async () => await l(".dv-groupview").count() === 3,"wide arrangement returns");
    // Rules of the page frame stay in the frame: a drawing of a panel keeps its own size.
    await page.evaluate(() => { location.hash = "#v/graph"; });
    await l(".page[data-page=graph] .graph-canvas svg").waitFor();
    assert((await l(".page[data-page=graph] .graph-canvas svg").boundingBox()).width > 100);
    console.log("PASS quota, settings, narrow and wide");

    // Tools below and on the right, opened in both orders. One of them closes again.
    await t.show(page,agent);
    for (const order of [["files","terminal"],["terminal","files"]]) {
        await t.tool(page,"layout");
        for (const [i,name] of order.entries()) {
            await l(`[data-tool="${name}"]`).click();
            await t.until(async () => await l(".dv-groupview").count() === i + 2,name + " beside the others");
            await t.delay(300);
        }
        await shares();
    }
    await tab("files").getByRole("button").click();
    assert.equal((await shares()).length,2);
    // A small window holds a low strip at its minimum. A click there does not make that the strip's share.
    await t.tool(page,"layout");
    await l('[data-tool="terminal"]').click();
    await t.until(async () => await l(".dv-groupview").count() === 2,"the terminal below");
    await t.delay(300);
    const [,[,high]] = await sizes(), divider = await l(".dv-sash:not(.dv-disabled)").last().boundingBox();
    await page.mouse.move(divider.x + divider.width / 2,divider.y + divider.height / 2);
    await page.mouse.down();
    await page.mouse.move(divider.x + divider.width / 2,divider.y + high - 125,{steps:10});
    await page.mouse.up();
    await t.delay(300);
    const strip = (await sizes())[1][1];
    assert(strip > 100 && strip < 160,"a low strip: " + strip);
    await page.setViewportSize({width:1360,height:520});
    await t.delay(300);
    // The session is alone in its place and shows no tab, so its terminal is clicked.
    for (const place of [l('[data-panel="session"] .stage'),tab("terminal")]) { await place.click(); await t.delay(200); }
    await page.setViewportSize({width:1360,height:860});
    await t.delay(300);
    assert(Math.abs((await sizes())[1][1] - strip) < 3,`the strip was ${strip} and is ${(await sizes())[1][1]}`);
    console.log("PASS every panel keeps its share while the window changes");
    // Last, so that a page that grew does not hide the other results.
    // The limits stand a little above what was measured on 2026-12-23, when several homes came. They only catch growth that nobody wanted.
    // 2026-12-24: 34739, because of the words and the state of the conversation view.
    // The same day: 35506, because the colors of the widgets on 홈 stand with all others.
    // 2026-12-28: 41227, because of the conversations of other agents in the list on the left, the threads, the drawn icons and what to do after a failure.
    // The same day: 44446, because the notices choose with the list of CCC, which the browser had drawn before, and every tip is one of CCC.
    // Later that day: 46735, because the search finds Korean names however they were typed, a late drawing leaves the field alone, and a button stays busy when it is drawn anew.
    // Later still: 49560, because what the user wrote and did not send comes back after the page has closed.
    // The morning after: 50401, because of what a failed save, a missing program and an ended session say.
    // 2026-12-29: 51338, because of about sixty repairs of what goes wrong in everyday use.
    // Later that day: 53362, because projects of other computers stand in the list on the left, and a lost connection says what to do.
    assert(first < 54200,"the first screen grew to " + first);
    assert(later > 0 && later < 4000,"what follows the first screen by itself grew to " + later);
    // The conversation with the main agent stands there first, and beside it every list, so they come with the page.
    // 2026-12-28: 90181, 86300 before, because the lists, tips and checkboxes there are drawn by CCC and not by the browser.
    // Later that day: 95230, because of the same, and because a dialog of a task or an app keeps what the user wrote when somebody else changed it meanwhile.
    // In the night to 2026-12-29: 99582, for the same reason as the first screen.
    assert(homeSize < 101000,"the home page grew to " + homeSize);
});
