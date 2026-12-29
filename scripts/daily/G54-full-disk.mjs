// G54: the disk fills up and gets free again, over and over, while a person works: talks, half a sentence, files, a shell, commits, projects, settings,
// an automation, closing sessions, a restart and a sudden end. Afterwards nothing is lost, sent twice or gone back, and everything goes on by itself.
//   DAILY_SMALL_DISK  folder on a small disk of its own that the user can write. The home of the task lies on it.
//   DAILY_ROUNDS      most rounds (default: as many as fit into DAILY_MINUTES)
import { strict as assert } from "node:assert";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, statfsSync, truncateSync, writeFileSync, writeSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { alive, delay, task, until } from "./kit.mjs";

const small = process.env.DAILY_SMALL_DISK, linux = process.platform === "linux", minutes = Number(process.env.DAILY_MINUTES) || 15, end = Date.now() + (minutes - 4) * 60_000, most = Number(process.env.DAILY_ROUNDS) || Infinity;
if (!small) throw new Error("G54 needs DAILY_SMALL_DISK.");
const only = process.env.DAILY_WAYS?.split(",");

/** Tells whether the server stands still or the whole machine: how long its answer and a small file on either disk take, and on a Mac what the server does. */
function watch(address, pid) {
    let over = false;
    const time = async work => { const from = Date.now(); await work().catch(() => undefined); return Date.now() - from; };
    const file = folder => time(() => writeFile(join(folder,"watch-" + process.pid),"x"));
    const loop = async (name, work, slow) => { while (!over) { const from = new Date().toISOString().slice(11,19), ms = await work(); if (ms > slow) console.log(`     slow since ${from}: ${name} ${ms} ms`); await delay(1000); } };
    void loop("small disk",() => file(small),2000); void loop("own disk",() => file(tmpdir()),2000);
    void loop("server",async () => {
        const late = setTimeout(() => { if (process.platform === "darwin") execFile("/usr/bin/sample",[String(pid()),"1"],{maxBuffer:1 << 26,timeout:30000},(error,text) => {
            console.log("     the server does:\n" + (/Call graph:[^]*?(?=\n    \d+ Thread_(?!.*main)|Total number)/.exec(text)?.[0] ?? String(error)).split("\n").slice(0,60).map(line => line.slice(0,170)).join("\n")); }); },3000);
        try { return await time(() => fetch(new URL("/",address()),{signal:AbortSignal.timeout(60000)})); } finally { clearTimeout(late); }
    },3000);
    return () => { over = true; };
}

/** What a disk without room does. Each gives the way back. Many files, because a Mac needs some room even to delete one. */
const full = errors => errors?.code === "ENOSPC", piece = 16 << 20;
const disk = (() => {
    const path = join(small,"full"), many = join(small,"many");
    let timer, count = 0;
    /** Leaves not one byte. */
    function fill() {
        for (;;) {
            let file; try { file = openSync(path + count,"a"); } catch (error) { if (full(error)) return; throw error; }
            let room = true;
            try { for (let size = 1 << 20; size; size >>= 1) for (const data = Buffer.alloc(size); statSync(path + count).size < piece;) try { writeSync(file,data); } catch (error) { if (!full(error)) throw error; room = false; break; } }
            finally { closeSync(file); }
            if (!room) return;
            count++;
        }
    }
    const empty = () => { for (const name of readdirSync(small)) if (/^full\d+$/.test(name)) rmSync(join(small,name),{force:true}); count = 0; };
    function free() {
        clearInterval(timer);
        for (let left = 40; ; left--) try { empty(); break; } catch (error) { if (!left) throw error; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,250); }
        rmSync(many,{recursive:true,force:true});
    }
    const keep = work => { work(); timer = setInterval(work,250); };
    return {free,
        // What a program gives back is taken at once by the others that write to this disk.
        zero:() => keep(fill),
        few() { fill(); for (let i = count; i >= 0; i--) if (existsSync(path + i) && statSync(path + i).size > 24 << 10) { try { truncateSync(path + i,statSync(path + i).size - (24 << 10)); } catch (error) { if (!full(error)) throw error; rmSync(path + i); } break; } },
        inodes() { mkdirSync(many,{recursive:true}); let i = 0; keep(() => { for (;;) try { writeFileSync(join(many,String(i++)),""); } catch (error) { if (error.code !== "ENOSPC") throw error; break; } }); },
        flutter() { let on = false; const turn = () => { on = !on; if (on) fill(); else empty(); }; turn(); timer = setInterval(() => { try { turn(); } catch (error) { if (!full(error)) throw error; } },1000); }};
})();

