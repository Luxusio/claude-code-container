// The file list follows what a shell or another program does in the folder, without losing what the user opened there.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/web-files.cjs
const assert = require("node:assert/strict");
const { chmodSync, linkSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox } = require("./web-support.cjs");

sandbox(async t => {
    const one = t.folder("one"), write = name => writeFileSync(join(one,name),name);
    for (const folder of ["deep","deep/er","shut"]) mkdirSync(join(one,folder));
    for (const name of ["a.txt","b.txt","deep/x.txt","deep/er/y.txt"]) write(name);
    const server = await t.serve(one), {browser} = await t.browser();
    const page = await t.page(await browser.newContext({viewport:{width:1360,height:860}}),server.url);
    page.setDefaultTimeout(20000);
    await t.start(page,"one");
    await page.locator('[data-tool="files"]').click();
    const list = page.locator('[data-panel="files"] .file-list'), at = path => list.locator(`[data-path="${path}"]`);
    const shown = () => list.locator("[data-path]:visible").evaluateAll(all => all.map(b => b.dataset.path));
    const becomes = async wanted => { try { await t.until(async () => JSON.stringify(await shown()) === JSON.stringify(wanted),"list"); } catch { assert.deepEqual(await shown(),wanted); } };
    await becomes(["deep","shut","a.txt","b.txt"]);
    await at("deep").click();
    await at("deep/er").click();
    await becomes(["deep","deep/er","deep/er/y.txt","deep/x.txt","shut","a.txt","b.txt"]);
    await at("deep/x.txt").focus();
    write("new.txt"); write("deep/er/z.txt"); rmSync(join(one,"b.txt")); mkdirSync(join(one,"deep/more"));
    await becomes(["deep","deep/er","deep/er/y.txt","deep/er/z.txt","deep/more","deep/x.txt","shut","a.txt","new.txt"]);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.path),"deep/x.txt","the focus stays on its file");
    // An open folder disappears.
    rmSync(join(one,"deep/er"),{recursive:true});
    await becomes(["deep","deep/more","deep/x.txt","shut","a.txt","new.txt"]);
    assert.equal(await page.locator('[data-panel="files"] .file-problem').textContent(),"");
    // While it is hidden nobody asks. It is current as soon as it is shown again.
    await page.locator('[data-tool="git"]').click();
    await t.delay(300);
    const asked = page.calls.filter(c => c === "fileList").length;
    write("c.txt");
    await t.delay(5000);
    assert.equal(page.calls.filter(c => c === "fileList").length,asked);
    await page.locator('[data-tool="files"]').click();
    await t.until(async () => (await shown()).includes("c.txt"),"the list after the return",2000);
    await at("c.txt").click();
    await page.locator('[data-panel="editor"]').getByText("c.txt").first().waitFor();
    console.log("PASS the file list follows changes of other programs and keeps open folders and the focus");

    // Unsaved text of a file that another program deletes, also with its folder, can become a file again.
    const status = page.locator('[data-panel="editor"] .file-status'), action = name => status.locator(`[data-action="${name}"]`), text = page.locator(".document:not([hidden]) .cm-content");
    // Read again without edits: the user hears about it.
    writeFileSync(join(one,"c.txt"),"outside\n");
    await status.getByText("다른 프로그램의 변경을 다시 읽었습니다.").waitFor();
    assert.match(await text.innerText(),/outside/);
    mkdirSync(join(one,"gone"));
    write("gone/d.txt");
    await at("gone").click();
    await at("gone/d.txt").click();
    await page.locator('[data-panel="editor"] .file-bar').getByText("gone/d.txt").waitFor();
    await text.click();
    await page.keyboard.insertText("mine ");
    rmSync(join(one,"gone"),{recursive:true});
    await page.keyboard.press("ControlOrMeta+s");
    await status.getByText(/삭제되었거나 이름이 바뀌었습니다/).waitFor();
    assert.equal(await action("keep").isVisible(),false);
    await action("recreate").click();
    await status.getByText(/디스크 내용을 확인/).waitFor();
    assert.match(readFileSync(join(one,"gone/d.txt"),"utf8"),/mine /);
    assert.equal(await action("recreate").isVisible(),false);
    // It came back with other text before the user decided. Nothing is overwritten without a second look.
    await text.click();
    await page.keyboard.insertText("more ");
    rmSync(join(one,"gone/d.txt"));
    await action("recreate").waitFor();
    writeFileSync(join(one,"gone/d.txt"),"theirs\n");
    await page.evaluate(() => document.querySelector('[data-action="recreate"]').click());
    await status.getByText(/다른 프로그램이 이 파일을/).waitFor();
    assert.equal(readFileSync(join(one,"gone/d.txt"),"utf8"),"theirs\n");
    await action("reread").click();
    await status.getByText("디스크 내용을 다시 읽었습니다.").waitFor();
    console.log("PASS the editor tells about files that others changed or deleted, and creates one again");

    // The server refuses what the user decided. The reason stands beside the conflict until something changes.
    const conflict = /다른 프로그램이 이 파일을/, deleted = /삭제되었거나 이름이 바뀌었습니다/;
    const edit = async path => {
        await at(path).click();
        await page.locator('[data-panel="editor"] .file-bar').getByText(path).waitFor();
        await text.click();
        await page.keyboard.insertText("mine ");
    };
    write("linked.txt");
    linkSync(join(one,"linked.txt"),join(one,"second-name.txt"));
    await at("linked.txt").waitFor();
    await edit("linked.txt");
    writeFileSync(join(one,"linked.txt"),"theirs\n");
    await action("keep").waitFor();
    const plain = await status.textContent();
    await action("keep").click();
    await status.getByText(/하드 링크/).waitFor();
    assert.match(await status.textContent(),conflict);
    // Looking at the disk again finds the same version, so the reason stays.
    await t.delay(4500);
    assert.match(await status.textContent(),/하드 링크/);
    writeFileSync(join(one,"linked.txt"),"theirs again\n");
    await t.until(async () => await status.textContent() === plain,"only the new conflict");
    rmSync(join(one,"second-name.txt"));
    await action("keep").click();
    await status.getByText(/디스크 내용을 확인/).waitFor();
    assert.match(readFileSync(join(one,"linked.txt"),"utf8"),/mine /);
    mkdirSync(join(one,"locked"));
    write("locked/e.txt");
    await at("locked").click();
    await edit("locked/e.txt");
    rmSync(join(one,"locked/e.txt"));
    await action("recreate").waitFor();
    const missing = await status.textContent();
    chmodSync(join(one,"locked"),0o555);
    try {
        await action("recreate").click();
        await status.getByText(/폴더에 쓸 수 없어 저장하지 않았습니다/).waitFor();
        assert.match(await status.textContent(),deleted);
    } finally { chmodSync(join(one,"locked"),0o755); }
    await action("recreate").click();
    await status.getByText(/디스크 내용을 확인/).waitFor();
    assert.match(readFileSync(join(one,"locked/e.txt"),"utf8"),/mine /);
    // A file or a link that leads nowhere stands where the folder was. The server finds no such file, before and after.
    for (const [folder,block] of [["branch",at => writeFileSync(at,"a file")],["other",at => symlinkSync("nowhere",at)]]) {
        const path = folder + "/x.txt";
        mkdirSync(join(one,folder));
        write(path);
        await at(folder).click();
        await edit(path);
        rmSync(join(one,folder),{recursive:true});
        block(join(one,folder));
        await action("recreate").waitFor();
        assert.equal(await status.textContent(),missing);
        await action("recreate").click();
        await status.getByText(/상위 폴더/).waitFor();
        assert.match(await status.textContent(),deleted);
        rmSync(join(one,folder));
        await action("recreate").click();
        await status.getByText(/디스크 내용을 확인/).waitFor();
        assert.match(readFileSync(join(one,path),"utf8"),/mine /);
    }
    console.log("PASS the editor tells why it could not overwrite or create a file");

    // A file and a folder that CCC may not read are not gone, and nobody offers to create them.
    const save = page.locator('[data-action="save"]'), unread = /읽을 권한이 없습니다/;
    write("secret.txt");
    await at("secret.txt").waitFor();
    await edit("secret.txt");
    chmodSync(join(one,"secret.txt"),0);
    chmodSync(join(one,"shut"),0);
    try {
        await status.getByText(unread).waitFor();
        assert.doesNotMatch(await status.textContent(),deleted);
        assert.equal(await status.getByRole("button").count(),0);
        await save.click();
        await t.delay(400);
        assert.doesNotMatch(await status.textContent(),deleted);
        assert.match(await status.textContent(),unread);
        assert.match(await text.innerText(),/mine /,"the edits stay");
        await at("shut").click();
        const shut = list.locator('div:has(> .ui-row > [data-path="shut"])');
        await shut.getByText(unread).waitFor();
        // The notice is not built anew with every look at the disk, and the rest of the list still follows.
        await shut.locator(".ui-notice").evaluate(n => { n.dataset.kept = "yes"; });
        write("beside.txt");
        await at("beside.txt").waitFor();
        assert.equal(await shut.locator(".ui-notice").getAttribute("data-kept"),"yes");
        assert.equal(await page.locator('[data-panel="files"] .file-problem').textContent(),"");
        chmodSync(join(one,"shut"),0o755);
        await shut.getByText("빈 폴더입니다.").waitFor();
    } finally {
        chmodSync(join(one,"secret.txt"),0o644);
        chmodSync(join(one,"shut"),0o755);
    }
    await status.getByText("저장하지 않은 변경").waitFor();
    await save.click();
    await status.getByText(/디스크 내용을 확인/).waitFor();
    assert.match(readFileSync(join(one,"secret.txt"),"utf8"),/mine /);
    assert.equal(await save.getAttribute("aria-description"),"저장할 변경이 없습니다.");
    // The folder is write-protected, the file is not.
    await edit("locked/e.txt");
    chmodSync(join(one,"locked"),0o555);
    try {
        await page.keyboard.press("ControlOrMeta+s");
        await status.getByText(/폴더에 쓸 수 없어 저장하지 않았습니다/).waitFor();
        // Looking at the disk again does not take the reason away.
        await t.delay(4500);
        assert.match(await status.textContent(),/폴더에 쓸 수 없어/);
    } finally { chmodSync(join(one,"locked"),0o755); }
    await save.click();
    await status.getByText(/디스크 내용을 확인/).waitFor();
    console.log("PASS unreadable is not deleted, and a write-protected folder is named");

    // The answer to a save is lost. The page finds out by itself what the disk has.
    await edit("c.txt");
    await page.route("**/api",async route => {
        if (route.request().postDataJSON().action !== "fileWrite") return route.continue();
        await route.fetch();
        await route.abort("connectionreset");
    });
    await save.click();
    await status.getByText(/같은 내용이 저장되어 있습니다/).waitFor({timeout:12000});
    await page.unroute("**/api");
    assert.match(readFileSync(join(one,"c.txt"),"utf8"),/mine /);
    assert.equal(await save.getAttribute("aria-disabled"),"true");
    // The same while the user types on. What the disk has is the text that was sent, not the present one.
    const type = async words => { await text.click(); await page.keyboard.insertText(words); };
    const further = "저장 후 추가 변경이 있습니다.", confirmed = "저장하고 디스크 내용을 확인했습니다.";
    await type("sent ");
    // The page looks at the disk only after the further text is there.
    let typed, cut = false;
    const typing = new Promise(done => { typed = done; });
    await page.route("**/api",async route => {
        const {action} = route.request().postDataJSON();
        if (action === "fileRead" && cut) await typing;
        if (action !== "fileWrite") return route.continue();
        cut = true;
        await route.fetch();
        await route.abort("connectionreset");
    });
    await save.click();
    await t.until(() => readFileSync(join(one,"c.txt"),"utf8").includes("sent "),"the save on the disk");
    await status.getByRole("button").first().waitFor();
    await type("later ");
    typed();
    await t.until(async () => (await status.textContent()) === further,"the own save with further text",12000);
    await page.unroute("**/api");
    assert.doesNotMatch(readFileSync(join(one,"c.txt"),"utf8"),/later /);
    assert.match(await text.innerText(),/later /,"what was typed since stays");
    await save.click();
    await status.getByText(confirmed).waitFor();
    assert.match(readFileSync(join(one,"c.txt"),"utf8"),/later /);
    // The user types on and saves again before the page has looked at the disk. No look gets through before the returned function
    // is called. `reads`: what becomes of the looks after that, and whether the second save was sent by then.
    const conflicts = () => page.evaluate(() => window.seen.filter(text => text.includes("다른 프로그램이 이 파일을")));
    const record = () => status.evaluate(e => {
        window.watcher?.disconnect();
        window.seen = [];
        window.watcher = new MutationObserver(() => window.seen.push(e.textContent));
        window.watcher.observe(e,{childList:true,subtree:true,characterData:true});
    });
    const loseSave = async (words, reads) => {
        await type(words);
        await record();
        let lost = false, again = false, look;
        const looking = new Promise(done => { look = done; });
        await page.route("**/api",async route => {
            const {action,known} = route.request().postDataJSON();
            if (action === "fileRead" && known && lost) {
                await looking;
                return reads(route,again);
            }
            if (action === "fileWrite" && lost) again = true;
            if (action !== "fileWrite" || lost) return route.continue();
            lost = true;
            await route.fetch();
            await route.abort("connectionreset");
        });
        await save.click();
        await status.getByRole("button",{name:"상태 확인"}).waitFor();
        assert.ok(readFileSync(join(one,"c.txt"),"utf8").includes(words),"the first save is on the disk");
        return look;
    };
    let look = await loseSave("again ",route => route.continue());
    await type("soon ");
    await page.keyboard.press("ControlOrMeta+s");
    look();
    await status.getByText(confirmed).waitFor();
    assert.match(readFileSync(join(one,"c.txt"),"utf8"),/soon /);
    assert.deepEqual(await conflicts(),[]);
    await page.unroute("**/api");
    // Every look before the second save fails too, so the server refuses that save because of the first one.
    let failures = 0;
    look = await loseSave("twice ",(route, again) => {
        if (again) return route.continue();
        failures++;
        return route.abort("connectionreset");
    });
    await type("over ");
    await page.keyboard.press("ControlOrMeta+s");
    look();
    await t.until(async () => (await status.textContent()) === further,"the first of two saves is recognised",12000);
    assert.ok(failures > 0);
    assert.deepEqual(await conflicts(),[]);
    await page.unroute("**/api");
    await save.click();
    await status.getByText(confirmed).waitFor();
    // Several looks are on their way at the same time. All find the own save.
    let held = 0, answerAll;
    const answered = new Promise(done => { answerAll = done; });
    look = await loseSave("both ",async route => {
        held++;
        await answered;
        await route.continue();
    });
    await type("looks ");
    look();
    // Typing changes nothing about the notice, so its button is still there.
    await status.getByRole("button",{name:"상태 확인"}).click();
    await t.until(() => held >= 2,"two looks at the same time");
    answerAll();
    await t.until(async () => (await status.textContent()) === further,"the own save after two looks");
    await t.delay(500);
    assert.deepEqual(await conflicts(),[]);
    assert.equal(await status.textContent(),further);
    await page.unroute("**/api");
    await save.click();
    await status.getByText(confirmed).waitFor();
    // A change of another program is still one, also after a save whose answer was lost.
    look = await loseSave("mine again ",route => route.continue());
    writeFileSync(join(one,"c.txt"),"theirs\n");
    await type("more ");
    await page.keyboard.press("ControlOrMeta+s");
    look();
    await status.getByText(conflict).waitFor();
    assert.equal(readFileSync(join(one,"c.txt"),"utf8"),"theirs\n");
    await page.unroute("**/api");
    await action("keep").click();
    await status.getByText(confirmed).waitFor();
    assert.match(readFileSync(join(one,"c.txt"),"utf8"),/more /);
    console.log("PASS a save whose answer was lost is recognised and not called a change of somebody else");

    // While the page looks at the disk before a second save, `meanwhile` happens. What was in the editor at the save counts.
    const during = async (words, more, meanwhile) => {
        let arrive, release;
        const arrived = new Promise(done => { arrive = done; }), released = new Promise(done => { release = done; });
        const look = await loseSave(words,async route => {
            arrive();
            await released;
            await route.continue();
        });
        await type(more);
        await page.keyboard.press("ControlOrMeta+s");
        look();
        await arrived;
        await meanwhile();
        release();
    };
    const disk = () => readFileSync(join(one,"c.txt"),"utf8");
    const before = disk();
    await during("undone ","other ",async () => {
        // Back to what the page takes for saved.
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.insertText(before);
        writeFileSync(join(one,"c.txt"),"foreign\n");
    });
    await status.getByText(conflict).waitFor();
    assert.equal(disk(),"foreign\n","a save never replaces what another program wrote meanwhile");
    await page.unroute("**/api");
    await action("reread").click();
    await status.getByText("디스크 내용을 다시 읽었습니다.").waitFor();
    await during("kept ","wanted ",async () => {
        await page.keyboard.insertText("junk ");
        await at("a.txt").click();
        await page.locator("dialog").getByRole("button",{name:"변경을 버리고 열기"}).click();
        await page.locator('[data-panel="editor"] .file-bar').getByText("a.txt").waitFor();
    });
    await t.until(() => disk().includes("wanted "),"the text that the user saved");
    await t.delay(500);
    assert.doesNotMatch(disk(),/junk /);
    await page.unroute("**/api");
    await at("c.txt").click();
    await page.locator('[data-panel="editor"] .file-bar').getByText("c.txt").waitFor();
    console.log("PASS a save writes what the editor had then, not what is typed until the disk was asked");

    await type("pointer ");
    await save.click();
    await status.getByText(confirmed).waitFor();
    // The pointer is still on the button that the save has blocked. Its look is that of any blocked button.
    assert.equal(await save.getAttribute("aria-disabled"),"true");
    assert.equal(await save.evaluate(b => b.matches(":hover")),true);
    const [own,flat] = await save.evaluate(b => {
        const probe = b.parentElement.appendChild(document.createElement("i"));
        probe.style.background = "var(--chip)";
        const found = [b,probe].map(e => getComputedStyle(e).backgroundColor);
        probe.remove();
        return found;
    });
    assert.equal(own,flat);

    // A look at the disk is on its way while the user saves. Its late answer says nothing about the time after the save.
    const overlap = async (words, {answer, after}) => {
        let hold, release;
        const held = new Promise(done => { hold = done; }), released = new Promise(done => { release = done; });
        let first = true;
        await type(words);
        await page.route("**/api",async route => {
            const {action,known} = route.request().postDataJSON();
            if (action !== "fileRead" || !known || !first) return route.continue();
            first = false;
            hold();
            await released;
            await answer(route);
        });
        await held;
        await save.click();
        await status.getByText(confirmed).waitFor();
        if (after) await type(after);
        const wanted = await status.textContent();
        // Every text that appears from now on, also one that the next look replaces.
        await record();
        const looks = page.calls.filter(c => c === "fileRead").length;
        release();
        await t.until(() => page.calls.filter(c => c === "fileRead").length > looks,"another look follows at once",3000);
        await t.delay(500);
        assert.deepEqual(await page.evaluate(() => window.seen),[]);
        assert.equal(await status.textContent(),wanted);
        await page.unroute("**/api");
    };
    const forward = route => route.continue();
    await overlap("first ",{answer:forward});
    await overlap("second ",{answer:forward,after:"third "});
    await overlap("fourth ",{answer:route => route.fulfill({status:409,contentType:"application/json",
        body:JSON.stringify({code:"file-unreadable",message:"",kind:"state"})})});
    console.log("PASS a look at the disk that overlaps a save does not replace its result");

    // A long list stays where the user scrolled to while the focus is on a row in it.
    for (let n = 10; n < 100; n++) write(`long-${n}`);
    await t.until(async () => (await shown()).includes("long-99"),"the long list");
    const top = path => at(path).evaluate(b => b.getBoundingClientRect().top);
    await list.hover();
    await page.mouse.wheel(0,900);
    await t.until(() => list.evaluate(l => l.scrollTop > 800),"the scrolled list");
    const row = await list.evaluate(l => { const {top,height} = l.getBoundingClientRect(); return document.elementFromPoint(l.getBoundingClientRect().left + 40,top + height / 2).closest("[data-path]").dataset.path; });
    await at(row).focus();
    const place = await top(row);
    write("zz-made-later"); write("aa-made-later");
    await t.until(async () => (await shown()).includes("aa-made-later"),"the created files");
    assert(Math.abs(await top(row) - place) < 2,"the focused row stays where it was");
    rmSync(join(one,"long-10"));
    await t.until(async () => !(await shown()).includes("long-10"),"the removed file");
    assert(Math.abs(await top(row) - place) < 2,"the focused row stays where it was");
    assert.equal(await page.evaluate(() => document.activeElement.dataset.path),row);
    console.log("PASS the file list keeps its place while files appear and disappear");
});
