// Acceptance scenario 4: a task with two connected repositories, of which only one is branched. This computer and a real
// container work on the same files, another program stages under the open commit dialog, a conflict is solved in the page,
// and two rebases lose the browser and the server in the middle: one is aborted afterwards, the other one continued.
//   node scripts/acceptance/4.mjs [folder for pictures]      (dist must be built; PW and BIN choose another browser)
// Everything runs in a temporary HOME. Prints one line per clause and exits non-zero on a FAIL.
//   real      a real server, terminal owner, shells, Git, Chromium, and the real Docker behind the front of 4-docker.mjs
//   stand-in  a script in the container takes the place of the AI, a local bare repository that of the remote service
// All work is done in the page. The API is not used. Git and Docker are asked directly only to compare.
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isolatedDocker } from "./4-docker.mjs";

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
let picture = async () => undefined, home;
function report(verdict, name, kind, text) {
    results.push({verdict,name});
    console.log(verdict.padEnd(12) + " " + name + " [" + kind + "] " + String(text).replace(/\u001b\[\d+m/g,"").split("\n").slice(0,8).join(" | ").replace(/http:\/\/127\.0\.0\.1:\d+\/\w+/g,"[page]"));
}
/** A clause that failed does not stop the others. `needs` are results without which it would prove nothing. */
async function clause(name, kind, run, ...needs) {
    if (needs.includes(false)) { report("NOT VERIFIED",name,kind,"an earlier step that it depends on failed"); return false; }
    try { report("PASS",name,kind,await run()); if (process.env.TIMES) console.log("  " + (Date.now() - began)); return true; }
    catch (error) { report("FAIL",name,kind,error.message); await picture("failed").catch(() => undefined); return false; }
}

const ask = (file, ...args) => { try { return execFileSync(file,args,{encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim(); } catch { return ""; } };
/** Processes of this run with their start time, so that none can be mistaken for a later one with the same PID. */
const mine = new Map();
const started = pid => ask("/bin/ps","-o","lstart=","-p",String(pid));
/** Notes these processes and everything below them. Their command lines are never read. */
function own(...roots) {
    const rows = ask("/bin/ps","-axo","pid=,ppid=").split("\n").map(l => l.trim().split(/\s+/).map(Number));
    for (const queue = roots.filter(Boolean); queue.length;) { const pid = queue.pop(); if (!mine.has(pid)) mine.set(pid,started(pid)); queue.push(...rows.filter(r => r[1] === pid).map(r => r[0])); }
}
const remaining = () => [...mine].filter(([pid,at]) => at && alive(pid) && started(pid) === at).map(([pid]) => pid);
const same = pid => ({pid,started:started(pid)});
const hash = data => createHash("sha256").update(data).digest("hex").slice(0,16);
let box, kept;

await sandbox(async t => {
    home = t.home;
    const {until} = t, at = (...p) => join(home,...p), put = (path,text) => writeFileSync(path,text);
    const git = (cwd, ...args) => execFileSync("/usr/bin/git",args,{cwd,env:{HOME:home,PATH:"/usr/bin:/bin",GIT_CONFIG_NOSYSTEM:"1",GIT_OPTIONAL_LOCKS:"0"},encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trimEnd();
    put(at(".gitconfig"),"[user]\n name = 김 개발\n email = dev@example.invalid\n[init]\n defaultBranch = main\n");
    // The two repositories: a folder of the user with work in progress, and one on a remote that CCC manages.
    const shop = t.folder("shop"), origin = at("service.git"), mate = at("mate");
    git(shop,"init","-q"); put(join(shop,"cart.txt"),"cart 1\n"); git(shop,"add","."); git(shop,"commit","-qm","장바구니"); git(shop,"branch","develop");
    put(join(shop,"cart.txt"),"cart 1\nmy unfinished line\n"); put(join(shop,"staged.txt"),"staged\n"); git(shop,"add","staged.txt"); put(join(shop,"new.txt"),"new\n");
    const lines = (change = {}) => Array.from({length:12},(_,i) => change[i + 1] ?? `line ${i + 1}`).join("\n") + "\n";
    git(home,"init","-q",mate); put(join(mate,"login.txt"),lines()); git(mate,"add","."); git(mate,"commit","-qm","처음 버전"); git(mate,"branch","develop"); git(mate,"switch","-q","develop");
    put(join(mate,"readme.txt"),"develop only\n"); git(mate,"add","."); git(mate,"commit","-qm","개발 브랜치 시작"); git(home,"clone","-q","--bare",mate,origin); git(origin,"symbolic-ref","HEAD","refs/heads/main"); git(mate,"remote","add","origin",origin);
    /** A colleague works on develop and pushes. */
    const colleague = (text, change, from) => { if (from) { git(mate,"fetch","-q"); git(mate,"merge","-q","--ff-only",from); } put(join(mate,"login.txt"),change(readFileSync(join(mate,"login.txt"),"utf8"))); git(mate,"commit","-qam",text); git(mate,"push","-q","origin","develop"); return git(mate,"rev-parse","HEAD"); };
    /** Everything Git knows about a folder, and the bytes and times of its index, settings and files. */
    const record = folder => ({head:git(folder,"rev-parse","HEAD"),branch:git(folder,"branch","--show-current"),refs:git(folder,"for-each-ref"),status:git(folder,"status","--porcelain=v2"),staged:git(folder,"diff","--cached"),
        worktrees:git(folder,"worktree","list"),stash:git(folder,"stash","list"),reflog:git(folder,"reflog"),
        files:[".git/index",".git/config",...readdirSync(folder).filter(n => n !== ".git")].map(n => [n,hash(readFileSync(join(folder,n))),statSync(join(folder,n)).mtimeMs]),inside:readdirSync(join(folder,".git")).sort()});
    const untouched = record(shop);

    try { box = isolatedDocker(home,t.program); }
    catch (error) { return report("NOT VERIFIED","The whole scenario, because it needs a real container","real",error.message); }
    const env = {HOME:home,CCC_PROFILE:"default",PATH:at("bin") + ":/usr/bin:/bin:/usr/sbin:/sbin",SHELL:"/bin/sh",LANG:"en_US.UTF-8",GIT_CONFIG_NOSYSTEM:"1",CCC_DEVICE_BROKER_AUTO_START:"0",...box.env};
    let server, browser, kill, page;
    try {
        // Server, browser and page -------------------------------------------------------------------------------------
        async function serve() {
            const child = spawn(process.execPath,[join(process.cwd(),"dist/index.js"),"agent","serve"],{cwd:shop,env,stdio:["ignore","pipe","pipe"]});
            let text = "";
            for (const stream of [child.stdout,child.stderr]) stream.on("data",chunk => { text += chunk; });
            server = {child};
            server.url = await until(() => { if (child.exitCode !== null) throw new Error("Server failed: " + text); return /http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/.exec(text)?.[0]; },"server");
            own(child.pid);
        }
        async function open() {
            ({browser,kill} = await t.browser());
            page = await t.page(await browser.newContext({viewport:{width:1500,height:950}}),server.url);
            page.setDefaultTimeout(12000);
        }
        /** Browser and server die at once. Both are started again and the page is opened like the next morning. */
        async function crash() {
            own(server.child.pid,t.ownerPid());
            const ended = once(server.child,"exit");
            await kill(); server.child.kill("SIGKILL"); await ended;
        }
        await serve(); await open();
        let shots = 0;
        picture = async name => { if (pictures) await page.screenshot({path:join(pictures,String(++shots).padStart(2,"0") + "-" + name + ".png")}); };
        const l = selector => page.locator(selector), panel = () => l('[data-panel="git"]'), sheet = () => l(".git-sheet");
        const show = async id => { await l(`.tree [data-key="s:${id}"]`).click(); await page.waitForFunction(k => document.querySelector(".tree [aria-current]")?.dataset.key === k,"s:" + id); };
        const button = name => panel().getByRole("button",{name,exact:true}), row = name => panel().locator(".git-work .git-row",{hasText:name});
        async function press(name) { await sheet().getByRole("button",{name,exact:true}).click(); await sheet().waitFor({state:"detached"}); }
        const tab = async name => { const it = panel().getByRole("tab",{name,exact:true}); if (await it.isVisible()) await it.click(); };
        async function branchMenu(name, item) {
            await tab("브랜치");
            const remote = panel().locator(".git-refs .git-group",{hasText:"원격 브랜치"});
            if ((await remote.textContent()).startsWith("▸")) await remote.click();
            const it = panel().locator(".git-refs .git-row").filter({has:page.locator(".name",{hasText:new RegExp("^(● )?" + name + "$")})});
            await it.hover(); await it.getByRole("button",{name:"메뉴"}).click();
            await page.getByRole("menuitem",{name:item}).click();
        }
        async function fetched() { await button("Fetch").click(); await panel().getByText("origin의 브랜치를 새로 읽었습니다.").waitFor(); }
        async function start(environment, folder) {
            const before = new Set(await l('.tree [data-key^="s:"]').evaluateAll(all => all.map(e => e.dataset.key)));
            await l(".project").filter({hasText:"shop"}).getByLabel("shop에 새 세션").click();
            await l("dialog select[name=runtime]").selectOption("shell");
            await l("dialog select[name=environment]").selectOption(environment);
            await t.advanced(page);
            await l("dialog select[name=checkout]").selectOption({label:folder});
            await l("dialog button[type=submit]").click();
            await l("dialog").waitFor({state:"detached"});
            const key = await until(async () => (await l('.tree [data-key^="s:"]').evaluateAll(all => all.map(e => e.dataset.key))).find(k => !before.has(k)),"new session");
            await l(center + " .stage[data-owner=true]").waitFor();
            return key.slice(2);
        }
        let count = 0;
        /** Types a command into the shell of the page and reads the answer from its screen. */
        async function say(session, command) {
            await show(session);
            if (await l(center + " [data-action=claim]").isVisible()) await t.claim(page,center);
            await l(center + " .stage[data-owner=true]").waitFor();
            await l(center + " .term-screen:not([hidden]) textarea").focus();
            const n = ++count;
            await t.line(page,`printf '#%s=%s#\\n' ${n} "$(${command})"`);
            const [,text] = await until(async () => new RegExp("#" + n + "=([^#]*)#").exec((await t.screen(page)).replaceAll("\n","")),"answer " + n + " of the shell").catch(async error => { throw new Error(error.message + ": " + (await t.screen(page)).slice(-300)); });
            return text.trim();
        }
        // The same question on both sides. Paths are not part of the answers.
        const question = "(git status --porcelain=v2 --branch; git diff; git diff --cached; git log --format=%H; git ls-files -s; cat *.txt) | git hash-object --stdin";
        let host, docker, folder, container;
        async function both() {
            const answers = [await say(host,question),await say(docker,question)], direct = ask("/bin/sh","-c",`cd '${folder}' && export HOME='${home}' GIT_CONFIG_NOSYSTEM=1 GIT_OPTIONAL_LOCKS=0; ${question}`);
            assert.match(direct,/^[0-9a-f]{40}$/); assert.deepEqual(answers,[direct,direct]);
            return "state " + direct.slice(0,8);
        }

        // Two repositories, one branch ---------------------------------------------------------------------------------
        const forked = await clause("Two repositories are connected to the work and only one is branched, from develop","real",async () => {
            await l('.tree [data-key^="p:"]').click();
            await t.tool(page,"repositories");
            const repos = l(".repos"), status = text => repos.locator(".repos-status").getByText(text).waitFor();
            await repos.getByRole("button",{name:"원격 저장소 추가"}).click();
            await repos.getByLabel("저장소 주소").fill("file://" + origin);
            await repos.getByRole("button",{name:"추가",exact:true}).click();
            await status(/service 저장소를 추가했습니다/);
            const section = name => repos.locator("section").filter({has:page.locator("h3",{hasText:new RegExp("^" + name + "$")})});
            await section("service").getByRole("button",{name:"작업 사본 만들기"}).click();
            await repos.getByLabel("기준 브랜치 또는 커밋").fill("develop");
            await repos.getByLabel("새 브랜치 이름").fill("feature/login");
            await repos.getByRole("button",{name:"만들기",exact:true}).click();
            await status(/feature\/login 브랜치로 만들었습니다/);
            const place = section("service").locator(".repos-folder").filter({hasText:"feature/login"});
            await place.getByText(/기준 origin\/develop/).waitFor();
            folder = await place.locator(".folder-path").first().textContent();
            await section("shop").getByText("변경 3").waitFor();
            await picture("repositories");
            assert.equal(git(folder,"branch","--show-current"),"feature/login"); assert.equal(git(folder,"rev-parse","HEAD"),git(origin,"rev-parse","develop"));
            assert.deepEqual(record(shop),untouched);
            return "service has a working copy on feature/login, shop has no new branch or worktree and keeps its 3 changes";
        });

        // The same folder on this computer and in Docker ---------------------------------------------------------------
        const joined = await clause("A shell on this computer and one in a real container open the same working copy","real",async () => {
            await l("#settings").click();
            await l("[data-section=environments]").click();
            const place = l(".environments");
            await place.getByLabel("폴더").selectOption({label:folder});
            await place.getByText("컨테이너 없음").waitFor();
            await place.getByRole("button",{name:"준비",exact:true}).click();
            await place.getByText("실행 중",{exact:true}).waitFor({timeout:90000});
            await picture("container");
            own(server.child.pid);
            const all = box.mine(); assert.equal(all.length,1); container = all[0];
            const mounts = JSON.parse(box.docker("inspect",container))[0].Mounts.map(m => m.Source.replace(/^\/host_mnt/,""));
            assert(mounts.every(m => m.startsWith(home) || m.includes("ccc-acc4-")),"foreign mounts: " + mounts); assert(!mounts.includes(shop),"shop is not mounted");
            host = await start("local",folder); docker = await start("docker",folder);
            own(t.ownerPid());
            assert.equal(await say(host,"uname; git branch --show-current"),"Darwin feature/login".replace(" ","")); assert.equal(await say(docker,"uname; git branch --show-current"),"Linuxfeature/login");
            return "one container, only for the branched folder. " + await both();
        },forked);
        const seen = await clause("Changes from this computer and from Docker are the same on both sides and in the Git panel","real",async () => {
            assert.equal(await say(host,"sed -i '' 's/^line 3$/line 3 from host/' login.txt; echo ok"),"ok");
            assert.equal(await say(docker,"sed -i 's/^line 9$/line 9 from docker/' login.txt; echo todo > notes.txt; echo ok"),"ok");
            const state = await both();
            await l('[data-tool="git"]').click();
            await panel().locator(".git-bar .git-branch",{hasText:"feature/login"}).waitFor();
            await row("login.txt").click();
            for (const text of ["line 3 from host","line 9 from docker"]) await panel().locator(".git-code .plus",{hasText:text}).waitFor();
            await row("notes.txt").waitFor();
            await picture("same-changes");
            // Staged in the page, then asked in both shells.
            await row("login.txt").hover(); await row("login.txt").getByRole("button",{name:"스테이징"}).click();
            await panel().locator(".git-group",{hasText:"스테이징됨 1"}).waitFor();
            assert.equal(await say(docker,"git diff --cached --name-only"),"login.txt");
            return state + ", then " + await both() + " after staging in the page";
        },joined);

        // Another program stages under the open dialog -------------------------------------------------------------------
        const committed = await clause("A file that an AI in the container stages under the open commit dialog is noticed before anything is committed","stand-in",async () => {
            // The profile folder is mounted into the container, so the script and its signal are outside of the repository.
            const profile = at(".ccc/profiles/default/claude"), before = git(folder,"rev-parse","HEAD");
            put(join(profile,"ai.sh"),"while [ ! -f ~/.claude/go ]; do sleep 0.1; done\necho 'from the AI' > ai.txt\ngit add ai.txt\necho done > ~/.claude/went\n");
            await say(docker,"sh ~/.claude/ai.sh > /dev/null 2>&1 & echo ok");
            await panel().locator(".git-commit textarea").fill("로그인 두 줄");
            await button("커밋…").click();
            await sheet().getByText("커밋할 파일 1").waitFor();
            put(join(profile,"go"),"");
            await until(() => existsSync(join(profile,"went")),"the AI stages its file");
            await sheet().getByRole("button",{name:"커밋",exact:true}).click();
            await sheet().getByText("새로 포함됨 A ai.txt").waitFor();
            await sheet().locator(".git-change .plus",{hasText:"from the AI"}).waitFor();
            await picture("ai-staged");
            assert.equal(git(folder,"rev-parse","HEAD"),before);
            // The user does not want that file in this commit.
            await sheet().getByRole("button",{name:"닫기",exact:true}).click();
            await row("ai.txt").hover(); await row("ai.txt").getByRole("button",{name:"스테이징 해제"}).click();
            await panel().locator(".git-group",{hasText:"스테이징됨 1"}).waitFor();
            assert.equal(await panel().locator(".git-commit textarea").inputValue(),"로그인 두 줄");
            await button("커밋…").click();
            await sheet().getByText("커밋할 파일 1").waitFor();
            await press("커밋");
            assert.equal(git(folder,"show","--format=%s","--name-only"),"로그인 두 줄\n\nlogin.txt");
            assert.equal(git(folder,"rev-parse","HEAD^"),before);
            assert.equal(git(folder,"status","--porcelain"),"?? ai.txt\n?? notes.txt");
            return "the dialog names the file and shows its text, nothing is committed. The later commit has only the file of the user. " + await both();
        },seen);

        // Conflict in a merge ------------------------------------------------------------------------------------------
        const merged = await clause("A merge conflict with a pushed change of a colleague is solved in the page","real",async () => {
            const theirs = colleague("동료: 3번째 줄",text => text.replace("line 3\n","line 3 from colleague\n")), ours = git(folder,"rev-parse","HEAD");
            await fetched();
            await branchMenu("origin/develop","feature/login에 병합");
            await sheet().getByText("충돌이 예상되는 파일: login.txt").waitFor();
            await press("병합");
            await panel().getByText("병합 진행 중").waitFor();
            assert.equal(await say(docker,"git diff --name-only --diff-filter=U; git ls-files -u | wc -l"),"login.txt3");
            await row("login.txt").first().click();
            const text = panel().locator(".git-conflict textarea");
            await panel().locator(".git-conflict").getByRole("button",{name:"둘 다"}).click();
            await text.fill((await text.inputValue()).replace("line 3 from host\nline 3 from colleague","line 3 from host and colleague"));
            await panel().getByText("남은 충돌 표시 없음").waitFor();
            await picture("conflict");
            await button("이 내용으로 해결").click();
            await panel().locator(".git-op").getByText("충돌 없음").waitFor();
            await panel().locator(".git-op").getByRole("button",{name:"계속"}).click();
            await press("계속");
            await until(() => git(folder,"log","-1","--format=%P") === ours + " " + theirs,"merge commit");
            assert.equal(readFileSync(join(folder,"login.txt"),"utf8"),lines({3:"line 3 from host and colleague",9:"line 9 from docker"}));
            return "one merge commit with the text written in the page. " + await both();
        },committed);

        // Two commits to rebase, one from each side ----------------------------------------------------------------------
        let tip, upstream, before;
        const prepared = await clause("The branch is pushed from the page, develop moves on, and both sides commit once more","real",async () => {
            await button("Push").click();
            const target = sheet().getByLabel("원격 브랜치",{exact:true});
            if (await target.inputValue() !== "feature/login") await target.fill("feature/login");
            await sheet().getByText("없음 (새 브랜치)").waitFor();
            await press("Push");
            assert.equal(git(origin,"rev-parse","feature/login"),git(folder,"rev-parse","HEAD"));
            upstream = colleague("동료: 6번째 줄",text => text.replace("line 6\n","line 6 from colleague\n"),"origin/feature/login");
            assert.equal(await say(host,"sed -i '' 's/^line 6$/line 6 from host/' login.txt; git commit -qam 'six from host'; git log -1 --format=%an"),"김 개발");
            await say(docker,"echo docker > docker.txt; git add docker.txt; git commit -qm 'file from docker'; git log -1 --format=%an");
            assert.equal(git(folder,"log","-2","--format=%s"),"file from docker\nsix from host");
            tip = git(folder,"rev-parse","HEAD");
            await fetched();
            before = await say(docker,question);
            return "two own commits on top of a branch that develop already has. " + await both();
        },merged);

        const processes = async () => ({container:box.mine(),running:box.docker("inspect",container,"--format","{{.State.StartedAt}} {{.State.Running}}"),owner:same(t.ownerPid()),host:await say(host,"echo $$ $MARK"),docker:await say(docker,"echo $$ $MARK")});
        async function rebase() {
            await branchMenu("origin/develop",/이 위로 rebase/);
            await sheet().getByText("다시 적용할 커밋 2").waitFor();
            await sheet().getByRole("button",{name:"Rebase",exact:true}).click();
        }
        /** Opens the work again as after a crash. */
        async function back() { await serve(); await open(); await show(docker); if (!await panel().isVisible()) await l('[data-tool="git"]').click(); }
        const stopped = async () => { const text = panel().locator(".git-op"); await text.getByText("Rebase 진행 중").waitFor({timeout:20000}); assert.match(await text.textContent(),/1\/2.*six from host.*충돌 1개/); };

        let alike;
        const aborted = await clause("First rebase: browser and server die at the conflict, the new page shows it, and abort restores everything","real",async () => {
            // A variable lives only as long as its shell.
            for (const [session,name] of [[host,"host"],[docker,"docker"]]) { await say(session,"true"); await t.line(page,"MARK=" + name); }
            alike = await processes();
            await rebase();
            await sheet().waitFor({state:"detached"});
            await stopped();
            const during = [git(folder,"status","--porcelain=v2"),git(folder,"rev-parse","HEAD")];
            await crash();
            assert.deepEqual([git(folder,"status","--porcelain=v2"),git(folder,"rev-parse","HEAD")],during);
            await back(); await stopped();
            await picture("rebase-after-crash");
            assert.match(await say(docker,"git status | head -1"),/rebase in progress/);
            await both();
            await panel().locator(".git-op").getByRole("button",{name:"중단"}).click();
            await sheet().getByText(/^되돌아가는 파일/).waitFor();
            await picture("abort");
            await press("중단");
            await until(() => git(folder,"branch","--show-current") === "feature/login","branch is back");
            assert.equal(git(folder,"rev-parse","HEAD"),tip); assert(!existsSync(git(folder,"rev-parse","--path-format=absolute","--git-path","rebase-merge")));
            assert.equal(await say(docker,question),before);
            assert.deepEqual([readFileSync(join(folder,"ai.txt"),"utf8"),readFileSync(join(folder,"notes.txt"),"utf8")],["from the AI\n","todo\n"]);
            assert.deepEqual(await processes(),alike);
            return "both sides show the same unfinished rebase after the crash. Then the same commit, index and files as before, new files kept, same shells and container. " + await both();
        },prepared);

        const continued = await clause("Second rebase: browser and server die while Git is working, the conflict is solved in the new page, and continue finishes it","real",async () => {
            // A hook of the user keeps Git busy until the test lets it go on.
            const hook = join(git(folder,"rev-parse","--path-format=absolute","--git-common-dir"),"hooks/post-checkout");
            mkdirSync(dirname(hook),{recursive:true});
            put(hook,`#!/bin/sh\necho $PPID > '${at("working")}'\nwhile [ ! -f '${at("release")}' ]; do sleep 0.1; done\n`); chmodSync(hook,0o755);
            await rebase();
            const busy = Number(await until(() => t.content("working")?.trim(),"Git works"));
            own(busy);
            await picture("rebase-running");
            await crash();
            assert(alive(busy),"Git goes on without the server");
            await back();
            await panel().locator(".git-op").getByText("Git 실행 중").waitFor({timeout:20000});
            assert.equal(await panel().locator(".git-op button").count(),0,"neither continue nor abort is offered while Git works");
            await picture("git-still-running");
            put(at("release"),""); await stopped(); rmSync(hook);
            await row("login.txt").first().click();
            const text = panel().locator(".git-conflict textarea");
            await panel().locator(".git-conflict").getByRole("button",{name:"둘 다"}).click();
            await text.fill((await text.inputValue()).replace("line 6 from colleague\nline 6 from host","line 6 from both"));
            await picture("rebase-conflict");
            await button("이 내용으로 해결").click();
            await panel().locator(".git-op").getByText("충돌 없음").waitFor();
            await panel().locator(".git-op").getByRole("button",{name:"계속"}).click();
            await press("계속");
            await until(() => git(folder,"branch","--show-current") === "feature/login","rebase over");
            assert.equal(git(folder,"log","--format=%s",upstream + "..HEAD"),"file from docker\nsix from host");
            assert.equal(git(folder,"rev-parse","HEAD~2"),upstream); assert.notEqual(git(folder,"rev-parse","HEAD"),tip);
            assert.equal(readFileSync(join(folder,"login.txt"),"utf8"),lines({3:"line 3 from host and colleague",6:"line 6 from both",9:"line 9 from docker"}));
            assert.equal(git(folder,"status","--porcelain"),"?? ai.txt\n?? notes.txt");
            assert.deepEqual(await processes(),alike);
            await l('[data-tool="git"]').click().catch(() => undefined);
            await tab("기록"); await panel().locator(".git-graph .subject",{hasText:"file from docker"}).first().waitFor();
            await picture("done");
            return "both commits once, on top of the new develop, with the text of the page. " + await both();
        },prepared);

        await clause("The other repository was never touched","real",async () => {
            await panel().getByLabel("저장소",{exact:true}).selectOption({label:"shop — main · 변경 3"});
            await panel().locator(".git-bar .git-branch",{hasText:"main"}).waitFor();
            await tab("변경"); await row("cart.txt").waitFor();
            await picture("other-repository");
            assert.deepEqual(record(shop),untouched);
            const shared = git(folder,"worktree","list","--porcelain").split("\n\n").filter(w => w.includes("branch ")).map(w => /branch refs\/heads\/(.*)/.exec(w)[1]).sort();
            assert.deepEqual(shared,["feature/login","main"]);
            const common = join(dirname(folder),"service--main"); assert.equal(git(common,"status","--porcelain"),""); assert.equal(git(common,"rev-parse","HEAD"),git(origin,"rev-parse","main"));
            return "same commit, branches, reflog, index bytes, settings, files and times as before the work. service has only its unchanged shared copy on main and the one on feature/login";
        },forked);
        await clause("The container ends only when the user stops it, and the work stays","real",async () => {
            await l("#settings").click();
            await l("[data-section=environments]").click();
            const place = l(".environments");
            await place.getByLabel("폴더").selectOption({label:folder});
            await place.getByRole("button",{name:"중지",exact:true}).click();
            const question = l("dialog");
            await question.getByText("끝나는 세션 1개").waitFor();
            await picture("stop");
            own(server.child.pid);
            await question.getByRole("button",{name:"세션을 끝내고 중지"}).click();
            await place.getByText("중지됨",{exact:true}).waitFor({timeout:40000});
            assert.equal(box.docker("inspect",container,"--format","{{.State.Running}}"),"false");
            assert.equal(await say(host,"git log -1 --format=%s"),"file from docker");
            return "the question names the shell in the container, the shell on this computer goes on";
        },joined);
        await clause("The pages reported no error","real",() => { const found = t.problems.splice(0); assert.deepEqual(found,[]); return "no exception and no console error"; });
    } finally {
        own(server?.child.pid,t.ownerPid());
        if (server && server.child.exitCode === null && server.child.signalCode === null) { const ended = once(server.child,"exit"); server.child.kill("SIGTERM"); await ended; }
        put(at("release"),"");
        box.clean();
        kept = {left:box.left,used:box.verbs()};
    }
});

await clause("Every process, container, volume and folder of this run is gone, and the images are as before","real",async () => {
    for (const end = Date.now() + 10000; Date.now() < end && remaining().length;) await new Promise(done => setTimeout(done,100));
    const still = remaining();
    for (const pid of still) process.kill(pid,"SIGKILL");
    assert.deepEqual(still,[]);
    // Also those that nobody noted. Only their numbers are read.
    assert.equal(ask("/usr/bin/pgrep","-f",home),""); assert(!existsSync(home));
    if (!box) return "Docker was not used";
    const {containers,volumes,latest,images} = kept.left();
    assert.deepEqual({containers,volumes,latest},{containers:[],volumes:"",latest:true});
    const forbidden = ["pull","build","buildx","tag","push","rmi"].filter(v => kept.used.includes(v)); assert.deepEqual(forbidden,[]);
    return mine.size + " processes, " + home + ", ccc:latest has the same ID" + (images ? "" : ". Another program changed other images meanwhile");
});
report("NOT VERIFIED","A real AI, GitHub or GitLab","real","provider CLIs and outside services are not allowed here");
const total = verdict => results.filter(r => r.verdict === verdict).length;
console.log(`${total("PASS")} passed, ${total("FAIL")} failed, ${total("NOT VERIFIED")} not verified, ${Math.round((Date.now() - began) / 1000)} s`);
if (total("FAIL")) process.exitCode = 1;
