// G53: hours of work in two projects whose sessions run in containers, while Docker and the containers go away and come back at varied moments.
// Needs a Docker whose files and network are the ones of this computer. DAILY_SWITCH: a program that this user may start with "off", "kill" and "on".
//   DAILY_HOURS  how long (default 0.1), DAILY_KINDS  only these troubles, DAILY_AWAY  minutes of the long absence (default 10)
import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as claudeModel from "../real-tests/fixtures/claude-model.mjs";
import * as codexModel from "../real-tests/fixtures/codex-model.mjs";
import { cleanUp, containers, engine, run } from "./containers.mjs";
import { delay, task, until } from "./kit.mjs";

/** The newest history that each conversation sent to its model, by the first words of the conversation. */
const histories = new Map(), order = text => /적기: (\S+)/.exec(text.split("\n").at(-1))?.[1];
const remember = messages => { const all = messages.filter(m => m.role === "user").flatMap(m => typeof m.content === "string" ? [m.content] : (m.content ?? []).map(c => c.text ?? "")).map(s => s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g,"").trim()), who = all.map(s => /^안녕 (\S+)$/m.exec(s)?.[1]).find(Boolean); if (who) histories.set(who,all.flatMap(s => s.split("\n")).map(s => s.trim())); };
const claude = ({text,results,request,use}) => { remember(request.messages); const line = order(text); return !results.length && line ? [use("Bash",{command:`echo ${line} >> 일지.txt`,description:"일지 적기"})] : undefined; };
const codex = ({text,request,use}) => { remember(request.input); const line = order(text); return line && request.input.at(-1).type !== "function_call_output" ? use("exec_command",{cmd:`echo ${line} >> 일지.txt`}) : undefined; };

