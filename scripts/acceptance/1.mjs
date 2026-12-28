// Acceptance scenario 1: a new user without Jira, Talos or a remote opens a local folder and a shell, changes files in the
// shell and in the editor, reads the diff, commits a part of one file, makes a branch, commits there and merges it locally.
//   node scripts/acceptance/1.mjs [folder for pictures]      (dist must be built; PW and BIN choose another browser)
// Everything runs in a temporary HOME that is empty except for one ordinary repository. Prints one line per clause and
// exits non-zero on a FAIL. Server, terminal owner, shell, Git and Chromium are real, there is no stand-in.
// Every action goes through the page. The API only lists projects, sessions and process numbers. Git is asked from outside
// and only to read.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { trialHome } from "../real-tests/trial-home.cjs";

process.chdir(join(dirname(fileURLToPath(import.meta.url)),"../.."));
process.env.PW ||= "/opt/homebrew/lib/node_modules/openclaw/node_modules/playwright-core";
if (!process.env.BIN) {
    const root = join(homedir(),"Library/Caches/ms-playwright/chromium-1247");
    for (const folder of existsSync(root) ? readdirSync(root).filter(n => n.startsWith("chrome-mac")) : [])
        process.env.BIN = join(root,folder,"Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
}
const {sandbox,center,alive} = createRequire(import.meta.url)("../real-tests/web-support.cjs");
const pictures = process.argv[2];
if (pictures) { mkdirSync(pictures,{recursive:true}); process.env.CCC_WEB_TEST_ARTIFACTS = pictures; }

const began = Date.now(), results = [];
function report(verdict, name, kind, text) {
    results.push({verdict,name});
    console.log(verdict.padEnd(12) + " " + name + " [" + kind + "] " + String(text).split("\n").slice(0,8).join(" | ").replace(/http:\/\/127\.0\.0\.1:\d+\/\w+/g,"[page]"));
}

/** What the user starts with: three places that are far enough apart to be three parts of a diff. */
const gap = name => Array.from({length:8},(_,i) => `export const ${name}${i + 1} = ${i + 1};`);
const base = ["// 장바구니","export const TAX = 0;",...gap("size"),"export function total(items) {","    let sum = 0;","    for (const item of items) sum += item.price;",
    "    return \"합계 \" + sum;","}",...gap("color"),"export const last = true;"].join("\n") + "\n";
const readme = "# 장바구니\n";
const swap = (text, from, to) => { assert(text.includes(from),from); return text.replace(from,() => to); };
// The first place is changed in the shell, the two others in the editor.
const byShell = swap(base,"TAX = 0;","TAX = 0.1;");
const guard = "    if (!items.length) return \"비어 있음\";", debug = "    console.log(\"debug\", items);", discount = "export const discount = sum => sum * 0.9;";
const edited = swap(swap(swap(byShell,"    let sum = 0;",guard + "\n" + debug + "\n    let sum = 0;"),"\"합계 \" + sum","\"총합계 \" + sum"),"last = true;\n","last = true;\n" + discount + "\n");
// Chosen for the first commit: the first part as a whole, and of the second one all but the debug line.
const chosen = swap(swap(byShell,"    let sum = 0;",guard + "\n    let sum = 0;"),"\"합계 \" + sum","\"총합계 \" + sum");
const tax = ["-export const TAX = 0;","+export const TAX = 0.1;"], sum = ["-    return \"합계 \" + sum;","+    return \"총합계 \" + sum;"];
const finished = swap(edited,debug + "\n","");

const run = (file, ...args) => { try { return execFileSync(file,args,{encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim(); } catch { return ""; } };
const started = pid => run("/bin/ps","-o","lstart=","-p",String(pid));
/** Processes of this run with their start time, so that none can be mistaken for a later one with the same PID. */
const mine = new Map();
const own = (...pids) => { for (const pid of pids) mine.set(pid,started(pid)); };
const remaining = () => [...mine].filter(([pid,at]) => alive(pid) && started(pid) === at).map(([pid]) => pid);
let home;

await sandbox(async t => {
    home = t.home;
    const root = t.folder("work/cart"), file = name => readFileSync(join(root,name),"utf8");
    const env = {...trialHome(home),PATH:"/usr/bin:/bin",GIT_CONFIG_NOSYSTEM:"1",GIT_OPTIONAL_LOCKS:"0",LANG:"en_US.UTF-8"};
    const raw = (...args) => execFileSync("git",args,{cwd:root,env,encoding:"utf8",stdio:["ignore","pipe","pipe"]}), git = (...args) => raw(...args).trimEnd();
    mkdirSync(join(root,"src"));
    writeFileSync(join(root,"src/cart.js"),base); writeFileSync(join(root,"README.md"),readme);
    git("init","-q","-b","main"); git("add","."); git("-c","user.name=Earlier","-c","user.email=earlier@example.org","commit","-qm","처음 버전");
    const first = git("rev-parse","HEAD");
    assert.deepEqual(readdirSync(home).sort(),["bin","work"]);
    /** Everything Git can tell about the state that no step may change by accident. */
    const state = () => ({branch:git("branch","--show-current"),head:git("rev-parse","HEAD"),status:raw("status","--porcelain"),stash:git("stash","list"),remote:git("remote"),copies:git("worktree","list","--porcelain").split("\n").filter(l => l.startsWith("worktree ")).length});

    // Started in the home folder, like in a new terminal window. So nothing is connected yet.
    const server = await t.serve(home), {browser} = await t.browser();
    const context = await browser.newContext({viewport:{width:1440,height:900},locale:"ko-KR"}), hosts = new Set();
    context.on("request",r => { if (/^(http|ws)/.test(r.url())) hosts.add(new URL(r.url()).hostname); });
    const page = await t.page(context,server.url), l = (selector, options) => page.locator(selector,options);
    page.setDefaultTimeout(15000);
    const panel = l('[data-panel="git"]'), sheet = l(".git-sheet"), alert = l("#alert");
    const row = name => panel.locator(".git-work .git-row[role=option]",{hasText:name}), group = text => panel.locator(".git-work .git-group",{hasText:text});
    const reference = name => panel.locator(".git-refs .git-row[role=option]",{hasText:name}), subject = text => panel.locator(".git-graph .subject",{hasText:text});
    /** All changed lines of the open diff and the number of its parts. Only rows in view exist, so this scrolls like a user. */
    const diff = () => panel.locator(".git-code").evaluate(async code => {
        const rows = new Map(), next = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        for (let top = 0;; top += code.clientHeight / 2) {
            code.scrollTop = top; await next();
            for (const r of code.querySelectorAll(".git-row")) rows.set(parseInt(r.style.top),r.classList.contains("hunk") ? "@@" : (r.querySelector("b")?.textContent ?? "") + (r.querySelector(".text")?.textContent ?? ""));
            if (top + code.clientHeight >= code.scrollHeight) break;
        }
        code.scrollTop = 0; await next();
        return [...rows].sort(([a],[b]) => a - b).map(([,text]) => text).filter(text => /^(@@|[+-])/.test(text));
    });
    const shows = (expected, what) => t.until(async () => JSON.stringify(await diff()) === JSON.stringify(expected),what).catch(async () => assert.deepEqual(await diff(),expected,what));
    const tab = name => panel.getByRole("tab",{name}).click();
    const line = (kind, text) => panel.locator(".git-code ." + kind,{hasText:text}).locator(".gutter");
    const tool = async id => { await t.tool(page,id); await l(`[data-panel="${id}"]`).waitFor(); };
    let shots = 0;
    const picture = async name => { if (pictures) await page.screenshot({path:join(pictures,String(++shots).padStart(2,"0") + "-" + name + ".png")}); };
    /** A clause that failed does not stop the others. `needs` are results without which it would prove nothing. */
    async function clause(name, run, ...needs) {
        if (needs.includes(false)) { report("NOT VERIFIED",name,"real","an earlier step that it depends on failed"); return false; }
        try { report("PASS",name,"real",await run()); return true; }
        catch (error) {
            report("FAIL",name,"real",error.message);
            if (pictures) await page.screenshot({path:join(pictures,"failed-" + results.length + ".png")}).catch(() => undefined);
            return false;
        }
    }
    let shell;
    const toShell = async () => { await l(`.tree [data-key="s:${shell.id}"]`).click(); await l(center + " .stage[data-owner=true]").waitFor(); await l(center + " .term-screen:not([hidden]) textarea").focus(); };
    let commands = 0;
    /** Typed key by key. The shell itself says when it is done and how it ended. */
    async function type(command) {
        await toShell();
        const mark = "end-" + ++commands;
        await page.keyboard.type(command + `; echo "${mark}:$?"`);
        await page.keyboard.press("Enter");
        const [,code] = await t.until(async () => new RegExp(mark + ":(\\d+)").exec(await t.screen(page)),"the shell runs: " + command);
        assert.equal(code,"0",command);
        return t.screen(page);
    }
    /** The page lets the user confirm only after it has shown what will happen. */
    async function confirm(action, name) {
        await t.until(() => sheet.getByRole("button",{name:action,exact:true}).isEnabled(),"the preview of " + action);
        if (name) await picture(name);
        await sheet.getByRole("button",{name:action,exact:true}).click();
        await sheet.waitFor({state:"detached"});
    }
    const menu = async (name, item) => { await tab("브랜치"); await reference(name).hover(); await reference(name).getByRole("button",{name:"메뉴"}).click(); await picture("menu-of-" + name.split("/")[0]); await page.getByRole("menuitem",{name:item}).click(); };
    /** What the open editor shows. It draws only the lines in view, and this file fits. */
    const inEditor = async () => (await l(".document:not([hidden]) .cm-line").allTextContents()).join("\n");

    const connected = await clause("A new user starts without a project, Jira, Talos or a remote and opens a folder by its path",async () => {
        await l(".tree").getByText("＋ 버튼으로 첫 프로젝트를 만드세요.").waitFor();
        await picture("first-page");
        assert.deepEqual((await server.api("projectList")).projects,[]);
        await page.getByLabel("프로젝트 만들기").click();
        await l("dialog [data-action=add-folder]").click();
        await l("dialog input[name=path]").fill(root);
        await l("dialog [data-action=use-folder]").click();
        await picture("add-project");
        await l("dialog button[type=submit]").click();
        await l("dialog").getByRole("heading",{name:"cart에 새 스레드"}).waitFor();
        await page.keyboard.press("Escape");
        await l("dialog").waitFor({state:"detached"});
        await l(".overview h1").getByText("cart").waitFor();
        await picture("project");
        assert.deepEqual([git("remote"),raw("status","--porcelain"),git("rev-parse","HEAD")],["","",first],"connecting changes nothing in the folder");
        return "one project, its folder is unchanged and has no remote";
    });
    const opened = await clause("A shell opens in the folder and takes the user's own Git settings",async () => {
        await t.start(page,"cart");
        [shell] = (await server.api("sessionList",{project:(await server.api("projectList")).projects[0].id})).sessions;
        own(shell.pid,t.ownerPid(),(await server.api("systemState")).pid);
        assert.match(await type("pwd"),new RegExp("^" + root + "$","m"));
        await type("git config --global user.name '김 신입'");
        await type("git config --global user.email new@example.org");
        assert.equal(git("config","--global","user.name"),"김 신입");
        await picture("shell");
        return "real shell with PID " + shell.pid;
    },connected);
    if (!opened) return report("NOT VERIFIED","Everything after the shell","real","the shell did not open");

    const changed = await clause("Files are changed in the shell and in the editor, and neither loses the work of the other",async () => {
        await tool("files");
        await l('.file-list [data-path="src"]').click();
        await l('.file-list [data-path="src/cart.js"]').click();
        await l(".document .cm-line",{hasText:"export const TAX = 0;"}).waitFor();
        await type("sed -i '' 's/TAX = 0;/TAX = 0.1;/' src/cart.js");
        await type("echo '- 세금' >> README.md");
        await type("echo '나중에 할 일' > notes.txt");
        // The list does not follow the shell by itself.
        await l('[data-panel="files"]').getByLabel("파일 목록 새로고침").click();
        await l('.file-list [data-path="notes.txt"]').waitFor();
        await tool("editor");
        await l(".document .cm-line",{hasText:"export const TAX = 0.1;"}).waitFor();
        const at = text => l(".document .cm-line",{hasText:text}).click();
        // The editor adds the closing quotes and brackets by itself, and typing them goes over it.
        await at("let sum = 0;"); await page.keyboard.press("Home"); await page.keyboard.press("Home");
        for (const text of [guard,debug]) { await page.keyboard.insertText(text + "\n"); }
        await l(".document .cm-line",{hasText:"합계"}).getByText("\"합계 \"").dblclick({position:{x:14,y:8}});
        await page.keyboard.type("총합계");
        await at("last = true"); await page.keyboard.press("End"); await page.keyboard.press("Enter"); await page.keyboard.type(discount);
        await picture("editor");
        await page.keyboard.press("ControlOrMeta+s");
        await l(".file-status").getByText("저장하고 디스크 내용을 확인했습니다.").waitFor();
        assert.equal(file("src/cart.js"),edited);
        assert.match(await type("tail -1 src/cart.js"),/^export const discount/m);
        assert.equal(git("rev-parse","HEAD"),first);
        return "the editor read the change of the shell again and saved on top of it, the shell reads what the editor saved";
    });
    const seen = await clause("The Git diff beside the shell shows exactly these changes",async () => {
        await tool("git");
        await panel.locator(".git-bar .git-branch",{hasText:"main"}).waitFor();
        await group("스테이징 안 됨 3").waitFor();
        for (const name of ["Fetch","Pull","Push"]) assert(await panel.getByRole("button",{name,exact:true}).isDisabled(),name + " without a remote");
        await row("README.md").click();
        await panel.locator(".git-code .plus",{hasText:"- 세금"}).waitFor();
        await row("cart.js").click();
        await panel.locator(".git-code .plus",{hasText:"TAX = 0.1"}).waitFor();
        await shows(["@@",...tax,"@@","+" + guard,"+" + debug,...sum,"@@","+" + discount],"the diff of cart.js");
        await picture("diff");
        return "2 changed files and 1 new one, cart.js in 3 parts";
    },changed);
    const staged = await clause("One part and single lines of the same file are staged, a wrong line is taken back",async () => {
        await panel.locator(".git-code .hunk",{hasText:"@@ -1,"}).getByRole("button",{name:"이 부분 스테이징"}).click();
        await group("스테이징됨 1").waitFor();
        assert.equal(raw("show",":src/cart.js"),byShell,"only the first part");
        // The diff is read again, now with the two parts that are left.
        await shows(["@@","+" + guard,"+" + debug,...sum,"@@","+" + discount],"the staged part leaves the diff");
        for (const [kind,text] of [["plus","비어 있음"],["plus","debug"],["minus","합계"],["plus","총합계"]]) await line(kind,text).click();
        await picture("chosen-lines");
        await panel.getByRole("button",{name:"선택한 4줄 스테이징"}).click();
        await shows(["@@","+" + discount],"the staged lines leave the diff");
        assert.equal(raw("show",":src/cart.js"),swap(edited,discount + "\n",""));
        await row("cart.js").last().click();
        await panel.locator(".git-diff .note",{hasText:"스테이징됨"}).waitFor();
        await line("plus","debug").click();
        await panel.getByRole("button",{name:"선택한 1줄 스테이징 해제"}).click();
        await shows(["@@",...tax,"@@","+" + guard,...sum],"the line leaves the staged diff");
        assert.equal(raw("show",":src/cart.js"),chosen);
        assert.equal(file("src/cart.js"),edited,"the file itself is untouched");
        await picture("staged");
        return "the index holds the first part and 3 lines of the second, the file is unchanged";
    },seen);
    let partial;
    const committed = await clause("The commit holds exactly the chosen lines, the rest is still an uncommitted change",async () => {
        await panel.locator(".git-commit textarea").fill("세금과 빈 장바구니 처리");
        await picture("message");
        await panel.getByRole("button",{name:"확인 후 커밋…",exact:true}).click();
        await sheet.getByText("커밋할 파일 1").waitFor();
        await sheet.getByText("김 신입 <new@example.org>").waitFor();
        await confirm("커밋","commit");
        partial = git("rev-parse","HEAD");
        assert.equal(git("log","-1","--format=%P|%an|%s"),first + "|김 신입|세금과 빈 장바구니 처리");
        assert.equal(git("show","--format=","--name-only"),"src/cart.js");
        assert.equal(raw("show","HEAD:src/cart.js"),chosen);
        assert.equal(file("src/cart.js"),edited);
        assert.equal(raw("status","--porcelain")," M README.md\n M src/cart.js\n?? notes.txt\n");
        assert.deepEqual(git("diff","-U0","--","src/cart.js").split("\n").filter(x => /^[+-](?![+-])/.test(x)),["+" + debug,"+" + discount]);
        return partial.slice(0,8) + " has 1 new and 2 replaced lines. Uncommitted: the debug line, the last part, README.md, notes.txt";
    },staged);
    const history = await clause("The history shows the commit and its content",async () => {
        await tab("기록");
        await subject("처음 버전").waitFor();
        await subject("세금과 빈 장바구니 처리").click();
        await panel.locator(".git-detail code",{hasText:partial}).waitFor();
        await panel.getByRole("listbox",{name:"커밋에서 바뀐 파일"}).getByText("cart.js").click();
        await panel.locator(".git-code .plus",{hasText:"TAX = 0.1"}).waitFor();
        await shows(["@@",...tax,"@@","+" + guard,...sum],"the diff of the commit");
        await picture("history");
        return "both commits, and the new one with its author, ID and lines";
    },committed);
    await clause("Back from the history, the diff below the working changes is not that of the commit",async () => {
        await tab("변경");
        await group("스테이징 안 됨 3").waitFor(); // the rest of cart.js, README.md, notes.txt
        await t.delay(500);
        await picture("back-from-history");
        if (!await panel.locator(".git-diff").isVisible()) return "it is closed";
        const lines = await diff(), title = await panel.locator(".git-diff .git-head").innerText();
        assert(!lines.includes(tax[1]),"Under the working changes the panel still shows committed lines as changes of src/cart.js (" + tax[1] + ") and does not say that they belong to a commit. Heading: " + title.replace(/\s+/g," "));
        return "it shows the working file";
    },history);
    const branched = await clause("A new branch takes the uncommitted changes along",async () => {
        const before = state();
        await panel.locator(".git-bar .git-branch").click();
        await page.getByRole("menuitem",{name:"새 브랜치"}).click();
        await sheet.getByLabel("이름",{exact:true}).fill("feature/discount");
        await sheet.getByLabel("만든 뒤 전환").check();
        await confirm("만들기","new-branch");
        await panel.locator(".git-bar .git-branch",{hasText:"feature/discount"}).waitFor();
        assert.deepEqual(state(),{...before,branch:"feature/discount"});
        assert.equal(file("src/cart.js"),edited);
        assert.match(await type("git branch --show-current"),/^feature\/discount$/m);
        return "feature/discount at the same commit, also in the shell";
    },committed);
    let work;
    const second = await clause("After another change in the editor the rest of the file is committed on the branch",async () => {
        await tool("editor");
        await l(".document .cm-line",{hasText:"debug"}).click();
        await page.keyboard.press("End"); await page.keyboard.press("Shift+Home"); await page.keyboard.press("Shift+Home"); await page.keyboard.press("Backspace"); await page.keyboard.press("Backspace");
        await page.keyboard.press("ControlOrMeta+s");
        await l(".file-status").getByText("저장하고 디스크 내용을 확인했습니다.").waitFor();
        assert.equal(file("src/cart.js"),finished);
        await tool("git"); await tab("변경");
        await row("cart.js").click();
        await shows(["@@","+" + discount],"only the last part is left");
        const stage = async () => { await row("cart.js").hover(); await row("cart.js").getByRole("button",{name:"스테이징"}).click(); await group("스테이징됨 1").or(panel.locator(".git-notice .ui-notice:not(.info)")).first().waitFor(); };
        await stage();
        // The panel looks for changes every few seconds. Until then it may refuse the file that was just saved, and says so.
        const refused = await panel.locator(".git-notice .ui-notice:not(.info)").isVisible();
        if (refused) {
            await panel.locator(".git-notice").getByText("확인한 뒤 저장소가 바뀌었습니다.").waitFor();
            assert.equal(git("diff","--cached","--name-only"),"");
            await picture("refused");
            await t.delay(1000);
            await stage();
        }
        await group("스테이징됨 1").waitFor();
        await panel.locator(".git-commit textarea").fill("할인 추가");
        await panel.getByRole("button",{name:"확인 후 커밋…",exact:true}).click();
        await sheet.getByText("커밋할 파일 1").waitFor();
        await confirm("커밋");
        work = git("rev-parse","HEAD");
        assert.equal(git("log","-1","--format=%P|%s"),partial + "|할인 추가");
        assert.deepEqual([raw("show","HEAD:src/cart.js"),git("rev-parse","main")],[finished,partial]);
        assert.equal(raw("status","--porcelain")," M README.md\n?? notes.txt\n");
        return work.slice(0,8) + " on feature/discount, main has not moved" + (refused ? ". Staging right after saving was refused once, the second click worked" : "");
    },branched);
    const back = await clause("Changing back to main changes the file on disk and in the open editor, and keeps the uncommitted files",async () => {
        await menu("main","이 브랜치로 전환");
        await confirm("전환","switch");
        await panel.locator(".git-bar .git-branch",{hasText:"main"}).waitFor();
        assert.deepEqual([git("branch","--show-current"),file("src/cart.js")],["main",chosen]);
        assert.equal(raw("status","--porcelain")," M README.md\n?? notes.txt\n");
        await tool("editor");
        await t.until(async () => !(await inEditor()).includes("discount"),"the editor shows the file of main");
        assert.equal(await inEditor(),chosen);
        await picture("editor-on-main");
        return "README.md and notes.txt are as before";
    },second);
    await clause("The branch is merged locally: a real merge commit, no remote, uncommitted files untouched",async () => {
        await menu("feature/discount","main에 병합");
        await sheet.getByLabel("방식").selectOption({label:"항상 병합 커밋 생성"});
        await sheet.getByText("병합 커밋 생성",{exact:true}).waitFor();
        await sheet.getByText("바뀌는 파일 1").waitFor();
        await confirm("병합","merge");
        assert.equal(git("log","-1","--format=%P"),partial + " " + work);
        const now = state();
        assert.deepEqual({...now,head:""},{branch:"main",head:"",status:" M README.md\n?? notes.txt\n",stash:"",remote:"",copies:1});
        assert.deepEqual([file("src/cart.js"),raw("show","HEAD:src/cart.js"),file("README.md"),file("notes.txt")],[finished,finished,readme + "- 세금\n","나중에 할 일\n"]);
        assert.equal(git("log","--format=%s","--first-parent"),git("log","-1","--format=%s") + "\n세금과 빈 장바구니 처리\n처음 버전");
        await tab("기록");
        await subject(git("log","-1","--format=%s")).waitFor(); await subject("할인 추가").waitFor();
        await picture("merged");
        assert.deepEqual(readdirSync(join(root,".git")).filter(n => /^ccc|lock$|^MERGE/.test(n)),[],"nothing is left behind in .git");
        git("fsck","--strict");
        return "\"" + git("log","-1","--format=%s") + "\" with parents " + partial.slice(0,8) + " and " + work.slice(0,8);
    },back);
    await clause("The shell and the editor of the start show the merged result",async () => {
        await tool("editor");
        await t.until(async () => (await inEditor()).includes("discount"),"the editor shows the merged file");
        assert.equal(await inEditor(),finished);
        assert.match(await type("git log --oneline --graph | cat; tail -1 src/cart.js"),/^export const discount/m);
        await picture("end");
        const [now] = (await server.api("sessionList",{project:shell.project})).sessions;
        assert.deepEqual([now.id,now.pid,now.state],[shell.id,shell.pid,"running"]);
        assert(alive(shell.pid));
        return "same shell, PID " + shell.pid;
    },back);
    await clause("The page reported no error and asked no other host",async () => {
        assert.deepEqual([t.problems,await alert.isVisible()],[[],false]);
        assert.deepEqual([...hosts],["127.0.0.1"]);
        return "no exception, no console error, all requests went to 127.0.0.1";
    });
    await server.end("SIGTERM");
});
report("NOT VERIFIED","The installed Chrome of the user","real","this run used Chrome for Testing without a window, not the user's own browser and profile");

await (async () => {
    const name = "Server, terminal owner and shell have ended and the folder of this run is gone";
    for (const end = Date.now() + 5000; Date.now() < end && remaining().length;) await new Promise(done => setTimeout(done,100));
    const still = remaining(), left = existsSync(home);
    for (const pid of still) process.kill(pid,"SIGKILL");
    report(still.length || left ? "FAIL" : "PASS",name,"real",still.length || left ? "processes " + still + ", folder " + left : mine.size + " processes, " + home);
})();
const count = verdict => results.filter(r => r.verdict === verdict).length;
console.log(`${count("PASS")} passed, ${count("FAIL")} failed, ${count("NOT VERIFIED")} not verified, ${Math.round((Date.now() - began) / 1000)} s`);
if (count("FAIL")) process.exitCode = 1;
