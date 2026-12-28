// Acceptance scenario 7: how fast the page opens, how a history of 50,000 commits scrolls, what 150 changes of panel and
// session leave behind, and what the page and the processes do while nobody uses or sees them. One user, one flow.
//   node scripts/acceptance/7.mjs [folder for pictures]      (dist must be built; PW and BIN choose another browser)
//   BEFORE=<built checkout> ROUNDS=3 node scripts/acceptance/7.mjs    also compares with an older page, taking turns
// The page before the product build is the one of commit 4e3e8e7c. Its parent d3587b7c has neither `ccc agent serve` nor a page.
// Everything runs in a temporary HOME. Prints one line per clause and exits non-zero on a FAIL.
//   real       a real server, terminal owner, shells, Git and Chromium
//   simulated  Chromium without a window cannot be covered, so the page is told that it is hidden
// The API is used only to find IDs. A time that misses its limit is measured again, and while the computer is
// busier than it has processors it is not judged.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism, homedir, loadavg } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { changes, children, coldLoad, earlier, frames, frameText, history, idle, idleText, load, median, memory, memoryText, present, processText, usage } from "./7-measure.mjs";
import { trialHome } from "../real-tests/trial-home.cjs";

const older = process.env.BEFORE ? resolve(process.env.BEFORE) : undefined, rounds = Number(process.env.ROUNDS || 3);
process.chdir(join(dirname(fileURLToPath(import.meta.url)),"../.."));
const here = process.cwd();
process.env.PW ||= "/opt/homebrew/lib/node_modules/openclaw/node_modules/playwright-core";
if (!process.env.BIN) {
    const root = join(homedir(),"Library/Caches/ms-playwright/chromium-1247");
    for (const folder of existsSync(root) ? readdirSync(root).filter(n => n.startsWith("chrome-mac")) : [])
        process.env.BIN = join(root,folder,"Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
}
const {sandbox,center,below,alive} = createRequire(import.meta.url)("../real-tests/web-support.cjs");
const pictures = process.argv[2] && resolve(process.argv[2]);
if (pictures) { mkdirSync(pictures,{recursive:true}); process.env.CCC_WEB_TEST_ARTIFACTS = pictures; }

const commits = 50000, began = Date.now(), results = [];
class Unclear extends Error {}
function report(verdict, name, kind, text) {
    results.push({verdict,name});
    console.log(verdict.padEnd(12) + " " + name + " [" + kind + "] " + String(text).split("\n").slice(0,6).join(" | ").replace(/http:\/\/127\.0\.0\.1:\d+\/\w+/g,"[page]"));
}
/** A clause that failed does not stop the others. `needs` are results without which it would prove nothing. */
async function clause(name, kind, run, ...needs) {
    if (needs.includes(false)) { report("NOT VERIFIED",name,kind,"an earlier step that it depends on failed"); return false; }
    try { report("PASS",name,kind,await run()); return true; }
    catch (error) { report(error instanceof Unclear ? "NOT VERIFIED" : "FAIL",name,kind,error.message); return false; }
}
/** Measures up to three times. Only a limit that is missed every time counts, and not on an overloaded computer. */
async function within(measure, check) {
    for (let n = 1;; n++) {
        const value = await measure();
        try { check(value); return value; }
        catch (error) {
            if (n < 3) continue;
            if (loadavg()[0] > availableParallelism()) throw new Unclear("load " + load() + " on " + availableParallelism() + " processors, last result: " + error.message);
            throw error;
        }
    }
}
const most = (value, limit, what) => assert(value <= limit,`${what} ${value.toFixed(1)}, limit ${limit}`);
const kb = n => (n / 1024).toFixed(1) + " KiB", ms = n => n.toFixed(0) + " ms";
const mine = new Set();
let home;

await sandbox(async t => {
    home = t.home;
    const one = t.folder("one"), two = t.folder("two"), l = selector => page.locator(selector);
    const count = history(one,t.home,commits), git = (...args) => execFileSync("/usr/bin/git",args,{cwd:one,env:{PATH:"/usr/bin:/bin",...trialHome(t.home),GIT_CONFIG_NOSYSTEM:"1"},encoding:"utf8"}).trim();
    const server = await t.serve(one), serverPid = children(process.pid)[0], {browser} = await t.browser(), page = await present.open(t,browser,server.url);
    let shots = 0;
    const picture = async name => { if (pictures) await page.screenshot({path:join(pictures,String(++shots).padStart(2,"0") + "-" + name + ".png")}); };
    const panel = '[data-panel="git"]', graph = panel + " .git-graph";
    const show = async id => { await l(`.tree [data-key="s:${id}"]`).click(); await l(`.tree [data-key="s:${id}"][aria-current]`).waitFor(); };
    const type = async text => { await l(center + " .term-screen:not([hidden]) textarea").focus(); await t.line(page,text); };

    let shells;
    const opened = await clause("Two projects, three shells","real",async () => {
        await present.shell(t,page,"MARK-first");
        await present.shell(t,page,"MARK-second");
        await page.getByLabel("프로젝트 만들기").click();
        await l("dialog [data-action=add-folder]").click();
        await l("dialog input[name=path]").fill(two);
        await l("dialog [data-action=use-folder]").click();
        await l("dialog button[type=submit]").click();
        await l("dialog").getByRole("heading",{name:"two에 새 스레드"}).waitFor();
        await page.keyboard.press("Escape");
        await l("dialog").waitFor({state:"detached"});
        await l(".overview h1").getByText("two").waitFor();
        await t.start(page,"two");
        await t.line(page,"echo MARK-third");
        await t.sees(page,"MARK-third");
        shells = await present.ids(page);
        assert.equal(shells.length,3);
        mine.add(serverPid); mine.add(t.ownerPid());
        for (const {projects} of [await server.api("projectList")]) for (const p of projects) for (const s of (await server.api("sessionList",{project:p.id})).sessions) mine.add(s.pid);
        return "one has " + count + " commits, server " + serverPid + ", terminal owner " + t.ownerPid();
    });
    if (!opened) return report("NOT VERIFIED","Everything after the three shells","real","the shells did not start");
    const [first,second,third] = shells;
    await show(first);

    // 1. Opening the page with nothing in the browser cache.
    await clause("First load: list of the shells beside the Inbox","real",async () => {
        const {seen,bytes,files,requests} = await within(async () => {
            const all = []; for (let n = 0; n < 3; n++) all.push(await coldLoad(browser,server.url + "#inbox",[{...present.steps(first)[0],click:false}]));
            return {...all[0],seen:median(all.map(a => a.seen.list))};
        },r => { most(r.seen,1000,"ms"); most(r.bytes / 1024,64,"KiB"); });
        const large = files.filter(f => /^(dock|screen|view|editor|surface|terminal|review)/.test(f));
        assert.deepEqual(large,[],"Large modules that this screen does not use");
        return `median ${ms(seen)} of 3, ${kb(bytes)} in ${requests} answers, no terminal, arrangement or editor code (load ${load()})`;
    });
    // Without an address the page opens the project where the user can work, so the arrangement and the terminal follow the list.
    await clause("First load without an address: list of the shells","real",async () => {
        const {seen,bytes,requests} = await within(async () => {
            const all = []; for (let n = 0; n < 3; n++) all.push(await coldLoad(browser,server.url,[{...present.steps(first)[0],click:false}]));
            return {...all[0],seen:median(all.map(a => a.seen.list))};
        },r => { most(r.seen,1000,"ms"); most(r.bytes / 1024,300,"KiB"); });
        return `median ${ms(seen)} of 3, ${kb(bytes)} in ${requests} answers with the screen of the project (load ${load()})`;
    });
    await clause("First load: list, one click, output of the running shell","real",async () => {
        const {times,bytes,files} = await within(async () => {
            const all = []; for (let n = 0; n < 3; n++) all.push(await coldLoad(browser,server.url,present.steps(first,"MARK-first")));
            return {...all[0],times:all.map(a => a.seen.terminal)};
        },r => { most(median(r.times),1500,"ms"); most(r.bytes / 1024,300,"KiB"); });
        assert(!files.some(f => /^editor-(?!panel)/.test(f)),"The editor was loaded");
        return `median ${ms(median(times))}, slowest ${ms(Math.max(...times))} of 3, ${kb(bytes)} (load ${load()})`;
    });

    // 2. The history, beside a shell. `line`: the height of one commit in pixels.
    const line = 28;
    let box;
    const listed = await clause(commits + " commits open beside the shell","real",async () => {
        const at = performance.now();
        await l('[data-tool="git"]').click();
        await l(panel).getByRole("tab",{name:"기록"}).click();
        await l(graph + " svg").first().waitFor();
        const took = performance.now() - at;
        most(took,5000,"ms");
        box = await l(graph).boundingBox();
        const rows = await l(graph + " .git-row").count(), height = await l(graph + " .git-sizer").evaluate(e => e.offsetHeight);
        assert(rows < 60,rows + " rows were drawn");
        assert.equal(height,(count + 1) * line);
        await picture("history");
        return `${ms(took)} from the click to the first commits, ${rows} of ${count + 1} rows drawn`;
    });
    const wheel = (distance, speed) => page.cdp.send("Input.synthesizeScrollGesture",{x:box.x + box.width / 2,y:box.y + box.height / 2,yDistance:-distance,speed,gestureSourceType:"mouse",preventFling:true});
    /** Like dragging the scroll bar: returns when every row in view has its commit. */
    const place = async at => {
        await l(graph).evaluate((e,v) => { e.scrollTop = v; },at);
        await t.delay(20);
        await t.until(async () => await l(graph + " .subject").count() > 10 && !await l(graph + " .loading").count(),"rows at " + at);
    };
    const top = () => l(graph).evaluate(e => e.scrollTop);
    const smooth = f => { most(f.median,20,"median frame ms"); most(f.p95,34,"p95 frame ms"); most(f.worst,150,"worst frame ms"); };
    await clause("Scrolling with the wheel","real",async () => {
        const rest = await frames(page,() => t.delay(700)), lines = [];
        for (const [distance,speed,what] of [[8000,4000,"reading speed, 150 commits/s"],[40000,20000,"fast, 770 commits/s"],[-120000,60000,"very fast, 2300 commits/s"]]) {
            const f = await within(async () => {
                const from = distance < 0 ? 500000 : 300000;
                await place(from);
                const f = await frames(page,() => wheel(distance,speed),graph + " .loading");
                assert(Math.abs(await top() - from) >= Math.abs(distance) * .9,"The list did not move");
                return f;
            },smooth);
            lines.push(`${what}: ${frameText(f)}, rows still empty in ${(f.empty * 100).toFixed(0)}% of them`);
        }
        return `at rest: ${frameText(rest)}; ` + lines.join("; ") + ` (load ${load()})`;
    },listed);
    await clause("Jumps to any place show the right commits","real",async () => {
        const order = git("log","--all","--topo-order","--format=%s").split("\n"), times = [];
        assert.equal(order.length,count);
        for (const part of [.5,.08,.93,.31,1]) {
            const at = performance.now();
            await place(Math.round(count * line * part));
            times.push(performance.now() - at);
            const seen = await l(graph + " .git-row:not(.changes) .subject").allTextContents();
            assert.equal(new Set(seen).size,seen.length,"A commit is shown twice");
            for (const subject of seen) assert(order.includes(subject),subject + " is not a commit");
        }
        const last = await l(graph + " .git-row .subject").evaluateAll(all => all.map(e => [parseFloat(e.closest(".git-row").style.top),e.textContent]).sort((a,b) => b[0] - a[0])[0][1]);
        assert.equal(last,"첫 커밋 1");
        await picture("first-commit");
        return `5 jumps, median ${ms(median(times))}, slowest ${ms(Math.max(...times))} until every row has its commit, the end is the first commit`;
    },listed);
    await clause("Scrolling while the shell beside it prints","real",async () => {
        await type("i=0; while [ $i -lt 400 ]; do i=$((i+1)); printf 'line %04d of a long build\\n' $i; sleep 0.01; done; echo done-$((400+1))");
        await t.sees(page,"line 00");
        await place(200000);
        const f = await within(() => frames(page,() => wheel(30000,10000)),smooth);
        await t.until(async () => (await t.screen(page)).includes("done-401"),"end of the output",30000);
        assert.match(await t.screen(page),/line 0399[^]*line 0400/);
        assert.equal(await l(center + " .term-screen:not([hidden])").getAttribute("data-missing"),null);
        return frameText(f) + ", the output is complete";
    },listed);
    await clause("A commit made in the shell appears and the chosen old commit stays in place","real",async () => {
        await place(line * 30000);
        // By place on the screen: the rows are not in order in the document, and some lie outside the visible part.
        const middle = {x:box.x + box.width / 2,y:box.y + box.height / 2}, tab = name => l(panel).getByRole("tab",{name});
        const subject = await page.evaluate(({x,y}) => document.elementFromPoint(x,y).closest(".git-row").querySelector(".subject").textContent,middle);
        const chosen = l(graph + " .git-row[aria-selected=true]"), height = () => l(graph + " .git-sizer").evaluate(e => e.offsetHeight), was = await height();
        const y = async () => (await chosen.boundingBox()).y;
        await page.mouse.click(middle.x,middle.y);
        // In a narrow panel the commit takes the place of the list. The user goes back to the list.
        await l(panel + " .git-detail").getByText(subject).waitFor();
        await tab("기록").click();
        await t.until(async () => await chosen.count(),"the chosen commit after going back");
        assert.equal(await chosen.locator(".subject").textContent(),subject);
        const at = await y();
        await type("git commit -q --allow-empty -m 'from the shell'");
        const began = performance.now(), f = await frames(page,() => t.until(async () => await height() === was + line,"the new commit in the list",70000)), took = performance.now() - began;
        await t.until(async () => await chosen.count() && !await l(graph + " .loading").count(),"the chosen commit after the new one");
        assert.equal(await chosen.locator(".subject").textContent(),subject);
        most(Math.abs(await y() - at),2,"pixels moved");
        await picture("chosen-commit");
        // The same while the list is not on screen.
        await tab("변경").click();
        const answered = page.waitForResponse(r => r.request().postData()?.includes('"gitGraph"'),{timeout:70000});
        await type("git commit -q --allow-empty -m 'another one'");
        await answered;
        await t.delay(200);
        await tab("기록").click();
        await t.until(async () => await height() === was + 2 * line,"both commits in the list");
        await t.until(async () => await chosen.count() && !await l(graph + " .loading").count(),"the chosen commit after a commit that came while the list was hidden").catch(async error => { await picture("chosen-commit-lost"); throw error; });
        most(Math.abs(await y() - at),box.height,"pixels moved");
        await place(0);
        await l(graph).getByText("another one").waitFor();
        await l(graph).getByText("from the shell").waitFor();
        return `${(took / 1000).toFixed(1)} s until the page noticed it, ${frameText(f)}`;
    },listed);

    // 3. Panels and sessions, again and again.
    const tool = (name, shown) => ({click:`[data-tool="${name}"]`,shown:`[data-panel="${name}"] ${shown}`}), to = id => ({click:`.tree [data-key="s:${id}"]`,shown:`.tree [data-key="s:${id}"][aria-current]`});
    const pageOf = name => ({click:`[data-key="v:${name}"]`,shown:`[data-page="${name}"]`});
    const targets = [to(first),tool("git",".git-bar"),to(third),tool("files",".file-list"),pageOf("home"),{click:"#settings",shown:'[data-page="settings"]'},to(second),tool("terminal",".term"),tool("graph",".graph"),pageOf("home"),{click:'.home [data-part="notices"] header button',shown:'[data-page="inbox"]'},pageOf("settings")];
    let sizes;
    const switched = await clause("150 changes of panel and session","real",async () => {
        const start = await memory(page);
        await changes(page,targets,targets.length); // every module is loaded once
        sizes = [await memory(page)];
        const at = performance.now();
        for (let n = 0; n < 3; n++) { await changes(page,targets,50); await t.delay(200); sizes.push(await memory(page)); }
        // Closing a panel and opening it again builds it anew.
        await show(first);
        for (let n = 0; n < 10; n++) { await l('.dv-default-tab[data-tab="files"]').getByRole("button").click(); await l('[data-panel="files"]').waitFor({state:"detached"}); await l('[data-tool="files"]').click(); await l('[data-panel="files"] .file-list').waitFor(); }
        sizes.push(await memory(page));
        assert(await l(".xterm").count() <= 6);
        return `${ms((performance.now() - at) / 160)} each. Before: ${memoryText(start)}. After 0, 50, 100, 150 and 10 times closing and opening: ${sizes.map(memoryText).join(" / ")}`;
    });
    await clause("The heap does not grow with every change","real",() => { most(sizes[3].heap - sizes[1].heap,2,"MiB more from 50 to 150 changes"); most(sizes[4].heap,25,"MiB"); return `${(sizes[3].heap - sizes[1].heap).toFixed(2)} MiB more from 50 to 150 changes`; },switched);
    await clause("Removed parts of the page and their listeners are released","real",async () => {
        most(sizes[3].detached - sizes[1].detached,200,"nodes outside the document more from 50 to 150");
        most(sizes[3].listeners - sizes[1].listeners,30,"listeners more from 50 to 150");
        most(sizes[4].detached - sizes[3].detached,200,"nodes outside the document more after closing and opening");
        most(sizes[4].listeners - sizes[3].listeners,30,"listeners more after closing and opening");
        return `from 50 to 150 changes ${sizes[3].detached - sizes[1].detached} nodes outside the document and ${sizes[3].listeners - sizes[1].listeners} listeners, after closing and opening ${sizes[4].detached - sizes[3].detached} and ${sizes[4].listeners - sizes[3].listeners}`;
    },switched);
    await picture("after-changes");

    // The new shell is not on screen while a panel below takes half of its height. Then its program prints and the user watches.
    let extra;
    /** The lines a person can see: rows of the terminal that lie inside its frame. */
    const inView = () => page.evaluate(selector => {
        const frame = document.querySelector(selector), box = frame.getBoundingClientRect();
        return [...frame.querySelectorAll(".xterm-rows > div")].filter(row => { const r = row.getBoundingClientRect(); return r.top >= box.top - 2 && r.bottom <= box.bottom + 2; }).map(row => row.textContent.replaceAll("\u00a0"," ").trim()).filter(Boolean);
    },center + " .term-screen:not([hidden])");
    await clause("A shell whose place became smaller behind another one shows its end, typed text and new output","real",async () => {
        await t.tool(page,"layout");
        await present.shell(t,page,"MARK-extra");
        extra = (await present.ids(page)).find(id => !shells.includes(id));
        for (const p of (await server.api("projectList")).projects) for (const s of (await server.api("sessionList",{project:p.id})).sessions) mine.add(s.pid);
        await type("seq 1 60; (sleep 4; seq -f 'new %03.0f' 1 200) &");
        await t.sees(page,"60");
        await show(second);
        await l('[data-tool="terminal"]').click();
        await l('[data-panel="terminal"] .term').waitFor();
        // The pace of a person: the page has drawn each step.
        await t.delay(400);
        await show(extra);
        await t.delay(400);
        const lines = [], broken = [], look = async (what, text) => {
            const good = await t.until(async () => (await inView()).some(row => row.includes(text)),what,6000).catch(() => false), rows = await inView();
            lines.push(`${what}: ${rows.length} lines in view, "${rows[0]}" to "${rows.at(-1)}"`);
            if (!good) { broken.push(what); await picture("shell-" + broken.length); }
        };
        await look("back, printed 1 to 60",/* the prompt */ "sh-");
        await look("the program went on to new 200","new 200");
        await l(center + " .term-screen:not([hidden]) textarea").focus();
        await page.keyboard.type("echo visible");
        await look("typed echo visible","echo visible");
        await page.keyboard.press("Enter");
        assert(!broken.length,"Not shown: " + broken.join(", ") + ". " + lines.join("; "));
        return lines.join("; ");
    },switched);

    // 4. Nobody types. First the page is on screen, then it is hidden.
    const pids = [serverPid,t.ownerPid()], names = ["server","terminal owner"];
    let seen;
    await show(first);
    await l('[data-tool="git"]').click();
    await l(panel + " .git-bar").waitFor();
    if (!await t.until(async () => (await inView()).at(-1)?.startsWith("sh-"),"prompt",1000).catch(() => false)) await page.reload(); // so the next clauses do not depend on the one above
    await l(center + " .stage[data-owner=true]").waitFor();
    await clause("Questions of a page that is on screen, with a shell and Git","real",async () => {
        seen = await within(() => idle(page,page.calls,pids,12),i => most(i.perMinute,90,"requests per minute"));
        return idleText(seen);
    });
    await clause("A hidden page asks nothing","simulated",async () => {
        // The shell starts to print later, while the page is hidden.
        await type("clear; sleep 13; i=0; while [ $i -lt 300 ]; do i=$((i+1)); printf 'late %04d\\n' $i; done");
        await t.hidden(page,true);
        const quiet = await idle(page,page.calls,pids,10);
        assert.equal(quiet.count,0,JSON.stringify(quiet.kinds));
        await t.delay(3500);
        const from = page.calls.length;
        await t.delay(1000);
        assert.equal(page.calls.length,from,"Output of the shell woke the hidden page");
        assert(!(await t.screen(page)).includes("late 0"),"The hidden terminal was drawn");
        const at = performance.now();
        await t.hidden(page,false);
        await t.sees(page,"late 0300");
        const took = performance.now() - at;
        assert.equal(await l(center + " .term-screen:not([hidden])").getAttribute("data-missing"),null);
        const rows = await inView();
        assert.deepEqual(rows.slice(-4,-1),["late 0298","late 0299","late 0300"]);
        seen.hidden = quiet;
        return `${idleText(quiet)}; the output that came meanwhile is there ${ms(took)} after the return`;
    });
    await clause("After the return the user types on in the same terminal without a click","simulated",async () => {
        await l(center + " .term-screen:not([hidden]) textarea").focus();
        await t.hidden(page,true);
        await t.delay(300);
        await t.hidden(page,false);
        await t.delay(500);
        const focus = await page.evaluate(() => document.activeElement.className || document.activeElement.tagName);
        // Keys, not inserted text: the browser protocol inserts text into the last field also without the focus.
        await page.keyboard.type('echo typed > "$HOME/after-return"');
        await page.keyboard.press("Enter");
        await t.until(() => t.content("after-return"),"typed text",3000).catch(() => { throw new Error("The text did not arrive. The terminal had the focus before the page was hidden, now " + focus + " has it"); });
        return "it arrived";
    });
    await clause("Server and terminal owner while idle","real",() => {
        assert(seen,"not measured");
        const all = [seen,seen.hidden].filter(Boolean);
        for (const i of all) { most(i.processes[0].percent,10,"% CPU of the server"); most(i.processes[1].percent,5,"% CPU of the terminal owner"); most(i.processes[0].rss,400,"MiB of the server"); most(i.processes[1].rss,200,"MiB of the terminal owner"); }
        return `page on screen: ${processText(names,seen)}` + (seen.hidden ? `; page hidden: ${processText(names,seen.hidden)}` : "") + ` (load ${load()})`;
    });
    await picture("idle");
    assert.equal((await present.ids(page)).length,extra ? 4 : 3);
});
report([...mine].some(alive) || existsSync(home) ? "FAIL" : "PASS","Every process ended and the folder is gone","real",[...mine].filter(alive).join(", ") || mine.size + " processes");

/** The same measurements on both pages, one after the other in changing order, each time with a new HOME and browser. */
async function compare() {
    const template = mkdtempSync("/tmp/ccc-h-"), measured = {before:[],now:[]};
    try {
        history(template,template,commits);
        const side = async name => {
            const kind = name === "now" ? present : earlier, result = {load:load()};
            process.chdir(name === "now" ? here : older);
            await sandbox(async t => {
                const one = join(t.home,"one");
                cpSync(template,one,{recursive:true});
                const server = await t.serve(one), pid = children(process.pid)[0], {browser} = await t.browser(), page = await kind.open(t,browser,server.url);
                for (const word of ["MARK-a","MARK-b","MARK-c"]) await kind.shell(t,page,word);
                const ids = await kind.ids(page), steps = kind.steps(ids[0],"MARK-a"), list = [], shell = [];
                for (let n = 0; n < 3; n++) { list.push(await coldLoad(browser,server.url,[{...steps[0],click:false}])); shell.push(await coldLoad(browser,server.url,steps)); }
                Object.assign(result,{list:median(list.map(r => r.seen.list)),listBytes:list[0].bytes,terminal:median(shell.map(r => r.seen.terminal)),terminalBytes:shell[0].bytes});
                const targets = kind.targets(ids);
                await changes(page,targets,targets.length);
                result.sizes = [await memory(page)];
                for (let n = 0; n < 3; n++) { await changes(page,targets,50); await t.delay(200); result.sizes.push(await memory(page)); }
                await changes(page,targets,1); await kind.side(page,"git");
                result.seen = await idle(page,page.calls,[pid,t.ownerPid()],12);
                await t.hidden(page,true);
                result.hidden = await idle(page,page.calls,[pid,t.ownerPid()],12);
                await t.hidden(page,false);
                await page.locator(".term-screen:not([hidden]) textarea").first().focus();
                await t.delay(300);
                await t.hidden(page,true);
                await t.delay(300);
                await t.hidden(page,false);
                await t.delay(500);
                await page.keyboard.type('echo typed > "$HOME/after-return"');
                await page.keyboard.press("Enter");
                result.typed = await t.until(() => t.content("after-return"),"typed text",3000).then(() => true,() => false);
            });
            if (!result.hidden) throw new Error("The " + name + " page could not be measured");
            measured[name].push(result);
            console.log(`  ${name.padEnd(6)} load ${result.load}: list ${ms(result.list)} ${kb(result.listBytes)}, terminal ${ms(result.terminal)} ${kb(result.terminalBytes)}, heap ${result.sizes.map(s => s.heap.toFixed(1)).join(" ")} MiB, typed text after the return ${result.typed ? "arrives" : "is lost"}, outside the document ${result.sizes.map(s => s.detached).join(" ")}, listeners ${result.sizes.map(s => s.listeners).join(" ")}`);
            console.log(`         on screen ${idleText(result.seen)}, ${processText(["server","owner"],result.seen)}; hidden ${idleText(result.hidden)}, ${processText(["server","owner"],result.hidden)}`);
        };
        for (let n = 0; n < rounds; n++) for (const name of n % 2 ? ["now","before"] : ["before","now"]) await side(name);
    } finally { process.chdir(here); rmSync(template,{recursive:true,force:true}); }
    const both = value => [median(measured.before.map(value)),median(measured.now.map(value))];
    const against = (name, unit, value, factor, extra) => clause("Before and now: " + name,"real",() => {
        const [was,is] = both(value);
        assert(is <= was * factor + extra,`before ${was.toFixed(1)}, now ${is.toFixed(1)} ${unit}`);
        return `before ${was.toFixed(1)}, now ${is.toFixed(1)} ${unit}`;
    });
    // A page that does more may need a little more. Limits are for what a user would notice.
    await against("time to the list","ms",r => r.list,1.5,50);
    await against("time to the output of a shell","ms",r => r.terminal,1.5,50);
    await against("bytes until the list","KiB",r => r.listBytes / 1024,1.5,10);
    await against("bytes until the output of a shell","KiB",r => r.terminalBytes / 1024,1.5,10);
    await against("heap after 150 changes","MiB",r => r.sizes[3].heap,1.5,3);
    await against("heap growth from 50 to 150 changes","MiB",r => r.sizes[3].heap - r.sizes[1].heap,1,1);
    await against("nodes outside the document after 150 changes","",r => r.sizes[3].detached,1.5,300);
    await against("requests per minute on screen","",r => r.seen.perMinute,1,0);
    await against("requests per minute hidden","",r => r.hidden.perMinute,1,0);
    await against("CPU of the server, page on screen","%",r => r.seen.processes[0].percent,1.2,1);
    await against("CPU of the server, page hidden","%",r => r.hidden.processes[0].percent,1.2,1);
    await against("memory of the server","MiB",r => r.hidden.processes[0].rss,1.5,50);
    await clause("Before and now: keys after the return to the page","simulated",() => {
        const [was,is] = [measured.before,measured.now].map(all => all.filter(r => r.typed).length + " of " + all.length);
        assert(measured.now.every(r => r.typed) || !measured.before.some(r => r.typed),`arrive before ${was}, now ${is} times`);
        return `arrive before ${was}, now ${is} times`;
    });
    // Before, the shells ended with the server. A process that keeps them has no counterpart there; its own limit is above.
    const [was,is] = both(r => r.hidden.processes[0].rss), owner = median(measured.now.map(r => r.hidden.processes[1].rss));
    report("NOT VERIFIED","Before and now: memory of the terminal owner","real",`before there was no such process. Server and owner together: before ${was.toFixed(0)}, now ${(is + owner).toFixed(0)} MiB`);
}
if (older) await clause("Comparison with " + older.split("/").at(-1),"real",async () => { await compare(); return rounds + " rounds each, in turns"; });
else report("NOT VERIFIED","Before and now","real","set BEFORE to a built checkout of 4e3e8e7c. The page before had no history of commits, so there is nothing to compare for scrolling");

const failed = results.filter(r => r.verdict === "FAIL");
console.log(`${results.filter(r => r.verdict === "PASS").length} passed, ${failed.length} failed, ${results.filter(r => r.verdict === "NOT VERIFIED").length} not verified in ${((Date.now() - began) / 1000).toFixed(0)} s, load ${load()} on ${availableParallelism()} processors`);
if (failed.length) process.exitCode = 1;
