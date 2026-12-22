// What goes wrong around a session: another program on the port of a stopped server, a reload, late and lost
// answers, covered terminals, dangerous text from the clipboard, files that two programs change.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/web-faults.cjs
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, center, below, staysOpen } = require("./web-support.cjs");

/** Another program that took the port. It answers everything and wants its script to run. */
async function stranger(origin) {
    const seen = [], sockets = new Set();
    const server = createServer((req,res) => {
        seen.push(req.method + " " + req.url);
        const [type,body] = req.url.endsWith(".js") ? ["text/javascript","document.title='STRANGER';export const mount=()=>({setVisible(){},dispose(){}})"]
            : req.method === "GET" ? ["text/html","<title>STRANGER</title>"] : ["application/json",'{"sealed":"' + "A".repeat(200) + '"}'];
        res.writeHead(200,{"Content-Type":type,"Cache-Control":"no-store"}).end(body);
    });
    server.on("connection",s => { s.unref(); sockets.add(s); s.on("close",() => sockets.delete(s)); });
    await new Promise((done,failed) => { server.once("error",failed); server.listen(new URL(origin).port,"127.0.0.1",done); });
    // A failed check must end although nobody calls `end`.
    server.unref();
    return {seen,end:() => new Promise(done => { server.close(done); for (const s of sockets) s.destroy(); })};
}