await task("G54","디스크가 차고 비기를 되풀이하는 동안",async t => {
    t.env.CCC_AUTOMATION = "1";
    t.after(disk.free);
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}}), more = Array.from({length:60},(_,i) => join(t.home,"더 " + (i + 1)));
    t.settleClaude(project,...more); t.settleCodex(project,...more);
    let server = await t.serve(project);
    if (process.env.DAILY_WATCH) t.after(watch(() => server.url,() => t.server()?.identity?.pid ?? t.server()?.pid));
    const user = await t.browser({width:1400,height:900});
    let page = await user.open(server.url), round = 0, bad = 0;
    const dialog = () => page.locator("dialog[open]"), log = () => page.locator(".term").getByRole("log",{name:"대화"}), field = () => page.locator(".term").getByLabel("세션에 할 말");
    const shot = name => t.picture(page,"r" + String(round).padStart(3,"0") + "-" + name);
    const api = (action, body = {}) => page.evaluate(async ([action,body]) => (await fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,...body})})).json(),[action,body]);
    const its = {}, said = {claude:[],codex:[]}, commits = [], projects = new Set(["가게 shop"]), faults = [];
    const wrong = text => { faults.push(`round ${round}: ${text}`); console.log("WRONG " + text); };
    const given = (tool, words) => t.said[tool].filter(s => (tool === "claude" ? s.text : s).includes(words)).length;
    /** After a sudden end each session goes on in a new one, which the page finds by itself. */
    const locate = async who => {
        let all, next;
        await until(async () => {
            all = await t.moves.sessions(page); const open = all.filter(s => !["exited","lost"].includes(s.state) && s.closed === undefined);
            return next = open.find(s => s.id === its[who]) ?? open.filter(s => s.refs?.runtime === who && (who === "shell" || s.title === who + " 첫말")).at(-1);
        },"the session of " + who,45000).catch(() => undefined);
        if (next?.id === its[who]) return;
        console.log(`     ${who} goes on as ${next?.id.slice(0,8)}`);
        if (next) its[who] = next.id; else { wrong(`the session of ${who} is not there any more: ` + JSON.stringify(all).slice(0,1500)); if (who === "shell") await newTalk("shell"); }
    };
    const show = async who => { await t.moves.show(page,its[who]); await (who === "shell" || who === "extra" ? page.locator(".term-screen:not([hidden])").last() : field()).waitFor({timeout:10000}); };
    const say = async words => { await field().click(); await page.keyboard.press("ControlOrMeta+A"); await page.keyboard.insertText(words); await page.keyboard.press("Enter"); };
    /** What the page says about the trouble. */
    const says = async () => [...new Set((await page.evaluate(() => document.body.innerText)).split("\n").filter(l => /디스크|공간|못했|못 했|않았|연결 끊|오류|실패|ENOSPC|[Ee]rror|No space|다시 보내기/.test(l)).map(l => l.trim().slice(0,200)))];
    const settle = async () => { for (let i = 0; i < 4 && await dialog().count(); i++) { await page.keyboard.press("Escape"); await delay(300); } };
    const newTalk = async tool => { await settle(); await t.session(page,"가게 shop",tool); await (tool === "shell" ? page.locator(".term-screen:not([hidden])").last() : field()).waitFor(); its[tool] = page.url().split("/").at(-1); };
    const add = async folder => {
        await page.getByLabel("프로젝트 만들기").click(); await page.locator("dialog [data-action=add-folder]").click(); await page.locator("dialog input[name=path]").fill(folder);
        await page.locator("dialog [data-action=use-folder]").click(); await page.locator("dialog button[type=submit]").click();
    };
    /** The page says that the CLI could not write something down. */
    const told = () => log().getByText(/대화 기록에 적지 못했습니다|답이 대화 기록에 없습니다/).count();
    /** Words whose answer the CLI could not write down. */
    const excused = new Set();
    const naming = () => page.getByRole("switch",{name:/첫 입력으로 세션 이름/}).or(page.getByLabel(/첫 입력으로 세션 이름/)).first();
    const panel = () => page.locator('[data-panel="git"]');
    const git = async message => {
        await show("shell");
        if (!await panel().isVisible()) await page.locator('[data-tool="git"]').filter({visible:true}).click();
        await panel().getByRole("button",{name:"간단히",exact:true}).or(panel().getByRole("button",{name:"Git 전체 보기",exact:true})).first().waitFor();
        const simple = panel().getByRole("button",{name:"간단히",exact:true});
        if (await simple.isVisible()) await simple.click();
        const changes = panel().locator(".git-graph .changes"), words = panel().locator(".git-commit textarea");
        await until(async () => { if (await words.isVisible()) return true; if (await changes.isVisible()) await changes.click({timeout:2000}).catch(() => undefined); await delay(500); return words.isVisible(); },"the changes",10000);
        await words.fill(message); await delay(500);
        await panel().getByRole("button",{name:/변경 저장|커밋/}).last().click({timeout:10000});
    };

    const toggle = () => page.getByRole("region",{name:"자동화",exact:true}).getByRole("switch").first();
    // ---- what a person does without room. Each gives what has to be looked at afterwards.
    const acts = {
        async talk(tool) {
            await show(tool); const words = `${tool} ${round}번째 가득`; said[tool].push(words); await say(words);
            await until(async () => await log().getByText("답: " + words,{exact:true}).count() || await log().getByRole("button",{name:"다시 보내기"}).count() || await told(),"an answer or a word about it",10000).catch(async error => wrong(`${tool}: 10 s without an answer or a word: ` + JSON.stringify((await log().innerText()).slice(-300)) + " " + error.message));
        },
        async draft() { await show("codex"); await field().click(); await page.keyboard.press("ControlOrMeta+A"); await page.keyboard.insertText("쓰다 만 " + round); its.draft = "쓰다 만 " + round; await delay(400); },
        async attach() {
            await show("claude"); await delay(300);
            const file = {name:"사진 메모.txt",mimeType:"text/plain",buffer:Buffer.from("그림 ".repeat(60000))}, asked = page.waitForEvent("filechooser");
            await page.locator(".term").getByRole("button",{name:"파일 첨부"}).click(); const chooser = await asked; console.log("     asks for files: " + chooser.isMultiple()); await chooser.setFiles([file]);
            const seen = new Set(); for (const from = Date.now(); Date.now() - from < 4000; await delay(100)) for (const line of [...await page.locator(".talk-files").filter({visible:true}).allInnerTexts(),...await says()]) seen.add(line);
            console.log("     attach saw: " + JSON.stringify([...seen]));
            console.log("     attach: " + JSON.stringify(await page.locator(".talk-files").filter({visible:true}).allInnerTexts()));
        },
        async shell() {
            await show("shell"); await page.locator(".term-screen:not([hidden])").last().click();
            await page.keyboard.type(t.windows ? `for /L %i in (1,1,3000) do @echo r${round}-%i` : `for i in $(seq 3000); do echo r${round}-$i; done`); await page.keyboard.press("Enter"); await t.sees(page,`r${round}-3000`,undefined,20000);
        },
        async commit() { const words = "커밋 " + round; its.commit = words; await git(words); await delay(3000); },
        async project() {
            const folder = more[round % more.length]; await add(folder); await delay(2000); its.project = folder;
        },
        async setting() {
            await t.settings(page,"general").catch(async () => { await page.getByText("계정 및 설정").click(); }); await delay(400);
            await page.getByText("첫 입력으로 세션 이름 붙이기").first().click(); await delay(2000);
        },
        async automation() { if (!hasAutomation) return; await page.locator('[data-key="v:home"]').click(); await toggle().waitFor(); await toggle().click(); await delay(2000); },
        async start() { await settle(); await t.moves.newSession(page,"가게 shop"); await dialog().waitFor(); await dialog().locator("button[type=submit]").click(); await delay(4000); },
        async close() {
            await show("extra"); await page.getByRole("button",{name:"더보기"}).last().click(); await page.locator("[popover]:popover-open").getByText("닫기",{exact:true}).click(); await delay(2000);
        },
    };
    // ---- before
    await t.step("a talk with each tool, and a shell",async () => {
        for (const tool of ["claude","codex"]) { await newTalk(tool); const words = tool + " 첫말"; await say(words); await log().getByText("답: " + words,{exact:true}).waitFor(); said[tool].push(words); }
        await newTalk("shell");
    });
    await t.also("a file can be attached with room",async () => { await acts.attach(); assert.equal(await page.locator(".talk-file").filter({visible:true}).count(),1); await shot("attached"); await page.locator(".talk-file").getByRole("button",{name:/빼기/}).click(); });
    let hasAutomation = false;
    await t.also("an automation",async () => {
        const slow = setInterval(() => { const from = Date.now(); void api("projectList",{}).then(() => { if (Date.now() - from > 1500) console.log("     an answer took " + (Date.now() - from) + " ms"); },e => console.log("     no answer after " + (Date.now() - from) + " ms: " + String(e).slice(0,100))); },1000);
        try {
        await page.locator('[data-key="v:home"]').click();
        const tile = page.getByRole("region",{name:"자동화",exact:true});
        await tile.getByRole("button",{name:"새 자동화"}).first().click();
        await page.getByRole("button",{name:"빈 자동화로 직접 만들기"}).click();
        await page.getByRole("textbox",{name:"자동화 이름"}).fill("물어보기");
        await page.getByRole("button",{name:"블록 추가"}).first().click(); await page.getByRole("menuitem",{name:"나에게 물어보기"}).click();
        await page.getByRole("textbox",{name:/승인할 내용/}).fill("계속할까요?"); await page.getByRole("button",{name:"확인",exact:true}).click();
        await page.getByRole("button",{name:/직접 시작할 때/}).first().click(); await page.getByRole("combobox",{name:"시작 조건"}).click(); await page.getByRole("option",{name:"일정"}).click(); await page.getByRole("button",{name:"확인",exact:true}).click();
        await page.getByRole("button",{name:"켜기",exact:true}).click(); await page.getByRole("switch",{name:"켜짐"}).waitFor(); await shot("automation");
        hasAutomation = true;
        } finally { clearInterval(slow); }
    });

    const restart = async crash => {
        if (crash) await t.crash(); else await server.stop();
        const terminal = t.terminal(project,{cols:220}); terminal.enter("ccc agent serve");
        const url = await terminal.sees(/http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/,15000).then(m => m[0],() => undefined);
        console.log("     serve while full: " + (url ? "started" : "NOT started") + "\n" + terminal.screen().replace(/[a-f0-9]{48}/g,"…").split("\n").slice(-12).join("\n"));
        if (url) server = {...server,terminal,url,async stop() {
            const known = t.server(), pid = known?.identity?.pid ?? known?.pid, from = Date.now();
            terminal.interrupt(); await until(() => !alive(pid),"the server ends"); console.log(`     the server ended in ${(Date.now() - from) / 1000} s`);
        }}; else { terminal.close(); server.gone = true; }
        return url;
    };

    /** Every file of CCC is whole. */
    const whole = () => {
        const all = [];
        const walk = folder => { for (const e of readdirSync(folder,{withFileTypes:true})) { const p = join(folder,e.name); if (e.isDirectory()) walk(p); else if (e.isFile()) all.push(p); } };
        walk(join(t.home,".ccc")); 
        let bytes = 0; const odd = [];
        for (const p of all) {
            let text; try { const size = statSync(p).size; bytes += size; if (size > 20e6) continue; text = readFileSync(p,"utf8"); } catch { continue; }
            const name = relative(t.home,p);
            if (/\.json$/.test(p)) { try { JSON.parse(text); } catch { wrong("not whole: " + name + " " + text.length + " B"); } }
            else if (/\.jsonl$/.test(p)) { const lines = text.split("\n").filter(Boolean); let bad = 0; for (const l of lines) try { JSON.parse(l); } catch { bad++; } if (bad) wrong(bad + " broken lines in " + name); }
            if (/\.tmp|\.partial|tmp-/.test(name)) odd.push(name);
        }
        return {files:all.length,bytes,odd};
    };
    const measure = async () => {
        const pids = {server:t.server()?.identity?.pid ?? t.server()?.pid,owner:t.owner()?.identity?.pid}, line = {};
        if (linux) for (const [name,pid] of Object.entries(pids)) try { line[name] = [Math.round(Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`,"utf8"))[1]) / 1024) + "MB",readdirSync(`/proc/${pid}/fd`).length + "fd"].join("/"); } catch { line[name] = "gone"; }
        const from = Date.now(); await api("projectList",{}); line.api = Date.now() - from + "ms"; line.programs = t.running().length;
        const s = statfsSync(small); line.free = Math.round(s.bavail * s.bsize / 1e6) + "MB";
        return line;
    };

    const plans = [
        {way:"zero",acts:[["talk","claude"],["talk","codex"],["draft"],["commit"]],hold:1},
        {way:"zero",acts:[["setting"],["automation"],["attach"],["shell"],["project"]],hold:20},
        {way:"few",acts:[["talk","claude"],["talk","codex"],["setting"],["commit"],["project"],["start"]],hold:5},
        {way:"flutter",acts:[["talk","claude"],["talk","codex"],["setting"],["commit"],["automation"],["project"],["start"],["draft"]],hold:3},
        {way:"zero",acts:[["talk","claude"],["draft"]],end:"restart",hold:3},
        ...linux ? [{way:"inodes",acts:[["talk","claude"],["talk","codex"],["setting"],["commit"],["attach"],["project"],["start"],["shell"]],hold:3}] : [],
        {way:"zero",acts:[["talk","codex"],["setting"],["shell"],["draft"]],end:"crash",hold:3},
        {way:"few",acts:[["talk","claude"],["draft"],["close"]],end:"restart",hold:3},
        {way:"flutter",acts:[["talk","codex"],["draft"]],end:"restart",hold:10},
        {way:"flutter",acts:[["shell"],["talk","claude"]],end:"crash",hold:3},
        {way:"zero",acts:[["talk","codex"],["shell"],["automation"],["close"]],hold:150},
        ...linux ? [{way:"inodes",acts:[["talk","claude"],["draft"],["automation"]],end:"crash",hold:3}] : [],
    ].filter((p,i) => !only || only.includes(String(i)));

    for (; round < most && Date.now() < end; ) {
        const plan = plans[round++ % plans.length]; faults.length = 0;
        console.log(`\n--- round ${round}: ${plan.way}, ${plan.acts.map(a => a.join(":")).join(" ")}, ${plan.end ?? "goes on"}, ${plan.hold} s`);
        let isFine = false;
        await t.also(`round ${round} ${plan.way} ${plan.end ?? ""}`,async () => {
            // With room: an own word, something to commit, and a session that can be closed.
            for (const tool of ["claude","codex"]) { await show(tool); const words = `${tool} ${round}번째 전`; await say(words); await log().getByText("답: " + words,{exact:true}).waitFor(); said[tool].push(words); }
            if (plan.acts.some(a => a[0] === "project")) mkdirSync(more[round % more.length],{recursive:true});
            writeFileSync(join(project,`일-${round}.md`),"# " + round + "\n" + "가나다\n".repeat(3000));
            if (plan.acts.some(a => a[0] === "close")) { await settle(); await t.session(page,"가게 shop","shell"); await delay(1500); its.extra = page.url().split("/").at(-1); }
            const before = {projects:(await api("projectList",{archived:true})).projects.map(p => p.name)};
            disk[plan.way]();
            try {
                for (const [name,...words] of plan.acts) {
                    const from = Date.now();
                    await settle();
                    try { await acts[name](...words); } catch (error) { wrong(`${name} while full: ${error.message.split("\n").slice(0,3).join(" ")}`); }
                    await shot(plan.way + "-" + [name,...words].join("-")); console.log(`     ${name} ${words}: ${Date.now() - from} ms ${JSON.stringify(await says())}`);
                }
                if (plan.end) { await restart(plan.end === "crash"); await delay(3000); await shot("full-" + plan.end); console.log("     page: " + JSON.stringify(await says())); }
                await delay(plan.hold * 1000);
            } finally { disk.free(); }
            const freed = Date.now();
            writeFileSync(join(project,`자리-${round}.md`),"# " + round + "\n");
            if (server.gone) { server = await t.serve(project); console.log("     started again with room"); }
            if (page.url().split("/")[2] !== new URL(server.url).host) { t.note("another port"); page = await user.open(server.url); }
            await delay(4000); await settle(); await shot("room"); console.log("     room: " + JSON.stringify(await says()));
            await until(async () => (await api("projectList",{})).projects,"the server answers",15000);
            if (plan.end) { await delay(2000); for (const who of ["claude","codex","shell"]) await locate(who); await settle(); }
            // What was said without room is answered, or stands there with a way to send it again.
            for (const tool of ["claude","codex"]) {
                await show(tool);
                const words = said[tool].slice(-10), last = words.at(-1), again = log().getByRole("button",{name:"다시 보내기"});
                const full = () => log().getByText("답: " + last,{exact:true}).count();
                await until(async () => await full() || await again.count() || await told(),"an answer or 다시 보내기: " + last,20000).catch(async e => { wrong(tool + ": " + e.message + " " + JSON.stringify((await log().innerText()).slice(-400))); await shot("lost-" + tool); await page.getByRole("button",{name:"터미널로 보기"}).click(); await delay(1500); console.log("     its terminal:\n" + (await t.screen(page)).split("\n").filter(Boolean).slice(-25).join("\n")); await shot("lost-terminal-" + tool); await page.getByRole("button",{name:/대화로 보기/}).click(); await field().waitFor(); });
                for (let i = 0; i < 5 && await again.count(); i++) { console.log("     sent again: " + tool); await again.first().click(); await delay(2500); }
                // Its CLI had no room for it. The page says so, and with the next words everything comes.
                if (await told()) { console.log("     said to be not written: " + tool); await shot("unwritten-" + tool); if (await log().getByText(/답이 대화 기록에 없습니다/).count()) excused.add(last); const next = `${tool} ${round}번째 뒤`; await say(next); said[tool].push(next); words.push(next); await until(async () => await log().getByText("답: " + next,{exact:true}).count(),"the answer after it",15000); }
                if (!excused.has(last)) await until(full,"the answer to " + last,20000).catch(e => wrong(tool + ": " + e.message));
                for (const w of words) { const n = [given(tool,w),await log().getByText(w,{exact:true}).count(),await log().getByText("답: " + w,{exact:true}).count()]; if (n.join() !== "1,1,1" && !(excused.has(w) && n.join() === "1,1,0")) wrong(`${tool}: "${w}" reached the model ${n[0]} times, stands ${n[1]} times, answered ${n[2]} times`); }
                const lines = (await log().locator(".talk-entry").allInnerTexts()).map(l => l.trim()).filter(l => words.includes(l));
                if (lines.join() !== words.filter(w => lines.includes(w)).join()) wrong(tool + ": another order: " + lines);
            }
            if (its.draft) { await show("codex"); const is = await field().inputValue(); if (is !== its.draft) wrong(`the unsent words are "${is}" instead of "${its.draft}"`); await field().fill(""); its.draft = undefined; }
            await show("claude"); if (await field().inputValue()) console.log("     left in the field: " + (await field().inputValue()).slice(0,100));
            for (const x of await page.locator(".talk-files").filter({visible:true}).getByRole("button",{name:/빼기|지우기|제거|삭제/}).all()) await x.click().catch(() => undefined);
            // Projects do not vanish. One that was added stands there or can be added again.
            const now = (await api("projectList",{archived:true})).projects.map(p => p.name);
            for (const name of before.projects) if (!now.includes(name)) wrong("the project " + name + " is gone");
            if (its.project) { const name = its.project.split(/[\\/]/).at(-1); if (!now.includes(name)) { await settle(); if (!existsSync(its.project)) mkdirSync(its.project); await add(its.project); await dialog().waitFor({state:"detached",timeout:10000}); await page.locator(".tree [aria-current]").getByText(name,{exact:true}).waitFor({timeout:10000}); console.log("     project added with room"); } its.project = undefined; }
            // The commit goes through with room.
            await git("자리 " + round); await until(() => t.git(project,"status","--porcelain") === "","everything is committed",15000).catch(async e => { console.log("     locks: " + readdirSync(join(project,".git")).filter(f => f.endsWith(".lock")).map(f => f + " " + statSync(join(project,".git",f)).size + " B, " + Math.round((Date.now() - statSync(join(project,".git",f)).mtimeMs) / 1000) + " s old").join()); wrong(e.message + " " + t.git(project,"status","--short") + JSON.stringify(await says())); await shot("commit"); await panel().getByRole("button",{name:/변경 저장|커밋/}).last().click({timeout:5000}).catch(() => undefined); await delay(4000); console.log("     a second try: " + (t.git(project,"status","--porcelain") || "committed")); });
            // The setting and the automation can be changed, and what the page shows is what a new page shows.
            await acts.setting(); await acts.automation(); if (hasAutomation) { const shown = await toggle().isChecked(); await page.reload(); await toggle().waitFor(); if (await toggle().isChecked() !== shown) wrong("the automation went back"); }
            await acts.shell();
            // A project holds eight sessions. The person ends what was only begun here.
            for (const s of await t.moves.sessions(page)) if (s.state === "running" && s.closed === undefined && ![its.claude,its.codex,its.shell].includes(s.id)) { const gave = await api("sessionClose",{project:s.project,id:s.id}); if (gave.error) console.log("     closing: " + JSON.stringify(gave).slice(0,300)); }
            const is = whole(); await delay(300);
            console.log("     " + JSON.stringify({round,s:Math.round((Date.now() - freed) / 1000),...await measure(),files:is.files,bytes:is.bytes,odd:is.odd.slice(0,8),oddN:is.odd.length}));
            const left = await says(); if (left.length) console.log("     still says: " + JSON.stringify(left));
            await shot("after");
            isFine = true; if (faults.length) throw new Error(faults.join("\n"));
        });
        if (server.gone || !t.server()) { disk.free(); server = await t.serve(project); page = await user.open(server.url); }
        bad = isFine ? 0 : bad + 1; if (bad > 3) throw new Error("four rounds in a row did not come to their end");
        await settle();
    }
    // What a full disk makes the server print is its answer to that.
    t.git(project,"fsck");
    await t.step("the server ends with Ctrl+C",() => server.stop());
    for (let i; (i = t.problems.findIndex(p => p.startsWith("The end of the server prints faults") && p.includes("ENOSPC"))) >= 0;) { console.log("     the server printed " + (p => p.split("Background work").length - 1)(t.problems[i]) + " failures of background work"); t.problems.splice(i,1); }
},{on:small});
