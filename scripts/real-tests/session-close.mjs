// Sessions as in a terminal application: a mark only where there is something to say, closing without a question unless something works,
// taking it back, and everything open again after the computer was restarted.
// Real server, page, terminal owner and shells of a built checkout. The Claude CLI is a stand-in and never asks a provider.
// PW=/path/to/playwright-core BIN=/path/to/chromium node scripts/real-tests/session-close.mjs [picture folder]
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
const { sandbox, center, alive } = createRequire(import.meta.url)("./web-support.cjs");
const pictures = process.argv[2];

sandbox(async t => {
    const folder = t.folder("shop-api");
    let server = await t.serve(folder);
    const {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1360,height:860},deviceScaleFactor:Number(process.env.SCALE ?? 1),
        colorScheme:process.env.THEME ?? "light"});
    const page = await t.page(context,server.url,{search:"shop"}), dialog = page.locator("dialog"), close = t.inMenu(page,"close"), [project] = (await server.api("projectList")).projects;
    const picture = async name => { if (pictures) await page.screenshot({path:join(pictures,name + ".png")}); };
    const list = async () => (await server.api("sessionList",{project:project.id})).sessions, row = id => page.locator(`.tree [data-key="s:${id}"]`);
    const mark = async id => (await row(id).locator(".dot").getAttribute("class")).replace("dot ","");
    const undo = page.locator(".ui-toast [data-action=reopen]"), typing = async () => page.locator(center + " .term-screen:not([hidden])").click();
    const created = async name => {
        const known = (await list()).map(s => s.id);
        await t.start(page,"shop-api");
        const s = (await list()).find(o => !known.includes(o.id));
        if (name) await server.api("sessionRename",{project:project.id,session:s.id,title:name});
        await typing();
        return s;
    };

    const quiet = await created("로그 보기"), busy = await created("테스트 실행"), third = await created("배포 준비");
    assert.equal(await row(third.id).locator(".dot").evaluate(e => getComputedStyle(e).backgroundColor),"rgba(0, 0, 0, 0)","a session that only rests has no mark");
    const say = (state, more = "") => t.line(page,`printf '\\033]7501;state=${state}\\033\\\\'${more}`);
    await row(busy.id).click();
    await t.owns(page,center);
    await typing();
    await say("working");
    await t.until(async () => await mark(busy.id) === "working","the mark of work");
    await row(third.id).click();
    await t.owns(page,center);
    await typing();
    await say("blocked");
    await t.until(async () => await mark(third.id) === "waiting","the mark of a question");
    await row(third.id).locator('[data-tip="답변 필요"]').waitFor();
    await picture("1-상태");
    console.log("PASS a program in a shell says what it does, and a session that rests shows nothing");

    // The first one rests, so nothing is asked.
    await row(quiet.id).click();
    await t.owns(page,center);
    await close.click();
    await undo.waitFor();
    assert.equal(await dialog.count(),0);
    await row(quiet.id).waitFor({state:"detached"});
    assert.notEqual(new URL(page.url()).hash.split("/")[1],undefined);
    assert(!page.url().includes(quiet.id),"the next session is shown");
    assert(alive(quiet.pid));
    await picture("2-닫음");
    await undo.click();
    await row(quiet.id).waitFor();
    await t.until(() => page.url().includes(quiet.id),"the session is shown again");
    assert.equal((await list()).find(s => s.id === quiet.id).pid,quiet.pid);
    console.log("PASS a session that rests is closed at once, and comes back with the same process");

    await row(busy.id).click();
    await close.click();
    await dialog.getByText(/작업 중.*30초 뒤에 프로그램이 끝나고/).waitFor();
    await picture("3-확인");
    await dialog.getByRole("button",{name:"취소"}).click();
    await dialog.waitFor({state:"detached"});
    assert.equal((await list()).find(s => s.id === busy.id).closed,undefined);
    console.log("PASS a session that works asks before it is closed");

    // Closed for good, also if the page is gone by then.
    await row(quiet.id).click();
    await close.click();
    await undo.waitFor();
    await t.until(() => !alive(quiet.pid),"the end of a closed session",45000);
    await undo.waitFor({state:"detached"});
    await t.past(page);
    await row(quiet.id).click();
    await t.until(async () => await t.inMenu(page,"stop").textContent() === "제거","an earlier session can be removed");
    console.log("PASS after half a minute the program ends, and its output stays with the earlier sessions");

    // The user leaves a shell with its own command.
    const left = await created();
    await t.line(page,"exit");
    await t.until(async () => !await page.locator(".tree .session-row").filter({has:page.locator(`[data-key="s:${left.id}"] .dot.running`)}).count(),"the shell has ended");
    await page.locator(center + " .note").getByText(/종료됨/).waitFor();
    console.log("PASS a shell that was left goes to the earlier sessions");

    // The computer restarts: every process ends, then the server starts again.
    await row(third.id).click();
    await t.owns(page,center);
    await page.close();
    const address = page.url(), owner = t.ownerPid();
    await server.end("SIGTERM");
    process.kill(owner,"SIGTERM");
    await t.until(() => !alive(owner) && !alive(third.pid) && !alive(busy.pid),"everything has ended");
    server = await t.serve(folder);
    const back = await t.page(context,server.url + new URL(address).hash,{search:"shop"});
    const again = await t.until(async () => { const found = (await list()).filter(s => s.state === "running"); return found.length === 2 && found; },"both sessions run again");
    assert.deepEqual(again.map(s => s.restored).sort(),[busy.id,third.id].sort());
    assert.deepEqual(again.map(s => s.title).sort(),["배포 준비","테스트 실행"].sort());
    const next = again.find(s => s.restored === third.id);
    await t.until(() => back.url().includes(next.id),"the page follows to the session that goes on");
    await t.owns(back,center);
    await back.locator(center + " .term-screen:not([hidden])").click();
    await t.line(back,"echo here-$((40+2)); pwd");
    await t.sees(back,"here-42");
    await t.sees(back,"shop-api");
    if (pictures) await back.screenshot({path:join(pictures,"4-재시작.png")});
    console.log("PASS after a restart both open sessions are there again, under their names and in their folder, and the page shows the same one");
});
