// G29: a day in a home that has been used for months: 38 projects, 800 conversations of Claude and Codex, several profiles and the notes of an older CCC.
// Nothing may be lost or stand in the wrong place, what was said weeks ago is found, and neither the server nor the page grows without end.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { delay, task, until, windows } from "./kit.mjs";
import { longUsedHome } from "./long-used-home.mjs";

const middle = all => [...all].sort((a,b) => a - b)[Math.floor(all.length / 2)], day = 86400000, seconds = ms => (ms / 1000).toFixed(1) + " s";
await task("G29","몇 달 쓴 집에서 보내는 하루",async t => {
    if (windows) return t.skip("all","the folders of this home are named as on Linux and macOS");
    // Containers of before are only in the notes here.
    t.env.DOCKER_HOST = "tcp://127.0.0.1:9";
    const now = Date.now(), {projects,talks,shop,team,said,unlisted,tree} = await t.step("months of work: 38 projects and 800 conversations",() => longUsedHome(t,now));
    const timed = async run => { const from = Date.now(); await run(); return Date.now() - from; };
    /** On macOS with the files that it has read into memory, which is no more than what grows here. */
    const memory = () => { const {identity,pid = identity?.pid} = t.server(); return (process.platform === "linux" ? Number(/^RssAnon:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`,"utf8"))[1]) : Number(execFileSync("ps",["-o","rss=","-p",String(pid)],{encoding:"utf8"}))) / 1024; };
    let server, page, tools;
    const api = async (action, params = {}) => { const r = await fetch(server.url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(server.url).origin},body:JSON.stringify({action,...params})}), value = await r.json(); assert(r.ok,action + ": " + value.message); return value; };
    const rows = () => page.locator(".tree .project"), nameOf = row => row.locator(".clip").first(), list = () => page.locator(".thread-list:visible"), side = () => page.locator(".thread-open"), log = () => side().getByRole("log",{name:"대화"});
    const find = () => page.getByRole("searchbox",{name:"검색",exact:true}), project = name => rows().filter({has:page.getByText(name,{exact:true})}).first();
    async function held() { await tools.send("HeapProfiler.collectGarbage"); return {server:memory(),page:(await tools.send("Runtime.getHeapUsage")).usedSize / 2 ** 20}; }
    const told = m => `server ${Math.round(m.server)} MB, page ${Math.round(m.page)} MB`;
    /** The list of threads of a project, also those that are done. */
    async function into(name) {
        await project(name).locator("button").first().click();
        await page.locator("header").getByText(name,{exact:true}).first().waitFor();
        if (await side().isVisible()) await side().locator("[data-action=thread-list]").click();
        const done = list().locator("[data-action=done-threads]"), row = list().locator(".thread-row");
        await row.or(done).first().waitFor();
        if (await done.count() && await done.getAttribute("aria-expanded") !== "true") await done.click();
        await row.first().waitFor();
    }
    const thread = title => list().locator(".thread-row").filter({has:page.getByText(title,{exact:true})});
    const opened = async one => { await thread(one.title).locator(".thread-main-button").click(); await log().getByText(one.last,{exact:true}).last().waitFor({timeout:10000}); };
    const say = async words => { await side().getByRole("textbox").click(); await page.keyboard.insertText(words); await page.keyboard.press("Enter"); await log().getByText("답: " + words,{exact:true}).waitFor(); };
    const back = () => side().locator("[data-action=thread-list]").click();
    const {open} = await t.browser();
    async function start() {
        const from = Date.now(); server = await t.serve(team.path); t.note("the address stands there after " + seconds(Date.now() - from));
        if (page) await page.goto(server.url); else { page = await open(server.url); tools = await page.context().newCDPSession(page); }
        await until(async () => await rows().count() >= seen.length,"all projects are in the list",10000);
    }
    const hidden = ["archived"], gone = ["moved","deleted","gone"], seen = projects.filter(p => !hidden.includes(p.is));

    await t.step("CCC starts and shows every project, none twice, and says which folder is not there",async () => {
        t.note("start until all projects are shown: " + seconds(await timed(start)));
        await until(async () => await rows().count() === seen.length + unlisted.length,"the projects and the two folders that CCC did not know",10000);
        const names = await rows().evaluateAll(all => all.map(r => r.querySelector(".clip").textContent)), missing = await rows().filter({hasText:"폴더 없음"}).evaluateAll(all => all.map(r => r.querySelector(".clip").textContent));
        assert.deepEqual(names.toSorted(),[...seen.map(p => p.name),...unlisted.map(p => p.split("/").at(-1))].toSorted());
        assert.deepEqual(missing.toSorted(),projects.filter(p => gone.includes(p.is)).map(p => p.name).toSorted());
        await page.locator(".tree").evaluate(e => { e.scrollTop = e.scrollHeight; }); await t.picture(page,"01-projects");
    });
    await t.also("two projects of one name can be told apart",async () => {
        const both = await rows().filter({has:page.getByText("앱",{exact:true})}).allInnerTexts();
        assert.equal(new Set(both).size,2,JSON.stringify(both));
    });
    /** What has to be there: what somebody said something in, in a folder that is there, of a project that is not archived. */
    const isThere = one => one.kind !== "empty" && !projects.some(p => p.path === one.cwd && [...hidden,...gone].includes(p.is));
    const rest = talks.filter(one => isThere(one) && one.cwd !== shop.path), own = talks.filter(one => one.cwd === shop.path).sort((a,b) => b.at - a.at);
    const everything = async () => (await api("conversationFolders")).folders.flatMap(f => f.talks.map(talk => ({...talk,path:f.path})));
    await t.also("no conversation is lost, stands twice, has another name or another folder",async () => {
        const all = await everything(), of = new Map(all.map(talk => [talk.id,talk])), wrong = [];
        assert.equal(of.size,all.length,"none is there twice");
        for (const one of [...rest,...own.slice(0,200)]) {
            const talk = of.get(one.id), is = one.tool + " " + one.kind + " " + Math.round((now - one.at) / day) + " days: ";
            if (!talk) wrong.push(is + "is missing");
            else if (talk.title !== one.title) wrong.push(is + "is called " + talk.title);
            else if (talk.runtime !== one.tool || one.profile ? talk.environment !== "docker" || talk.profile !== one.profile : talk.path !== one.cwd) wrong.push(is + "stands with " + talk.path);
            else if (!!talk.archived !== !!(one.archived || one.kind === "codex-archived")) wrong.push(is + "archived: " + talk.archived);
        }
        assert.equal(wrong.length,0,wrong.length + " of " + talks.length + ": " + [...new Set(wrong)].slice(0,8).join("; "));
        assert.equal(all.length,rest.length + 200);
    });
    await t.also("what was said weeks ago is found on the left and with Ctrl+K",async () => {
        for (const [words,one] of [["보라색 단추",said.weeks],["환불 규칙",said.codex]]) {
            const line = page.locator(".tree").getByText(one.title,{exact:true});
            t.note("found on the left in " + seconds(await timed(async () => { await find().fill(words); await line.waitFor({timeout:3000}); })));
            await t.picture(page,"02-found-" + one.tool); await find().fill("");
            await page.keyboard.press("Control+k"); const box = page.locator("dialog.commands"); await box.waitFor(); await page.keyboard.insertText(words);
            await box.locator("li").filter({hasText:one.title}).filter({hasText:team.name}).waitFor({timeout:3000}); await t.picture(page,"03-found-everywhere-" + one.tool);
            await page.keyboard.press("Escape"); await box.waitFor({state:"detached"});
        }
    });
    await t.also("a search says where conversations are that the list leaves out",async () => {
        await find().fill(own.at(-1).title);
        await page.locator(".tree").getByText("더 오래된 대화는").waitFor({timeout:3000}); await t.picture(page,"04-too-old");
        await find().fill("");
    });
    let first;
    await t.also("a hundred threads: old, long, damaged ones and those with pictures show what was said",async () => {
        await into(team.name); first = await held();
        const waits = [], here = rest.filter(one => one.cwd === team.path && !one.archived), chosen = [...here.filter(one => one.kind !== "plain"),...here.filter(one => one.kind === "plain").slice(0,25)];
        await until(async () => await list().locator(".thread-row").count() === here.length,"all " + here.length + " threads",10000);
        for (const one of chosen) { waits.push(await timed(() => opened(one))); if (one.kind === "long") { t.note("3,000 turns on screen in " + seconds(waits.at(-1))); await t.picture(page,"05-long-" + one.tool); } await back(); }
        t.note(chosen.length + " threads, each on screen in " + seconds(middle(waits)) + ", the slowest in " + seconds(Math.max(...waits)));
        assert(Math.max(...waits) < 10000,"the slowest took " + seconds(Math.max(...waits)));
        const second = await held();
        for (const one of chosen) { await opened(one); await back(); }
        const third = await held(); t.note(`before: ${told(first)}; after reading them: ${told(second)}; after reading them again: ${told(third)}`);
        assert(third.server < second.server + 80 && third.server < first.server + 300,"the server grows: " + told(third)); assert(third.page < second.page + 20,"the page grows: " + told(third));
    });
    for (const one of [said.weeks,said.codex]) await t.also("an old conversation with " + one.tool + " goes on, with all that was said before",async () => {
        await into(team.name); await opened(one); await say("다시 하자 " + one.tool); await t.picture(page,"06-goes-on-" + one.tool);
        for (const words of [one.title,one.last,"다시 하자 " + one.tool]) assert.equal(await log().getByText(words,{exact:true}).count(),1,words);
        await back(); assert.equal(await thread(one.title).count(),1,"it stays one thread");
        assert(readFileSync(one.path,"utf8").includes("다시 하자 " + one.tool),"it goes on in its own file");
    });
    await t.also("ten threads are archived one after the other and come back, and those of before stay in the archive",async () => {
        const put = async () => (await everything()).filter(talk => talk.archived).map(talk => talk.id).toSorted(), before = await put();
        await into(team.name); const titles = async () => (await list().locator(".thread-row b").allInnerTexts()).toSorted(), all = await titles(), took = {claude:[],codex:[]};
        const ten = rest.filter(one => one.cwd === team.path && one.kind === "plain" && !one.archived).slice(5,15);
        for (const one of ten) took[one.tool].push(await timed(async () => { await thread(one.title).click({button:"right"}); await page.locator("[data-action=archive]:visible").click(); await thread(one.title).waitFor({state:"detached",timeout:10000}); }));
        assert.deepEqual(await put(),[...before,...ten.map(one => one.id)].toSorted());
        await t.settings(page,"archive"); await page.getByLabel("보관한 대화 검색").fill(team.name);
        for (const one of ten) {
            const button = page.locator(`[data-key="a:${one.id}"]:visible`);
            took[one.tool].push(await timed(async () => { await button.click(); await button.waitFor({state:"detached",timeout:10000}); }));
        }
        await t.picture(page,"07-archive"); for (const [tool,waits] of Object.entries(took)) t.note("archiving or bringing back, " + tool + ": usually " + seconds(middle(waits)) + ", longest " + seconds(Math.max(...waits)));
        assert.deepEqual(await put(),before); await into(team.name); await until(async () => JSON.stringify(await titles()) === JSON.stringify(all),"the same threads as before",5000);
    });
    await t.also("the list of projects is cleaned up, a moved folder is connected again, and an archived project comes back with its conversations",async () => {
        for (const p of projects.filter(p => ["deleted","gone"].includes(p.is))) {
            await project(p.name).click({button:"right"}); await page.locator("[data-action=archive]:visible").click();
            await page.locator("dialog[open]").getByRole("button",{name:"보관"}).click(); await project(p.name).waitFor({state:"detached"});
        }
        const moved = projects.find(p => p.is === "moved"); await project(moved.name).locator("button").first().click(); await page.getByRole("tab",{name:"정보"}).click();
        await page.getByRole("button",{name:"새 위치 연결"}).click(); const box = page.locator("dialog[open]"); await box.getByRole("textbox").first().fill(moved.now); await delay(700); await t.picture(page,"08-moved"); await box.locator("button[type=submit]").click(); await box.waitFor({state:"detached"});
        await until(async () => !/폴더 없음/.test(await project(moved.name).innerText()),"the folder is there again",10000); await page.getByRole("tab",{name:"스레드"}).click();
        const old = projects.find(p => p.is === "archived"); await t.settings(page,"archive"); await page.getByLabel("보관한 대화 검색").fill(old.name); await page.getByRole("button",{name:"복원"}).click();
        await project(old.name).waitFor(); await into(old.name); await t.picture(page,"09-cleaned");
        const its = talks.filter(one => one.cwd === old.path && one.kind !== "empty" && one.kind !== "codex-archived");
        assert.deepEqual((await list().locator(".thread-row b").allInnerTexts()).toSorted(),its.map(one => one.title).toSorted());
    });
    await t.also("a conversation that went on with `claude --resume` in a terminal shows that in the page",async () => {
        const one = rest.find(x => x.tool === "claude" && x.kind === "plain" && x.cwd === projects.find(p => p.name === "운동").path), window = t.terminal(one.cwd,{cols:120});
        await into("운동"); await opened(one);
        window.enter("claude --resume " + one.id); const [asks] = await window.sees(/Make auto mode your default|\? for shortcuts/); if (asks.startsWith("Make")) { await delay(500); window.type("\x1b"); await window.sees("? for shortcuts"); }
        window.type("터미널에서 한 말"); await delay(500); window.enter(); await window.sees("답: 터미널에서 한 말"); await delay(500); window.interrupt(); await delay(300); window.interrupt(); await delay(1500); window.close();
        // The page looks for what other programs wrote once a minute, and when the user comes back to it.
        await page.reload(); await into("운동"); await thread(one.title).locator(".thread-main-button").click(); await log().getByText("답: 터미널에서 한 말",{exact:true}).waitFor({timeout:10000}); await t.picture(page,"10-from-terminal");
        await say("다시 화면에서"); assert.equal(await log().getByText("답: 터미널에서 한 말",{exact:true}).count(),1);
    });
    const twelve = ["책방","사진첩","메뉴판","예약","정산","재고","배송","쿠폰","회원","알림","지도","날씨"].map((name,i) => rest.filter(one => one.cwd === projects.find(p => p.name === name).path && one.tool === (i % 2 ? "codex" : "claude") && one.kind === "plain").map(one => ({...one,name}))[0]);
    const switched = async () => { const waits = []; for (const one of twelve) waits.push(await timed(async () => {
        await project(one.name).locator("button").first().click(); await log().getByText("답: 이어서 " + one.name,{exact:true}).waitFor({timeout:10000}); await log().getByText(one.last,{exact:true}).waitFor(); })); return waits; };
    await t.step("twelve old conversations go on at once, each with its own words",async () => {
        for (const one of twelve) { await into(one.name); await opened(one); await say("이어서 " + one.name); }
        const before = await held(), waits = []; for (let round = 0; round < 3; round++) waits.push(...await switched());
        const after = await held(); t.note("switching: usually " + seconds(middle(waits)) + ", longest " + seconds(Math.max(...waits)) + `; ${told(before)}, afterwards ${told(after)}`); await t.picture(page,"11-twelve");
        assert(Math.max(...waits) < 10000,"switching took " + seconds(Math.max(...waits))); assert(after.server < before.server + 80 && after.page < before.page + 20,"it grows: " + told(after));
    });
    await t.step("CCC is closed and started again: the same projects, conversations and running sessions",async () => {
        const names = async () => (await rows().evaluateAll(all => all.map(r => r.querySelector(".clip").textContent))).toSorted(), before = await names(), all = (await everything()).map(talk => talk.id).toSorted();
        await server.stop(); seen.length = before.length; t.note("start again: " + seconds(await timed(start)));
        await until(async () => JSON.stringify(await names()) === JSON.stringify(before),"the same projects",10000); assert.deepEqual((await everything()).map(talk => talk.id).toSorted(),all);
        for (const one of [twelve[0],twelve[1],twelve[11]]) { await into(one.name); await opened(one); await say("새로 켠 뒤 " + one.name); assert.equal(await log().getByText("답: 이어서 " + one.name,{exact:true}).count(),1); await back(); }
        await t.picture(page,"12-again");
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
