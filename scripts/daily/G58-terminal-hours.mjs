// G58: terminals that stay open for hours, while the server is started again in every way a person has, windows come and go, and the network drops.
// DAILY_MINUTES: how long. DAILY_ROUNDS: at most so many rounds. DAILY_SEED: another order.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, readdirSync, readlinkSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { alive, delay, task, until } from "./kit.mjs";
import { cleanUp, containers, engine } from "./containers.mjs";

const moves = createRequire(import.meta.url)("../real-tests/page-moves.cjs");
/** After a start of the server a page needs a moment for its new address. */
const connected = run => async (...words) => { for (let left = 40; ; left--) try { return await run(...words); } catch (error) { if (!left || !/SyntaxError|Failed to fetch|reading 'map'/.test(error.message)) throw error; await delay(250); } };
const sessions = connected(moves.sessions), show = connected(moves.show);
const minutes = Number(process.env.DAILY_MINUTES) || 15, most = Number(process.env.DAILY_ROUNDS) || Infinity, end = Date.now() + (minutes - 4) * 60_000;
let seed = Number(process.env.DAILY_SEED) || 7;
const chance = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
const pad = (n, w = 6) => String(n).padStart(w,"0"), clock = () => new Date().toISOString().slice(11,19);

await task("G58","터미널 여러 시간",async t => {
    t.env.LANG = "C.UTF-8"; delete t.env.DISPLAY; delete t.env.WAYLAND_DISPLAY;
    const name = "가게 shop", project = t.folder(name,{git:true,files:{
        "메모.txt":"첫 줄\n",
        // A dev server: some lines every second, now and then much at once. It writes down what it printed last.
        "dev.mjs":`import {writeFileSync} from "node:fs"; let n = 0; const line = () => { n++; return "dev " + String(n).padStart(7,"0") + " GET /p/" + n % 97 + "\\n"; };
const say = many => { let s = ""; for (let i = 0; i < many; i++) s += line(); process.stdout.write(s); writeFileSync("dev.count",String(n)); };
process.on("SIGUSR2",() => say(20000)); setInterval(() => say(3),700); setInterval(() => say(400),45000);\n`,
        // A build with progress on one line and a line for each file.
        "build.sh":`n=0; while :; do n=$((n+1)); i=0; while [ $i -lt 40 ]; do i=$((i+1)); printf '\\r[%3d/40] CC src/file%d.c   ' $i $i; sleep 0.2; done; printf '\\nbuild %07d done\\n' $n; echo $n > build.count; done\n`}});
    t.settleClaude(project); t.settleCodex(project);
    const log = join(project,"app.log"), typedFile = join(project,"typed.txt"); appendFileSync(log,"");
    let logged = 0; const ticking = setInterval(() => { let s = ""; for (let i = 0; i < 4; i++) s += "log " + pad(++logged,7) + " ok\n"; appendFileSync(log,s); },1000); t.after(() => clearInterval(ticking));

    let server = await t.serve(project), url = server.url;
    const pidOf = f => f?.identity?.pid ?? f?.pid, serverPid = () => pidOf(t.server()), ownerPid = () => pidOf(t.owner());
    let desk = await t.browser(), hand = await t.browser({width:390,height:780,phone:true,other:true});
    /** Says which address was not there. */
    const watched = async browser => { const page = await browser.open(url); page.on("response",r => { if (r.status() === 404 || r.status() >= 500 && r.status() !== 502 && r.status() !== 504) console.log(`     ${clock()} ${r.status()} ${r.url().replace(/[a-f0-9]{48}/g,k => k === url.split("/")[3] ? "<now>" : "<old>")} ${(r.request().postData() ?? "").slice(0,120)}`); }); return page; };
    let a = await watched(desk), b = await watched(hand);
    const stage = '[data-panel="session"] .term-screen:not([hidden])', ids = {}, findings = [], drops = [];
    const found = text => { findings.push(clock() + " " + text); console.log("FOUND " + clock() + " " + text); };
    const rows = async page => (await t.screen(page)).split("\n");
    /** Shows a session on a page as its terminal, and says how long it took until something stood there. */
    async function see(page, what, timeout = 15000) {
        const from = Date.now(); await show(page,ids[what]);
        const view = page.getByRole("button",{name:"터미널로 보기"});
        if (what === "claude" || what === "codex") { await page.locator(stage).or(view).first().waitFor({timeout}); await delay(300); if (await view.isVisible()) await view.click(); }
        await page.locator(stage).waitFor({timeout});
        await until(async () => (await t.screen(page)).trim(),"something in the terminal " + what,timeout);
        return Date.now() - from;
    }
    const notes = page => page.evaluate(() => [...document.querySelectorAll('[data-panel="session"] .note:not([hidden])')].map(n => n.innerText.replace(/\s+/g," ").trim()).filter(Boolean).join(" | "));
    /** The window takes the keyboard, with the button if another one has it. */
    async function hold(page) {
        const claim = page.locator("[data-action=claim]:visible");
        await page.bringToFront();
        const mine = page.locator('[data-panel="session"] .stage[data-owner=true][data-state=running]');
        await until(async () => { if (await mine.count()) return true; if (await claim.isVisible().catch(() => false)) await claim.click({timeout:3000}).catch(() => undefined); await delay(150); return false; },"this window types",12000); await delay(700); if (!await mine.count()) return hold(page);
        await page.locator(stage).click({position:{x:60,y:60}});
    }
    async function start(what, tool, command) {
        await t.session(a,name,tool); await a.locator(stage).or(a.getByRole("button",{name:"터미널로 보기"})).first().waitFor();
        await until(() => /^#p\/[^/]+\/[^/]+/.test(new URL(a.url()).hash),"the session's address"); ids[what] = new URL(a.url()).hash.split("/")[2];
        assert.equal(new Set(Object.values(ids)).size,Object.keys(ids).length,"an address of its own");
        await see(a,what);
        if (!command) return;
        await t.sees(a,/[$#%>]\s*$/m); await a.locator(stage).click(); await a.keyboard.type("PS1='$ '; clear"); await a.keyboard.press("Enter"); await delay(400); await a.keyboard.type(command); await a.keyboard.press("Enter");
    }
    await t.step("eight terminals",async () => {
        await start("dev","shell","node dev.mjs"); await t.sees(a,"dev 0000010");
        await start("tail","shell","tail -n +1 -f app.log"); await t.sees(a,/log \d{7} ok/);
        await start("vim","shell","vim -u NONE -N -n 메모.txt"); await t.sees(a,"첫 줄"); await a.keyboard.press("G");
        await start("build","shell","sh build.sh"); await t.sees(a,"CC src");
        await start("top","shell","top -d 2"); await t.sees(a,"load average");
        await start("typing","shell","stty -echoctl; cat >> typed.txt");
        await start("claude","claude"); await start("codex","codex");
        await t.picture(a,"0-codex"); await see(a,"claude"); await t.picture(a,"0-claude");
    });
    if (!ids.codex) return;
    // `ccc` in a terminal of the user, which has nothing to do with the server. The page shows it as well.
    let mine; const box = engine === "none" ? undefined : t.folder("상자 box",{git:true,files:{"mise.toml":"[tools]\n"}}), boxed = []; let inBox = 0, own_ = 0;
    if (box) {
        t.env.CCC_RUNTIME = engine; t.after(() => cleanUp(t.home)); mine = t.terminal(box,{cols:100,rows:30});
        await t.step("ccc shell in a terminal of the user",async () => { await enterBox(); await see(a,"own"); await t.picture(a,"0-own"); });
    } else t.skip("ccc in a terminal beside the page","no Docker here");
    async function enterBox() {
        const known = new Set((await sessions(a)).map(s => s.id)); mine.enter("clear"); await delay(500); mine.enter("ccc shell"); await mine.sees(/ccc@\S+:\S+\$ *$/,120000); mine.enter("cat >> own.txt"); await delay(500);
        ids.own = (await until(async () => (await sessions(a)).find(s => !known.has(s.id) && s.state === "running"),"the session in the page",15000)).id;
    }
    /** Whether Docker went away under it, as another task on this computer can do it. Then the user starts it again. */
    async function boxEnded() {
        if (!/bash-5\S*\$ *$/.test(mine.screen())) return false;
        console.log("     the terminal of the user is back in its shell: " + mine.screen().split("\n").slice(-4).join(" / ")); if (!/does not answer/.test(mine.screen())) found("OWN ended: " + mine.screen().split("\n").slice(-6).join(" / "));
        for (let left = 3; ; left--) try { await enterBox(); break; } catch (error) { if (!left) throw error; await delay(15000); }
        return true;
    }
    /** Lines from the own terminal and from the page into the same program in the container. */
    async function both(page) {
        await boxEnded(); try { await inside(page); } catch (error) { if (!await boxEnded()) throw error; boxed.length = 0; }
    }
    async function inside(page) {
        for (const from of [mine,page,mine]) { const text = "own " + pad(++own_,5) + (from === mine ? " terminal" : " page"); boxed.push(text); if (from === mine) mine.enter(text); else { await see(page,"own"); await hold(page); await page.keyboard.type(text,{delay:10}); await page.keyboard.press("Enter"); }
            await until(() => existsSync(join(box,"own.txt")) && readFileSync(join(box,"own.txt"),"utf8").trimEnd().endsWith(text),"the line " + text,10000).catch(async e => { if (/bash-5\S*\$ *$/.test(mine.screen())) throw e; found("OWN " + e.message + ": " + readFileSync(join(box,"own.txt"),"utf8").split("\n").slice(-4).join(" / ") + "\nterminal: " + mine.screen().split("\n").slice(-5).join("\n") + "\nnote: " + await notes(page)); }); }
        await t.sees(page,boxed.at(-1),undefined,5000); await mine.sees(boxed.at(-2),5000); const got = readFileSync(join(box,"own.txt"),"utf8").trimEnd().split("\n");
        if (boxed.length > 3 && got.length - inBox !== 3 || JSON.stringify(got.slice(-3)) !== JSON.stringify(boxed.slice(-3))) found("OWN lines: " + JSON.stringify(got.slice(inBox))); inBox = got.length;
        const states = containers(t.home).map(c => c.state); if (states.join() !== "running") found("CONTAINERS " + states);
    }

    const typed = [], vimLines = ["첫 줄"]; let words = 0, line = 0;
    /** One line for `cat`, key by key. */
    async function typeLine(page, slow = 15) { const text = "n" + pad(++line,5) + " abcdefghij" + line; typed.push(text); await page.keyboard.type(text,{delay:slow}); await page.keyboard.press("Enter"); return text; }
    /** The user sees what was not sent, and takes the begun line back. */
    const lookAgain = async page => { await delay(1500); await page.keyboard.press("Control+u"); await delay(200); };
    const arrived = () => existsSync(typedFile) ? readFileSync(typedFile,"utf8").split("\n").slice(0,-1) : [];
    /** Compares all that was typed with what the program got. `rough`: typed while something was wrong. */
    let checked = 0;
    async function compare(rough, seen = []) {
        await delay(700); const got = arrived().slice(checked), want = typed.splice(0); checked += got.length;
        if (JSON.stringify(got) === JSON.stringify(want)) return;
        const often = got.filter((g,i) => got.indexOf(g) !== i), missing = want.filter(w => !got.includes(w)), broken = got.filter(g => !want.includes(g));
        const text = `typed ${want.length}, twice ${JSON.stringify(often)}, missing ${JSON.stringify(missing)}, broken ${JSON.stringify(broken)}; the page said: ${[...new Set(seen)].join(" // ") || "nothing"}`;
        if (often.length || broken.length || !rough || !seen.some(s => /입력/.test(s))) found("INPUT " + rough + ": " + text); else { drops.push(text); console.log("     dropped and told: " + text); }
    }
    /** Watches what the page says while `run` goes on. Short notes are seen too. */
    async function told(page, run) {
        await page.evaluate(() => { window.toldThen = []; const look = () => { const s = [...document.querySelectorAll('[data-panel="session"] .note:not([hidden]), .ui-toast')].map(n => n.innerText.replace(/\s+/g," ").trim()).filter(Boolean).join(" | "); if (s && window.toldThen.at(-1)?.[1] !== s) window.toldThen.push([Math.round(performance.now()),s]); else if (!s && window.toldThen.length && window.toldThen.at(-1)[1]) window.toldThen.push([Math.round(performance.now()),""]); };
            window.toldEnd?.disconnect(); window.toldEnd = new MutationObserver(look); window.toldEnd.observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:["hidden"]}); });
        await run();
        const list = await page.evaluate(() => { window.toldEnd.disconnect(); return window.toldThen; });
        if (list.length) console.log("     notes: " + list.map(([at,s],i) => (i + 1 < list.length ? "(" + (list[i + 1][0] - at) + " ms) " : "(stays) ") + (s.slice(0,110) || "-")).join("; ").slice(0,900));
        return list.map(([,s]) => s).filter(Boolean);
    }
    /** Scrolls through all that the terminal keeps and checks that its numbered lines are there without a gap and once. */
    async function history(page, what, mark, file) {
        await see(page,what); await hold(page);
        const read = async () => (await rows(page)).flatMap(r => { const m = new RegExp("^" + mark + " (\\d{7})").exec(r); return m ? [Number(m[1])] : []; });
        const last = (await read()).at(-1), truth = file ? Number(readFileSync(join(project,file),"utf8")) : logged; let low, count = 0, still = 0, screens = 0;
        if (last === undefined) return found(`GAP ${what}: no numbered line on the screen:\n` + (await rows(page)).slice(-8).join("\n"));
        if (truth - last > 60) found(`LATE ${what}: shows ${last}, printed ${truth}`);
        for (let before; still < 3 && screens < 400; screens++) {
            const now = await read();
            for (let i = 1; i < now.length; i++) if (now[i] !== now[i - 1] + 1) { found(`GAP ${what}: ${now[i - 1]} is followed by ${now[i]}`); await t.picture(page,"gap-" + findings.length); return; }
            if (now.length) { if (low !== undefined && now.at(-1) < low - 1) { found(`GAP ${what}: between ${now.at(-1)} and ${low}`); await t.picture(page,"gap-" + findings.length); return; }
                if (low !== undefined && now[0] > low && screens > 1 && now[0] > low + 60) { found(`DOUBLE ${what}: ${now[0]} stands above ${low}`); await t.picture(page,"gap-" + findings.length); return; }
                low = Math.min(low ?? Infinity,now[0]); }
            // At the top of all that is kept, a burst takes the oldest lines away under the reader.
            if (low !== undefined && last - low > 4900) break;
            const text = (await rows(page)).join("\n"); still = text === before ? still + 1 : 0; before = text;
            await page.keyboard.press("Shift+PageUp"); await delay(25);
        }
        count = last - low + 1; const top = (await rows(page)).slice(0,3).join(" / ").slice(0,120);
        console.log(`     ${what}: ${count} lines without a gap in ${screens} screens, top: ${top}`);
        for (let i = 0; i < screens + 9; i++) { await page.keyboard.press("Shift+PageDown"); await delay(5); }
        await until(async () => (await read()).at(-1) >= last,"the end again after scrolling",8000);
        return count;
    }
    const tty = pattern => { const p = t.running().find(r => pattern.test(r.command) && !/owner-process|serve/.test(r.command)); if (!p) return; const dev = readlinkSync(`/proc/${p.pid}/fd/0`); return execFileSync("stty",["-F",dev,"size"],{encoding:"utf8"}).trim(); };
    /** The program has the size that this window shows. */
    async function sized(page, what, pattern) {
        await until(async () => { const size = tty(pattern); return size && Number(size.split(" ")[0]) === (await rows(page)).length; },`${what} has the ${(await rows(page)).length} rows of the window, not ${tty(pattern)}`,8000);
        return tty(pattern);
    }
    const newest = {};
    /** A window that only watches shows the newest answer as well. */
    const upToDate = async (page, what) => { await see(page,what); const from = Date.now(); await t.sees(page,"답: " + newest[what],undefined,8000).catch(async () => { found(`OLD ${what}: the newest answer is not shown after 8 s`); await t.picture(page,"old-" + findings.length); }); console.log(`     ${what}: up to date after ${Date.now() - from} ms`); };
    const ask = async (page, what) => {
        const text = "말" + ++words + "번 " + what; newest[what] = text; await see(page,what); await hold(page);
        const screen = await t.screen(page); if (/auto mode your default|Make auto mode/.test(screen)) { await page.keyboard.press("Escape"); await delay(800); }
        await page.keyboard.type(text,{delay:10}); await delay(400); await page.keyboard.press("Enter");
        const times = () => t.said[what].map(s => what === "claude" ? s.text : s).filter(s => s.includes(text)).length;
        await until(times,what + " got " + text,15000).catch(async e => { console.log("     focus: " + await page.evaluate(() => document.activeElement.outerHTML.slice(0,200)) + " note: " + await notes(page) + "\n" + screen); throw e; }); await t.sees(page,"답: " + text,undefined,15000); await delay(1200);
        if (times() !== 1) found(`TWICE ${what}: ${text} ${times()} times`);
    };
    const vim = async page => { const text = "줄 " + pad(vimLines.length,4) + " vim"; await see(page,"vim"); await hold(page); await page.keyboard.press("Escape"); await delay(100); await page.keyboard.type("Go" + text,{delay:10}); await delay(150); await page.keyboard.press("Escape"); vimLines.push(text); await t.sees(page,text,undefined,8000);
        assert.equal(readFileSync(join(project,"메모.txt"),"utf8"),"첫 줄\n","not saved yet"); };

    // The ways to start the server again. Each gives when it is there.
    // Every start makes another address. Pages that are open find it by themselves.
    const address = terminal => terminal.screen().match(/http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/g).at(-1);
    const listening = () => until(async () => { const pid = serverPid(); return pid && alive(pid) && await fetch(url,{signal:AbortSignal.timeout(1000)}).then(r => r.ok,() => false); },"the server answers",20000);
    const serveIn = async terminal => { terminal.enter("ccc agent serve"); await terminal.sees(/http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/,30000); };
    const freshTerminal = async () => { server = await t.serve(project); url = server.url; };
    /** Ends the server with the button of the page. */
    async function off() {
        await t.settings(a,"system"); await a.getByRole("button",{name:"서버 끄기"}).click(); await a.locator("dialog[open] button",{hasText:/끄기/}).last().click(); const pid = serverPid(); await until(() => !alive(pid),"the server ends",15000); await delay(500);
    }
    const kinds = {
        async "Ctrl+C, serve"() { await server.stop(); await delay(chance(4000)); await freshTerminal(); },
        async "button"() { const old = serverPid(); await t.settings(a,"system"); await a.getByRole("button",{name:"다시 시작",exact:true}).click(); await a.locator("dialog[open]").getByRole("button",{name:"다시 시작",exact:true}).click(); await until(() => serverPid() && serverPid() !== old,"another server",20000); url = await until(() => { const now = address(server.terminal); return now !== url && now; },"the new address in the terminal",10000); await listening(); await a.getByText("서버를 다시 시작했습니다").waitFor({timeout:12000}); },
        async "off in the page"() { await off(); await server.terminal.run("echo back",10000); server.terminal.enter("ccc agent serve"); url = await until(() => { const now = address(server.terminal); return now !== url && now; },"the new address in the terminal",30000); },
        async "second serve"() { const old = serverPid(), second = t.terminal(project); await serveIn(second); await delay(1500); assert.equal(serverPid(),old,"the same server"); second.interrupt(); await delay(500); second.close(); await delay(500); assert.ok(alive(old),"it goes on"); },
        async "window closed"() { const pid = serverPid(); server.terminal.hangUp(); await until(() => !alive(pid),"the server ends with its window",20000); await delay(1000); await freshTerminal(); },
        async "twice"() { await server.stop(); await freshTerminal(); await server.stop(); await freshTerminal(); },
        async "Ctrl+C at the start"() { await server.stop(); const terminal = t.terminal(project,{cols:220}); terminal.enter("ccc agent serve"); await delay(200 + chance(1500)); terminal.interrupt(); await terminal.run("echo back",20000); terminal.enter("ccc agent serve"); await terminal.sees(/http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/,30000); terminal.close(); await delay(1500); await freshTerminal(); },
    };
    const order = Object.keys(kinds);

    // What the parts of CCC hold.
    const status = (pid, key) => { try { return Number(new RegExp("^" + key + ":\\s+(\\d+)","m").exec(readFileSync(`/proc/${pid}/status`,"utf8"))[1]); } catch { return NaN; } };
    const handles = pid => { try { return readdirSync(`/proc/${pid}/fd`).length; } catch { return NaN; } };
    const files = folder => readdirSync(folder,{recursive:true,withFileTypes:true}).filter(f => f.isFile());
    async function measure(round) {
        const cdp = await a.context().newCDPSession(a); await cdp.send("HeapProfiler.collectGarbage"); const {usedSize} = await cdp.send("Runtime.getHeapUsage"), {nodes,jsEventListeners} = await cdp.send("Memory.getDOMCounters"); await cdp.detach();
        await see(a,"typing"); await hold(a); const waits = [];
        for (let i = 0; i < 5; i++) { const text = await typeLine(a,0), from = performance.now(); await until(() => arrived().includes(text),"the line " + text,10000); waits.push(performance.now() - from); }
        const switches = []; for (const what of ["dev","top","claude"]) switches.push(await see(a,what));
        const s = serverPid(), o = ownerPid(), home = files(join(t.home,".ccc")); let bytes = 0; for (const f of home) try { bytes += statSync(join(f.parentPath,f.name)).size; } catch { /* gone */ }
        console.log(`M ${round} ${clock()} server ${Math.round(status(s,"RssAnon") / 1024)} MB fd ${handles(s)} | owner ${o} ${Math.round(status(o,"RssAnon") / 1024)} MB fd ${handles(o)} | page ${Math.round(usedSize / 2 ** 20)} MB nodes ${nodes} listeners ${jsEventListeners} | echo ${waits.map(Math.round).sort((x,y) => x - y)[2]} ms | switch ${switches.join("/")} ms | processes ${t.running().length} | files ${home.length} ${Math.round(bytes / 1024)} KB | owner log ${(() => { try { return statSync(join(t.home,".ccc/server/pty/owner.log")).size; } catch { return 0; } })()}`);
    }
    const owner = ownerPid(); let problems = 0;
    await measure(0);
    for (let round = 1; round <= most && Date.now() < end; round++) await t.also("round " + round,async () => {
        const kind = order[(round - 1) % order.length], during = ["typing","output","quiet","typing on the phone"][(round + Math.floor(round / 6)) % 4];
        console.log(`-- ${clock()} round ${round}: ${kind}, during ${during}`);
        await vim(round % 3 ? a : b); await ask(round % 2 ? a : b,"claude"); await ask(round % 2 ? b : a,"codex");
        if (during === "output") { await see(a,"dev"); const {pid} = t.running().find(r => r.command.endsWith("node dev.mjs")); setTimeout(() => process.kill(pid,"SIGUSR2"),300); setTimeout(() => process.kill(pid,"SIGUSR2"),2500); }
        const typist = during === "typing" && !["button","off in the page"].includes(kind) ? a : during.startsWith("typing") ? b : undefined;
        if (typist) {
            await see(typist,"typing"); await hold(typist); let on = true;
            const seen = await told(typist,async () => {
                const hands = (async () => { while (on) await typeLine(typist,40 + chance(60)); })();
                await delay(1000); try { await kinds[kind](); await listening(); await delay(4000); } finally { on = false; await hands; }
                await lookAgain(typist); await typeLine(typist); await delay(1000);
            });
            await t.picture(typist,"typing-" + round); await compare(`${kind} while typing (${typist === a ? "desk" : "phone"})`,seen);
        } else { await kinds[kind](); await listening(); }
        if (mine) await both(round % 2 ? a : b);
        if (ownerPid() !== owner) found("OWNER changed: " + ownerPid());
        // Everything is as before.
        await delay(1500); await see(a,"typing"); await hold(a); await typeLine(a); await typeLine(a); await compare("");
        const left = await notes(a); if (left) found("NOTE stays: " + left);
        await history(a,"dev","dev","dev.count"); await history(a,"tail","log"); if (round % 4 === 0) await history(b,"dev","dev","dev.count");
        // Vim still has its text, in both windows and in their sizes.
        await see(a,"vim"); await hold(a); await t.sees(a,vimLines.at(-1),undefined,8000); const large = await sized(a,"vim",/vim -u NONE/);
        await see(b,"vim"); await hold(b); await t.sees(b,vimLines.at(-1),undefined,8000); const small = await sized(b,"vim",/vim -u NONE/); assert.notEqual(large,small); await until(async () => (await rows(a)).length === (await rows(b)).length,"the other window follows the size",8000);
        await see(b,"top"); await hold(b); await sized(b,"top",/top -d 2/); await see(a,"top"); await hold(a); await sized(a,"top",/top -d 2/); const at = /up .*/.exec(await t.screen(a))?.[0], first = (await rows(a))[0]; await until(async () => (await rows(a))[0] !== first,"top goes on, " + at,8000);
        await see(a,"build"); const built = Number(readFileSync(join(project,"build.count"),"utf8")); await t.sees(a,"build " + pad(built,7),undefined,5000);
        // The network of the page, or its window, goes for a while.
        const trouble = ["network","page closed","network while typing","browser anew","reload"][round % 5]; console.log("     then: " + trouble);
        if (trouble === "network") { await see(a,"dev"); await desk.context.setOffline(true); await delay(15000 + chance(60000)); await t.picture(a,"offline"); await desk.context.setOffline(false); await delay(5000); await history(a,"dev","dev","dev.count"); }
        if (trouble === "network while typing") { await see(a,"typing"); await hold(a); const seen = await told(a,async () => { let on = true; const hands = (async () => { while (on) await typeLine(a,70); })(); await delay(1500); await desk.context.setOffline(true); await delay(6000 + chance(8000)); await desk.context.setOffline(false); await delay(6000); on = false; await hands; await lookAgain(a); await delay(1000); }); await compare("network gone while typing",seen); }
        if (trouble === "page closed") { await a.close(); await b.close(); await delay(60000 + chance(60000)); a = await watched(desk); b = await watched(hand); }
        if (trouble === "browser anew") { await desk.browser.close(); await hand.browser.close(); await delay(round % 3 ? 60000 + chance(60000) : 300000); desk = await t.browser({width:1100 + chance(400),height:700 + chance(300)}); hand = await t.browser({width:390,height:780,phone:true,other:true}); a = await watched(desk); b = await watched(hand); }
        if (trouble === "reload") { await see(a,"tail"); await a.reload(); await b.reload(); await see(a,"tail"); }
        await delay(1000); await history(a,"tail","log"); await see(a,"vim"); await t.sees(a,vimLines.at(-1),undefined,8000);
        await upToDate(b,"claude"); await upToDate(b,"codex"); await upToDate(a,"claude");
        await measure(round); await compare("");
        if (round % 6 === 1) { await t.picture(a,"round-" + round); await see(b,"claude"); await t.picture(b,"phone-" + round); }
        // The checks of this file itself ask at the old address, until the page has found the new one. Other pages of that kind are named above.
        for (let i; (i = t.problems.findIndex(p => p.includes("status of 404"))) >= 0;) t.problems.splice(i,1);
        for (const p of t.problems.slice(problems)) console.log("     page error: " + p.slice(0,300)); problems = t.problems.length;
    }).then(async () => { if (!serverPid() || !alive(serverPid())) { found("the server was gone after the round"); await freshTerminal().catch(e => found("no new server: " + e.message)); } });

    if (mine && !await boxEnded()) await t.also("the user leaves the container, and it ends",async () => { mine.type("\x04"); await delay(500); mine.enter("exit"); await mine.sees(/bash-5\S*\$ *$/,60000); await until(() => containers(t.home).every(c => c.state !== "running"),"the container stops",30000); });
    await t.step("vim saves all that was written over the hours",async () => {
        await see(a,"vim"); await hold(a); await a.keyboard.press("Escape"); await a.keyboard.type(":w"); await a.keyboard.press("Enter");
        await until(() => readFileSync(join(project,"메모.txt"),"utf8") !== "첫 줄\n","the file is written"); assert.deepEqual(readFileSync(join(project,"메모.txt"),"utf8").trimEnd().split("\n"),vimLines);
    });
    t.note(vimLines.length + " lines in vim, " + checked + " lines typed, " + words + " questions; dropped and told " + drops.length);
    if (findings.length) await t.also("nothing found",() => { throw new Error(findings.join("\n")); });
    await server.stop();
});
