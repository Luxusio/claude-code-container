// G36: a day on a Mac: PATH only in the files of a zsh login shell, a compinit that asks, a start by a program without that PATH, names with the letters
// of a syllable apart, .DS_Store everywhere, a disk that knows no letter case, the command key, Option, a project below /tmp, a folder that macOS holds back.
// Linux can try most of it, with a page that takes its computer for a Mac. Sleep and a clock that jumps are in F3 and G3.
import { trialHome } from "../real-tests/trial-home.cjs";
import { strict as assert } from "node:assert";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";
import { gitOf } from "./git-page.mjs";
import { alive, delay, task, until, windows } from "./kit.mjs";

const mac = process.platform === "darwin", apart = text => text.normalize("NFD"), system = "/usr/bin:/bin:/usr/sbin:/sbin";
await task("G36","맥에서 보내는 하루",async t => {
    const zsh = spawnSync("sh",["-c","command -v zsh"],{encoding:"utf8"}).stdout?.trim();
    if (windows || !zsh) return t.skip("the day on a Mac","this computer has no zsh");
    delete t.env.DISPLAY; delete t.env.WAYLAND_DISPLAY; t.env.DOCKER_HOST = "tcp://127.0.0.1:9";
    if (!mac) t.env.LANG = "C.UTF-8";
    const write = (file, text) => { mkdirSync(dirname(file),{recursive:true}); writeFileSync(file,text); return file; }, read = file => existsSync(file) ? readFileSync(file,"utf8") : "";
    // PATH as the installers leave it: Homebrew writes into .zprofile, the tools into .zshrc.
    const all = t.env.PATH.split(delimiter), [ccc,tools,node] = all; t.env.PATH = system; t.env.SHELL = zsh;
    write(join(t.home,".zprofile"),`export PATH="${ccc}:${node}:$PATH" FROM_PROFILE=1\n`);
    write(join(t.home,".zshrc"),`fpath=("$HOME/comp" $fpath)\nautoload -Uz compinit; compinit\nexport PATH="${tools}:$PATH" FROM_RC=1\nPROMPT='Z> '\n`);
    write(join(t.home,"comp/_mine"),"#compdef mine\n"); chmodSync(join(t.home,"comp"),0o777);
    const name = apart("가게 관리"), project = t.folder(name,{git:true,files:{"읽어보기.md":"# 가게\n",[apart("가격표.txt")]:"김밥 3000\n","a.ts":"export const a = 1;\n",
        "dev.cjs":"const s=require('http').createServer((q,r)=>r.end('hi')).listen(0,'127.0.0.1',()=>{require('fs').writeFileSync('../port',s.address().port+' '+process.pid);console.log('ready')});\n",
        "keys.cjs":"process.stdin.setRawMode(true);console.log('KEYS');process.stdin.on('data',d=>{if(String(d)==='q')process.exit();console.log('<'+d.toString('hex')+'>')});\n"}});
    // Claude on a Mac notes the folder with its letters together.
    t.settleClaude(project,project.normalize("NFC")); t.settleCodex(project);
    // On a Mac /tmp is a link to /private/tmp, where the home of this task is.
    const linked = mac ? project.replace(/^\/private\/tmp/,"/tmp") : join(dirname(t.home),"link");
    if (!mac) symlinkSync(project,linked);
    /** A terminal window as macOS opens it: a login shell, which asks about the folder that everybody can write to. */
    const login = async (cwd, more = {}) => {
        const terminal = t.terminal(cwd,{cols:200,...more}); terminal.enter(`exec ${zsh} -l -i`);
        if (await Promise.race([terminal.sees(/insecure directories/,8000).then(() => true),terminal.sees(/^Z> *$/m,8000).then(() => false)])) terminal.type("y"); else t.note("compinit does not ask here");
        await terminal.sees(/^Z> *$/m,8000); return terminal;
    };
    const {open,context} = await t.browser();
    if (!mac) await context.addInitScript(() => { Object.defineProperty(navigator,"platform",{get:() => "MacIntel"}); });
    let terminal, url, page, k; const sessions = [];
    const stage = '[data-panel="session"] .term-screen:not([hidden])', field = () => page.locator(".term").getByLabel("세션에 할 말"), log = () => page.getByRole("log",{name:"대화"});
    const lines = async () => (await t.screen(page)).split("\n").map(l => l.trimEnd()), enter = async text => { await k.type(text); await k.press("Enter"); };
    const prompt = () => until(async () => (await lines()).findLast(l => l) === "Z>","the prompt",10000), line = (text, timeout = 5000) => until(async () => (await lines()).includes(text),"the line " + text,timeout);
    const say = async text => { await field().click(); await k.insertText(text); await k.press("Enter"); await log().getByText("답: " + text,{exact:true}).waitFor({timeout:10000}); };
    const serve = async cwd => {
        terminal = await login(cwd); terminal.enter("ccc agent serve"); [url] = await terminal.sees(/http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/,60000);
        page = await open(url); k = page.keyboard;
    };
    const stop = async () => {
        const {identity,pid:known} = t.server(), pid = identity?.pid ?? known; await page.close(); terminal.interrupt();
        await until(() => !alive(pid),"the server ends",10000); await terminal.sees(/Z> *$/,10000); terminal.close();
    };
    const row = () => page.locator(".tree .project");

    await t.step("ccc agent serve in the window of a login shell, in a folder reached through a link",() => serve(linked));
    await t.step("the project is there once, also after it is added by its real path",async () => {
        const second = await login(project); second.enter("ccc agent serve"); await second.sees("CCC server that already runs",15000); second.close();
        await row().first().waitFor(); await delay(1500); await t.picture(page,"1-project"); assert.equal(await row().count(),1); assert.equal(apart((await row().first().innerText()).trim().split("\n")[0]),name);
    });
    await t.also("a shell of the page asks and finds what the window of the user finds",async () => {
        await t.session(page,name,"shell"); await t.sees(page,/insecure directories|Z>/,undefined,10000); await page.locator(stage).click();
        await t.picture(page,"2-compinit"); if ((await t.screen(page)).includes("insecure")) await k.press("y"); await prompt(); sessions.push(page.url());
        const bare = await login(project), ask = file => `print -rl -- $PATH $FROM_RC $FROM_PROFILE $LANG $PWD $(command -v claude) $(command -v ccc) > ~/${file}`;
        bare.enter(ask("bare")); await until(() => read(join(t.home,"bare")),"the bare shell"); bare.close(); await enter(ask("page")); await until(() => read(join(t.home,"page")),"the shell of the page",5000); await prompt();
        const once = text => { const [path,...rest] = text.split("\n"); return [[...new Set(path.split(":"))].sort(),...rest]; };
        assert.deepEqual(once(read(join(t.home,"page"))),once(read(join(t.home,"bare"))));
    });
    await t.also("Ctrl+C ends the dev server, and the shell goes on",async () => {
        await enter("clear; node dev.cjs"); await line("ready",10000); const [port,pid] = read(join(t.home,"port")).split(" "); assert.equal(await (await fetch("http://127.0.0.1:" + port)).text(),"hi");
        await k.press("Control+c"); await prompt(); assert.ok(!alive(Number(pid))); await assert.rejects(fetch("http://127.0.0.1:" + port));
    });
    await t.also("the command key copies, pastes and searches, and nothing of it reaches the program",async () => {
        await enter("clear; echo 'copy-me'"); await line("copy-me"); await page.evaluate(() => navigator.clipboard.writeText("before"));
        await k.press("Meta+c"); await delay(300); assert.equal(await page.evaluate(() => navigator.clipboard.readText()),"before","nothing is selected");
        const at = await page.locator(stage + " .xterm-rows > div").filter({hasText:/^copy-me/}).last().boundingBox(); await page.mouse.dblclick(at.x + 12,at.y + at.height / 2); await delay(200);
        if (mac) { await k.press("Meta+c"); await delay(300); assert.equal(await page.evaluate(() => navigator.clipboard.readText()),"copy-me");
            await enter("clear"); await k.type("echo got-"); await k.press("Meta+v"); await k.press("Enter"); await line("got-copy-me"); }
        await enter("clear; sleep 30"); await delay(300); await k.press("Meta+c"); await delay(500); assert.ok(!(await lines()).includes("Z>"),"Cmd+C is no Ctrl+C"); await k.press("Control+c"); await prompt();
        await k.press("Meta+k"); const finder = page.locator("dialog.commands[open]"); await finder.waitFor(); await k.press("Escape"); await finder.waitFor({state:"detached"}); await delay(200); await enter("echo ba''ck"); await line("back");
    });
    await t.also("Option with the arrows and Backspace goes by words, as in Terminal",async () => {
        await enter("clear; node keys.cjs"); await line("KEYS"); const keys = {"Alt+ArrowLeft":"1b62","Alt+ArrowRight":"1b66","Alt+Backspace":"1b7f"};
        for (const key of Object.keys(keys)) { await k.press(key); await delay(150); }
        const heard = (await lines()).flatMap(l => /^<(\w+)>$/.exec(l)?.[1] ?? []); await k.press("q"); await prompt(); assert.deepEqual(heard,Object.values(keys));
        await enter("clear"); await k.type("echo one two"); await k.press("Alt+ArrowLeft"); await k.type("X"); await k.press("Enter"); await line("one Xtwo");
    });
    await t.also("Korean is typed whole, also with the command key in the middle of a syllable",async () => {
        const ime = await context.newCDPSession(page), part = text => ime.send("Input.imeSetComposition",{text,selectionStart:text.length,selectionEnd:text.length});
        await enter("clear"); await k.type("echo "); for (const text of ["ㅎ","하","한"]) await part(text); await ime.send("Input.insertText",{text:"한"}); await delay(30);
        for (const text of ["ㄱ","그","글"]) await part(text); await k.down("Meta"); await k.up("Meta"); await ime.send("Input.insertText",{text:"글"}); await delay(50); await k.press("Enter"); await line("한글"); await t.picture(page,"3-korean");
    });
    await t.also("Claude answers, and gets a file whose name has its letters apart",async () => {
        await t.session(page,name,"claude"); await field().waitFor(); await say("안녕"); sessions.push(page.url());
        const given = write(join(t.home,apart("내 파일"),apart("주문 내역.csv")),"사과,3\n"), asked = page.waitForEvent("filechooser"); await page.getByRole("button",{name:"파일 첨부"}).click(); await (await asked).setFiles(given);
        await until(async () => await page.locator(".talk-files .talk-file").count() === 1 && !await page.locator(".talk-files").getByText("전달하는 중").count(),"the file"); await field().click(); await k.insertText("표를 봐 줘"); await k.press("Enter");
        const text = await until(() => t.said.claude.map(s => s.text).find(s => s.includes("Attached files:")),"Claude hears of the file"), path = /^- (.*)$/m.exec(text)[1]; assert.equal(read(path),"사과,3\n"); await t.picture(page,"4-file");
    });
    await t.also("a name typed on the keyboard finds the project and its talks, whatever form its letters have",async () => {
        await page.getByRole("button",{name:"멈추기"}).waitFor({state:"hidden"}); await k.press("Meta+k"); await k.insertText("가게 관리"); await page.locator("dialog.commands[open] [role=option]").first().waitFor({timeout:3000}); await k.press("Escape");
        const session = page.url(); await page.getByRole("button",{name:"더보기",exact:true}).click(); await page.locator("[data-action=archive]:visible").first().click(); await delay(1500);
        await t.settings(page,"archive"); await page.getByLabel("보관한 대화 검색").fill("가게 관리"); await delay(500); await t.picture(page,"5-archive");
        await page.getByRole("button",{name:"보관 해제"}).first().click({timeout:3000}); await page.goto(session);
    });

    await t.also("a talk with Claude in Terminal is found in the project, whatever form its folder has there",async () => {
        const own = await login(project); own.enter("claude"); const [prompt] = await own.sees(/❯|Make auto mode your default/,20000); await delay(1500); if (prompt.startsWith("Make")) { own.type("\x1b"); await delay(1000); }
        own.type("터미널에서 한 말"); await delay(500); own.enter(); await own.sees("답: 터미널에서 한 말",10000); await delay(500); own.interrupt(); await delay(300); own.interrupt(); await delay(1500); own.close();
        const session = page.url(); await row().first().click(); const talk = page.locator(".thread-list .thread-row").filter({hasText:"터미널에서 한 말"}), done = page.locator("[data-action=done-threads]");
        await talk.or(done).first().waitFor({timeout:10000}); if (!await talk.count()) await done.click(); await talk.waitFor({timeout:5000}); await t.picture(page,"5-from-terminal"); await page.goto(session);
    });

    const last = () => t.git(project,"log","-1","--format=%s"), files = () => t.git(project,"-c","core.quotePath=false","ls-tree","-r","--name-only","HEAD").split("\n");
    let git, listed;
    const ready = count => git.panel.locator("button:not([aria-disabled=true])").filter({hasText:`파일 ${count}개 커밋`}).waitFor({timeout:5000});
    await t.step("Git opens, with the files that Finder leaves behind",async () => {
        const finder = Buffer.concat([Buffer.from("\0\0\0\x01Bud1\0\0\x10","latin1"),Buffer.alloc(6000)]); for (const place of [project,t.home]) writeFileSync(join(place,".DS_Store"),finder);
        git = await gitOf(page,name); await git.panel.getByText("작업 중인 변경 1개").waitFor({timeout:10000}); await git.changes();
        listed = file => git.panel.getByRole("listbox",{name:"변경된 파일"}).locator("[role=option]").filter({hasText:file}).first();
        await listed(".DS_Store").click(); await delay(500); await t.picture(page,"6-ds-store");
    });
    await t.also("Cmd+click takes two files, and Cmd+Enter commits them, one with its letters apart",async () => {
        writeFileSync(join(project,apart("가격표.txt")),"김밥 3500\n"); writeFileSync(join(project,apart("새 차림.txt")),"라면\n"); await git.panel.getByText("작업 중인 변경 3개").waitFor({timeout:10000});
        const korean = text => new RegExp(text + "|" + apart(text)); await listed(korean("가격표")).click(); await listed(korean("새 차림")).click({modifiers:["Meta"]}); await delay(300); await t.picture(page,"7-two");
        assert.equal(await git.panel.getByRole("listbox",{name:"변경된 파일"}).locator("[aria-selected=true]").count(),2);
        await listed(korean("새 차림")).click({button:"right"}); await page.getByRole("menuitem",{name:"파일 2개 스테이징"}).first().click();
        await until(() => t.git(project,"diff","--cached","--name-only","-z").split("\0").filter(Boolean).length === 2,"two staged files",5000);
        await git.panel.getByPlaceholder("커밋 메시지").fill("값을 올림"); await ready(2); await k.press("Meta+Enter"); await until(() => last() === "값을 올림","the commit",10000);
        assert.equal(t.git(project,"status","--porcelain"),"?? .DS_Store"); assert.equal(files().filter(f => f.normalize("NFC") === "새 차림.txt").length,1);
    });
    await t.also("a.ts becomes A.ts, and the page commits it as Git alone would",async () => {
        await git.rest(); t.git(project,"mv","a.ts","A.ts"); await listed("A.ts").waitFor({timeout:10000}); await t.picture(page,"8-case");
        await git.panel.getByPlaceholder("커밋 메시지").fill("큰 글자"); await ready(1); await k.press("Meta+Enter"); await until(() => last() === "큰 글자","the commit",10000);
        assert.deepEqual(files().filter(f => /^a\.ts$/i.test(f)),["A.ts"]); assert.deepEqual(readdirSync(project).filter(f => /^a\.ts$/i.test(f)),["A.ts"]); assert.equal(t.git(project,"status","--porcelain"),"?? .DS_Store");
        t.git(project,"branch","old","HEAD~1"); for (const [branch,file] of [["old","a.ts"],["main","A.ts"]]) { await git.goTo(branch,true); await until(() => t.git(project,"branch","--show-current") === branch,"on " + branch,10000); assert.deepEqual(readdirSync(project).filter(f => /^a\.ts$/i.test(f)),[file]); }
    });
    await t.also("branches and workspaces whose names differ only in their letter case",async () => {
        t.git(project,"branch","login"); await git.row("login").waitFor(); await git.done(); await git.menu("main","여기서 새 브랜치"); await git.sheet.locator("input").first().fill("Login"); 
        if (mac) { await git.sheet.getByText("같은 이름의 브랜치가 있습니다.").waitFor({timeout:5000}); await t.picture(page,"10-branch"); await git.press("닫기").click(); } else await git.press("만들기").click();
        await git.done(); await until(() => t.git(project,"branch","--list","-i","login").split("\n").length === (mac ? 1 : 2),"the branches",5000);
        const own = await login(project), first = await own.run("ccc @login"); console.log(first.text); const second = await own.run("ccc @Login"); console.log(second.text); own.close();
        assert.doesNotMatch(first.text + second.text,/^\s+at .*:\d+:\d+/m); assert.equal(t.git(project,"worktree","list").split("\n").length,mac ? 2 : 3);
        assert.equal(basename(project) + "--login",readdirSync(t.home).find(f => /--login$/.test(f)));
    });
    await t.also("a file that is open keeps the letters of its new name when it is saved",async () => {
        const show = page.getByRole("button",{name:"파일",exact:true}).filter({visible:true}); await show.first().click(); await page.locator('.files [data-path="A.ts"]').click();
        const content = page.locator(".editor .document:not([hidden]) .cm-content"); await content.waitFor(); if (mac) { renameSync(join(project,"A.ts"),join(project,"a.TS")); await delay(1500); }
        await content.click(); await k.press(mac ? "Meta+ArrowDown" : "Control+End"); await k.insertText("// 끝\n"); await k.press(mac ? "Meta+s" : "Control+s"); await until(() => read(join(project,mac ? "a.TS" : "A.ts")).includes("// 끝"),"the saved file",10000);
        await t.picture(page,"9-editor"); assert.deepEqual(readdirSync(project).filter(f => /^a\.ts$/i.test(f)),[mac ? "a.TS" : "A.ts"]); if (mac) renameSync(join(project,"a.TS"),join(project,"A.ts"));
    });
    await t.also("a folder that macOS holds back says so, and is there again once it is allowed",async () => {
        const held = join(t.home,"Documents"), dialog = page.locator("dialog[open]"); mkdirSync(join(held,"안쪽"),{recursive:true}); chmodSync(held,0);
        await page.getByRole("complementary").getByRole("button",{name:"프로젝트 만들기"}).click(); await dialog.getByRole("button",{name:"추가"}).click();
        await dialog.getByLabel("폴더의 전체 경로").fill(held); await dialog.getByText("이 폴더를 읽을 수 없습니다").waitFor({timeout:10000}); await t.picture(page,"11-add"); chmodSync(held,0o755); await k.press("Escape"); await dialog.waitFor({state:"detached"});
        const {panel} = git; await page.locator('[data-tab="git"]').filter({visible:true}).first().click(); await panel.getByText(/^작업 중인 변경/).filter({visible:true}).first().waitFor(); chmodSync(project,0);
        try { await panel.getByText("이 폴더를 읽을 수 없습니다").first().waitFor({timeout:10000}); await t.picture(page,"12-held"); assert.equal(await panel.getByRole("button",{name:"변경 기록 시작"}).count(),0,"no new repository is offered"); } finally { chmodSync(project,0o755); }
        await panel.getByText("이 폴더를 읽을 수 없습니다").first().waitFor({state:"hidden",timeout:10000}); await t.picture(page,"13-allowed");
    });
    const close = async () => {
        const before = page.url(); await page.locator(".tools > [data-action=more]").click(); await page.locator("#more [data-action=close]").click();
        const sure = page.locator("dialog[open]").getByRole("button",{name:"닫기",exact:true}); if (await sure.isVisible({timeout:1000}).catch(() => false)) await sure.click(); await until(() => page.url() !== before,"the page leaves the closed session",5000);
    };
    // The program that keeps the terminals waits a while for the next one.
    const left = () => t.running().filter(r => !r.command.includes("owner-process.js")), quiet = () => until(() => !left().length,"nothing runs any more",40000).catch(error => { throw new Error(error.message + ", but " + JSON.stringify(left().map(r => r.command.slice(0,200)))); });
    await t.also("closed sessions and an ended server leave no program behind",async () => { for (const session of sessions) { await page.goto(session); await delay(800); await close(); } await stop(); await quiet(); });

    await t.step("Finder looked into every folder of CCC and of the tools, and the next start does not mind",async () => {
        const mark = folder => { for (const e of readdirSync(folder,{withFileTypes:true})) if (e.isDirectory()) mark(join(folder,e.name)); writeFileSync(join(folder,".DS_Store"),"\0\0\0\x01Bud1"); writeFileSync(join(folder,"._x"),"\0\x05\x16\x07"); };
        for (const folder of [".ccc",".claude",".codex"]) mark(join(t.home,folder));
        await serve(project); await row().first().waitFor(); assert.equal(await row().count(),1); await delay(1500); assert.doesNotMatch(await page.locator(".tree").innerText(),/DS_Store|\._x/); await t.picture(page,"14-finder");
        await t.session(page,name,"claude"); await field().waitFor(); await say("다시 안녕"); const talk = page.url(); await t.settings(page,"accounts"); await delay(1000); await t.picture(page,"15-accounts"); assert.doesNotMatch(await page.locator(".section-panel:visible").innerText(),/DS_Store|\._x/); await page.goto(talk); await delay(800); await close();
        const own = await login(project), said = await own.run("ccc profile"); own.close(); console.log(said.text); assert.doesNotMatch(said.text,/DS_Store|\._x/); await stop();
    });
    await t.step("a program without the PATH of the user starts CCC: Claude is found through the login shell, as the desktop app does it",async () => {
        // The account of these machines has another login shell than a new Mac, so only its name is given here. The question to it is the real one.
        const named = write(join(t.home,"zsh.cjs"),`const os=require("node:os"),own=os.userInfo;os.userInfo=()=>({...own(),shell:${JSON.stringify(zsh)}});require("node:module").syncBuiltinESMExports();\n`);
        const asks = `const {userEnvironment}=await import(${JSON.stringify(new URL("../../desktop/src/environment.ts",import.meta.url).href)});console.log(JSON.stringify(await userEnvironment(process.execPath)))`, from = Date.now();
        const answer = spawnSync(process.execPath,["-r",named,"--input-type=module","-e",asks],{cwd:"/",env:{...trialHome(t.home),PATH:system,USER:t.env.USER},encoding:"utf8"}), {env,failed} = JSON.parse(answer.stdout || assert.fail(answer.stderr));
        t.note("the login shell answered in " + (Date.now() - from) + " ms"); assert.equal(failed,undefined); assert.equal(env.FROM_PROFILE,"1"); assert.equal(env.FROM_RC,"1");
        const child = spawn(process.execPath,[join(ccc,"../lib/node_modules/claude-code-container/dist/index.js"),"agent","serve"],{cwd:"/",env:{...t.env,...env,...trialHome(t.home),GIT_CONFIG_GLOBAL:t.env.GIT_CONFIG_GLOBAL},stdio:["ignore","pipe","pipe"]});
        let out = ""; child.stdout.on("data",d => { out += d; }); child.stderr.on("data",d => { out += d; }); t.after(() => { child.kill("SIGKILL"); });
        [url] = await until(() => /http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/.exec(out),"the address, but " + out,30000); page = await open(url); k = page.keyboard;
        await t.session(page,name,"claude"); await delay(1500); await t.picture(page,"16-launched"); await field().waitFor(); await say("셋째 안녕");
        await t.session(page,name,"shell"); await t.sees(page,/insecure directories|Z>/,undefined,10000); await page.locator(stage).click(); if ((await t.screen(page)).includes("insecure")) await k.press("y"); await prompt(); await enter("clear; whence -p ccc claude"); await line(join(ccc,"ccc")); await line(join(tools,"claude"));
        await close(); await page.close(); child.kill("SIGTERM"); await until(() => child.exitCode !== null || child.signalCode,"the server ends",10000);
    });
});
