// The page moves panels in the document: tabs change and are dragged, the window becomes narrow, widgets change their order.
// A view of a plugin stays what it is and keeps what the user typed there, and follows new versions.
// Someone who types in the editor meanwhile keeps the focus, the cursor and the place in the file.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/web-moves.cjs
const { pickFrom } = require("./pick.cjs");
const assert = require("node:assert/strict");
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, center } = require("./web-support.cjs");
const { turnOn, viewIn, writeKit } = require("./plugin-kit.cjs");

sandbox(async t => {
    const one = t.folder("one"), kit = t.folder("kit");
    const html = name => `<!doctype html><style>body{color:var(--color-text-primary)}</style><p id=name>${name}</p><textarea id=note></textarea><div id=part></div>
        <script>part.attachShadow({mode:"open"}).innerHTML = "<input id=inside>";
        document.getElementById("name").textContent += " " + Math.random();</script>`;
    const version = (number, title = "Kit 화면") => writeKit(kit,{name:"kit",title:"Kit",version:number + ".0.0",
        views:[{id:"board",title,html:html("board v" + number)},{id:"card",title:"Kit 위젯",place:["widget"],html:html("card")}]});
    version(1);
    const server = await t.serve(one);
    await turnOn(server.api,kit);
    const {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1360,height:860}});
    const page = await t.page(context,server.url,{search:"one"}), l = s => page.locator(s), tab = name => l(`.dv-default-tab[data-tab="${name}"]`);
    await t.start(page,"one");
    await t.tool(page,"plugin:kit/board");
    const panel = l('[data-panel="plugin:kit/board"]'), frame = viewIn(page,'[data-panel="plugin:kit/board"]');
    await frame.locator("#note").waitFor();
    const mark = await frame.locator("#name").textContent();
    await frame.locator("#note").fill("typed");
    /** The same page, still connected, in view and with the text of the user. */
    const kept = async what => {
        await t.delay(500);
        assert.equal(await panel.locator("iframe").count(),1,what + ": " + await panel.innerText());
        assert.equal(await frame.locator("#name").textContent(),mark,what);
        assert.equal(await frame.locator("#note").inputValue(),"typed",what);
        assert((await panel.locator("iframe").boundingBox()).width > 100,what);
    };
    // The frame follows the theme of the page. Its text stays, so the page in it did not load anew.
    const colors = () => frame.locator("body").evaluate(body => {
        const s = getComputedStyle(body);
        return {text:s.color,scheme:s.colorScheme,background:s.getPropertyValue("--color-background-primary").trim()};
    });
    const own = () => panel.evaluate(element => {
        const s = getComputedStyle(element);
        return {scheme:s.colorScheme,background:s.getPropertyValue("--bg").trim()};
    });
    await page.emulateMedia({colorScheme:"dark"});
    await t.until(async () => (await own()).scheme === "dark","the page is dark");
    await t.until(async () => (await colors()).background === (await own()).background,"the frame is dark");
    const dark = await colors();
    assert.equal(dark.background,(await own()).background);
    await page.emulateMedia({colorScheme:"light"});
    await t.until(async () => (await colors()).background === "#fdfdfe","the frame takes the light colors");
    assert.deepEqual(await colors(),{text:"rgb(38, 38, 43)",scheme:"light",background:"#fdfdfe"});
    assert.equal(await panel.locator("iframe").evaluate(f => getComputedStyle(f).colorScheme),"light");
    await kept("another theme");
    await page.emulateMedia({colorScheme:"dark"});
    await t.until(async () => (await colors()).background === dark.background,"the frame takes the dark colors again");
    assert.deepEqual(await colors(),dark);
    console.log("PASS the frame of a plugin follows the theme and keeps what was typed");

    const drag = async (from, to) => {
        await page.mouse.move(from.x + 12,from.y + 12);
        await page.mouse.down();
        await page.mouse.move(to.x,to.y,{steps:25});
        await page.mouse.move(to.x + 1,to.y + 1);
        await t.delay(250);
        await page.mouse.up();
    };

    // Both are in one group at first.
    await tab("session").click();
    const middle = await l(center).boundingBox();
    await drag(await tab("plugin:kit/board").boundingBox(),{x:middle.x + middle.width / 2,y:middle.y + middle.height - 24});
    await t.until(async () => (await panel.boundingBox()).y > middle.y + 100,"the panel below the session");
    await kept("dragged below the session");
    // Typing in a terminal beside it works, so nothing lies over it.
    await l(center + " .term-screen:not([hidden])").click();
    await t.line(page,"echo be''side");
    await t.sees(page,"beside");

    for (const width of [600,1360]) {
        await page.setViewportSize({width,height:860});
        await t.until(async () => (await l(".dv-groupview").count() === 1) === (width < 680),"the arrangement for " + width);
        await tab("plugin:kit/board").click();
        await kept("window of " + width);
    }
    // Covered by another panel in the same place, by a page, and back.
    // The session alone shows no tab. Dropped in its middle, the other one joins it, and both have one.
    assert.equal(await tab("session").isVisible(),false);
    const area = await l('[data-panel="session"]').boundingBox();
    await drag(await tab("plugin:kit/board").boundingBox(),{x:area.x + area.width / 2,y:area.y + area.height / 2});
    await t.until(async () => await l(".dv-groupview").count() === 1,"both in one group");
    await tab("session").click();
    await t.until(async () => !await panel.isVisible(),"covered");
    await tab("plugin:kit/board").click();
    await kept("another tab");
    await page.evaluate(() => { location.hash = "#v/inbox"; });
    await l(".tree .session").first().click();
    await tab("plugin:kit/board").click();
    await kept("another page");
    // Another window changes the arrangement.
    const saved = async () => (await server.api("dashboardList",{kind:"layout"})).items[0];
    await t.until(async () => JSON.stringify((await saved())?.doc).includes("plugin:kit/board"),"the saved arrangement");
    await t.delay(800);
    const {revision,doc} = await saved();
    await server.api("dashboardSave",{kind:"layout",doc:{...doc,root:{split:"row",children:[{tabs:["session"]},{tabs:["plugin:kit/board"]}],sizes:[.5,.5]}},id:doc.id,base:revision});
    await t.until(async () => await l(".dv-groupview").count() === 2,"the arrangement of the other window");
    await kept("arranged elsewhere");
    // The user types in the page while that happens again, also in the middle of a syllable, and while the window changes.
    const note = frame.locator("#note");
    const goesOn = async (key, wanted, what) => {
        await t.delay(500);
        await page.keyboard.press(key);
        await t.delay(100);
        assert.equal(await note.inputValue(),wanted,what);
    };
    const share = async first => {
        const now = await saved();
        const root = {split:"row",children:[{tabs:["session"]},{tabs:["plugin:kit/board"]}],sizes:[first,1 - first]};
        const width = (await panel.boundingBox()).width;
        await server.api("dashboardSave",{kind:"layout",id:doc.id,base:now.revision,doc:{...now.doc,root}});
        await t.until(async () => Math.abs((await panel.boundingBox()).width - width) > 50,"the other sizes");
    };
    await note.fill("");
    await note.click();
    await goesOn("A","A","before");
    await share(.3);
    await goesOn("B","AB","typing goes on in the page");
    await note.evaluate(e => e.addEventListener("compositionend",() => { e.dataset.completed = "true"; }));
    await t.compose(page,["ㅎ","하","한"]);
    await share(.6);
    await t.delay(500);
    // The input method goes on with it, unless the field lost the focus for a moment. That has completed it already.
    if (!await note.evaluate(e => e.dataset.completed)) await t.commit(page,"한");
    await goesOn("C","AB한C","a syllable in the page");
    for (const width of [600,1360]) {
        await page.setViewportSize({width,height:860});
        await t.until(async () => (await l(".dv-groupview").count() === 1) === (width < 680),"the arrangement for " + width);
        await goesOn("D","AB한C" + (width === 600 ? "D" : "DD"),"typing in the page in a window of " + width);
    }
    // Some moves take so long that the browser sees the frame without a place and takes the focus from the field in it.
    const drawn = value => t.until(async () => await note.evaluate(e => e.ownerDocument.documentElement.checkVisibility()) === value,"drawn: " + value);
    const undrawn = async (meanwhile, field = note) => {
        await panel.evaluate(element => { element.style.display = "none"; });
        await drawn(false);
        await t.until(() => field.evaluate(e => e.getRootNode().activeElement !== e),"the field without the focus");
        await meanwhile?.();
        await panel.evaluate(element => { element.style.display = ""; });
        await drawn(true);
    };
    await note.fill("AB");
    await note.evaluate(e => e.setSelectionRange(1,1));
    await undrawn();
    await goesOn("C","ACB","typing goes on at its place after the frame was not drawn");
    // A web component keeps its field in a shadow root. The document only knows the component.
    const inside = frame.locator("#inside");
    await inside.click();
    await page.keyboard.press("1");
    await undrawn(undefined,inside);
    await t.delay(500);
    await page.keyboard.press("2");
    await t.delay(100);
    assert.equal(await inside.inputValue(),"12","typing goes on in a web component after the frame was not drawn");
    await note.click();
    // Who leaves the field, or the page, does not get it back.
    await note.evaluate(e => e.blur());
    await panel.evaluate(async element => {
        element.style.display = "none";
        await new Promise(done => setTimeout(done,300));
        element.style.display = "";
    });
    await goesOn("D","ACB","a field that the page left itself");
    await note.click();
    await undrawn(() => l(center + " .term-screen:not([hidden])").evaluate(e => e.closest(".stage").querySelector("textarea").focus()));
    await t.delay(300);
    assert.equal(await page.evaluate(() => document.activeElement.tagName),"TEXTAREA","the focus stays where the user went meanwhile");
    await note.fill("typed");
    console.log("PASS a page of a plugin stays while the page moves its panel");

    // A browser that cannot move elements loads the page anew. It works again, and the user hears about the lost text.
    await panel.evaluate(element => { const {parentElement} = element; element.remove(); parentElement.append(element); });
    await t.until(async () => { const now = await frame.locator("#name").textContent(); return now !== mark && now.startsWith("board v1"); },"the page loads anew");
    await frame.locator("#note").waitFor();
    await l("#status").getByText("입력하던 내용이 남아 있는지 확인하세요").waitFor();

    // A new version has another page and title for the same panel.
    await frame.locator("#note").fill("lost with the old version");
    version(2,"새 이름");
    await server.api("pluginReload",{plugin:"kit"});
    await frame.getByText("board v2").waitFor();
    await tab("plugin:kit/board").getByText("새 이름").waitFor();
    // Versions that arrive while the page is loading.
    let release, asked = 0;
    const held = new Promise(done => { release = done; });
    await page.route("**/api",async route => {
        if (route.request().postDataJSON().action !== "pluginOpen" || asked++) return route.continue();
        const response = await route.fetch();
        await held;
        await route.fulfill({response});
    });
    version(3);
    await server.api("pluginReload",{plugin:"kit"});
    await t.until(() => asked,"the page of version 3");
    version(4);
    await server.api("pluginReload",{plugin:"kit"});
    await t.delay(500);
    release();
    await frame.getByText("board v4").waitFor();
    await page.unroute("**/api");
    console.log("PASS a panel follows new versions, also one that arrives while it loads");

    // The panel of a plugin that is off says so and leads to the settings.
    await page.route("**/api",route => route.request().postDataJSON().action !== "pluginOpen" ? route.continue()
        : route.fulfill({status:409,contentType:"application/json",body:JSON.stringify({code:"plugin-stopped",kind:"state",message:"이 플러그인은 꺼져 있습니다. 설정에서 켜세요."})}));
    await server.api("pluginReload",{plugin:"kit"});
    version(5);
    await server.api("pluginReload",{plugin:"kit"});
    await panel.getByText("이 플러그인은 꺼져 있습니다. 설정에서 켜세요.").waitFor();
    await panel.getByRole("button",{name:"플러그인 설정 열기"}).waitFor();
    await page.unroute("**/api");
    version(6);
    await server.api("pluginReload",{plugin:"kit"});
    await frame.getByText("board v6").waitFor();
    console.log("PASS a page of a plugin that is off names the way to its settings");

    // Widgets that change their order.
    const board = (first, second) => ({schemaVersion:1,id:"moves",title:"Moves",columns:12,widgets:[{id:"kit",type:"kit/card",rect:[0,first,6,3]},{id:"list",type:"kit/card",rect:[0,second,6,3]}]});
    await server.api("dashboardSave",{kind:"dashboard",id:"moves",base:0,doc:board(0,3)});
    await server.api("dashboardSelect",{kind:"dashboard",id:"moves"});
    const item = (await server.api("dashboardList",{kind:"dashboard"})).items.find(i => i.doc.id === "moves");
    await page.evaluate(() => { location.hash = "#v/dashboard"; });
    const choice = l('[data-page="dashboard"] .ui-select').first();
    if (!await l('.dash-widget[data-id="kit"]').count()) await pickFrom(choice,"moves");
    const widgets = ["kit","list"].map(id => viewIn(page,`.dash-widget[data-id="${id}"]`));
    for (const widget of widgets) await widget.locator("#note").fill("typed");
    const marks = await Promise.all(widgets.map(w => w.locator("#name").textContent()));
    const order = () => l(".dash-widget").evaluateAll(all => all.map(e => e.dataset.id).join());
    const before = await order();
    await server.api("dashboardSave",{kind:"dashboard",id:"moves",doc:board(3,0),base:item.revision});
    await t.until(async () => await order() !== before,"the other order");
    await t.delay(500);
    for (const [i,widget] of widgets.entries()) {
        assert.equal(await widget.locator("#name").textContent(),marks[i]);
        assert.equal(await widget.locator("#note").inputValue(),"typed");
    }
    console.log("PASS widgets keep their pages in another order");

    // Another window changes the arrangement while this one shows a page. Every panel has its size when the user returns.
    const layout = await saved();
    const below = {split:"column",children:[{tabs:["session"]},{tabs:["plugin:kit/board"]}],sizes:[.5,.5]};
    await server.api("dashboardSave",{kind:"layout",id:layout.doc.id,base:layout.revision,doc:{...layout.doc,root:below}});
    await t.delay(1000);
    await l(".tree .session").first().click();
    for (const part of [center + " .stage",'[data-panel="plugin:kit/board"] iframe'])
        await t.until(async () => ((await l(part).boundingBox())?.width ?? 0) > 100,part + " in view");
    console.log("PASS panels are in view after their arrangement changed behind a page");

    // The user types in the middle of a long file while the window and the arrangement change.
    const lines = Array.from({length:300},(_,n) => "line " + n);
    writeFileSync(join(one,"long.txt"),lines.join("\n"));
    for (let n = 100; n < 180; n++) writeFileSync(join(one,"a-" + n),"");
    const arrange = async sizes => {
        const now = await saved();
        const root = {split:"row",children:[{tabs:["session"]},{tabs:["files"]},{tabs:["editor"]}],sizes};
        await server.api("dashboardSave",{kind:"layout",id:now.doc.id,base:now.revision,doc:{...now.doc,root}});
        await t.until(async () => await l(".dv-groupview").count() === 3,"three groups");
        await t.delay(1000);
    };
    await arrange([.3,.3,.4]);
    const files = l('[data-panel="files"] .file-list'), scroller = l('[data-panel="editor"] .document:not([hidden]) .cm-scroller');
    const top = part => part.evaluate(element => element.scrollTop);
    await files.locator('[data-path="long.txt"]').click();
    await scroller.waitFor();
    await scroller.hover();
    await page.mouse.wheel(0,1200);
    const target = scroller.locator(".cm-line").getByText("line 80",{exact:true});
    await target.waitFor();
    await target.click();
    await page.keyboard.press("End");
    await files.evaluate(element => { element.scrollTop = 300; });
    await t.delay(300);
    const place = await top(scroller), listed = await top(files);
    assert(place > 500 && listed > 100,"both are scrolled: " + place + " " + listed);
    let typed = "";
    const types = async what => {
        assert.equal(await page.evaluate(() => document.activeElement.className.includes("cm-content")),true,what + ": the focus");
        await page.keyboard.insertText("Q");
        typed += "Q";
        await t.delay(100);
        assert.equal(await scroller.locator(".cm-line").getByText("line 80",{exact:false}).textContent(),"line 80" + typed,what);
    };
    await types("before");
    await arrange([.4,.2,.4]);
    await types("arranged by another window");
    assert(Math.abs(await top(scroller) - place) < 60,"the place in the file: " + place + " " + await top(scroller));
    assert(Math.abs(await top(files) - listed) < 60,"the place in the file list: " + listed + " " + await top(files));
    for (const width of [600,1360]) {
        await page.setViewportSize({width,height:860});
        await t.until(async () => (await l(".dv-groupview").count() === 1) === (width < 680),"the arrangement for " + width);
        await t.delay(500);
        await types("window of " + width);
        assert(Math.abs(await top(scroller) - place) < 60,"the place in the file at " + width);
    }
    // A syllable that is being composed is completed, and the next one follows it.
    await t.compose(page,["ㅎ","하","한"]);
    await arrange([.3,.3,.4]);
    await t.commit(page,"글");
    typed += "한글";
    await types("composed");
    await page.keyboard.press("ControlOrMeta+s");
    await l('[data-panel="editor"] .file-status').getByText(/디스크 내용을 확인/).waitFor();
    lines[80] += typed;
    assert.equal(readFileSync(join(one,"long.txt"),"utf8"),lines.join("\n"));
    console.log("PASS typing in the editor goes on at its place while the arrangement changes");
});
