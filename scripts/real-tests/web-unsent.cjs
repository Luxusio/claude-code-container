// What was typed and not sent outlives a browser that ends without a word, in the place where it was typed, and only there. A sent text
// is gone, a second page neither shows nor overwrites what the first one is typing, and another key reads nothing.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/web-unsent.cjs
const assert = require("node:assert/strict");
const { chromium } = require(process.env.PW ?? "playwright-core");
const { execFileSync, spawnSync } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox } = require("./web-support.cjs");

/** The one that is open, so that none stays when a check fails. */
let context;
/** A Claude that takes messages as scripts/claude-link does, and answers each in its conversation file. */
const listener = `
const fs = require("node:fs"), path = require("node:path"), {randomUUID} = require("node:crypto"), {execFile} = require("node:child_process"), args = process.argv.slice(2);
const {CCC_AGENT_URL:url,CCC_AGENT_KEY:key,HOME} = process.env, at = args.indexOf("--session-id"), id = at < 0 ? randomUUID() : args[at + 1], file = path.join(HOME,".claude/projects/some-folder",id + ".jsonl");
const settings = JSON.parse(args[args.indexOf("--settings") + 1]), pause = ms => new Promise(done => setTimeout(done,ms));
const post = (to, body) => fetch(url + to,{method:"POST",headers:{Authorization:"Bearer " + key},body:JSON.stringify(body)});
const hook = command => new Promise(done => { const child = execFile("/bin/sh",["-c",command],() => done()); child.stdin.on("error",() => {}); child.stdin.end(JSON.stringify({session_id:id,hook_event_name:"UserPromptSubmit"})); });
const line = (type, content) => fs.appendFileSync(file,JSON.stringify({type,uuid:randomUUID(),timestamp:new Date().toISOString(),sessionId:id,cwd:process.cwd(),message:{role:type,content}}) + "\\n");
fs.mkdirSync(path.dirname(file),{recursive:true});
async function answer(text, ids) {
    line("user",text);
    for (const group of settings.hooks.UserPromptSubmit) for (const one of group.hooks) await hook(one.command);
    if (ids) await post("/link/entered",{ids});
    line("assistant",[{type:"text",text:"답: " + text}]);
    await post("/link/ended",{answer:"",reason:"answer"});
}
// The first words come with the start of the program.
answer(args.at(-1)).then(async () => { for (;;) {
    let order = {op:"none"};
    try { order = await (await post("/link/next",{busy:false})).json(); } catch { await pause(200); }
    if (order.op === "prompt") await answer(order.text,order.ids);
    await pause(20);
} });
`;
sandbox(async t => { try {
    t.program("claude","setInterval(() => {},1000);");
    const folder = t.folder("one"), git = (...args) => execFileSync("git",["-c","user.name=a","-c","user.email=a@example.org",...args],{cwd:folder});
    git("init","-q");
    writeFileSync(join(folder,"a.txt"),"첫 줄\n");
    git("add",".");
    git("commit","-qm","처음");
    writeFileSync(join(folder,"a.txt"),"첫 줄\n둘째 줄\n");
    const server = await t.serve(folder), two = (await server.api("projectOpen",{path:t.folder("two")})).id;
    await server.allowGit();
    const one = (await server.api("projectList")).projects.find(p => p.name === "one").id, profile = join(t.home,"browser");
    const open = () => chromium.launchPersistentContext(profile,{executablePath:process.env.BIN,headless:true,viewport:{width:1300,height:850}});
    const field = page => page.locator(".thread-main .talk-write textarea");
    const at = async (context, project) => {
        const page = await t.page(context,server.url + "#p/" + project);
        await field(page).waitFor();
        return page;
    };
    const value = page => field(page).inputValue(), go = async (page, project) => { await page.evaluate(id => { location.hash = "#p/" + id; },project); await t.delay(400); };
    const shows = (page, text) => t.until(async () => await value(page) === text,"the words: " + text);
    /** Ends every process of the browser at once, like a crash. */
    const crash = async context => {
        execFileSync("pkill",["-KILL","-f","--","--user-data-dir=" + profile]);
        await context.close().catch(() => undefined);
        await t.delay(300);
        execFileSync("rm",["-f",...["SingletonLock","SingletonSocket","SingletonCookie"].map(name => join(profile,name))]);
    };

    context = await open();
    let page = await at(context,one);
    await field(page).pressSequentially("아직 보내지 않은 말");
    await t.delay(700);
    const second = await at(context,one);
    assert.equal(await value(second),"","the other page is still typing it");
    await field(second).fill("두 번째 창의 말");
    await go(page,two);
    await field(page).fill("다른 프로젝트의 말");
    await t.delay(900);
    await crash(context);

    context = await open();
    page = await at(context,one);
    // Each window gets what was written where it is now, whichever was opened first.
    const beside = await at(context,two);
    await shows(page,"아직 보내지 않은 말\n\n두 번째 창의 말");
    await shows(beside,"다른 프로젝트의 말");
    await beside.close();
    await t.delay(300);
    await page.reload();
    await go(page,two);
    await shows(page,"다른 프로젝트의 말");
    console.log("PASS what was typed is there after a crash, in its place, also from two pages");

    const raw = await page.evaluate(async () => {
        const db = await new Promise(done => { const asked = indexedDB.open("ccc-words"); asked.onsuccess = () => done(asked.result); });
        const rows = await new Promise(done => { const asked = db.transaction("words").objectStore("words").getAll(); asked.onsuccess = () => done(asked.result); });
        db.close();
        return rows.map(r => Object.keys(r).sort().join() + new TextDecoder().decode(r.sealed)).join();
    });
    assert(raw.includes("sealed") && !raw.includes("프로젝트"),"another program on this port could read it");
    // Whoever left it as it was isn't asked before they leave.
    let asked = 0;
    page.on("dialog",d => { asked++; void d.accept(); });
    await page.reload();
    await field(page).waitFor();
    await shows(page,"다른 프로젝트의 말");
    assert.equal(asked,0);
    console.log("PASS it is sealed, and a reload keeps it without a question");

    await field(page).fill("");
    await go(page,one);
    await field(page).fill("보낼 말");
    await t.delay(700);
    await field(page).press("Enter");
    // There is no container here, so it is still on its way, and says what that takes.
    await page.locator(".thread-main .talk-note").getByText("대화를 시작하는 중입니다").waitFor();
    await page.locator(".thread-main .talk-bubble").getByText("보낼 말").waitFor();
    await t.delay(400);
    await crash(context);
    context = await open();
    page = await at(context,one);
    await page.getByRole("button",{name:"다시 보내기"}).waitFor();
    assert.equal(await value(page),"","it is a message, not a draft again");
    await server.api("environmentChoose",{choice:{environment:"local",profile:"default"}});
    // The same message is still tried by the server for some seconds, and then can be sent once more.
    await t.until(async () => {
        // Without a container the page asks whether it may run on this computer.
        for (const name of ["다시 보내기","이 컴퓨터에서 실행"]) {
            const next = page.getByRole("button",{name});
            if (await next.count()) await next.first().click();
        }
        await t.delay(500);
        return (await server.api("sessionList",{project:one})).sessions.length > 0;
    },"the session of the message");
    await t.delay(1500);
    await crash(context);
    context = await open();
    page = await at(context,one);
    await t.delay(1000);
    assert.equal(await value(page),"","it was sent");
    await go(page,two);
    await t.delay(500);
    assert.equal(await value(page),"","it was deleted");
    assert.equal(await page.getByRole("button",{name:"다시 보내기"}).count(),0);
    console.log("PASS a message that was on its way can be sent again, and what was sent or deleted does not come back");

    // Words that came back are sent like any others: they stay in sight, and so does the answer. On the page of the session, because there the
    // conversation is being read before the words come back.
    t.program("claude",listener);
    await field(page).fill("첫 질문");
    await field(page).press("Enter");
    const [{id:talking}] = await t.until(async () => { const {sessions} = await server.api("sessionList",{project:two}); return sessions.length && sessions; },"the session of the question");
    const inSession = async () => {
        const shown = await t.page(context,server.url + "#p/" + two + "/" + talking), log = shown.locator(".term .talk-log"), words = shown.locator(".term .talk-write textarea");
        await log.getByText("답: 첫 질문",{exact:true}).waitFor();
        return {log,words};
    };
    let talk = await inSession();
    await talk.words.fill("다음 질문");
    await t.delay(700);
    await crash(context);
    context = await open();
    talk = await inSession();
    await t.until(async () => await talk.words.inputValue() === "다음 질문","the words in the session");
    await talk.words.press("Enter");
    await talk.log.getByText("답: 다음 질문",{exact:true}).waitFor();
    assert.equal(await talk.log.locator(".talk-bubble").getByText("다음 질문",{exact:true}).count(),1);
    page = await at(context,two);
    console.log("PASS what came back can be sent, and its answer appears");

    // The same for what is written in Git: the message of a commit, and a remark on a line that is not even finished.
    const work = async () => {
        await page.locator('[data-tool="git"]').click();
        const git = page.locator('[data-panel="git"]');
        await git.getByRole("tab",{name:"변경"}).click();
        await git.locator(".git-commit textarea").waitFor();
        return {message:git.locator(".git-commit textarea"),remark:git.locator(".git-remark textarea"),git};
    };
    await go(page,one);
    await t.delay(500);
    let now = await work();
    await now.message.fill("배송비 규칙 고침");
    await now.git.getByRole("tab",{name:"기록"}).click();
    await now.git.locator(".git-graph .git-row",{hasText:"처음"}).first().click();
    await now.git.locator(".git-chosen .git-row",{hasText:"a.txt"}).first().click();
    await now.git.locator(".git-code .cell",{hasText:"첫 줄"}).first().locator(".gutter").click();
    await now.remark.fill("이 줄은 빼 주세요");
    await t.delay(700);
    await crash(context);
    context = await open();
    page = await at(context,one);
    now = await work();
    await t.until(async () => await now.message.inputValue() === "배송비 규칙 고침","the message of the commit");
    await t.until(async () => await now.remark.isVisible() && await now.remark.inputValue() === "이 줄은 빼 주세요","the remark");
    await now.git.getByRole("button",{name:"의견 추가"}).click();
    await now.git.locator(".git-remark-text").getByText("이 줄은 빼 주세요").waitFor();
    await page.locator('[data-tool="git"]').click();
    console.log("PASS the message of a commit and a remark on a line come back too");

    // What was typed for a conflict is in the file as soon as that is shown, and two windows lose nothing to each other.
    const own = (...args) => ["-c","user.name=a","-c","user.email=a@example.org",...args], three = t.folder("three"), inThree = (...args) => spawnSync("git",own(...args),{cwd:three,encoding:"utf8"});
    const lines = middle => writeFileSync(join(three,"c.txt"),"x\n" + middle + "\nz\n");
    inThree("init","-qb","main"); lines("y"); inThree("add","."); inThree("commit","-qm","a");
    inThree("switch","-qc","side"); lines("SIDE"); inThree("commit","-qam","b");
    inThree("switch","-q","main"); lines("MAIN"); inThree("commit","-qam","c"); inThree("merge","side");
    const third = (await server.api("projectOpen",{path:three})).id;
    const conflict = async page => {
        const git = page.locator('[data-panel="git"]');
        if (!await git.isVisible()) await page.locator('[data-tool="git"]').click();
        await git.getByRole("tab",{name:"변경"}).click();
        await git.locator(".git-row",{hasText:"c.txt"}).first().click();
        const text = git.locator(".git-conflict textarea");
        await text.waitFor();
        return {text,git};
    };
    page = await at(context,third);
    const other = await at(context,third);
    await (await conflict(page)).text.fill("x\nby hand\nz\n");
    await t.delay(300);
    await (await conflict(other)).text.fill("x\nin the other window\nz\n");
    await t.delay(700);
    await crash(context);
    context = await open();
    page = await at(context,third);
    let solved = await conflict(page);
    await t.until(async () => await solved.text.inputValue() === "x\nin the other window\nz\n","what was typed last for the conflict");
    await solved.git.getByText("by hand").waitFor();
    await t.delay(500);
    await page.reload();
    solved = await conflict(page);
    await t.until(async () => await solved.text.inputValue() === "x\nin the other window\nz\n","the same after one more reload");
    await page.close();
    page = await at(context,one);
    console.log("PASS what was typed for a conflict comes back into the file, and that of a second window beside it");

    // The tip of a project does not come back over the conversation while the pointer rests after a click.
    const tip = page.locator(".ui-tip:popover-open"), row = page.locator(".tree .project button").filter({hasText:"one"}).first();
    await row.hover();
    await tip.waitFor();
    await page.mouse.down();
    await page.mouse.up();
    await t.delay(1500);
    assert.equal(await tip.count(),0);
    await page.mouse.move(700,500);
    await row.hover();
    await tip.waitFor();
    console.log("PASS a click closes the tip until the pointer comes again");

    // After an update a line stands beside a button. Both can be read.
    const whole = await page.evaluate(() => {
        const line = document.getElementById("status"), button = [...document.querySelectorAll("body>footer button")].find(b => b.textContent.includes("새 버전"));
        button.hidden = false;
        line.textContent = "CCC 서버에 다시 연결했습니다.";
        return line.clientWidth > 0 && line.scrollWidth <= line.clientWidth && button.scrollWidth <= button.clientWidth;
    });
    assert(whole,"the line beside the button is cut");
    console.log("PASS the line at the bottom is whole beside the button for a new version");
} finally { await context?.close().catch(() => undefined); } });
