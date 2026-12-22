// 종료 keeps the output and the conversation of a session, 제거 deletes it, and a long text arrives whole.
// Real server, page, terminal owner and shells of a built checkout. The Codex CLI is a stand-in.
// PW=/path/to/playwright-core BIN=/path/to/chromium node scripts/real-tests/web-ending.cjs
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, center, alive } = require("./web-support.cjs");

sandbox(async t => {
    t.program("codex","console.log('agent-ready');setInterval(() => {},1000);");
    const server = await t.serve(t.folder("app"));
    const {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1360,height:860}});
    const page = await t.page(context,server.url), dialog = page.locator("dialog"), stop = page.locator(center + " [data-action=stop]");
    const [project] = (await server.api("projectList")).projects;
    /** The message panel says the same as the list, also about a session that has ended. */
    const told = async (where, id, label) => {
        const row = where.locator(`.tree [data-key="s:${id}"]`), messages = where.locator(".msgs"), tool = where.locator('[data-tool="messages"]');
        await row.click();
        if (!await messages.isVisible()) {
            if (!await tool.isVisible()) await where.locator(".tools > button").last().click();
            await tool.click();
        }
        await messages.getByText(label + ". 메시지를 받을 수 없습니다.").waitFor();
        assert.doesNotMatch(await messages.textContent(),/미확인/);
        if (process.env.CCC_WEB_TEST_ARTIFACTS) await where.screenshot({path:process.env.CCC_WEB_TEST_ARTIFACTS + "/messages-" + label.replaceAll(" ","-") + ".png"});
        await row.click();
    };
    /** The note about the end takes room. What was printed first must not leave the screen for it. */
    const whole = () => t.until(() => page.evaluate(where => {
        const stage = document.querySelector(where + " .stage"), rows = [...stage.querySelectorAll(".term-screen:not([hidden]) .xterm-rows > div")];
        const first = rows.find(r => r.textContent.trim());
        return !!first && first.getBoundingClientRect().top >= stage.getBoundingClientRect().top;
    },center),"the first line of an ended session is on screen");
    const list = async () => (await server.api("sessionList",{project:project.id})).sessions;

    await t.start(page,"app");
    await page.locator(center + " .term-screen:not([hidden])").click();
    // A long text of multi-byte characters, pasted as a user does, in several inputs.
    const text = "가나다라마바사🙂".repeat(6000);
    await t.line(page,"stty raw -echo; head -c " + Buffer.byteLength(text) + " > pasted; stty sane; echo all-$((40+2))");
    await t.delay(500);
    await page.evaluate(value => {
        const data = new DataTransfer();
        data.setData("text/plain",value);
        document.activeElement.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));
    },text);
    await t.sees(page,"all-42");
    assert.equal(t.content("app/pasted"),text);
    console.log("PASS " + text.length + " pasted characters arrive whole");

    await stop.click();
    await dialog.getByText(/목록에 남아 출력을 다시 볼 수 있습니다/).waitFor();
    await dialog.getByRole("button",{name:"종료",exact:true}).click();
    await t.until(async () => await stop.textContent() === "제거","the button removes now");
    await t.sees(page,"all-42");
    await whole();
    await page.reload();
    await t.sees(page,"all-42");
    await whole();
    assert.deepEqual((await list()).map(s => s.state),["exited"]);
    console.log("PASS an ended session keeps its place and output, also after a reload");

    await stop.click();
    await dialog.getByText(/되돌릴 수 없습니다/).waitFor();
    if (process.env.CCC_WEB_TEST_ARTIFACTS) await page.screenshot({path:process.env.CCC_WEB_TEST_ARTIFACTS + "/remove.png"});
    await dialog.getByRole("button",{name:"취소"}).click();
    assert.equal((await list()).length,1);
    await stop.click();
    await dialog.getByRole("button",{name:"제거",exact:true}).click();
    await t.until(async () => !(await list()).length,"the session is removed");
    console.log("PASS only a second, confirmed action removes it");

    // The session ends before the page has its first answer. Then nothing is being connected any more, and nobody can type again.
    const other = randomUUID(), {id:short} = await server.api("sessionStart",{project:project.id,environment:"local",runtime:"shell",client:other,
        requestId:randomUUID(),cols:80,rows:24});
    let answer;
    const answered = new Promise(done => { answer = done; }), note = page.locator(center + " .note");
    const slow = async route => {
        if (/"action":"session(Read|Claim)"/.test(route.request().postData() ?? "")) await answered;
        await route.continue().catch(() => undefined);
    };
    await page.route(/\/api/,slow);
    await page.locator(`.tree [data-key="s:${short}"]`).click();
    await page.locator(center + " .term-screen:not([hidden]) textarea").focus();
    await page.keyboard.press("x");
    await note.getByText(/아직 연결하는 중/).waitFor();
    await server.api("sessionStop",{project:project.id,id:short,client:other});
    await t.until(async () => (await list()).every(s => s.state === "exited"),"the end of the session");
    answer();
    await note.getByText(/종료됨/).waitFor();
    assert.doesNotMatch(await note.textContent(),/아직 연결하는 중/);
    await page.unroute(/\/api/,slow);
    await stop.click();
    await dialog.getByRole("button",{name:"제거",exact:true}).click();
    await t.until(async () => !(await list()).length,"the session is removed");
    console.log("PASS a session that ended before the first answer does not say that it is still connecting");

    // The session that was started first ends last, in a full list.
    await t.start(page,"app","codex");
    await t.sees(page,"agent-ready");
    const client = randomUUID(), shells = [], [agent] = await list();
    for (let i = 0; i < 15; i++) {
        const {id} = await server.api("sessionStart",{project:project.id,environment:"local",runtime:"shell",client,requestId:randomUUID(),cols:80,rows:24});
        await server.api("sessionStop",{project:project.id,id,client});
        shells.push(id);
    }
    await stop.click();
    await dialog.getByText(/16개까지.*끝난 지 가장 오래된 것이 제거됩니다/).waitFor();
    if (process.env.CCC_WEB_TEST_ARTIFACTS) await page.screenshot({path:process.env.CCC_WEB_TEST_ARTIFACTS + "/end.png"});
    await dialog.getByRole("button",{name:"종료",exact:true}).click();
    await t.until(async () => await stop.textContent() === "제거","the agent has ended");
    await t.start(page,"app");
    const ids = (await list()).map(s => s.id);
    assert.deepEqual(ids.slice(0,-1),[agent.id,...shells.slice(1)]);
    await told(page,agent.id,"종료됨");
    console.log("PASS a full list gives up the session that ended longest ago");

    await page.locator(`.tree [data-key="s:${agent.id}"]`).click();
    await t.sees(page,"agent-ready");
    const beside = page.locator(".msgs"), archive = page.locator(center + " [data-action=archive]");
    if (!await beside.isVisible()) await page.locator('.dv-default-tab[data-tab="messages"]').click();
    await archive.click();
    await beside.getByText("완료로 표시함. 메시지를 받을 수 없습니다.").waitFor();
    await archive.click();
    await beside.getByText("종료됨. 메시지를 받을 수 없습니다.",{exact:true}).waitFor();
    console.log("PASS the open message panel follows 보관 and 보관 해제");
    // Any notice from now on, however short.
    await page.evaluate(() => {
        window.notices = [];
        new MutationObserver(list => {
            for (const {addedNodes} of list) for (const node of addedNodes)
                if (node.nodeType === 1 && (node.matches(".ui-notice") || node.querySelector(".ui-notice"))) window.notices.push(node.textContent);
        }).observe(document.body,{childList:true,subtree:true});
    });
    await stop.click();
    await dialog.getByRole("button",{name:"제거",exact:true}).click();
    await t.until(async () => !(await list()).some(s => s.id === agent.id),"the agent is no longer listed");
    await t.delay(1500);
    assert(!(await list()).some(s => s.source === "external"));
    assert.equal(await page.locator(".tree .archive").count(),0);
    assert.deepEqual((await page.evaluate(() => window.notices)).filter(text => /할 수 없습니다|찾을 수 없습니다/.test(text)),[]);
    await beside.waitFor({state:"detached"});
    console.log("PASS a removed agent does not come back as an archived session");

    // The terminal owner dies, as when the computer restarts.
    await t.start(page,"app","codex");
    await t.sees(page,"agent-ready");
    const lost = (await list()).find(s => s.refs.runtime === "codex"), owner = t.ownerPid();
    process.kill(owner,"SIGKILL");
    await t.until(() => !alive(owner) && !alive(lost.pid),"the owner and its agent are gone");
    await page.locator(".tree").getByText("연결 유실").first().waitFor();
    await told(page,lost.id,"연결 유실");
    console.log("PASS the message panel says the same of an ended and of a lost session as the list");
    const fill = async api => {
        for (let i = 0; i < 17; i++) {
            const {id} = await api("sessionStart",{project:project.id,environment:"local",runtime:"shell",client,requestId:randomUUID(),cols:80,rows:24});
            await api("sessionStop",{project:project.id,id,client});
        }
    };
    const unlisted = async (api, where) => {
        assert.deepEqual((await api("sessionList",{project:project.id})).sessions.filter(s => s.source === "external" || s.id === lost.id),[]);
        assert.deepEqual((await api("gitRepositories",{project:project.id})).repositories.map(r => r.sessions),[0]);
        await t.until(async () => await where.locator(".tree [data-key^='s:']").count() === 16,"the tree shows the kept sessions only");
        assert.equal(await where.locator(`.tree [data-key="s:${lost.id}"]`).count(),0);
    };
    await fill(server.api);
    await unlisted(server.api,page);
    await page.close();
    await server.end("SIGKILL");
    const next = await t.serve(join(t.home,"app")), later = await t.page(context,next.url);
    await unlisted(next.api,later);
    console.log("PASS an agent that was lost with the terminal owner is given up like any other, also in the next server");

    // An earlier version did not note that end. Only the user can tell it now.
    await later.close();
    await next.end("SIGTERM");
    const file = join(t.home,".ccc/server/state/coordinator-" + project.id + ".json"), saved = JSON.parse(readFileSync(file,"utf8"));
    for (const s of saved.sessions) delete s.over;
    writeFileSync(file,JSON.stringify(saved));
    const last = await t.serve(join(t.home,"app")), old = await t.page(context,last.url), ask = old.locator("dialog");
    const row = old.locator(`.tree [data-key="s:${lost.id}"]`), graph = old.locator(".graph");
    await row.locator("small").getByText("상태 미확인",{exact:true}).waitFor();
    assert.doesNotMatch(await row.textContent(),/끝난 세션/);
    await old.locator('[data-key="v:graph"]').click();
    await graph.locator(`.node[data-id="${lost.id}"]`).click();
    await graph.locator(".graph-side").getByText("CCC는 이 세션이 끝났는지 모릅니다.").waitFor();
    assert.doesNotMatch(await graph.locator(".graph-side").textContent(),/끝난 세션/);
    if (process.env.CCC_WEB_TEST_ARTIFACTS) await old.screenshot({path:process.env.CCC_WEB_TEST_ARTIFACTS + "/unknown-graph.png"});
    console.log("PASS tree and graph call an entry unknown whose end nobody knows");
    await row.click();
    await old.locator(center).getByText("CCC는 이 세션이 끝났는지 모릅니다.").waitFor();
    if (process.env.CCC_WEB_TEST_ARTIFACTS) await old.screenshot({path:process.env.CCC_WEB_TEST_ARTIFACTS + "/unknown.png"});
    await old.locator(center + " [data-action=stop]").click();
    await ask.getByText(/끝났는지 모릅니다/).waitFor();
    if (process.env.CCC_WEB_TEST_ARTIFACTS) await old.screenshot({path:process.env.CCC_WEB_TEST_ARTIFACTS + "/unknown-remove.png"});
    await ask.getByRole("button",{name:"제거",exact:true}).click();
    await old.locator(`.tree [data-key="s:${lost.id}"]`).waitFor({state:"detached"});
    await unlisted(last.api,old);
    console.log("PASS the user can remove an entry whose end nobody knows");

    // A CLI that outlives the terminal owner. The user ends it, and a terminal has no result that could be unknown.
    t.program("codex","process.on('SIGHUP',() => {});console.log('agent-ready');setInterval(() => {},1000);");
    await t.start(old,"app","codex");
    await t.sees(old,"agent-ready");
    const stubborn = (await last.api("sessionList",{project:project.id})).sessions.findLast(s => s.refs.runtime === "codex"), holder = t.ownerPid();
    const state = old.locator(`.tree [data-key="s:${stubborn.id}"] small`);
    process.kill(holder,"SIGKILL");
    await state.getByText("상태 미확인",{exact:true}).waitFor();
    assert(alive(stubborn.pid));
    await old.locator(`.tree [data-key="s:${stubborn.id}"]`).click();
    await old.locator(center + " [data-action=stop]").click();
    await ask.getByRole("button",{name:"종료",exact:true}).click();
    await state.getByText("종료됨",{exact:true}).waitFor();
    assert(!alive(stubborn.pid));
    await told(old,stubborn.id,"종료됨");
    console.log("PASS a terminal that outlived the owner and was ended by the user is simply ended");
});
