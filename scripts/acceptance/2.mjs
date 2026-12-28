// Acceptance scenario 2: two projects and three real shells through Korean composition, two pasted images, 20,000
// lines of output, session changes, a killed browser, a killed and a restarted server, and at last a killed terminal owner.
//   node scripts/acceptance/2.mjs [folder for pictures]      (dist must be built; PW and BIN choose another browser)
// Everything runs in a temporary HOME. Prints one line per clause and exits non-zero on a FAIL.
//   real       a real server, terminal owner, shells, processes and Chromium
//   simulated  composition and paste events come from the browser protocol, not from the macOS input method or clipboard
//   stand-in   a small program takes the place of the Claude CLI
// The API is used to observe, and once to try input as the browser that was killed: the page cannot do that any more.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

process.chdir(join(dirname(fileURLToPath(import.meta.url)),"../.."));
process.env.PW ||= "/opt/homebrew/lib/node_modules/openclaw/node_modules/playwright-core";
if (!process.env.BIN) {
    const root = join(homedir(),"Library/Caches/ms-playwright/chromium-1247");
    for (const folder of existsSync(root) ? readdirSync(root).filter(n => n.startsWith("chrome-mac")) : [])
        process.env.BIN = join(root,folder,"Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
}
const {sandbox,center,below,alive,section} = createRequire(import.meta.url)("../real-tests/web-support.cjs");
const pictures = process.argv[2];
if (pictures) { mkdirSync(pictures,{recursive:true}); process.env.CCC_WEB_TEST_ARTIFACTS = pictures; }

const began = Date.now(), results = [];
function report(verdict, name, kind, text) {
    results.push({verdict,name});
    console.log(verdict.padEnd(12) + " " + name + " [" + kind + "] " + String(text).split("\n").slice(0,6).join(" | ").replace(/http:\/\/127\.0\.0\.1:\d+\/\w+/g,"[page]"));
}
/** A clause that failed does not stop the others. `needs` are results without which it would prove nothing. */
async function clause(name, kind, run, ...needs) {
    if (needs.includes(false)) { report("NOT VERIFIED",name,kind,"an earlier step that it depends on failed"); return false; }
    try { report("PASS",name,kind,await run()); return true; }
    catch (error) { report("FAIL",name,kind,error.message); return false; }
}

const run = (file, ...args) => { try { return execFileSync(file,args,{encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim(); } catch { return ""; } };
/** What makes a process the same one: a PID alone could be used again. Only for processes of this script. */
const identity = pid => ({pid,started:started(pid),command:run("/bin/ps","-o","command=","-p",String(pid)),
    cwd:run("/usr/sbin/lsof","-a","-p",String(pid),"-d","cwd","-Fn").split("\n").find(l => l.startsWith("n"))?.slice(1)});
/** Numbers of the marked lines, in order. A program that starts again, a gap and a repeat all break the sequence. */
function sequence(text, mark) {
    const numbers = [...text.matchAll(new RegExp(mark + " (\\d{6,7})","g"))].map(m => Number(m[1]));
    const broken = numbers.findIndex((n,i) => i > 0 && n !== numbers[i - 1] + 1);
    return {first:numbers[0],last:numbers.at(-1),count:numbers.length,broken:broken < 0 ? undefined : numbers[broken - 1] + " then " + numbers[broken]};
}

const bulk = 20000, wide = "abcdefghijklmnopqrstuvwxyz0123456789";
const png = n => Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),Buffer.alloc(300000,n)]);
const hash = data => createHash("sha256").update(data).digest("hex");
/** Processes of this run with their start time, so that none can be mistaken for a later one with the same PID. */
const mine = new Map();
const started = pid => run("/bin/ps","-o","lstart=","-p",String(pid));
const own = (...pids) => { for (const pid of pids) mine.set(pid,started(pid)); };
const remaining = () => [...mine].filter(([pid,at]) => alive(pid) && started(pid) === at).map(([pid]) => pid);
let home;