await task("G53","Docker가 몇 시간 동안 꺼졌다 켜졌다 할 때",async t => {
    const program = process.env.DAILY_SWITCH;
    if (!program || engine === "none") return void t.skip("all","nobody may turn Docker off here (DAILY_SWITCH)");
    t.env.CCC_RUNTIME = engine;
    const until_ = Date.now() + (Number(process.env.DAILY_HOURS) || 0.1) * 3600_000, away = (Number(process.env.DAILY_AWAY) || 10) * 60_000;
    let isOff = false, shots = 0, round = 0;
    const turn = way => { if (way !== "on") isOff = true; execFileSync(program,[way],{stdio:"inherit",timeout:120000}); if (way === "on") isOff = false; };
    const plain = {"mise.toml":"[tools]\n","읽어보기.md":"# 처음\n","일지.txt":""}, shop = t.folder("가게 shop",{git:true,files:plain}), blog = t.folder("blog",{git:true,files:plain});
    const names = {[shop]:"가게 shop",[blog]:"blog"}, port = 20000 + process.pid % 20000;
    t.after(() => { if (isOff) turn("on"); cleanUp(t.home); });
    const one = t.terminal(shop,{cols:150}), two = t.terminal(blog,{cols:150});
    const last = w => w.screen().split("\n").at(-1), inside = /^.*ccc@\S+:\/project\/\S+\$ ?$/, own = /bash-\S*[$#] ?$/;
    const paths = {};
    await t.step("both containers are there",async () => { for (const [w,p] of [[one,shop],[two,blog]]) { const {code,text} = await w.run("ccc pwd",180000); assert.equal(code,0,text); paths[p] = /\/project\/\S+/.exec(text)[0]; } });
    const profile = join(t.home,".ccc/profiles/default"), json = path => { try { return JSON.parse(readFileSync(path,"utf8")); } catch { return {}; } };
    for (const name of ["claude","codex"]) mkdirSync(join(profile,name),{recursive:true});
    const settled = claudeModel.settled(paths[shop]); Object.assign(settled.projects,claudeModel.settled(paths[blog]).projects);
    writeFileSync(join(profile,"claude.json"),JSON.stringify({...json(join(profile,"claude.json")),...settled}));
    writeFileSync(join(profile,"claude/settings.json"),JSON.stringify({skipDangerousModePermissionPrompt:true}));
    writeFileSync(join(profile,"codex/config.toml"),codexModel.settings(t.models.codex.port,paths[shop]) + `[projects."${paths[blog]}"]\ntrust_level = "trusted"\n`);

    let server = await t.serve(shop); const {open} = await t.browser(); let page = await open(server.url);
    await two.run("true");
    const field = () => page.locator(".term:visible").getByLabel("세션에 할 말"), log = () => page.locator(".term:visible").getByRole("log",{name:"대화"}).first(), press = name => page.getByRole("button",{name}).filter({visible:true}).first();
    const words = async () => (await page.evaluate(() => document.body.innerText)).replace(/\n{2,}/g,"\n"), shot = name => t.picture(page,`${String(round).padStart(3,"0")}-${++shots}-${name}`), id = () => page.url().split("/").at(-1);
    const hhmm = () => new Date().toISOString().slice(11,19), tell = text => console.log(`     ${hhmm()} ${text}`);
    /** `said`: every word in order. `answered`: whether its answer came. `cut`: Docker went away around it. */
    const talks = [{who:"가클",at:shop,tool:"claude",said:[]},{who:"가덱",at:shop,tool:"codex",said:[]},{who:"블클",at:blog,tool:"claude",said:[]}], shell = {at:blog};
    const show = async one => { await t.moves.show(page,one.id); await delay(300); };
    const type = async text => { await field().click(); await field().fill(text); await page.keyboard.press("Enter"); };
    const exact = text => log().getByText(text,{exact:true});
    /** Says something and waits for its answer. */
    const say = async (talk, text, answer = "답: " + text, ms = 30000) => {
        const word = {text,answer}, from = Date.now(); await type(text); talk.said.push(word);
        await (answer ? exact(answer).last().waitFor({timeout:ms}) : exact(text).last().waitFor({timeout:ms})); word.answered = !!answer; return Date.now() - from;
    };
    const begin = async talk => { await t.session(page,names[talk.at],talk.tool,"docker"); await field().waitFor({timeout:120000}); talk.id = id(); await say(talk,"안녕 " + talk.who,undefined,60000); };
    /** Claude asks its user now and then about one of its own settings. The page says so, and the user answers in the terminal view. */
    const answerClaude = async () => {
        const there = page.getByRole("button",{name:"터미널에서 답하기"}).filter({visible:true}); if (!await there.count()) return;
        await there.first().click(); await delay(800); const asked = (await t.screen(page)).replace(/\s+/g," ").slice(-300); tell("Claude asks in its terminal: " + asked); await shot("asks");
        await page.locator(".term:visible .term-screen:not([hidden])").first().click(); await page.keyboard.press("Escape"); await delay(1000); await press("대화로 보기").click(); await field().waitFor();
    };
    const prompt = /ccc@\S+:\/project\/\S+\$/;
    const keys = async text => { await page.locator(".term:visible .term-screen:not([hidden])").first().click(); await page.keyboard.type(text); await page.keyboard.press("Enter"); };
    const reached = async () => { try { return await (await fetch(`http://127.0.0.1:${port}/`,{signal:AbortSignal.timeout(2000)})).text(); } catch { return ""; } };
    const listen = async () => { await t.sees(page,prompt,undefined,90000); await keys(`node -e 'require("http").createServer((q,s)=>s.end("drin")).listen(${port},"127.0.0.1",()=>console.log("up"))'`); await until(async () => await reached() === "drin","the server of the user",20000); };
    await t.step("three talks and a server of the user",async () => {
        const dialog = page.locator("dialog[open]"); await page.getByRole("complementary").getByRole("button",{name:"프로젝트 만들기"}).click(); await dialog.getByRole("button",{name:"추가"}).click(); await dialog.getByLabel("폴더의 전체 경로").fill(blog); await delay(1200);
        await dialog.getByRole("button",{name:"이 폴더 사용"}).click(); await dialog.getByRole("button",{name:"프로젝트 만들기"}).click(); await page.locator(".tree .project",{hasText:"blog"}).waitFor();
        for (const talk of talks) await begin(talk); await t.session(page,"blog","shell","docker"); await listen(); shell.id = id();
    });

    // Both windows are used every round: a shell in the first, Claude in the second.
    const tui = /⏵⏵|bypass permissions|\? for shortcuts/;
    const windowOne = async () => { if (inside.test(last(one))) return; await until(() => own.test(last(one)),"the own shell",30000); one.enter("clear; ccc shell"); await until(() => inside.test(last(one)),"a prompt in the container",90000); };
    const windowTwo = async () => {
        if (!own.test(last(two))) return;
        two.enter("clear; ccc claude"); await until(() => tui.test(two.screen()),"Claude in the terminal",90000); await delay(1500);
    };
    const useWindows = async () => {
        await windowOne(); one.enter(`clear; echo rund $((${round} + 1000)); cat 읽어보기.md`); await one.sees("rund " + (round + 1000),10000); await one.sees("# 처음",5000);
        await windowTwo(); if (two.screen().includes("Make auto mode your default")) { tell("Claude asks in the window"); two.type("\x1b"); await delay(1000); }
        const word = "창에서 " + round + "-" + Date.now() % 10000; two.type(word); await delay(400); two.type("\r"); await two.sees("답: " + word,30000);
    };
    const gone = /Docker does not answer any more|was stopped or removed from outside|Docker does not answer|docker does not answer|Start Docker/;
    /** Both windows say what happened, and are the user's again. */
    const windowsEnd = async (ms = 40000) => {
        for (const [name,w] of [["one",one],["two",two]]) await until(() => own.test(last(w)),"window " + name + " is the own shell again",ms);
        for (const w of [one,two]) { w.enter("echo code $?"); await delay(500); const text = w.screen(); assert.match(text,gone,"the window says why:\n" + text); assert.doesNotMatch(text,/\n\s+at \S+ \(|Error:.*cleanup/); }
    };
    /** What a person does with a session that ended: goes on with one press, and once more if something is asked. */
    const settle = async (talk, ms = 120000) => {
        await show(talk); const from = Date.now(), was = talk.id; let pressed = 0;
        const again = talk === shell ? press(/같은 설정으로 새 세션/) : press(/대화 이어가기/);
        for (;;) {
            if (Date.now() - from > ms) throw new Error("Not going on after " + ms / 1000 + " s, pressed " + pressed + " times; dialog: " + (await page.locator("dialog[open]").evaluateAll(all => all.map(e => e.outerHTML.slice(0,2500)))).join("\n"));
            if (await page.locator("dialog[open]").count()) { const retry = page.locator("dialog[open]").locator('button:not([aria-disabled="true"])').filter({hasText:/다시 확인|이어가기|시작/}).filter({visible:true}); if (await retry.count() && await retry.last().isEnabled({timeout:500}).catch(() => false)) { const about = (await page.locator("dialog[open]").first().innerText({timeout:500}).catch(() => "준비하는 중")).replace(/\s+/g," "); if (!/준비하는 중/.test(about)) tell("dialog: " + about.slice(0,200)); await retry.last().click({timeout:2000}).catch(() => undefined); } await delay(1000); continue; }
            if (id() !== talk.id && !await again.count()) { talk.id = id(); }
            if (await again.count() && await again.isEnabled().catch(() => false)) { if (pressed++ > 3) throw new Error("Pressed " + pressed + " times, and it ended each time"); await again.click(); await until(async () => id() !== talk.id || await page.locator("dialog[open]").count(),"a new session after the press",60000); await delay(500); if (!await page.locator("dialog[open]").count()) talk.id = id(); continue; }
            if (talk === shell ? prompt.test(await t.screen(page)) || await reached() === "drin" : await field().isVisible() && !await again.count()) { await delay(600); if (talk !== shell) await answerClaude(); if (!await again.count()) break; }
            await delay(200);
        }
        if (talk.id !== was) tell(`${talk.who ?? "shell"} goes on in a new session after ${Date.now() - from} ms, ${pressed} press(es)`);
        return Date.now() - from;
    };
    /** What still stands as not sent is sent again, as a person does it. */
    const send = async talk => {
        const mine = log().locator(".talk-own").filter({has:page.locator(".talk-note")}), from = Date.now();
        for (;;) {
            const notes = await mine.allInnerTexts(); if (!notes.length) return;
            const again = mine.getByRole("button",{name:/^(다시 보내기|보내기)$/}).first();
            if (await again.count()) { tell(`${talk.who}: ${notes[0].replace(/\s+/g," ").slice(0,160)} -> ${await again.innerText()}`); await shot("again"); await again.click(); await delay(1500); }
            await answerClaude();
            if (Date.now() - from > 60000) throw new Error("Not sent after 60 s: " + notes.join(" | "));
            await delay(500);
        }
    };
    /** Every word stands once and in order in the page, and once in what the model knows. */
    const whole = async talk => {
        await show(talk); await delay(500);
        const lines = (await log().locator(".talk-entry, .talk-own, .talk-answer").evaluateAll(all => [...new Set(all)].filter(e => !all.some(o => o !== e && o.contains(e))).map(e => e.innerText))).flatMap(s => s.split("\n")).map(s => s.trim()), known = histories.get(talk.who) ?? [], bad = [];
        const more = await log().getByText("더 앞의 대화는 터미널에 있습니다").count(); let at = -1, atModel = -1;
        for (const word of talk.said) {
            const n = lines.filter(l => l === word.text).length, m = known.filter(l => l === word.text).length, a = word.answer ? lines.filter(l => l === word.answer).length : 0;
            if (n > 1 || !n && !more) bad.push(`page ${n}x: ${word.text}`);
            if (m !== 1) bad.push(`model ${m}x: ${word.text}`);
            if (a > 1 || word.answered && word.answer && !a && n && !more) bad.push(`answer ${a}x: ${word.text}`);
            const p = lines.indexOf(word.text), q = known.indexOf(word.text); if (p >= 0) { if (p < at) bad.push("order on the page: " + word.text); at = p; } if (q >= 0) { if (q < atModel) bad.push("order for the model: " + word.text); atModel = q; }
        }
        for (const l of lines) if (/^(창|가클|가덱|블클)/.test(l) && !talk.said.some(w => w.text === l)) bad.push("not said here: " + l);
        assert.deepEqual(bad,[],talk.who);
    };
    const locks = () => { try { return readdirSync(join(t.home,".ccc/run/locks")).filter(f => f.endsWith(".lock")).length; } catch { return 0; } };
    const proc = (pid, what) => { try { return what === "fd" ? readdirSync(`/proc/${pid}/fd`).length : Math.round(Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`,"utf8"))[1]) / 1024); } catch { return -1; } };
    const measure = async answers => {
        const mine = containers(t.home), s = t.server()?.identity?.pid ?? t.server()?.pid, o = t.owner()?.identity?.pid, inThem = mine.filter(c => c.state === "running").map(c => run("top",c.id,"-eo","pid,args").split("\n").length - 1);
        const from = Date.now(), all = await t.moves.sessions(page), listed = Date.now() - from, heap = await page.evaluate(() => Math.round(performance.memory.usedJSHeapSize / 1048576)), nodes = await page.evaluate(() => document.querySelectorAll("*").length);
        const du = Math.round(Number(spawnSync("du",["-sk",join(t.home,".ccc")],{encoding:"utf8"}).stdout.split("\t")[0]) / 1024);
        const attention = await page.evaluate(async () => (await (await fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"inboxList"})})).json()).attention);
        console.log(`MEASURE round ${round} | server ${proc(s,"rss")} MB ${proc(s,"fd")} fd | owner ${proc(o,"rss")} MB ${proc(o,"fd")} fd | programs ${t.running().length} | containers ${mine.length} (${mine.map(c => c.state)}) | in them ${inThem} | networks ${run("network","ls","-q").split("\n").length} volumes ${run("volume","ls","-q").split("\n").length} mounts ${readFileSync("/proc/mounts","utf8").trim().split("\n").length} | locks ${locks()} | sessions ${all.length} (${all.filter(x => x.state === "running").length} running) in ${listed} ms | home ${attention} | page ${heap} MB ${nodes} nodes | answers ${answers} ms | .ccc ${du} MB`);
        assert(mine.length === 2,"two containers: " + mine.map(c => c.name)); assert(t.running().length < 40,"programs:\n" + t.running().map(r => r.command.slice(0,150)).join("\n"));
    };
    const id2 = at => containers(t.home).find(c => c.name.startsWith(at === blog ? "ccc-blog" : "ccc-") && (at === blog || !c.name.startsWith("ccc-blog"))).id;
    const back = async (ms = 3000) => { await delay(ms); turn("on"); };
    /** Something long is asked of the two talks in the shop, and Docker goes in the middle of it. */
    const midTurn = async () => { for (const talk of talks.slice(0,2)) { await show(talk); const text = `오래 걸리는 일 ${talk.who} ${round}`; await type(text); talk.said.push({text,answer:"답: " + text}); await exact(text).waitFor({timeout:10000}); await delay(500); } await delay(Math.random() * 3000); };
    let writes = 0; const written = [];
    const reopen = async () => { server = await t.serve(shop); await page.goto(server.url); };
    const ends = {windows:true};
    const troubles = {
        async off() { turn("off"); await delay(8000); await shot("off"); await back(0); },
        async killTurn() { await midTurn(); turn("kill"); await delay(5000); await shot("killed"); await back(0); },
        async quick() { await midTurn(); turn("off"); turn("on"); await delay(2000); await shot("quick"); },
        /** The key is pressed at the moment when Docker goes. */
        async atOnce() {
            const talk = talks[round % 3]; await show(talk); const text = "바로 그때 " + round; talk.said.push({text,answer:"답: " + text}); await field().fill(text);
            const ms = Math.round(Math.random() * 500), way = Math.random() < 0.5 ? "off" : "kill"; await page.keyboard.press("Enter"); await delay(ms); turn(way); tell(`${talk.who}: Docker goes (${way}) ${ms} ms after Enter`); await delay(4000); await shot("at-once"); await back(0);
        },
        /** Words wait for the end of a long work that never comes. */
        async queued() {
            const talk = talks[round % 2 ? 0 : 1]; await show(talk);
            for (const text of [`오래 걸리는 줄 ${round}`,`줄 하나 ${round}`,`줄 둘 ${round}`]) { talk.said.push({text,answer:"답: " + text}); await type(text); await exact(text).waitFor({timeout:10000}); await delay(700); }
            turn(round % 3 ? "kill" : "off"); await delay(4000); await shot("queued"); await back(0);
        },
        /** Docker does not stay the first two times. */
        async flap() { for (const [way,ms] of [["off",1500],["kill",500],["kill",2500]]) { turn(way); await delay(ms); turn("on"); await delay(ms); } await shot("flap"); },
        async quickKill() { turn("kill"); turn("on"); await delay(2000); await shot("quick-kill"); },
        async start() {
            run("stop","-t","1",id2(blog)); await delay(3000);
            const ms = Math.round(Math.random() * 6000), way = round % 2 ? "off" : "kill"; tell(`Docker goes (${way}) ${ms} ms after the start of a session`);
            await page.locator(".tree .project",{hasText:"blog"}).click();
            const started = t.session(page,"blog","shell","docker").then(() => "started",error => String(error).split("\n")[0]); await delay(ms + 1500); turn(way); await delay(6000); await shot("start"); tell("the page: " + (await words()).replace(/\n/g," / ").slice(-500));
            const extra = await Promise.race([started,delay(20000).then(() => "still open")]); tell("the dialog: " + extra); await back(0); await delay(4000); await shot("start-back");
            tell("after: " + (await words()).replace(/\n/g," / ").slice(-400));
            for (let i = 0; i < 4 && await page.locator("dialog[open]").count(); i++) { await page.keyboard.press("Escape"); await delay(500); }
        },
        async end() {
            await show(shell); await page.locator(".term:visible .term-screen:not([hidden])").first().click(); await page.keyboard.press("Control+c"); await delay(300); await page.keyboard.type("exit"); await page.keyboard.press("Enter");
            ends.windows = false; one.enter("exit"); two.type("/exit\r"); await delay(Math.random() * 1500); turn(round % 2 ? "kill" : "off"); await delay(5000); await shot("end"); await back(0);
        },
        async load() { turn("off"); await page.reload(); await delay(5000); await shot("load"); tell("a page loaded without Docker: " + (await words()).replace(/\n/g," / ").slice(0,500)); const going = page.reload(); turn("on"); await going; },
        async server() { await midTurn(); turn("off"); await server.stop(); await reopen(); await delay(4000); await shot("server"); await back(0); },
        async serverOnTheWay() { turn("kill"); const stopping = server.stop(); await delay(1500); turn("on"); await stopping; await reopen(); },
        async crash() { await midTurn(); turn("kill"); await t.crash(); await reopenAll(); await delay(3000); await shot("crash"); await back(0); },
        async dockerStop() { await midTurn(); run("stop","-t","2",id2(shop)); run("stop","-t","2",id2(blog)); await delay(3000); await shot("stopped"); },
        async dockerKill() { await midTurn(); run("kill",id2(shop)); run("kill",id2(blog)); await delay(3000); await shot("killed-container"); },
        async dockerRemove() { await midTurn(); run("rm","-f",id2(shop)); run("rm","-f",id2(blog)); await delay(3000); await shot("removed"); },
        async dockerRestart() { run("restart","-t","1",id2(shop)); run("restart","-t","1",id2(blog)); await delay(3000); await shot("restarted"); },
        async pause() {
            ends.windows = false; await show(talks[0]); run("pause",id2(shop)); await delay(1000); const text = "멈춘 동안 한 말 " + round; talks[0].said.push({text,answer:"답: " + text}); await type(text);
            await delay(15000); await shot("paused"); tell("while it is paused: " + (await words()).replace(/\n/g," / ").slice(-400));
            const w = t.terminal(shop,{cols:150}); w.enter("ccc shell"); await delay(8000); tell("ccc shell while it is paused:\n" + w.screen()); w.interrupt(); await delay(1500); w.close();
            run("unpause",id2(shop)); await exact("답: " + text).waitFor({timeout:30000}); talks[0].said.at(-1).answered = true;
        },
        async pauseAndDocker() { ends.windows = false; run("pause",id2(shop)); await delay(2000); turn(round % 2 ? "off" : "kill"); await delay(3000); await back(0); ends.windows = true; },
        async long() {
            turn("off"); await delay(away / 2); await shot("long"); await show(talks[0]); await press(/대화 이어가기/).click(); await delay(8000); await shot("long-tried"); tell("tried after some minutes: " + (await words()).replace(/\n/g," / ").slice(-300));
            await delay(away / 2); await back(0); await delay(1500); await shot("long-back");
        },
        async startInTerminal() {
            one.enter("exit"); await until(() => own.test(last(one)),"the own shell",20000); run("stop","-t","1",id2(shop)); await delay(3000); const ms = Math.round(Math.random() * 4000); one.enter("clear; ccc shell"); await delay(ms); turn(round % 2 ? "off" : "kill"); await delay(4000); tell(`ccc shell, Docker away after ${ms} ms:\n` + one.screen()); await back(0);
        },
    };
    /** After `t.crash()` the windows of the user are gone too. */
    const reopenAll = async () => { for (const w of [one,two]) w.close(); const a = t.terminal(shop,{cols:150}), b = t.terminal(blog,{cols:150}); Object.assign(one,a); Object.assign(two,b); ends.windows = false; await reopen(); };
    const kinds = process.env.DAILY_KINDS?.split(",") ?? ["off","killTurn","dockerRemove","quick","start","load","server","pause","end","dockerStop","serverOnTheWay","crash","startInTerminal","quickKill","dockerKill","pauseAndDocker","start","dockerRestart","end","long","atOnce","queued","flap"];
    for (let i = 0; Date.now() < until_ && i < 1000; i++) {
        const kind = kinds[i % kinds.length], of = what => `round ${round} ${kind}: ${what}`; round++;
        const answers = [];
        await t.also(of("an ordinary piece of work"),async () => {
            for (const talk of talks) { await show(talk); answers.push(await say(talk,`${talk.who} ${round}번째 말`)); const line = `${talk.who}-${++writes}`; await say(talk,"일지에 적기: " + line,null); written.push([talk.at,line]); await until(() => readFileSync(join(talk.at,"일지.txt"),"utf8").includes(line + "\n"),"the line " + line,20000); }
            await useWindows(); assert.equal(await reached(),"drin"); return true;
        });
        const half = "쓰다 만 말 " + round;
        await t.also(of("the trouble"),async () => { await show(talks[2]); await field().fill(half); await delay(700); await show(talks[0]); ends.windows = true; await troubles[kind](); });
        if (isOff) turn("on");
        if (ends.windows) await t.also(of("the windows say what happened"),() => windowsEnd());
        await t.also(of("everything goes on"),async () => {
            const took = []; for (const talk of talks) { took.push(await settle(talk)); await until(async () => !await log().getByText("보내는 중",{exact:true}).count(),"nothing is being sent for ever",30000); await send(talk); }
            await show(talks[2]); assert.equal(await field().inputValue(),half,"the half sentence"); await field().fill("");
            took.push(await settle(shell)); if (await reached() !== "drin") await listen(); tell("ready again after " + took.join(", ") + " ms"); await shot("on");
        });
        await t.also(of("the talks take words again, and nothing is lost or doubled"),async () => {
            for (const talk of talks) { await show(talk); answers.push(await say(talk,`${talk.who} 다시 ${round}`)); }
            for (const talk of talks) await whole(talk);
        });
        await t.also(of("files and what is left"),async () => {
            for (const at of [shop,blog]) { const lines = readFileSync(join(at,"일지.txt"),"utf8").trim().split("\n").filter(Boolean); assert.deepEqual(lines,written.filter(w => w[0] === at).map(w => w[1])); assert.equal(readFileSync(join(at,"읽어보기.md"),"utf8"),plain["읽어보기.md"]); t.git(at,"fsck","--strict"); assert.equal(t.git(at,"-c","core.quotePath=false","status","--porcelain"),"M 일지.txt".padStart(9)); }
            await useWindows(); await measure(answers);
        });
    }
    await t.step("the end leaves nothing",async () => {
        one.enter("exit"); two.type("/exit\r"); await until(() => own.test(last(one)) && own.test(last(two)),"both windows",30000); await server.stop(); tell("locks " + locks() + ", containers " + containers(t.home).map(c => c.state) + ", programs\n" + t.running().map(r => r.command.slice(0,160)).join("\n"));
    });
},{claude,codex});
