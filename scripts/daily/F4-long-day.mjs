// F4: a full working day in short time. Ten sessions, long conversations, much output and a large repository, with the page open all the time.
//   DAILY_HOURS  hours of the day, 3 by default. DAILY_TURNS  turns that every agent takes in an hour besides those typed here, 0 by default.
// This computer may be busy, so an hour is compared with the first one of the same run.
import { windowsSystemModulesOnly } from "@ccc/device-lab/providers/domain/process-identity.mjs";
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { delay, task, until, windows } from "./kit.mjs";

const hours = Number(process.env.DAILY_HOURS || 3), bulk = Number(process.env.DAILY_TURNS || 0), name = "큰 저장소", small = "작은 가게";
const {newSession,search} = createRequire(import.meta.url)("../real-tests/page-moves.cjs");
const middle = all => [...all].sort((a,b) => a - b)[Math.floor(all.length / 2)], quick = all => [...all].sort((a,b) => a - b)[Math.floor(all.length / 4)], high = all => [...all].sort((a,b) => a - b)[Math.floor(all.length * 0.95)];
/** MiB that a process holds. */
const held = pid => Math.round(Number(windows ? execFileSync("powershell.exe",["-NoProfile","-Command",windowsSystemModulesOnly + `; (Get-Process -Id ${pid}).WorkingSet64 / 1KB`],{encoding:"utf8",windowsHide:true}) : execFileSync("ps",["-o","rss=","-p",String(pid)],{encoding:"utf8"})) / 1024);