await sandbox(async t => {
    home = t.home;
    const one = t.folder("one"), two = t.folder("two"), l = selector => page.locator(selector);
    // Counts for as long as it lives. Every start leaves one line in ~/runs.
    writeFileSync(join(two,"job.sh"),'echo $$ >> "$HOME/runs"\ni=0\nwhile :; do i=$((i+1)); printf "job %07d\\n" $i; sleep 0.04; done\n');
    // 20,000 lines in portions, like a long build, so that there is time to type and to change sessions meanwhile.
    writeFileSync(join(one,"build.sh"),`n=0\nwhile [ $n -lt 200 ]; do awk -v n=$n 'BEGIN{for(i=1;i<=${bulk / 200};i++) printf "build %06d ${wide}\\n", n*${bulk / 200}+i}'; n=$((n+1)); sleep 0.03; done\necho build-finished\n`);
    writeFileSync(join(one,"burst.sh"),`awk 'BEGIN{for(i=1;i<=${bulk};i++) printf "burst %06d ${wide}\\n", i}'\necho burst-finished\n`);
    // Stands in for the Claude CLI: takes bracketed pastes and reads the image that each one names. ~/agent is what it got.
    t.program("claude",`
const fs=require("node:fs"),crypto=require("node:crypto");let text="";
const note=line=>fs.appendFileSync(process.env.HOME+"/agent",line+"\\n");
process.stdin.setRawMode(true);process.stdout.write("\\x1b[?2004hagent ready\\r\\n");
process.stdin.on("data",d=>{text+=d;for(let m;(m=/\\x1b\\[200~([^\\x1b]*)\\x1b\\[201~/.exec(text));text=text.slice(m.index+m[0].length)){
 if(m.index)note("text "+text.slice(0,m.index));const path=m[1].trim().replace(/\\\\(.)/g,"$1");
 const h=crypto.createHash("sha256").update(fs.readFileSync(path)).digest("hex");note("image "+h);process.stdout.write("[image "+h.slice(0,8)+"]\\r\\n")}
 if(text&&!text.includes("\\x1b")){note("text "+text);process.stdout.write(text+"\\r\\n");text=""}});`);

    let server = await t.serve(one), {browser,kill} = await t.browser(), page;
    /** Everything the page received of each session, by position in the output. */
    const received = new Map(), reading = new Set();
    function watch(p) {
        p.on("response",response => {
            let request;
            try { request = response.request().postDataJSON(); } catch { return; }
            if (request?.action !== "sessionRead" || !response.ok()) return;
            const work = response.json().then(({data,cursor}) => {
                if (!received.has(request.id)) received.set(request.id,[]);
                if (data) received.get(request.id).push({from:cursor - data.length,data});
            }).catch(() => undefined).finally(() => reading.delete(work));
            reading.add(work);
        });
    }
    /** The parts joined by position. Two pages may have received the same part, but then with the same content. */
    async function output(id) {
        await Promise.race([Promise.allSettled([...reading]),t.delay(1500)]);
        let text = "", start;
        for (const {from,data} of [...received.get(id) ?? []].sort((a,b) => a.from - b.from)) {
            start ??= from;
            const end = start + text.length;
            assert(from <= end,"The page never received output " + end + " to " + from);
            const both = Math.min(end - from,data.length);
            assert(text.slice(from - start,from - start + both) === data.slice(0,both),"The same position held different output");
            text += data.slice(both);
        }
        return text;
    }
    async function newPage(url) {
        const context = await browser.newContext({viewport:{width:1360,height:860}});
        context.on("page",watch);
        return t.page(context,url);
    }
    page = await newPage(server.url);
    let shots = 0;
    const picture = async name => { if (pictures) await page.screenshot({path:join(pictures,String(++shots).padStart(2,"0") + "-" + name + ".png")}); };
    const id = async name => (await server.api("projectList")).projects.find(p => p.name === name).id;
    const sessions = async name => (await server.api("sessionList",{project:await id(name)})).sessions;
    const all = async () => [...await sessions("one"),...await sessions("two")];
    const show = async s => { await l(`.tree [data-key="s:${s.id}"]`).click(); await page.waitForFunction(k => document.querySelector(".tree [aria-current]")?.dataset.key === k,"s:" + s.id); };
    const owner = where => l(where + " .stage").getAttribute("data-owner");
    const focus = where => l(where + " .term-screen:not([hidden]) textarea").focus();
    /** The whole terminal as the user would copy it: select all, copy. The clipboard of this Mac is not touched. */
    async function copied(where) {
        await focus(where);
        await page.keyboard.press("Meta+a");
        return page.evaluate(() => { const data = new DataTransfer(); document.activeElement.dispatchEvent(new ClipboardEvent("copy",{clipboardData:data,bubbles:true,cancelable:true})); return data.getData("text/plain"); });
    }
    /** Typed once by the user in shell 1 at every stage. The file shows what arrived, how often and in which order. */
    const typed = [];
    async function type(word) { typed.push(word); await t.line(page,`echo "${word} $MARK $$" >> "$HOME/typed"`); await t.until(() => t.content("typed")?.trim().split("\n").at(-1).startsWith(word + " "),"typed text " + word + " arrives"); }

    const shows = (where, text, timeout) => t.until(async () => (await t.screen(page,where)).includes(text),"screen shows " + text,timeout);
    let s1, s2, s3, agent, job, before;
    const current = async () => {
        const list = await all(), at = s => list.find(x => x.id === s.id);
        return {sessions:Object.fromEntries([s1,s2,s3].map(s => { const {pid,title,state,cwd,refs} = at(s) ?? {}; return [s.id,{title,state,cwd,refs,process:identity(pid)}]; })),
            job:identity(job),owner:identity(t.ownerPid()),started:list.length};
    };
    const same = async () => assert.deepEqual(await current(),before);

    const opened = await clause("Two projects with three real shells open at the same time","real",async () => {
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
        await t.line(page,"sh job.sh");
        await t.sees(page,"job 0000010");
        await t.start(page,"one");
        await t.line(page,"MARK=first; pwd");
        await t.sees(page,one);
        // The third one opens below the second, so two terminals are on screen together.
        await l('[data-tool="terminal"]').click();
        await l(below + " [data-action=start]").click();
        await l(below + " .stage[data-owner=true]").waitFor();
        await focus(below);
        await t.line(page,"MARK=below; pwd");
        await shows(below,one);
        [s3] = await sessions("two"); [s1,s2] = await sessions("one");
        job = Number(t.content("runs"));
        for (const s of [s1,s2,s3]) { assert(alive(s.pid)); own(s.pid); }
        own(job,t.ownerPid());
        assert.equal(s2.parent,s1.id);
        await picture("three-shells");
        return "PIDs " + [s1,s2,s3].map(s => s.pid).join(", ") + ", a counter runs in two as " + job;
    });
    if (!opened) return report("NOT VERIFIED","Everything after the three shells","real","the shells did not start");
    before = await current();

    await clause("Korean composition while 20,000 lines of another shell run on the same screen","simulated",async () => {
        await focus(below);
        await t.line(page,"sh build.sh");
        await shows(below,"build 0001");
        await focus(center);
        await page.keyboard.insertText("printf '%s' '");
        await t.compose(page,["ㅎ","하","한"]);
        await t.commit(page,"한");
        await t.compose(page,["ㄱ","그","글"]);
        await t.commit(page,"글");
        // By keys and at once, as a user goes on typing.
        await page.keyboard.type(" ok' > \"$HOME/ime\"");
        await picture("composition-next-to-output");
        assert(!(await t.screen(page,below)).includes("build-finished"),"The output was still running");
        await page.keyboard.press("Enter");
        await t.until(() => t.content("ime") === "한글 ok","composed text arrives, got " + t.content("ime"));
        return "shell 1 received 한글 while shell 2 printed";
    });
    await clause("Session changes during output and composition mix nothing","simulated",async () => {
        await focus(center);
        await page.keyboard.insertText("printf '%s' '");
        await t.compose(page,["ㅈ","조","좋"]);
        const at = sequence(await t.screen(page,below),"build").last;
        await show(s3);
        assert(!(await t.screen(page)).includes("좋"));
        await show(s1);
        await t.line(page,"' > \"$HOME/left\"");
        await t.until(() => t.content("left") !== undefined,"unfinished composition");
        assert.equal(t.content("left"),"좋");
        for (let n = 0; n < 6; n++) { await show([s3,s1][n % 2]); await t.sees(page,[" job ","좋"][n % 2].trim()); }
        await type("switched");
        assert(!/job \d|build \d/.test(await t.screen(page)),"Output of another shell appeared");
        const now = sequence(await t.screen(page,below),"build").last ?? bulk;
        assert(at < bulk && now > at,"The other shell printed meanwhile, from " + at + " to " + now);
        return `an open syllable stays in the shell where it began. 8 changes while shell 2 went from line ${at} to ${now}, each terminal shows only its own output`;
    });
    await clause("20,000 lines arrive on the page without a gap or a repeat","real",async () => {
        await shows(below,"build-finished",40000);
        const {first,last,count,broken} = sequence(await output(s2.id),"build");
        assert.deepEqual([first,last,count,broken],[1,bulk,bulk,undefined]);
        const seen = sequence(await copied(below),"build");
        assert(seen.last === bulk && seen.broken === undefined && seen.count > 3000,"Terminal: " + JSON.stringify(seen));
        await focus(center);
        return `lines 1 to ${last}, the terminal itself keeps the last ${seen.count} in order`;
    });
    await clause("20,000 lines at full speed in a terminal on screen","real",async () => {
        await focus(below);
        await t.line(page,"sh burst.sh");
        await shows(below,"burst-finished",30000);
        const lost = await l(below + " .term-screen:not([hidden])").getAttribute("data-missing");
        const {first,last,count,broken} = sequence(await output(s2.id),"burst");
        assert.deepEqual([first,last,count,broken,lost],[1,bulk,bulk,undefined,null]);
        return "lines 1 to " + last;
    });
    await picture("after-output");

    await clause("Two images pasted one after the other reach the agent in order, also while the session changes","stand-in",async () => {
        await t.start(page,"one","claude");
        await t.sees(page,"agent ready");
        agent = (await sessions("one")).find(s => s.refs.runtime === "claude");
        own(agent.pid);
        await focus(center);
        for (const n of [1,2]) await page.evaluate(data => {
            const files = new DataTransfer();
            files.items.add(new File([Uint8Array.from(atob(data),c => c.charCodeAt(0))],"image.png",{type:"image/png"}));
            document.activeElement.dispatchEvent(new ClipboardEvent("paste",{clipboardData:files,bubbles:true,cancelable:true}));
        },png(n).toString("base64"));
        await t.compose(page,["ㅅ","서","설"]);
        await t.commit(page,"설명");
        await show(s1);
        await type("pasting");
        await t.until(() => t.content("agent")?.includes("설명"),"both images and the text");
        assert.equal(t.content("agent"),`image ${hash(png(1))}\nimage ${hash(png(2))}\ntext 설명\n`);
        await show(agent);
        await t.sees(page,"설명");
        await picture("two-images");
        return "two different images, then the composed text. Text typed in shell 1 meanwhile stayed there";
    });
    before = await current();

    let old;
    const crashed = await clause("The killed browser changes no process, no output and starts nothing","real",async () => {
        await show(s3);
        await t.sees(page,"job ");
        old = await page.evaluate(() => sessionStorage.getItem("ccc-client"));
        await Promise.allSettled([...reading]);
        const at = sequence(await t.screen(page),"job").last;
        await kill();
        await t.delay(1000);
        await same();
        ({browser,kill} = await t.browser());
        page = await newPage(server.url);
        await show(s3);
        await t.until(async () => sequence(await t.screen(page),"job").last > at + 20,"output goes on");
        await same();
        await picture("after-browser-kill");
        return "same PID, start time, command, folder of all shells and of the counter";
    });
    const claimed = await clause("After the browser died, only the window that takes the input right can type","real",async () => {
        await show(s1);
        await l(center + " .stage[data-owner=false]").waitFor();
        await focus(center);
        await t.line(page,"echo wrong > \"$HOME/wrong\"");
        await l(center + " [data-action=claim]").click();
        await l(center + " .stage[data-owner=true]").waitFor();
        await type("claimed");
        // The dead tab is tried through the API with its own ID.
        await assert.rejects(server.api("sessionInput",{project:s1.project,id:s1.id,client:old,data:"echo wrong > \"$HOME/wrong\"\r"}),error => error.code === "not-owner");
        await t.delay(200);
        assert.equal(t.content("wrong"),undefined);
        await show(s3);
        await t.claim(page,center);
        return "a new window watches until it takes the right, the tab of the dead browser is refused";
    },crashed);

    /** The page stays open during `change` and goes on by itself. */
    async function replaced(change, word) {
        await show(s3);
        await l(center + " .stage[data-owner=true]").waitFor();
        const at = sequence(await t.screen(page),"job").last, address = page.url().split("#")[0];
        await change();
        await show(s3);
        await t.until(async () => sequence(await t.screen(page),"job").last > at + 20,"output goes on",20000);
        assert.notEqual(page.url().split("#")[0],address,"another server answers");
        await same();
        await l(center + " .stage[data-owner=true]").waitFor();
        await show(s1);
        await l(center + " .stage[data-owner=true]").waitFor();
        await focus(center);
        await type(word);
        const holder = await page.evaluate(() => sessionStorage.getItem("ccc-client"));
        for (const s of [s1,s3]) {
            const mine = await server.api("sessionRead",{project:s.project,id:s.id,client:holder,after:0}), others = await server.api("sessionRead",{project:s.project,id:s.id,client:old,after:0});
            assert.deepEqual([mine.owner,others.owner],[true,false]);
        }
    }
    const killed = await clause("Web server replaced by SIGKILL: same processes, output, input right","real",async () => {
        await replaced(async () => {
            await server.end("SIGKILL");
            await l(center + " .note").getByText(/서버 연결이 끊겼습니다/).waitFor();
            await picture("server-killed");
            await survived();
            server = await t.serve(one);
        },"after-kill");
        return "the open page went on without a reload and without taking the right again";
    },claimed);
    // Without a server the list cannot be asked, but the processes can.
    async function survived() { for (const p of [...Object.values(before.sessions).map(s => s.process),before.job,before.owner]) assert.deepEqual(identity(p.pid),p); }

    async function restart(running) {
        const pid = (await server.api("systemState")).pid, origin = new URL(server.url).origin;
        await l("#settings").click();
        await section(page,"system");
        // Before the state of the server has arrived, this button does nothing and says nothing.
        await l(".sys-panel").getByText("PID " + pid).waitFor();
        await l(".sys-panel").getByRole("button",{name:"다시 시작",exact:true}).click();
        await l("dialog").getByText(running ? "실행 중인 세션 " + running + "개는 계속됩니다." : "이 화면은 잠시 끊겼다가 다시 연결됩니다.").waitFor();
        await picture("restart-question");
        await l("dialog button",{hasText:"다시 시작"}).last().click();
        await l(".sys-panel [role=status]").getByText("서버를 다시 시작했습니다.").waitFor({timeout:30000});
        await picture("restarted");
        const url = page.url().split("#")[0];
        assert.equal(new URL(url).origin,origin);
        server = {...server,url,api:async (action, params = {}) => {
            const response = await fetch(url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:origin},body:JSON.stringify({action,...params})}), value = await response.json();
            if (!response.ok) throw Object.assign(new Error(action + " " + value.code + " " + value.message),{code:value.code});
            return value;
        }};
        const next = (await server.api("systemState")).pid;
        assert.notEqual(next,pid);
        own(next);
    }
    const restarted = await clause("Web server replaced by the restart in the server settings: same processes, output, input right","real",async () => {
        await replaced(() => restart(4),"after-restart");
        return "restarted from the page, which went on without a reload";
    },claimed);

    await clause("Numbered output over the killed browser and both servers has no gap and no repeat","real",async () => {
        await show(s3);
        const {first,last,count,broken} = sequence(await output(s3.id),"job");
        assert.deepEqual([first,count,broken],[1,last,undefined]);
        const seen = sequence(await copied(center),"job");
        assert(seen.broken === undefined && seen.first === 1 && seen.count > 200,"Terminal: " + JSON.stringify(seen));
        assert.equal(await l(center + " .term-screen:not([hidden])").getAttribute("data-missing"),null);
        return `the pages received lines 1 to ${last}, each once. The terminal shows 1 to ${seen.last} in order`;
    },crashed,killed,restarted);
    await clause("What the user typed at every stage arrived once, in order, in the same shell","real",() => {
        assert.deepEqual(t.content("typed").trim().split("\n"),typed.map(word => word + " first " + s1.pid));
        return typed.join(", ");
    },crashed,killed,restarted);

    const lost = where => l(where + " .note").getByText(/연결 유실/).waitFor();
    await show(s3);
    process.kill(t.ownerPid(),"SIGKILL");
    await clause("After the terminal owner was killed the page says that the sessions are lost, and nothing else","real",async () => {
        await lost(center);
        await l(center + " .bar b[data-state=lost]").waitFor();
        await t.delay(1500);
        await picture("owner-dead");
        const note = await l(center + " .note").textContent();
        assert.equal(await l("footer .line").isHidden(),true);
        assert(!/서버 연결이 끊겼습니다|아직 실행 중일 수/.test(note),"The page is connected and the shell has ended, but the note says: " + note);
        return note;
    });
    const dead = await clause("A dead terminal owner starts nothing again: the command has run once","real",async () => {
        await t.until(() => ![s1,s2,s3,agent].some(s => alive(s.pid)) && !alive(job),"the shells end with their terminal");
        for (const s of [s3,s1]) { await show(s); await lost(center); assert.equal(await l(center + " [data-action=claim]").isVisible(),false); }
        // The terminal of the first session has no row of its own.
        await lost(below);
        // Looking, reloading and another server are the moments at which something could start again.
        await page.reload();
        await lost(center);
        await restart(0);
        await show(s3);
        await lost(center);
        await t.delay(1500);
        assert.equal(t.content("runs").trim(),String(job));
        assert(!alive(t.ownerPid()),"No terminal owner was started");
        assert.deepEqual((await all()).map(s => s.state),["lost","lost","lost","lost"]);
        return "4 sessions stay lost, also after opening them, a reload and a restart of the server. ~/runs has one line";
    });
    await clause("A new session after that is a new shell and repeats no command","real",async () => {
        await show(s3);
        await l(center + " [data-action=again]").click();
        await l("dialog button[type=submit]").click();
        await l("dialog").waitFor({state:"detached"});
        await l(center + " .stage[data-owner=true]").waitFor();
        await t.line(page,"echo fresh > \"$HOME/fresh\"; pwd");
        await t.until(() => t.content("fresh"),"the new shell works");
        const fresh = (await sessions("two")).find(s => s.state === "running");
        own(fresh.pid,t.ownerPid());
        assert(fresh.id !== s3.id && fresh.pid !== s3.pid);
        await t.delay(500);
        assert(!(await t.screen(page)).includes("job "));
        assert.equal(t.content("runs").trim(),String(job));
        assert.equal(t.content("typed").trim().split("\n").length,typed.length);
        assert.deepEqual((await sessions("one")).map(s => s.state),["lost","lost","lost"]);
        await picture("new-shell");
        return "opened by the user with the same settings, ~/runs still has one line";
    },dead);
    await clause("The pages reported no error","real",() => { assert.deepEqual(t.problems,[]); return "no exception and no console error"; });
    // The first server is only the parent of its successor now. Its end takes the successor along.
    await server.end("SIGTERM");
});
report("NOT VERIFIED","The macOS input method, the macOS clipboard and the real Claude CLI","real","composition and paste were sent through the browser protocol, provider CLIs are not allowed here");

await clause("Every process of this run has ended and its folder is gone","real",async () => {
    for (const end = Date.now() + 5000; Date.now() < end && remaining().length;) await new Promise(done => setTimeout(done,100));
    const still = remaining();
    for (const pid of still) process.kill(pid,"SIGKILL");
    assert.deepEqual(still,[]);
    assert(!existsSync(home));
    return mine.size + " processes, " + home;
});
const count = verdict => results.filter(r => r.verdict === verdict).length;
console.log(`${count("PASS")} passed, ${count("FAIL")} failed, ${count("NOT VERIFIED")} not verified, ${Math.round((Date.now() - began) / 1000)} s`);
if (count("FAIL")) process.exitCode = 1;
