// Sessions in the browser: two projects, real shells, Korean composition, a killed browser,
// a replaced server, a second window, missing output, two pasted images, a dead terminal owner.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/web-local.cjs
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, center, below, alive } = require("./web-support.cjs");

sandbox(async t => {
    const one = t.folder("one"), two = t.folder("two");
    // Stands in for the Claude CLI: takes bracketed pastes and reads the image each one names.
    t.program("claude",`
const fs=require("node:fs"),crypto=require("node:crypto");let text="";
process.stdin.setRawMode(true);process.stdout.write("\\x1b[?2004hready\\r\\n");
process.stdin.on("data",d=>{text+=d;for(let m;(m=/\\x1b\\[200~([^\\x1b]*)\\x1b\\[201~/.exec(text));text=text.slice(m.index+m[0].length)){
 const path=m[1].trim().replace(/\\\\(.)/g,"$1");const h=crypto.createHash("sha256").update(fs.readFileSync(path)).digest("hex");
 fs.appendFileSync(process.env.HOME+"/images",(text.slice(0,m.index)?"["+text.slice(0,m.index)+"]":"")+h+"\\n");process.stdout.write("image "+h.slice(0,8)+"\\r\\n")}
 if(text&&!text.includes("\\x1b")){fs.appendFileSync(process.env.HOME+"/images","["+text+"]");text=""}});`);
    let server = await t.serve(one);
    let {browser,kill} = await t.browser();
    let context = await browser.newContext({viewport:{width:1360,height:860}});
    let page = await t.page(context,server.url,{search:"o"});
    const tree = page => page.evaluate(() => [...document.querySelectorAll(".tree .session")].map(b => [Number(b.getAttribute("aria-level") ?? 0),b.textContent]));
    const session = (page, title) => page.locator(".tree .session").filter({hasText:title}).first();

    // A second project by full path, then one shell per project and one more.
    await page.getByLabel("프로젝트 만들기").click();
    await page.locator("dialog [data-action=add-folder]").click();
    await page.locator("dialog input[name=path]").fill("relative/path");
    await page.locator("dialog .ui-problem").getByText(/전체 경로/).waitFor();
    assert.equal(await page.locator("dialog [data-action=use-folder]").isDisabled(),true);
    await page.locator("dialog input[name=path]").fill(two);
    await page.locator("dialog [data-action=use-folder]").click();
    assert.equal(await page.locator("dialog .project-name input").inputValue(),"two","the folder names the project");
    // The list shows the project before the answer that made it arrives. It is new all the same.
    const slowly = async route => {
        if (route.request().postDataJSON()?.action !== "projectOpen") return route.fallback();
        const response = await route.fetch();
        await page.locator(".tree .project button").getByText("two",{exact:true}).waitFor();
        await route.fulfill({response});
    };
    await page.route("**/api",slowly);
    await page.locator("dialog button[type=submit]").click();
    // The project shows its main conversation, without a dialog before it.
    await page.locator("dialog").waitFor({state:"detached"});
    await page.unroute("**/api",slowly);
    assert.equal(await page.getByText(/이미 추가한 폴더/).count(),0);
    await page.locator(".tree .project button[aria-current]").getByText("two",{exact:true}).waitFor();
    await t.start(page,"one");
    // This computer is the usual place. The dialog has said what it allows, and the screen has the room for the terminal.
    assert.equal(await page.locator(center + " .bar").isVisible(),false);
    await t.line(page,"export TAB=1; stty -echo; pwd");
    await t.sees(page,one);
    await t.start(page,"one");
    await t.line(page,"export TAB=2; stty -echo; pwd");
    await t.sees(page,one);
    await t.start(page,"two");
    await t.line(page,"export TAB=3; stty -echo; pwd");
    await t.sees(page,two);
    const {projects} = await server.api("projectList");
    const id = name => projects.find(p => p.name === name).id;
    const all = async () => [...(await server.api("sessionList",{project:id("one")})).sessions,...(await server.api("sessionList",{project:id("two")})).sessions];
    const [s1,s2,s3] = await all();
    const show = async (page, s) => { await t.show(page,s.id); await page.waitForFunction(k => document.querySelector(".tree [aria-current]")?.dataset.key === k,"s:" + s.id); };

    // Composition while output arrives, the tree is redrawn and a message appears.
    await show(page,s1);
    await t.line(page,"stty echo; (i=0; while [ $i -lt 30 ]; do echo tick$i; i=$((i+1)); sleep 0.05; done) &");
    await page.keyboard.insertText("printf '%s' '");
    await t.compose(page,["ㅎ","하"]);
    const other = await server.api("sessionStart",{project:id("one"),environment:"local",runtime:"shell",client:crypto.randomUUID(),requestId:crypto.randomUUID(),cols:80,rows:24,parent:s1.id});
    // It is a terminal of the first session, so it has no row. A new name draws the list again.
    await server.api("sessionRename",{project:id("one"),session:s2.id,title:"다시 그림"});
    await session(page,"다시 그림").waitFor();
    assert.equal(await page.locator(`.tree [data-key="s:${other.id}"]`).count(),0);
    await server.api("sessionRename",{project:id("one"),session:s2.id,title:""});
    await t.compose(page,["한","한그","한글"]);
    await t.commit(page,"한글");
    await t.delay(60);
    await t.line(page,"' > \"$HOME/ime1\"");
    await t.until(() => t.content("ime1") === "한글","composition next to output and messages");
    // Leaving the tab during a composition finishes it in the terminal where it began.
    await page.keyboard.insertText("printf '%s' '");
    await t.compose(page,["ㅈ","조","좋"]);
    await show(page,s2);
    await t.line(page,"echo in-$TAB");
    await t.sees(page,"in-2");
    assert(!(await t.screen(page)).includes("좋"));
    await show(page,s1);
    await t.line(page,"' > \"$HOME/ime2\"");
    await t.until(() => t.content("ime2") !== undefined,"unfinished composition");
    assert.equal(t.content("ime2"),"좋");
    console.log("PASS two projects, three shells, composition next to output, messages and a session change");

    // The tree shows who created what. The shell panel lists only shells of this session.
    assert.deepEqual((await tree(page)).map(([level]) => level).filter(Boolean),[2,2,2]);
    await page.locator('[data-tool="terminal"]').click();
    await page.locator(below + ` [data-session="${other.id}"]`).waitFor();
    assert.equal(await page.locator(below + " [data-session]").count(),1);
    await t.claim(page,below);
    await t.line(page,"echo below; pwd");
    await t.sees(page,"below",below);
    const upper = await page.locator(center).boundingBox(), lower = await page.locator(below).boundingBox();
    assert(lower.y >= upper.y + upper.height - 1,"shells open below the session");

    // Output of three shells while switching. Nothing appears in another terminal.
    for (const s of [s1,s2,s3]) { await show(page,s); await t.line(page,"seq 1 8000; printf 'done:%s\\n' \"$TAB\""); }
    for (let n = 0; n < 30; n++) { await show(page,[s1,s2,s3][n % 3]); await t.sees(page,"done:" + (n % 3 + 1)); }
    assert((await page.locator(".xterm").count()) <= 6);
    await page.setViewportSize({width:1130,height:735});
    await show(page,s3);
    await t.delay(400);
    await t.line(page,"stty size > \"$HOME/size\"");
    const [rows,cols] = (await t.until(() => t.content("size"),"size")).trim().split(" ").map(Number);
    const {sessions:[now3]} = await server.api("sessionList",{project:id("two")});
    assert.deepEqual([now3.rows,now3.cols],[rows,cols]);
    assert(cols > 40 && cols < 130);
    console.log("PASS 30 switches with 24000 lines, terminal follows the window:",cols + "x" + rows);

    // A second window watches, takes the input right and gives it back.
    const second = await t.page(await browser.newContext(),server.url + "#p/" + id("two") + "/" + s3.id,{search:"o"});
    await t.sees(second,"done:3");
    assert.equal(await second.locator(center + " .stage").getAttribute("data-owner"),"false");
    await second.keyboard.insertText("echo wrong > \"$HOME/wrong\"\n");
    await t.claim(second,center);
    await page.locator(center + " .stage[data-owner=false]").waitFor();
    await t.line(second,"echo from-second > \"$HOME/right\"");
    await t.until(() => t.content("right"),"second window types");
    await page.locator(center + " .term-screen:not([hidden]) textarea").focus();
    await t.line(page,"echo wrong > \"$HOME/wrong\"");
    await t.delay(300);
    assert.equal(t.content("wrong"),undefined);
    await t.claim(page,center);
    await t.line(page,"echo back > \"$HOME/back\"");
    await t.until(() => t.content("back"),"right returned");
    await second.close();
    console.log("PASS one window types, others watch");

    // The server is replaced while the page stays open. Input typed meanwhile is not sent later.
    await t.line(page,"i=0; while :; do i=$((i+1)); echo \"n$i;\"; sleep 0.05; done");
    await t.sees(page,"n10;");
    let before;
    const latest = async () => Number([...(await t.screen(page)).matchAll(/n(\d+);/g)].at(-1)?.[1] ?? 0);
    for (const signal of ["SIGTERM","SIGKILL"]) {
        const began = Date.now();
        before = server.url;
        await server.end(signal);
        const lost = page.locator(center + " .note .ui-notice",{has:page.getByText("서버 연결이 끊겼습니다",{exact:true})});
        await lost.getByText("프로그램은 아직 실행 중일 수 있습니다. 다시 연결되면 자동으로 확인하니 기다리세요.",{exact:true}).waitFor();
        await page.locator(center + " .term-screen:not([hidden]) textarea").focus();
        await page.keyboard.insertText("\x03echo late > \"$HOME/late\"\n");
        await page.locator(center + " .note").getByText(/입력을 보내지 않았습니다/).waitFor();
        await t.delay(300);
        server = await t.serve(one);
        assert.equal(new URL(server.url).port,new URL(before).port,"the next server keeps the port");
        assert.notEqual(server.url,before,"and gets a new private path");
        const seen = await latest();
        await t.until(async () => await latest() > seen + 20,"output after the change");
        assert.equal(page.url().split("#")[0],server.url,"an open page finds the next server");
        console.log("  " + signal + ": the open page continued after",Date.now() - began,"ms");
    }
    await page.locator(center + " .term-screen:not([hidden]) textarea").focus();
    // The shell drops what is typed while it still ends the earlier command.
    await t.until(async () => {
        await page.keyboard.press("Control+c");
        await t.line(page,"echo again > \"$HOME/again\"");
        for (const end = Date.now() + 2000; Date.now() < end; await new Promise(next => setTimeout(next,100))) if (t.content("again")) return true;
    },"input after the change");
    assert.equal(t.content("late"),undefined);
    const text = await page.evaluate(c => { const v = document.querySelector(c + " .term-screen:not([hidden])"); return v.dataset.missing; },center);
    assert.equal(text,undefined,"no output was missing");
    assert.equal((await server.api("sessionList",{project:id("two")})).sessions[0].pid,s3.pid);
    console.log("PASS server ended by SIGTERM and SIGKILL: same page, same shell, output continues, no late input");

    // More output than CCC keeps, while nobody watches.
    await page.locator(center + " .term-screen:not([hidden]) textarea").focus();
    await show(page,s2);
    await server.api("sessionClaim",{project:id("one"),id:s1.id,client:other.id});
    const {cursor} = await server.api("sessionRead",{project:id("one"),id:s1.id,client:other.id,after:0});
    assert(cursor > 0);
    await server.api("sessionInput",{project:id("one"),id:s1.id,client:other.id,data:"seq 1 90000; echo finished\r"});
    await t.until(async () => (await server.api("sessionRead",{project:id("one"),id:s1.id,client:other.id,after:0})).missing?.to > 200000,"output beyond the limit");
    await show(page,s1);
    await t.sees(page,"finished");
    assert(Number(await page.locator(center + " .term-screen:not([hidden])").getAttribute("data-missing")) > 100000);
    // Everything that a terminal keeps is there: the oldest rows follow each other, and nothing on the screen speaks of a gap.
    assert.equal(await page.locator(center + " .note",{hasText:"보관 한도"}).count(),0);
    // The other window typed last, and its terminal is higher than this one. The window that types has the whole of it on screen.
    await t.claim(page,center);
    await t.toTop(page,center);
    const oldest = await t.until(async () => { const found = (await t.screen(page)).split("\n").map(line => line.trim()).filter(line => /^8\d{4}$/.test(line)).map(Number); // While the bar is dragged the screen can still show a place on the way.
        return found.length > 10 && found[0] < 85200 && found; },"the oldest rows");
    assert(oldest.every((n,i) => n === oldest[0] + i),"oldest rows: " + oldest[0] + " to " + oldest.at(-1));
    console.log("PASS more output than is kept: the screen and the last 5000 rows are whole, the missing range is known");

    // The browser dies. Nothing is typed twice and no shell is started by coming back.
    const count = (await all()).length;
    await kill();
    await t.delay(300);
    ({browser,kill} = await t.browser());
    context = await browser.newContext({viewport:{width:1360,height:860}});
    page = await t.page(context,server.url + "#p/" + id("two") + "/" + s3.id,{search:"o"});
    await t.until(async () => await latest() > 30,"earlier output");
    await t.claim(page,center);
    await t.line(page,"echo survived-$TAB > \"$HOME/survived\"");
    await t.until(() => t.content("survived") === "survived-3\n","shell after the browser died");
    assert.equal((await all()).length,count);
    console.log("PASS browser killed and opened again");

    // Two different images in a row, with text between and after them.
    await t.start(page,"one","claude");
    await t.sees(page,"ready");
    const png = n => Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),Buffer.alloc(400000,n)]);
    await page.locator(center + " .term-screen:not([hidden]) textarea").focus();
    await page.evaluate(async ([a,b]) => {
        const paste = data => { const files = new DataTransfer(); files.items.add(new File([Uint8Array.from(atob(data),c => c.charCodeAt(0))],"image.png",{type:"image/png"}));
            document.activeElement.dispatchEvent(new ClipboardEvent("paste",{clipboardData:files,bubbles:true,cancelable:true})); };
        paste(a); paste(b);
    },[png(1).toString("base64"),png(2).toString("base64")]);
    await page.keyboard.insertText("설명");
    const hash = n => createHash("sha256").update(png(n)).digest("hex");
    await t.until(() => t.content("images")?.includes("설명"),"images");
    assert.equal(t.content("images"),hash(1) + "\n" + hash(2) + "\n[설명]");
    console.log("PASS two pasted images arrive in order, then the text");

    // Stop with a question, archive, and children that stay in place.
    await show(page,s1);
    await t.endNow(server,s1.project,s1.id);
    // It is kept until it is removed.
    const remove = t.inMenu(page,"stop");
    await t.until(async () => await remove.textContent() === "제거","the menu removes now");
    await remove.click();
    await page.locator("dialog").getByRole("button",{name:"제거",exact:true}).click();
    // Without its session nothing leads to the terminal, so it is listed.
    await page.locator(`.tree [data-key="s:${other.id}"]`).waitFor();
    assert(!alive(s1.pid) && alive(other.pid),"the child outlives its creator");
    await show(page,s2);
    await t.inMenu(page,"archive").click();
    // A search still finds it, below its own heading.
    await t.search(page,"");
    await page.locator(`.tree [data-key="s:${s2.id}"]`).waitFor({state:"detached"});
    await t.search(page,"o");
    await page.locator(".ui-toast").getByRole("button",{name:"보관한 대화 보기"}).click();
    await page.locator(`.put-list [data-session="${s2.id}"]`).click();
    assert(alive(s2.pid),"archiving ends nothing");

    // The process that holds the terminals dies.
    await show(page,s3);
    process.kill(t.ownerPid(),"SIGKILL");
    await page.locator(center + " .note").getByText(/연결 유실/).waitFor();
    await session(page,"연결 유실").waitFor();
    assert.equal(await page.locator(center + " [data-action=claim]").isVisible(),false);
    await t.delay(400);
    assert(!alive(t.ownerPid()),"looking starts nothing");
    console.log("PASS stop, archive and a lost terminal owner");
    writeFileSync(join(t.home,"finished"),"");
});
