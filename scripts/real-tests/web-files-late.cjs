// A save belongs to its file: what becomes of it is told also after the file, its panel or its project was left. Real page, server and
// files in a temporary HOME. Every part runs, also after another one failed.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/web-files-late.cjs
// Env: SHOTS (folder for pictures), ONLY (a part of the names).
const { pickFrom } = require("./pick.cjs");
const assert = require("node:assert/strict");
const { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox } = require("./web-support.cjs");

sandbox(async t => {
    const one = t.folder("one"), two = t.folder("two"), at = (name, folder = one) => join(folder,name);
    const disk = (name, folder) => readFileSync(at(name,folder),"utf8");
    mkdirSync(at("locked"));
    const server = await t.serve(one);
    await server.api("projectOpen",{path:two});
    await server.api("projectOpen",{path:t.folder("three")});
    const project = async name => (await server.api("projectList")).projects.find(p => p.name === name);
    const {projects} = await server.api("projectList"), id = name => projects.find(p => p.name === name).id;
    // A project with two folders.
    const copy = t.folder("three-copy");
    await server.api("checkoutConnect",{project:id("three"),path:copy});
    const {browser} = await t.browser();
    const page = await t.page(await browser.newContext({viewport:{width:1360,height:860}}),server.url);
    const editor = page.locator('[data-panel="editor"]'), status = editor.locator(".file-status:not([hidden])"), dialog = page.locator("dialog");
    const text = page.locator(".document:not([hidden]) .cm-content"), save = page.locator('[data-action="save"]');
    const toasts = page.locator(".ui-toast"), confirmed = "저장하고 디스크 내용을 확인했습니다.";
    const shot = name => process.env.SHOTS ? page.screenshot({path:join(process.env.SHOTS,"files-" + name + ".png")}) : undefined;
    const select = async name => {
        await page.locator(`.tree [data-key="p:${id(name)}"]`).click();
        await page.locator(".tree .project button[aria-current]").getByText(name,{exact:true}).waitFor();
    };
    const choose = path => page.locator(`.file-list [data-path="${path}"]`).click();
    const opened = path => editor.locator(".file-bar").getByText(path).waitFor();
    async function open(path) {
        await choose(path);
        await opened(path);
    }
    async function type(words) {
        await text.click();
        await page.keyboard.insertText(words);
    }
    async function all(words) {
        await text.click();
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.insertText(words);
    }
    /** Holds the next request of this kind until `release` is called, which may cut it. */
    async function hold(wanted) {
        let release, used = false;
        const released = new Promise(done => { release = done; });
        const arrived = new Promise(done => {
            void page.route("**/api",async route => {
                if (used || !wanted(route.request().postDataJSON())) return route.fallback();
                used = true;
                done();
                if (await released === "cut") await route.abort("connectionreset");
                else await route.fallback();
            });
        });
        return {arrived,release};
    }
    const writing = ({action}) => action === "fileWrite";
    /** Opening a file, not the regular look at the open one. */
    const reading = ({action,known}) => action === "fileRead" && !known;
    /** Leaves the file that is being saved for another one. */
    async function leave(path) {
        await choose(path);
        await dialog.getByText("아직 저장하고 있습니다",{exact:false}).waitFor();
        await shot("question");
        await dialog.getByRole("button",{name:"변경을 버리고 열기"}).click();
        await opened(path);
    }
    /** To the editor of the first project. */
    async function back() {
        await select("one");
        await page.locator('.dv-default-tab[data-tab="editor"]').click();
    }
    const parts = {
        "a conflict of a save is told after its file was left": async () => {
            await open("a.txt");
            await type("mine ");
            const {arrived,release} = await hold(writing);
            await save.click();
            await arrived;
            await type("junk ");
            await leave("b.txt");
            writeFileSync(at("a.txt"),"theirs\n");
            release();
            const told = toasts.filter({hasText:"a.txt"});
            await told.getByText("다른 프로그램이 이 파일을 먼저 바꿔서",{exact:false}).waitFor();
            await shot("told");
            assert.equal(await toasts.count(),1);
            assert.equal(disk("a.txt"),"theirs\n");
            assert.doesNotMatch(await status.textContent(),/다른 프로그램/,"the open file has no conflict");
        },
        "a refused save is told after its file was left": async () => {
            await page.locator('.file-list [data-path="locked"]').click();
            await open("locked/c.txt");
            await type("mine ");
            const {arrived,release} = await hold(writing);
            await save.click();
            await arrived;
            await leave("b.txt");
            chmodSync(at("locked"),0o555);
            try {
                release();
                await toasts.filter({hasText:"locked/c.txt"}).getByText("폴더에 쓸 수 없어",{exact:false}).waitFor();
            } finally { chmodSync(at("locked"),0o755); }
        },
        "a save that nobody confirmed is told after its file was left": async () => {
            await open("a.txt");
            await type("mine ");
            const {arrived,release} = await hold(writing);
            await save.click();
            await arrived;
            await leave("b.txt");
            release("cut");
            await toasts.filter({hasText:"a.txt"}).getByText("확인하지 못했습니다",{exact:false}).first().waitFor();
        },
        "a save that went well after its file was left says nothing": async () => {
            await open("a.txt");
            await type("wanted ");
            const {arrived,release} = await hold(writing);
            await save.click();
            await arrived;
            await type("junk ");
            await leave("b.txt");
            release();
            await t.until(() => disk("a.txt").includes("wanted "),"the save");
            await t.delay(500);
            assert.doesNotMatch(disk("a.txt"),/junk/);
            assert.equal(await toasts.count(),0);
        },
        "a file that was deleted unseen is not given up without a question": async () => {
            await open("a.txt");
            rmSync(at("a.txt"));
            await choose("b.txt");
            await dialog.getByText("파일이 디스크에 없습니다",{exact:false}).waitFor();
            await dialog.getByRole("button",{name:"취소"}).click();
            await editor.locator('[data-action="recreate"]').click();
            await t.until(() => existsSync(at("a.txt")),"the file is there again");
            assert.equal(disk("a.txt"),"a.txt\n");
        },
        "a save goes on and is told after the editor was closed": async () => {
            await open("a.txt");
            const close = async () => {
                await page.locator('.dv-default-tab[data-tab="editor"] button').click();
                await dialog.getByRole("button",{name:"변경을 버리고 닫기"}).click();
                await editor.waitFor({state:"detached"});
            };
            await type("closed ");
            let held = await hold(writing);
            await save.click();
            await held.arrived;
            await close();
            held.release();
            await t.until(() => disk("a.txt").includes("closed "),"the save of the closed editor");
            await open("a.txt");
            await type("again ");
            held = await hold(writing);
            await save.click();
            await held.arrived;
            await close();
            writeFileSync(at("a.txt"),"theirs\n");
            held.release();
            await toasts.filter({hasText:"a.txt"}).getByText("다른 프로그램이 이 파일을 먼저 바꿔서",{exact:false}).waitFor();
            // A closed editor asks nothing any more.
            await t.delay(500);
            const reads = page.calls.filter(c => c === "fileRead").length;
            await t.delay(4500);
            assert.equal(page.calls.filter(c => c === "fileRead").length,reads);
        },
        "a file stays with its project while its save runs, also if its text was taken back": async () => {
            await open("a.txt");
            const before = disk("a.txt");
            await type("mine ");
            const {arrived,release} = await hold(writing);
            await save.click();
            await arrived;
            await all(before);
            await select("two");
            writeFileSync(at("a.txt"),"theirs\n");
            release();
            const told = toasts.filter({hasText:"a.txt (프로젝트 one)"});
            await told.getByText("에디터에 그대로 있습니다",{exact:false}).waitFor();
            await shot("other-project");
            await back();
            await opened("a.txt");
            await t.until(async () => /다른 프로그램|theirs/.test(await editor.textContent()),"what became of the file");
        },
        "a file that is still being read is not called missing": async () => {
            const {arrived,release} = await hold(reading);
            await choose("a.txt");
            await arrived;
            await editor.getByText("파일을 여는 중").waitFor();
            assert.equal(await editor.getByText("열린 파일이 없습니다").isVisible(),false);
            await shot("opening");
            release();
            await opened("a.txt");
            assert.equal(await editor.getByText("파일을 여는 중").isVisible(),false);
        },
        "a file of another folder that is still being read is not called missing": async () => {
            writeFileSync(at("y.txt",copy),"y\n");
            await select("three");
            if (!await page.locator(".file-list").isVisible()) await page.locator('[data-tool="files"]').click();
            const copies = page.locator('[data-panel="files"]').getByLabel("작업 사본"), {checkouts} = await project("three");
            await pickFrom(copies,checkouts.find(c => c.path === copy).id);
            await page.locator('.file-list [data-path="y.txt"]').waitFor();
            const {arrived,release} = await hold(reading);
            await choose("y.txt");
            await arrived;
            // The words come below the grey lines when it takes longer than usual.
            await editor.getByText("파일을 여는 중").waitFor({timeout:15000});
            assert.equal(await editor.getByText("열린 파일이 없습니다").isVisible(),false);
            release();
            await opened("y.txt");
        },
        "going back to the open file ends the wait for another one": async () => {
            await open("a.txt");
            const {arrived,release} = await hold(reading);
            await choose("b.txt");
            await arrived;
            await choose("a.txt");
            await select("two");
            await back();
            release();
            await editor.getByText("열린 파일이 없습니다").waitFor({timeout:3000});
            assert.equal(await editor.getByText("파일을 여는 중").isVisible(),false);
        },
        "a slow save does not hold up a file of another project": async () => {
            await open("a.txt");
            await type("slow ");
            const {arrived,release} = await hold(writing);
            await save.click();
            await arrived;
            await select("two");
            await open("z.txt");
            await type("quick ");
            await save.click();
            await t.until(() => disk("z.txt",two).includes("quick "),"the save of the other project",2000);
            assert.doesNotMatch(disk("a.txt"),/slow/);
            await status.getByText(confirmed).waitFor();
            release();
            await t.until(() => disk("a.txt").includes("slow "),"the slow save");
            await back();
            await status.getByText(confirmed).waitFor();
        },
        "what is typed while the disk is read again is not replaced": async () => {
            await open("a.txt");
            await type("mine ");
            writeFileSync(at("a.txt"),"theirs\n");
            const reread = status.locator('[data-action="reread"]');
            await reread.waitFor();
            const {arrived,release} = await hold(reading);
            await reread.click();
            await arrived;
            await type("later ");
            release();
            await t.delay(500);
            assert.match(await text.innerText(),/later /);
            await reread.click();
            await status.getByText("디스크 내용을 다시 읽었습니다.").waitFor();
            assert.match(await text.innerText(),/theirs/);
        },
    };
    const failed = [];
    for (const [name,part] of Object.entries(parts).filter(([name]) => name.includes(process.env.ONLY ?? ""))) {
        await page.unrouteAll({behavior:"ignoreErrors"});
        for (const file of ["a.txt","b.txt","locked/c.txt"]) writeFileSync(at(file),file + "\n");
        writeFileSync(at("z.txt",two),"z\n");
        // A new page, so that what one part left behind does not decide about the next one.
        await page.goto("about:blank");
        await page.goto(server.url);
        await select("one");
        if (!await page.locator(".file-list").isVisible()) await page.locator('[data-tool="files"]').click();
        await page.locator('.file-list [data-path="b.txt"]').waitFor();
        try { await part(); console.log("ok   " + name); }
        catch (error) {
            failed.push(name);
            await shot("failed-" + failed.length);
            console.log("FAIL " + name + ": " + error.message.split("\n").slice(0,4).join(" "));
        }
    }
    assert.deepEqual(failed,[]);
    console.log("PASS saves and answers that end after their file was left");
});