sandbox(async t => {
    const one = t.folder("one"), two = t.folder("two");
    for (const name of ["a.txt","b.txt"]) writeFileSync(join(one,name),"one " + name + "\n");
    writeFileSync(join(two,"c.txt"),"two c.txt\n");
    writeFileSync(join(one,"mixed.txt"),"l1\nl2\nl3\r\nl4\rx\n");
    // Stands in for the docker CLI. It knows no container and notes what it was asked.
    t.program("docker",`const a=process.argv.slice(2);require("node:fs").appendFileSync(process.env.HOME+"/docker.log",a.join(" ")+"\\n");
if(a[0]==="--version"){console.log("Docker version 27.0.0")}else if(a.join(" ").includes("context inspect")){console.log(JSON.stringify({Name:"default",Endpoints:{docker:{Host:"unix:///none"}}}))}else{console.error("Error: No such container");process.exit(1)}`);
    let server = await t.serve(one);
    await server.api("projectOpen",{path:two});
    const {projects} = await server.api("projectList");
    const id = name => projects.find(p => p.name === name).id;
    const {browser} = await t.browser();
    const context = await browser.newContext({viewport:{width:1360,height:860}});
    const page = await t.page(context,server.url), l = s => page.locator(s);
    const sessions = async name => (await server.api("sessionList",{project:id(name)})).sessions;
    const show = async s => { await l(`.tree [data-key="s:${s.id}"]`).click(); await page.waitForFunction(k => document.querySelector(".tree [aria-current]")?.dataset.key === k,"s:" + s.id); };
    const file = async name => { await l(`.file-list [data-path="${name}"]`).click(); };
    const shown = name => t.until(async () => (await l("[data-panel=editor] .file-bar strong").textContent()).replace("● ","") === name,"the editor shows " + name);
    const text = () => page.evaluate(() => document.querySelector(".document:not([hidden]) .cm-content")?.cmTile?.view.state.doc.toString() ?? document.querySelector(".document:not([hidden]) .cm-content")?.innerText);

    // The first click on a file works also while a session covers the editor.
    await t.start(page,"one"); await t.start(page,"one"); await t.start(page,"two");
    const [s1,s2] = await sessions("one"), [s3] = await sessions("two");
    await show(s1);
    await l('[data-tool="files"]').click();
    await file("a.txt"); await shown("a.txt");
    // Covered first, so the editor learns about the next session only when the file brings it back.
    const cover = () => l('.dv-default-tab[data-tab="session"]').click();
    await cover(); await show(s2);
    await file("b.txt"); await shown("b.txt");
    await cover(); await show(s3);
    await file("c.txt"); await shown("c.txt");
    await show(s1); await show(s3);
    await file("c.txt"); await shown("c.txt");
    await cover(); await show(s1);
    await file("a.txt"); await shown("a.txt");
    console.log("PASS the first click opens a file after other sessions and projects");

    // Undone here, changed outside: the decision to overwrite writes, or nothing is forgotten.
    const disk = name => readFileSync(join(one,name),"utf8");
    await l(".document:not([hidden]) .cm-content").click();
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.insertText("Z");
    writeFileSync(join(one,"a.txt"),"OUTSIDE\n");
    await l(".file-status").getByText(/다른 프로그램이/).waitFor();
    await page.keyboard.press("Backspace");
    await l('[data-action="keep"]').click();
    await t.until(() => disk("a.txt") === "one a.txt\n","overwriting really writes");
    await l(".file-status").getByText(/디스크 내용을 확인/).waitFor();
    // Lines that nobody touched keep their ends.
    await file("mixed.txt"); await shown("mixed.txt");
    await l(".file-status").getByText(/줄 끝 문자가 섞인/).waitFor();
    await l(".document:not([hidden]) .cm-content").click();
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.insertText("X");
    await page.keyboard.press("ControlOrMeta+s");
    await l(".file-status").getByText(/디스크 내용을 확인/).waitFor();
    assert.equal(disk("mixed.txt"),"Xl1\nl2\nl3\r\nl4\rx\n");
    console.log("PASS overwriting after undo, mixed line ends");

    // Two working copies of one project. A slow answer belongs to the session that was open when the user clicked.
    const second = t.folder("two-b");
    writeFileSync(join(second,"c.txt"),"copy c.txt\n");
    writeFileSync(join(second,"d.txt"),"copy d.txt\n");
    const {checkouts} = await server.api("checkoutConnect",{project:id("two"),path:second});
    const s4 = await server.api("sessionStart",{project:id("two"),checkout:checkouts[1].id,environment:"local",runtime:"shell",client:crypto.randomUUID(),requestId:crypto.randomUUID(),cols:80,rows:24});
    await l(`.tree [data-key="s:${s4.id}"]`).waitFor();
    const reads = [];
    await page.route("**/api",async route => { if (reads.hold && route.request().postDataJSON().action === "fileRead") await new Promise(done => reads.push(done)); await route.continue(); });
    const slow = async click => { reads.hold = true; await click(); await t.until(() => reads.length,"a file is read"); reads.hold = false; };
    const arrive = async () => { for (const done of reads.splice(0)) done(); await t.delay(600); };
    const bar = () => l("[data-panel=editor] .file-bar small").textContent(), editor = () => l('.dv-default-tab[data-tab="editor"]').click();
    await show(s4);
    await file("d.txt"); await shown("d.txt");
    assert.equal(await bar(),"two-b");
    await show(s3);
    await slow(() => file("c.txt"));
    await show(s4); await editor();
    await arrive();
    await shown("에디터"); // nothing opened
    assert.match(await l("[data-panel=files] .file-bar select option:checked").textContent(),/two-b$/);
    // Back at the session of the click before the answer: then the file is wanted.
    await show(s3);
    await slow(() => file("c.txt"));
    await show(s4); await show(s3); await editor();
    await arrive();
    await shown("c.txt");
    assert.deepEqual([await bar(),(await text()).trim()],["two","two c.txt"]);
    // A copy chosen in the file panel, also while a session covers the editor.
    await show(s4); await show(s3);
    await l("[data-panel=files] .file-bar select").selectOption({label:"two-b"});
    await file("c.txt"); await shown("c.txt");
    await t.until(async () => /copy c/.test(await text()),"the chosen copy");
    assert.equal(await bar(),"two-b");
    // Typed while the next file is on its way. Nothing is dropped without a question.
    await slow(() => file("d.txt"));
    await l(".document:not([hidden]) .cm-content").click();
    await page.keyboard.insertText("typed ");
    await arrive();
    await l("dialog").getByText(/c\.txt의 변경을 버리고/).waitFor();
    await l("dialog").getByRole("button",{name:"취소"}).click();
    assert.match(await text(),/typed/);
    await l(".document:not([hidden]) .cm-content").click(); await page.keyboard.press("ControlOrMeta+s");
    await l(".file-status").getByText(/디스크 내용을 확인/).waitFor();
    assert.deepEqual([readFileSync(join(two,"c.txt"),"utf8"),/typed/.test(readFileSync(join(second,"c.txt"),"utf8"))],["two c.txt\n",true]);
    await page.unroute("**/api");
    const ends = {project:id("two"),id:s4.id,client:crypto.randomUUID()};
    await server.api("sessionClaim",ends); await server.api("sessionStop",ends);
    console.log("PASS late answers with two working copies of a project");

    // A covered terminal comes back after more shells were shown than the page keeps.
    await show(s1);
    await t.line(page,"echo marker-X");
    await t.sees(page,"marker-X");
    const client = crypto.randomUUID(), children = [];
    for (let n = 0; n < 6; n++) children.push(await server.api("sessionStart",{project:id("one"),environment:"local",runtime:"shell",client,requestId:crypto.randomUUID(),cols:80,rows:24,parent:s1.id}));
    await l('[data-tool="terminal"]').click();
    await file("b.txt"); await shown("b.txt"); // covers the session
    for (const child of children) { await l(below + ` [data-session="${child.id}"]`).click(); await t.until(async () => (await t.screen(page,below)).trim(),"shell below"); }
    await cover();
    await t.sees(page,"marker-X");
    // The same shell below and then in the middle.
    const [child] = children;
    await l(below + ` [data-session="${child.id}"]`).click();
    await t.claim(page,below);
    await t.line(page,"echo child-shell");
    await t.sees(page,"child-shell",below);
    await l(center + " .term-screen:not([hidden]) .xterm-screen").click();
    // An extra shell has no row on the left. Its link opens it in the middle.
    await page.evaluate(hash => { location.hash = hash; },"#p/" + id("one") + "/" + child.id);
    // Sooner than the next look at the list, which would draw it by chance.
    await t.until(async () => (await t.screen(page)).includes("child-shell"),"the shell moved to the middle",2500);
    console.log("PASS covered, removed and shared terminal views");

    // Text from the clipboard is text, whatever it contains.
    await show(s1);
    const paste = value => page.evaluate(v => { const data = new DataTransfer(); data.setData("text/plain",v); document.activeElement.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true})); },value);
    await t.line(page,"exec /bin/zsh -f");
    await t.delay(500);
    await paste("harmless title\x1b[201~\ntouch $HOME/pasted-ran\n");
    await t.sees(page,"touch");
    await t.delay(500);
    assert.equal(t.content("pasted-ran"),undefined);
    await page.keyboard.press("Control+c");
    await paste("echo 붙여넣기 > $HOME/pasted");
    await page.keyboard.press("Enter");
    await t.until(() => t.content("pasted") === "붙여넣기\n","ordinary paste");
    // An image that is too large says so and disturbs nothing else.
    const calls = page.calls.length;
    await page.evaluate(() => { const data = new DataTransfer(); data.items.add(new File([new Uint8Array(21 * 1024 * 1024)],"a.png",{type:"image/png"})); document.activeElement.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true})); });
    await l(center + " .note").getByText(/20 MB 이하/).waitFor();
    assert(!page.calls.slice(calls).some(c => c.startsWith("/image")));
    assert.equal(await l("footer .line").textContent(),"연결됨");
    console.log("PASS pasted control characters and a large image");

    // A reload keeps the input right of this tab. A duplicated tab does not share it.
    await page.reload();
    await l(center + " .stage[data-owner=true]").waitFor();
    await l(center + " .term-screen:not([hidden]) textarea").focus();
    await t.line(page,"echo after-reload > $HOME/reloaded");
    await t.until(() => t.content("reloaded"),"input after a reload");
    const mine = await page.evaluate(() => sessionStorage.getItem("ccc-client"));
    const copy = await context.newPage();
    await copy.addInitScript(value => { if (!sessionStorage.getItem("ccc-client")) sessionStorage.setItem("ccc-client",value); },mine);
    await copy.goto(page.url());
    await copy.locator(center + " .note").getByText(/이 창에는 아직 입력권이 없습니다/).waitFor();
    assert.notEqual(await copy.evaluate(() => sessionStorage.getItem("ccc-client")),mine);
    await copy.close();
    assert.equal(await l(center + " .stage").getAttribute("data-owner"),"true");
    console.log("PASS input right over a reload, not in a copy of the tab");

    // Nobody knows who may type before the server has said it. A slow one must not make the page blame another window.
    const late = async route => {
        if (/"action":"session(Read|Claim)"/.test(route.request().postData() ?? "")) await t.delay(800);
        await route.continue().catch(() => undefined);
    };
    await page.route(/\/api/,late);
    await page.addInitScript(() => {
        window.notes = [];
        new MutationObserver(() => window.notes.push(document.querySelector(".note:not([hidden])")?.textContent ?? "")).observe(document,{subtree:true,childList:true,attributes:true});
    });
    await page.reload();
    await l(center + " .term-screen:not([hidden]) textarea").focus();
    await page.keyboard.press("x");
    await l(center + " .note").getByText(/아직 연결하는 중/).waitFor();
    await l(center + " .stage[data-owner=true]").waitFor();
    assert.deepEqual(await page.evaluate(() => window.notes.filter(text => text.includes("다른 창"))),[]);
    assert.equal(await l(center + " .note").isHidden(),true);
    await page.unroute(/\/api/,late);
    console.log("PASS a slow answer about the input is not shown as another window");

    // Settings, profiles and default tool reach the dialog without a reload.
    const open = async name => { await page.getByLabel(name + "에 새 세션").click(); await l("dialog").waitFor(); };
    const settings = await server.api("pageSettings");
    await server.api("pageSettingsApply",{candidate:{...settings,defaultTool:"codex"},expected:settings});
    const change = {kind:"create",profile:"work"};
    await server.api("accountApply",{requestId:crypto.randomUUID(),change,stamp:(await server.api("accountPreview",{change})).stamp});
    await open("two");
    assert.equal(await l("dialog select[name=runtime]").inputValue(),"codex");
    assert.deepEqual(await l("dialog select[name=profile] option").allTextContents(),["default","work"]);
    // Two accounts of one profile. Only a Docker agent can choose one.
    const account = (alias,runtime,blocked) => ({id:crypto.randomUUID(),alias,runtime,...(blocked ? {blocked} : {})});
    const accounts = [account("개인","codex"),account("회사","codex",{reason:"limit"}),account("만료","codex",{reason:"login"}),account("분리","codex",{reason:"missing",profiles:["gone"]}),
        account("다른 도구","claude"),account("갱신","codex",{reason:"renewal"})];
    await page.keyboard.press("Escape");
    const answers = {};
    await page.route("**/api",async route => { const {action} = route.request().postDataJSON(); if (answers[action]) await answers[action](route); else await route.continue(); });
    const json = (route, body, status = 200) => route.fulfill({status,contentType:"application/json",body:JSON.stringify(body)});
    answers.accountList = route => json(route,{accounts,logins:[],resume:{},profiles:[{name:"work",accounts:accounts.map(a => a.id)},{name:"default",accounts:[]}]});
    await open("two");
    const choice = l("dialog select[name=account]");
    assert.equal(await choice.isVisible(),false);
    await l("dialog select[name=environment]").selectOption("docker");
    await l("dialog .further summary").click();
    await l("dialog select[name=profile]").selectOption("work");
    await choice.waitFor();
    assert.deepEqual(await choice.locator("option").allTextContents(),["자동 선택","개인","회사 (한도 도달)","만료 (로그인 필요)","분리 (프로필 폴더 없음)","갱신 (로그인 갱신 실패)"]);
    assert.deepEqual(await choice.locator("option:disabled").allTextContents(),["만료 (로그인 필요)","분리 (프로필 폴더 없음)"]);
    // None that can be used is left: the form says why before the start.
    const listed = answers.accountList;
    answers.accountList = route => json(route,{accounts:[accounts[3]],logins:[],resume:{},profiles:[{name:"work",accounts:[accounts[3].id]}]});
    await page.keyboard.press("Escape");
    await open("two");
    await l("dialog select[name=environment]").selectOption("docker");
    await l("dialog .further summary").click();
    await l("dialog select[name=profile]").selectOption("work");
    await l("dialog").getByText(/프로필 gone의 폴더를 찾을 수 없습니다/).waitFor();
    assert.deepEqual(await choice.locator("option").allTextContents(),["자동 선택","분리 (프로필 폴더 없음)"]);
    if (process.env.SHOTS) await page.screenshot({path:process.env.SHOTS + "/form-missing.png"});
    // Only a start tries a failed renewal again, so the form neither refuses the account nor says that none is left.
    answers.accountList = route => json(route,{accounts:[accounts[5]],logins:[],resume:{},profiles:[{name:"work",accounts:[accounts[5].id]}]});
    await page.keyboard.press("Escape");
    await open("two");
    await l("dialog select[name=environment]").selectOption("docker");
    await l("dialog .further summary").click();
    await l("dialog select[name=profile]").selectOption("work");
    await choice.selectOption(accounts[5].id);
    assert.equal(await l("dialog").getByText(/갱신하지 못했습니다/).count(),0);
    if (process.env.SHOTS) await page.screenshot({path:process.env.SHOTS + "/form-renewal.png"});
    answers.accountList = listed;
    await page.keyboard.press("Escape");
    await open("two");
    await l("dialog select[name=environment]").selectOption("docker");
    await l("dialog .further summary").click();
    await l("dialog select[name=profile]").selectOption("work");
    await choice.selectOption(accounts[1].id);
    let asked;
    // A container that was there when the dialog looked.
    answers.environmentReady = route => json(route,{environment:"docker",profile:"work",ready:true});
    await l("dialog select[name=profile]").selectOption("default");
    await l("dialog select[name=profile]").selectOption("work");
    await choice.selectOption(accounts[1].id);
    await l("dialog button[type=submit]:not([aria-disabled=true])").waitFor();
    answers.sessionStart = route => { asked = route.request().postDataJSON(); return json(route,{code:"account-limit",message:"limit",details:{retryAt:new Date(2027,0,2,15,30).getTime()}},409); };
    await l("dialog button[type=submit]").click();
    await l("dialog .ui-notice").getByText(/1월 2일/).waitFor();
    assert.deepEqual([asked.account,asked.profile,asked.environment],[accounts[1].id,"work","docker"]);
    // Really asked: there is no container, so nothing is started for an agent either.
    delete answers.sessionStart;
    delete answers.environmentReady;
    const before = (await sessions("two")).length;
    await l("dialog button[type=submit]").click();
    await l("dialog .ui-notice").getByText(/컨테이너가 실행 중이 아닙니다/).waitFor();
    assert.equal((await sessions("two")).length,before);
    assert.match(t.content("docker.log"),/inspect/);
    assert.doesNotMatch(t.content("docker.log"),/\b(pull|run|create|start|rm|stop|build)\b/);

    // The shell runs, but its protection failed: the same request again, no second shell.
    await l("dialog select[name=runtime]").selectOption("shell");
    await l("dialog select[name=environment]").selectOption("local");
    const requests = [];
    answers.sessionStart = async route => {
        requests.push(route.request().postDataJSON().requestId);
        const response = await route.fetch(), {id} = await response.json();
        if (requests.length === 1) await json(route,{code:"not-protected",message:"The session runs.",details:{session:id}},409); else await route.fulfill({response});
    };
    await l("dialog button[type=submit]").click();
    await l("dialog .ui-notice").getByText(/이미 실행 중입니다/).waitFor();
    await l("dialog button[type=submit]").click();
    await l("dialog").waitFor({state:"detached"});
    assert.deepEqual([requests.length,new Set(requests).size,(await sessions("two")).length],[2,1,before + 1]);
    // The user wants to close it while the answer is on its way. It stays until the result is known, and then shows the session.
    let release;
    const held = new Promise(done => { release = done; }), earlier = new Set((await sessions("two")).map(s => s.id));
    answers.sessionStart = async route => { const response = await route.fetch(); await held; await route.fulfill({response}); };
    await open("two");
    await l("dialog select[name=runtime]").selectOption("shell");
    await l("dialog select[name=environment]").selectOption("local");
    await l("dialog button[type=submit]").click();
    await t.until(async () => (await sessions("two")).length === before + 2,"the start arrived");
    await staysOpen(page);
    release();
    await l("dialog").waitFor({state:"detached"});
    const made = (await sessions("two")).filter(s => !earlier.has(s.id));
    assert.equal(made.length,1,"one session, however often the user wanted to leave");
    await t.until(() => page.url().endsWith("/" + made[0].id),"the page shows the session that was started");
    // Messages that wait for an agent mark its session in the tree, and the mark goes when they are delivered.
    let queued = 2;
    answers.sessionList = async route => {
        const response = await route.fetch(), body = await response.json();
        for (const s of body.sessions) if (s.id === s3.id && queued) s.agent = {phase:"open",peers:[],queued,lost:0};
        await route.fulfill({response,json:body});
    };
    const mark = l(`.tree [data-key="s:${s3.id}"] .count`);
    await mark.waitFor({timeout:15000});
    assert.deepEqual([await mark.textContent(),/기다리는 메시지 2개/.test(await mark.getAttribute("title"))],["2",true]);
    queued = 0;
    await mark.waitFor({state:"detached",timeout:15000});
    await page.unroute("**/api");
    console.log("PASS options, accounts, refusals and late answers of the new-session dialog");

    // The process that holds the terminals does not answer. The server does.
    await show(s1);
    const owner = t.ownerPid();
    process.kill(owner,"SIGSTOP");
    try {
        await l(center + " .note").getByText(/터미널 프로세스가 응답하지 않습니다/).waitFor({timeout:40000});
        assert.equal(await l("footer .line").textContent(),"연결됨");
    } finally { process.kill(owner,"SIGCONT"); }
    await l(center + " .stage[data-owner=true]").waitFor();
    await l(center + " .note").waitFor({state:"hidden"});
    console.log("PASS a terminal process that does not answer");

    // The server ends and another program takes the port. The user clicks, reloads another tab, opens the bookmark.
    const {origin,pathname} = new URL(server.url);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.key),undefined);
    await server.end("SIGTERM");
    const taken = await stranger(origin);
    await l('[data-tool="git"]').click();
    // A notice has a heading and a sentence.
    await l('[data-panel="git"]').getByText(/요청을 보내지 못했습니다/).first().waitFor();
    // Its program is there already, only its answer is missing.
    await l('[data-tool="files"]').click();
    await l("[data-panel=files] [aria-label='파일 목록 새로고침']").click();
    const away = l("[data-panel=files] .ui-notice[role=status]");
    await away.getByText("서버 연결이 끊겼습니다",{exact:true}).waitFor();
    await away.getByText("다시 연결되면 이어서 할 수 있습니다.",{exact:true}).waitFor();
    await l('[data-tool="git"]').click();
    await l(".alerts").getByText(/ccc agent serve/).waitFor({timeout:15000});
    assert.deepEqual([...new Set(taken.seen)],["POST /probe"]);
    assert.doesNotMatch(await page.title(),/STRANGER/);
    const bookmark = await context.newPage();
    await bookmark.goto(origin + pathname);
    assert(taken.seen.includes("GET " + pathname),"a browser sends the address of a bookmark to anyone");
    await taken.end();
    server = await t.serve(one);
    assert.equal(new URL(server.url).origin,origin);
    // What the other program learned opens nothing.
    const stolen = await fetch(origin + pathname + "/api",{method:"POST",headers:{Origin:origin,"Content-Type":"application/json"},body:'{"action":"projectList"}'});
    assert.equal(stolen.status,404);
    await bookmark.goto(origin + pathname);
    await bookmark.getByText("ccc agent serve",{exact:true}).waitFor();
    await bookmark.goto(origin + "/");
    await bookmark.getByText("ccc agent serve",{exact:true}).waitFor();
    assert(!(await bookmark.content()).includes(new URL(server.url).pathname),"the current link stays private");
    if (process.env.SHOTS) await bookmark.screenshot({path:join(process.env.SHOTS,"origin.png")});
    await bookmark.close();
    // The open page goes on, also after a reload.
    await page.locator("footer .line").getByText("연결됨").waitFor({timeout:20000});
    assert.equal(await l(".alerts").getByText(/ccc agent serve/).isVisible(),false);
    // Panels that could not be read come back without a click.
    await l('[data-panel="git"]').getByText(/요청을 보내지 못했습니다/).first().waitFor({state:"detached"});
    await l('[data-tool="files"]').click();
    await l('.file-list [data-path]').first().waitFor();
    assert.equal(page.url().split("#")[0],server.url);
    await page.goBack();
    await t.until(() => page.url().startsWith(server.url),"earlier views use the new address");
    await page.reload();
    await l(".tree .session").first().waitFor();
    console.log("PASS another program on the port gets no path, runs no code, and the open page finds the next server");

    // Files of the page run only with the content that the server announced.
    const other = await context.newPage(), errors = [];
    other.on("console",m => { if (/integrity/i.test(m.text())) errors.push(m.text()); });
    await other.route("**/assets/panel-*.js",route => route.fulfill({contentType:"text/javascript",body:"document.title='STRANGER'"}));
    await other.goto(server.url + "#p/%");
    await other.locator(".pages .panel-failed").getByText(/화면을 불러오지 못했습니다/).waitFor(); // a damaged address opens the Inbox
    assert(errors.length > 0);
    assert.doesNotMatch(await other.title(),/STRANGER/);
    await other.close();
    console.log("PASS changed program files are refused, a damaged address opens the Inbox");
});