await task("F4","오래 쓰기",async t => {
    const project = t.folder(name), write = (i, text) => writeFileSync(join(project,`src/part${i % 200}/file${i}.txt`),text);
    await t.step("a repository with 20,000 files and 5,000 changes",() => {
        for (let i = 0; i < 200; i++) mkdirSync(join(project,`src/part${i}`),{recursive:true});
        for (let i = 0; i < 20000; i++) write(i,`file ${i}\nline\n`);
        writeFileSync(join(project,"many.mjs"),'let s="";for(let i=1;i<=200000;i++){s+="line "+i+" of a long output\\n";if(i%500===0){process.stdout.write(s);s=""}}console.log("ALL "+"LINES");');
        writeFileSync(join(project,"build.mjs"),'let n=0;setInterval(()=>console.log("build step "+ ++n+" compiled"),20);');
        for (const words of [["init","-q","-b","main"],["add","-A"],["commit","-q","-m","처음"]]) t.git(project,...words);
        for (let i = 0; i < 4500; i++) write(i,`file ${i}\nchanged\n`);
        for (let i = 20000; i < 20500; i++) write(i,"new\n");
    });
    const other = t.folder(small,{git:true});
    t.settleClaude(project,other);
    t.settleCodex(project,other);
    const server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open} = await t.browser(), page = await open(server.url), cdp = await page.context().newCDPSession(page);
    const api = async (action, params = {}) => {
        const answer = await fetch(server.url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(server.url).origin},body:JSON.stringify({action,...params})});
        const value = await answer.json();
        assert(answer.ok,action + ": " + value.message);
        return value;
    };
    const ids = {[name]:(await api("projectList")).projects[0].id,[small]:(await api("projectOpen",{path:other})).id};
    const list = async () => (await Promise.all(Object.values(ids).map(async project => (await api("sessionList",{project})).sessions))).flat();
    const field = page.locator(".session-talk:not([hidden]) textarea[aria-label='세션에 할 말']:visible").last();
    async function line(text) { await page.locator("[data-panel=session] .term-screen:not([hidden])").click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); }
    const words = one => `${"이 부분을 살펴보고 고쳐 줘. ".repeat(20)}\n${one.name} ${++one.turns}번째`;
    async function say(one) {
        const text = words(one);
        await field.click();
        await page.keyboard.insertText(text);
        await page.keyboard.press("Enter");
        one.shows = "답: " + text.split("\n").at(-1);
        await page.locator(".talk-answer:visible").getByText(one.shows,{exact:true}).waitFor();
    }
    /** `shows`: text by which a person sees that it is this session. */
    const all = [];
    await t.step("ten sessions",async () => {
        for (const tool of ["claude","codex","shell","claude","codex","shell","claude","shell","codex","shell"]) {
            // A project runs eight at once. The next one is refused with the reason, and the user goes on in another project.
            const of = all.length < 8 ? name : small;
            if (all.length === 8) {
                // web-support loads the browser of the kit when it is read.
                const {choose} = createRequire(import.meta.url)("../real-tests/web-support.cjs");
                await newSession(page,name);
                await choose(page,{runtime:"shell",environment:"local"});
                await page.locator("dialog[open] button[type=submit]").click();
                await page.locator("dialog[open]").getByText("개가 실행 중이라 더 열 수 없습니다").waitFor();
                await page.locator("dialog[open]").getByRole("button",{name:"취소"}).click();
            }
            const before = (await list()).map(s => s.id);
            await t.session(page,of,tool);
            const {id:session} = await until(async () => (await list()).find(s => !before.includes(s.id)),"the new session is listed");
            const one = {id:session,of,tool,name:tool + (all.length + 1),turns:0,shows:""};
            all.push(one);
            if (tool === "shell") { await page.locator("[data-panel=session] .stage[data-owner=true]").waitFor(); await line("echo i-am-" + one.name); one.shows = "i-am-" + one.name; await t.sees(page,"\n" + one.shows); }
            else { await field.waitFor(); await say(one); }
        }
    });
    /** Time from the next press of `event` to the frame in which the page shows the text, by the clock of the page. Is ready for the press when it resolves. */
    async function timed(event, wanted) {
        await page.evaluate(([type,text]) => { globalThis.shown = new Promise((done,failed) => { addEventListener(type,({timeStamp}) => {
            const look = () => {
                const places = [...document.querySelectorAll(".talk-log,.term-screen:not([hidden]) .xterm-rows")].filter(e => e.checkVisibility()), now = performance.now() - timeStamp;
                if (places.some(e => [...e.children].slice(-60).map(c => c.textContent).join("").replaceAll("\u00a0"," ").includes(text))) done(now);
                else if (now > 10000) failed(new Error("Not on screen after 10 s: " + text));
                else requestAnimationFrame(look);
            };
            requestAnimationFrame(look);
        },{capture:true,once:true}); }); globalThis.shown.catch(() => undefined); },[event,wanted]);
        return () => page.evaluate(() => globalThis.shown);
    }
    /** In the list of threads of the project, or with a search in the list on the left. */
    async function go(one, searched) {
        let row = page.locator(`.tree [data-key="s:${one.id}"]:visible`);
        if (searched) await search(page,one.of);
        else {
            await search(page,"");
            await page.locator(".tree .project button").filter({hasText:one.of}).first().click();
            const back = page.locator(".thread-open:visible [data-action=thread-list]");
            if (await back.count()) await back.click();
            const thread = one.tool === "shell" ? one.id : (await api("threadRead",{project:ids[one.of]})).threads.find(x => x.session === one.id).id;
            row = page.locator(`.thread-list [data-thread="${thread}"]`);
        }
        await row.waitFor();
        const time = await timed("pointerdown",one.shows);
        await row.click();
        return time();
    }
    /** From each key to the frame that shows its letter. */
    async function keys(one) {
        await go(one,true);
        await page.locator("[data-panel=session] .stage[data-owner=true]").waitFor();
        await page.locator("[data-panel=session] .term-screen:not([hidden])").click();
        const times = [];
        for (let i = 1; i <= 26; i++) {
            const text = "abcdefghijklmnopqrstuvwxyz".slice(0,i), time = await timed("keydown",text);
            await page.keyboard.press(text.at(-1));
            times.push(await time());
        }
        await page.keyboard.press("Control+c");
        await line((t.windows ? "cls & echo " : "clear; echo ") + one.shows);
        await t.sees(page,one.shows);
        return times;
    }
    async function memory() {
        await delay(1500);
        await cdp.send("HeapProfiler.collectGarbage");
        await cdp.send("Performance.enable");
        const {metrics} = await cdp.send("Performance.getMetrics"), of = n => metrics.find(m => m.name === n).value;
        return {server:held(t.server().identity?.pid ?? t.server().pid),terminals:held(t.owner().identity.pid),page:Math.round(of("JSHeapUsedSize") / 1048576),nodes:of("Nodes"),listeners:of("JSEventListeners")};
    }
    const shells = all.filter(s => s.tool === "shell"), [much,build,quiet] = shells, agents = all.filter(s => s.tool !== "shell"), rows = [];
    await t.step("a shell prints 200,000 lines, and the page can be used meanwhile",async () => {
        await go(much,true);
        await line("node many.mjs");
        await delay(300);
        const during = await go(agents[0],true);
        t.note(`another session is on screen ${Math.round(during)} ms after the click while 200,000 lines are printed`);
        assert(during < 1000,"slow while much is printed");
        much.shows = "ALL LINES";
        await go(much,true);
    });
    await t.step("a build that prints all the time",async () => { await go(build,true); await line("node build.mjs"); build.shows = "build step"; await t.sees(page,build.shows); });
    for (let hour = 1; hour <= hours; hour++) await t.step("hour " + hour,async () => {
        const said = bulk ? Promise.all(agents.map(async one => {
            for (let i = 0; i < bulk; i++) {
                const text = words(one), last = text.split("\n").at(-1);
                await api("talkSay",{project:ids[one.of],session:one.id,requestId:crypto.randomUUID(),text});
                await until(() => t.said[one.tool].some(s => (s.text ?? s).endsWith(last)),"the model gets " + last);
                one.shows = "답: " + last;
            }
        })) : undefined;
        const threads = [], searched = [];
        await said;
        for (let i = 0; i < 40; i++) {
            // Not in the order of the list, as a person does.
            const one = all[(i * 7 + hour) % all.length], bySearch = i % 2 === 1;
            (bySearch ? searched : threads).push(await go(one,bySearch));
            if (one.tool !== "shell" && i % 5 === 0) await say(one);
        }
        const letters = await keys(quiet);
        const times = Object.entries({threads,searched,key:letters}).flatMap(([what,all]) => [[what,middle(all)],[what + " quick",quick(all)],[what + " 95%",high(all)]]);
        rows.push({...Object.fromEntries(times),...await memory()});
        t.note(`hour ${hour}: ` + Object.entries(rows.at(-1)).map(([k,v]) => k + " " + Math.round(v)).join(", "));
        await t.picture(page,"hour-" + hour);
    });
    await t.also("the 5,000 changes are shown",async () => {
        const from = Date.now();
        await page.locator(".tools [data-tool=git]").click();
        // The list ends at 1,000 of a kind, and says so.
        await page.locator("[data-panel=git]").getByText("작업 중인 변경 1500+개").click();
        await page.locator("[data-panel=git]").getByText(/file\d+\.txt/).first().waitFor();
        t.note(`the changes are on screen after ${Date.now() - from} ms`);
        await t.picture(page,"changes");
        assert(Date.now() - from < 10000);
        const letters = await keys(quiet);
        t.note(`beside the changes: key ${Math.round(middle(letters))} ms, 95% ${Math.round(high(letters))} ms`);
    });
    await t.also("the last hour is as fast as the first one, and needs no more memory",() => {
        const first = rows[0], last = rows.at(-1);
        // The quicker quarter says what the page needs, the others also what else the computer does.
        for (const k of ["threads quick","searched quick","key quick"]) assert(last[k] < first[k] * 2 + 100,`${k}: ${first[k]} ms, then ${last[k]} ms`);
        for (const row of rows) { assert(row.threads < 1000 && row.searched < 1000,"a session comes within a second"); assert(row.key < 200,"a letter comes at once"); }
        // Each look at 5,000 changes leaves garbage, which Node collects late: the server goes up to about 450 MiB and falls to 190 again.
        for (const {server:size} of rows) assert(size < 700,`the server holds ${size} MiB`);
        // Both of the last two hours: what is filled once stays then.
        const [a,b,c] = rows.slice(-3);
        if (c) for (const [k,most] of Object.entries({terminals:20,page:5,nodes:4000,listeners:400})) assert(b[k] - a[k] < most || c[k] - b[k] < most,`${k} grows: ${a[k]}, ${b[k]}, ${c[k]}`);
    });
    await t.also("nobody waits for the end of the sessions, and nothing of them stays",async () => {
        const client = crypto.randomUUID();
        for (const one of all) { const it = {project:ids[one.of],id:one.id,client}; await api("sessionClaim",it); await api("sessionStop",it); }
        await until(async () => (await list()).every(s => s.state !== "running"),"the sessions end");
        t.note("all sessions ended: " + JSON.stringify(await memory()));
        assert.equal(t.running().some(p => /build\.mjs/.test(p.command)),false,"the build ended");
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
    rmSync(project,{recursive:true,force:true});
});
