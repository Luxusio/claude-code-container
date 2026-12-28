// A view of a plugin in the real page: a real server, the example plugin and Chromium, with a slow and a broken connection.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/plugin-page.mjs
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createRequire } from "node:module";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { turnOn } from "./plugin-kit.cjs";
import { trialHome } from "./trial-home.cjs";

const {sandbox} = createRequire(import.meta.url)("./web-support.cjs");
const example = fileURLToPath(new URL("../../packages/plugin-sdk/example",import.meta.url));
const picture = async (page, name) => { if (process.env.CCC_WEB_TEST_ARTIFACTS) await page.screenshot({path:join(process.env.CCC_WEB_TEST_ARTIFACTS,name + ".png")}); };

/** The frame inside of the isolating one. Not every version of Playwright knows the address of its document. */
const ofPlugin = frame => !!frame.parentFrame() && new URL(frame.parentFrame().url()).pathname === "/view";
/** A question to a frame that is replaced meanwhile may never get an answer. */
const titleOf = frame => Promise.race([frame.evaluate(() => document.title).catch(() => ""),new Promise(done => setTimeout(done,1000,""))]);
await sandbox(async t => {
    const one = t.folder("one"), folder = t.folder("notes");
    execFileSync("/usr/bin/git",["-C",one,"init","-q"],{env:trialHome(t.home)});
    cpSync(example,folder,{recursive:true});
    /** Changes a file of the connected folder, like an editor does. */
    function edit(path, ...changes) {
        const file = join(folder,path);
        const text = changes.reduce((text,[from,to]) => { assert(text.includes(from),path + " has no " + from); return text.replace(from,to); },readFileSync(file,"utf8"));
        writeFileSync(file + ".new",text);
        renameSync(file + ".new",file);
    }
    // Takes long for one note, and ends right after it saved another one.
    edit("server/main.mjs",["write([...read().notes, note].slice(-limit));",`if (text === "처리 중") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
            write([...read().notes, note].slice(-limit));
            if (text === "끝남") process.exit(1);`]);
    const server = await t.serve(one);
    await turnOn(server.api,folder);
    const notesFile = join(t.home,".ccc/server/plugins/data/personal/notes/notes.json");
    const saved = () => existsSync(notesFile) ? JSON.parse(readFileSync(notesFile,"utf8")).notes.map(n => n.text) : [];
    const {browser} = await t.browser();
    const openView = async context => {
        const page = await t.page(context,server.url);
        await page.locator(".project").first().click();
        if (!await page.locator(".tools").count()) await t.start(page,"one","shell");
        await t.tool(page,"plugin:notes/board");
        const panel = page.locator('[data-panel="plugin:notes/board"]'), outer = panel.locator("iframe");
        const view = panel.frameLocator("iframe").frameLocator("iframe");
        await view.locator("form").waitFor();
        const inner = await t.until(() => page.frames().find(f => ofPlugin(f) && !f.isDetached()),"inner frame");
        return {page,panel,outer,view,inner,
            add:async text => { await view.locator("input").fill(text); await view.getByRole("button",{name:"추가"}).click(); }};
    };
    const context = await browser.newContext({viewport:{width:1280,height:900}});
    const a = await openView(context);

    // A button calls the tool.
    await a.add("첫 메모");
    await a.view.getByText("첫 메모").waitFor();
    assert.deepEqual(saved(),["첫 메모"]);
    await picture(a.page,"plugin-view");

    // Nothing of CCC and no undeclared address is in reach.
    const strange = createHttp((_req,res) => { reached++; res.end("x"); }).listen(0,"127.0.0.1");
    let reached = 0;
    await new Promise(done => strange.once("listening",done));
    const outside = "http://127.0.0.1:" + strange.address().port + "/";
    // The checks below are refused on purpose, and the console says so.
    const known = t.problems.length;
    const found = await a.inner.evaluate(async ({outside,url}) => {
        const attempt = async work => { try { await work(); return "reached"; } catch { return "refused"; } };
        const loads = make => new Promise((done,fail) => { const e = make(); e.onload = done; e.onerror = fail; document.body.append(e); setTimeout(fail,1500); });
        return {
            origin:self.origin,
            page:await attempt(async () => parent.parent.document.body),
            proxy:await attempt(async () => parent.document.body),
            key:await attempt(async () => { if (!/[a-f0-9]{48}/.test(parent.parent.location.href)) throw 0; }),
            storage:await attempt(async () => localStorage.length),
            api:await attempt(() => fetch(url + "/api",{method:"POST",mode:"no-cors",body:"{}"})),
            fetch:await attempt(() => fetch(outside,{mode:"no-cors"})),
            image:await attempt(() => loads(() => Object.assign(new Image(),{src:outside}))),
            script:await attempt(() => loads(() => Object.assign(document.createElement("script"),{src:outside}))),
            frame:await attempt(async () => { document.body.append(Object.assign(document.createElement("iframe"),{src:outside})); await new Promise(d => setTimeout(d,500)); throw 0; }),
            popup:open(outside) ? "reached" : "refused",
            top:await attempt(async () => { top.location = outside; }),
        };
    },{outside,url:server.url});
    const {origin,...rest} = found;
    assert.equal(origin,"null");
    assert.deepEqual([...new Set(Object.values(rest))],["refused"],JSON.stringify(found));
    // Leaving for another address, for example to carry data out.
    await a.inner.evaluate(outside => { const link = document.createElement("a"); link.href = outside + "?secret"; document.body.append(link); link.click(); },outside);
    await t.delay(700);
    assert.equal(reached,0,"nothing outside was asked");
    strange.close();
    t.problems.splice(known);
    await a.page.reload();
    await a.page.close();

    const b = await openView(context);
    // Tools that are not for a view, and actions of CCC.
    const ask = (method, params) => b.inner.evaluate(({method,params}) => new Promise(done => {
        const id = "t" + Math.random();
        addEventListener("message",function hear({data}) { if (data.id === id) { removeEventListener("message",hear); done(data.error?.message ?? "done"); } });
        parent.postMessage({jsonrpc:"2.0",id,method,params},"*");
    }),{method,params});
    assert.match(await ask("tools/call",{name:"notes_sessions",arguments:{}}),/부를 수 없는/);
    assert.match(await ask("sessionList",{}),/지원하지 않는/);
    assert.match(await ask("ui/open-link",{url:"http://localhost:3000"}),/작업 컴퓨터에서만/);
    assert.match(await ask("ui/open-link",{url:"javascript:alert(1)"}),/열 수 없는/);

    // Condition 1: 200 ms on the way. Typing and scrolling happen in the browser alone.
    const slow = await browser.newContext({viewport:{width:1280,height:900}}), c = await openView(slow);
    await c.page.route("**/api",async route => { await t.delay(200); await route.continue().catch(() => undefined); });
    const typed = await c.inner.evaluate(async () => {
        const field = document.querySelector("input"), start = performance.now();
        for (const letter of "abcdef") { field.value += letter; field.dispatchEvent(new Event("input")); await new Promise(requestAnimationFrame); }
        document.body.style.height = "3000px"; scrollTo(0,500); await new Promise(requestAnimationFrame);
        return {time:performance.now() - start,at:scrollY,text:field.value};
    });
    assert.deepEqual([typed.at,typed.text],[500,"abcdef"]);
    assert(typed.time < 1000,"typing does not wait: " + typed.time);
    await c.add("느린 연결");
    await c.view.getByText("느린 연결").waitFor();

    // Condition 3: two devices. The other one sees it by itself, and an old view cannot overwrite what is new.
    await b.view.getByText("느린 연결").waitFor();
    const rows = view => view.locator("li").allTextContents();
    assert.deepEqual(await rows(b.view),await rows(c.view));
    assert.match(await b.inner.evaluate(() => call("notes_clear",{revision:0}).then(() => "cleared",e => e.message)),/다른 곳에서/);

    // Condition 2: the connection breaks before arrival, and before the answer. Nothing is done twice.
    const count = text => saved().filter(n => n === text).length;
    async function broken(text, handle, expected, times) {
        await b.page.route("**/api",async route => {
            if (route.request().postDataJSON()?.action !== "pluginChange") return route.fallback();
            await handle(route);
        });
        await b.add(text);
        await b.view.locator("#message").filter({hasText:expected}).waitFor();
        await b.page.unroute("**/api");
        await t.delay(500);
        assert.equal(count(text),times,text);
        await b.page.locator("html:not([data-offline])").waitFor({state:"attached"});
    }
    let late;
    await broken("도착 전",async route => { late = {url:route.request().url(),body:route.request().postData()}; await route.abort("connectionreset"); },/도착하지 않아/,0);
    // The request arrives after all, for example from a proxy on the way. It was given up.
    const answer = await fetch(late.url,{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(server.url).origin},body:late.body});
    assert.equal((await answer.json()).code,"cancelled");
    assert.equal(count("도착 전"),0);
    await broken("응답 전",async route => { await route.fetch(); await route.abort("connectionreset"); },/처리했지만/,1);
    // During processing: the page loses the request while the plugin still works.
    await broken("처리 중",async route => { void route.fetch().catch(() => undefined); await t.delay(400); assert.equal(count("처리 중"),0,"it still works"); await route.abort("connectionreset"); },/처리했지만/,1);
    // The plugin ends in the middle. Nobody knows how far it came, so it is not repeated.
    await b.add("끝남");
    await b.view.locator("#message").filter({hasText:/변경되었는지 알 수 없습니다/}).waitFor();
    await t.delay(500);
    assert.equal(count("끝남"),1);
    await b.view.getByText("끝남").waitFor();

    // Without a connection: the last state stays, dimmed, and changes are off.
    await b.view.locator("input").fill("쓰던 글");
    await context.setOffline(true);
    await b.page.route("**/*",route => route.abort("connectionreset"));
    await b.page.locator("html[data-offline]").waitFor({state:"attached",timeout:40000});
    assert.equal(await b.outer.evaluate(f => f.style.opacity),"0.55");
    assert.equal(await b.view.locator("fieldset").evaluate(f => f.disabled),true);
    assert((await rows(b.view)).includes("첫 메모"));
    await picture(b.page,"plugin-view-offline");
    await context.setOffline(false);
    await b.page.unroute("**/*");
    await b.page.locator("html:not([data-offline])").waitFor({state:"attached"});
    await b.view.locator("fieldset:not([disabled])").waitFor();
    assert.equal(await b.view.locator("input").inputValue(),"쓰던 글","a reconnection keeps what was typed");

    await slow.close();

    // Condition 4: an update asks the view to save first, and the next version finds the draft.
    edit("server/main.mjs",["    notes_sessions:",`    notes_draft: { description: "Draft", inputSchema: object({ text: { type: "string" } }), _meta: { ui: { visibility: ["app"] } },
        run({ text }) { const f = file + ".draft"; if (text !== undefined) writeFileSync(f, text); return { text: existsSync(f) ? readFileSync(f, "utf8") : "" }; } },
    notes_sessions:`]);
    edit("server/board.html",["ask(\"ui/initialize\"",`call("notes_draft").then(d => { if (d.text) form.elements.text.value = d.text; document.title = "v2"; }); ask("ui/initialize"`],
        ["return post({ id: data.id, result: {} });","return void call(\"notes_draft\", { text: form.elements.text.value }).then(() => post({ id: data.id, result: {} }));"]);
    const titled = title => t.until(async () => { for (const f of b.page.frames()) if (ofPlugin(f) && await titleOf(f) === title) return f; },"version " + title);
    await titled("v2");
    await b.view.locator("input").fill("새 판에서도 남을 글");
    edit("server/board.html",["document.title = \"v2\"","document.title = \"v3\""]);
    await titled("v3");
    await t.until(async () => await b.view.locator("input").inputValue() === "새 판에서도 남을 글","draft");

    // Condition 5: another computer reaches neither address directly.
    const lan = Object.values(networkInterfaces()).flat().find(i => i.family === "IPv4" && !i.internal)?.address;
    const frames = new URL(await b.outer.getAttribute("src"));
    if (lan) for (const port of [new URL(server.url).port,frames.port]) await assert.rejects(fetch(`http://${lan}:${port}/`,{signal:AbortSignal.timeout(3000)}));
    assert.equal((await fetch(frames.origin + "/api")).status,404);
    if (process.env.CCC_SHOW_LOG) console.log(server.text());
    console.log("PASS", lan ? "" : "(no second address of this computer to try condition 5 with)");
});
