// G30: a work computer that is a server. The user reaches it by ssh, works in tmux, loses the line, comes back with another window, and
// has the page open on the laptop through a forwarded port that stalls and breaks. The ssh is a terminal that looks like one and is cut.
// Where there is no tmux, as on Windows, the user leaves the window of the server open and does the rest just the same.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import * as claude from "../real-tests/fixtures/claude-model.mjs";
import * as codex from "../real-tests/fixtures/codex-model.mjs";
import { alive, delay, task, until, windows } from "./kit.mjs";
import { cleanUp, engine } from "./containers.mjs";

/** `ssh -L`: a port of the laptop that leads to one of the server. `stall`: nothing goes through any more, and nobody hears of it. */
async function forwarded(target) {
    const pairs = new Set();
    let stalled = false, refuses = false;
    const server = createServer(near => {
        if (refuses) return void near.destroy();
        const far = connect(target,"127.0.0.1"), pair = [near,far];
        pairs.add(pair);
        if (stalled) for (const side of pair) side.pause();
        near.on("data",d => { if (!far.write(d)) near.pause(); }); far.on("data",d => { if (!near.write(d)) far.pause(); });
        near.on("drain",() => { if (!stalled) far.resume(); }); far.on("drain",() => { if (!stalled) near.resume(); });
        for (const side of pair) side.on("error",() => undefined).on("close",() => { near.destroy(); far.destroy(); pairs.delete(pair); });
    });
    await new Promise(done => server.listen(0,"127.0.0.1",done));
    return {port:server.address().port,
        stall() { stalled = true; for (const side of [...pairs].flat()) side.pause(); },
        flow() { stalled = false; for (const side of [...pairs].flat()) side.resume(); },
        cut() { stalled = false; refuses = true; for (const side of [...pairs].flat()) side.destroy(); },
        mend() { refuses = false; },
        close() { server.close(); for (const side of [...pairs].flat()) side.destroy(); }};
}

/** What `echo` wrote. The PowerShell of Windows writes UTF-16. */
const textOf = bytes => bytes.toString(bytes[0] === 0xff && bytes[1] === 0xfe ? "utf16le" : "utf8").replace(/^\uFEFF/,"");

await task("G30","ssh와 tmux 너머의 작업 컴퓨터",async t => {
    const docker = engine !== "none", tmux = !windows && spawnSync("tmux",["-V"]).status === 0;
    if (docker) { t.env.CCC_RUNTIME = engine; t.after(() => cleanUp(t.home)); }
    for (const name of ["DISPLAY","WAYLAND_DISPLAY","TMUX","TMUX_PANE"]) delete t.env[name];
    const project = t.folder("가게 shop",{git:true,files:{"mise.toml":"[tools]\n"}}), sockets = join(t.home,"tmux");
    mkdirSync(sockets,{mode:0o700});
    if (process.platform === "linux") t.env.LANG = "C.UTF-8";
    Object.assign(t.env,{TMUX_TMPDIR:sockets,SSH_CONNECTION:"192.0.2.7 50122 192.0.2.1 22",SSH_CLIENT:"192.0.2.7 50122 22",SSH_TTY:"/dev/pts/9"});
    writeFileSync(join(t.home,".tmux.conf"),"set -g default-terminal tmux-256color\nset -g default-command 'bash --norc --noprofile'\nset -g history-limit 5000\n");
    t.settleClaude(project); t.settleCodex(project);
    if (tmux) t.after(() => spawnSync("tmux",["kill-server"],{env:t.env}));
    const ssh = (cols = 100, rows = 30) => t.terminal(project,{cols,rows}), attach = async (name, cols, rows) => { const one = ssh(cols,rows); one.enter("tmux new -A -s " + name); await one.sees("[" + name); return one; };
    const said = text => t.said.claude.filter(s => s.text.split("\n").at(-1) === text).length;

    let url = "", kept;
    if (!tmux) await t.step("ccc agent serve in a window that stays open",async () => {
        t.skip("ccc agent serve in tmux","no tmux here"); kept = ssh(); kept.enter("ccc agent serve");
        [url] = await kept.sees(/http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/,60000); await kept.sees("Open terminals keep running");
    });
    else await t.step("ccc agent serve in tmux, and the line breaks",async () => {
        const one = await attach("web",100,30);
        one.enter("ccc agent serve");
        [url] = await one.sees(/http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/,60000);
        await one.sees("Open terminals keep running");
        one.hangUp();
        await delay(1500);
        assert.ok(alive(t.server()?.identity?.pid ?? t.server()?.pid),"the server goes on");
        const again = await attach("web",80,24);
        await again.sees(url,5000);
        again.type("\x02d"); await again.sees("[detached",5000); again.close();
    });
    const port = Number(new URL(url).port), line = await forwarded(port);
    t.after(() => line.close());
    const laptop = await t.browser({args:[`--host-resolver-rules=MAP 127.0.0.1:${port} 127.0.0.1:${line.port}`]}), page = await laptop.open(url);
    await t.also("another port on the laptop, or another name: the page says what to do",async () => {
        for (const address of [`http://127.0.0.1:${line.port}`,`http://localhost:${port}`]) {
            const other = await laptop.context.newPage(); await other.goto(address + new URL(url).pathname).catch(() => undefined); await t.picture(other,"other-address-" + new URL(address).hostname);
            const text = await other.evaluate(() => document.body?.innerText ?? ""); await other.close(); assert.match(text,/127\.0\.0\.1/,"what the page says: " + text);
        }
    });
    const its = page => ({field:page.locator(".term:visible").getByLabel("세션에 할 말"),log:page.getByRole("log",{name:"대화"})});
    const say = async (page, text) => { await its(page).field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    const once = async (page, text, timeout = 15000) => { await its(page).log.getByText("답: " + text,{exact:true}).waitFor({timeout}); await delay(1000);
        assert.equal(await its(page).log.locator(".talk-bubble").getByText(text,{exact:true}).count(),1,"there once: " + text); assert.equal(said(text),1,"Claude got it once: " + text); };
    const shown = page => page.evaluate(() => document.body.innerText);
    /** The user must see within ten seconds that something is wrong. */
    const seesTrouble = async (page, name) => { const from = Date.now(); try { await until(async () => /연결 끊김|다시 연결하는 중|연결이/.test(await shown(page)),"a word about the connection",10000); t.note(name + ": told after " + (Date.now() - from) + " ms"); } finally { await t.picture(page,name); } };
    const isBack = async name => { await until(async () => !/연결 끊김|다시 연결하는 중/.test(await shown(page)),"the page is back: " + name,10000); await t.picture(page,name); };

    await t.step("a talk through the forwarded port",async () => { await t.session(page,"가게 shop","claude"); await its(page).field.waitFor(); await say(page,"처음 말"); await once(page,"처음 말"); });
    await t.also("the line stalls for 30 s: the page says so, and what was said arrives once",async () => {
        line.stall(); await delay(1500); await say(page,"멈춘 동안 한 말"); await its(page).field.fill("쓰다 만 말"); await delay(1000); await t.picture(page,"stalled-1s");
        const from = Date.now(); await seesTrouble(page,"stalled");
        await delay(Math.max(0,30000 - (Date.now() - from))); await t.picture(page,"stalled-30s"); line.flow();
        const back = Date.now(); await delay(4000); await t.picture(page,"flows");
        const again = page.getByRole("button",{name:/다시 보내기/}).first(); if (await again.isVisible()) { t.note("the user has to press 다시 보내기"); await again.click(); }
        await once(page,"멈춘 동안 한 말"); t.note("answered " + (Date.now() - back) + " ms after"); assert.equal(await its(page).field.inputValue(),"쓰다 만 말"); await its(page).field.fill("");
    });
    await t.also("the line stalls, is cut and comes back after 30 s",async () => {
        line.stall(); await delay(500); await say(page,"끊기기 직전의 말"); await delay(5000); line.cut(); await seesTrouble(page,"cut"); await its(page).field.click(); await page.keyboard.insertText("끊긴 동안 쓴 말"); await delay(24000);
        await t.picture(page,"cut-30s"); line.mend(); const back = Date.now(); await isBack("mended"); t.note("back after " + (Date.now() - back) + " ms"); await delay(1500); await t.picture(page,"mended");
        const again = page.getByRole("button",{name:/다시 보내기/}).first(); if (await again.isVisible()) { t.note("the user has to press 다시 보내기"); await again.click(); }
        await once(page,"끊기기 직전의 말"); assert.equal(await its(page).field.inputValue(),"끊긴 동안 쓴 말"); await its(page).field.press("Enter"); await once(page,"끊긴 동안 쓴 말");
    });
    await t.also("a question of the agent answered while the line is stalled counts once",async () => {
        const made = join(project,"made-by-claude"); await say(page,"명령 하나 실행해 줘"); const yes = its(page).log.getByRole("button",{name:"허락",exact:true}); await yes.waitFor(); line.stall(); await yes.click(); await delay(6000); await t.picture(page,"answer-stalled"); line.cut(); await delay(3000); line.mend();
        await delay(5000); await t.picture(page,"answer-mended"); if (!existsSync(made) && await yes.isVisible()) { t.note("the user has to answer once more"); await yes.click({timeout:2000}); }
        await until(() => existsSync(made),"the command ran",10000); await yes.waitFor({state:"detached",timeout:10000});
    });
    let two;
    await t.also("two tabs and a reload: both show the same, and unsent words stay",async () => {
        two = await laptop.open(page.url()); await its(two).field.waitFor(); await say(two,"둘째 탭의 말"); await once(two,"둘째 탭의 말"); await once(page,"둘째 탭의 말");
        await its(page).field.fill("새로 고치기 전의 말"); await delay(500); await page.reload(); await its(page).field.waitFor(); await until(async () => await its(page).field.inputValue() === "새로 고치기 전의 말","the words after the reload",10000); await its(page).field.press("Enter"); await once(page,"새로 고치기 전의 말");
    });
    await t.also("the laptop sleeps with both tabs, the line dies meanwhile, and both go on",async () => {
        const freeze = await Promise.all([page,two].map(p => laptop.context.newCDPSession(p)));
        await its(page).field.fill("자기 전에 쓴 말"); await delay(300);
        for (const c of freeze) await c.send("Page.setWebLifecycleState",{state:"frozen"}); line.stall(); await delay(20000); line.cut(); line.mend(); for (const c of freeze) await c.send("Page.setWebLifecycleState",{state:"active"});
        await delay(3000); await t.picture(page,"awake"); await its(page).field.press("Enter"); await once(page,"자기 전에 쓴 말"); await once(two,"자기 전에 쓴 말");
    });
    await t.also("a shell of the page gets what is typed while the line stalls, once and in order; without a line it says that it takes nothing",async () => {
        await t.session(page,"가게 shop","shell"); await t.sees(page,windows ? "shop>" : /[$#%] *$/m); const screen = page.locator('[data-panel="session"] .term-screen:not([hidden])'), file = join(project,"typed.txt"), typed = () => { try { return textOf(readFileSync(file)).trim().split(/ *\r?\n/); } catch { return []; } };
        await screen.click(); const enter = async text => { await page.keyboard.type(text,{delay:20}); await page.keyboard.press("Enter"); };
        await enter("echo one >> typed.txt"); await until(() => typed().length === 1,"the first line",5000);
        line.stall(); await enter("echo two >> typed.txt"); await enter("echo three >> typed.txt"); await seesTrouble(page,"shell-stalled"); await enter("echo four >> typed.txt"); await delay(3000); await t.picture(page,"shell-stalled-more"); line.flow(); await delay(6000); await t.picture(page,"shell-flows");
        assert.deepEqual(typed(),["one","two","three","four"]);
        line.cut(); await seesTrouble(page,"shell-cut"); await enter("echo five >> typed.txt"); await page.getByText("연결이 끊겨 입력을 보내지 않았습니다. 다시 연결된 뒤 입력하세요.").first().waitFor({timeout:5000}); line.mend(); await isBack("shell-mended");
        await delay(1000); await enter("echo six >> typed.txt"); await until(() => typed().length === 5,"the shell goes on",5000); assert.deepEqual(typed(),["one","two","three","four","six"]);
    });
    await t.also("ccc agent serve in a plain window ends with the line; started again, the page and the sessions go on",async () => {
        const running = (await t.moves.sessions(page)).filter(s => s.state === "running").map(s => s.id).sort(), web = tmux ? await attach("web",100,30) : kept; web.interrupt(); await until(() => !alive(t.server()?.identity?.pid),"the server ends",15000);
        const bare = ssh(); bare.enter("ccc agent serve"); await bare.sees("Open terminals keep running",30000); await isBack("found");
        const {pid} = t.server().identity; bare.hangUp(); await until(() => !alive(pid),"the server ends with its line",15000); await seesTrouble(page,"server-gone");
        const again = () => { web.enter("clear; ccc agent serve"); return until(() => { const now = t.server()?.identity?.pid; return now !== pid && alive(now); },"the server runs again",windows ? 10000 : 30000); };
        // Windows can throw away the first line that is typed after Ctrl+C, see `stop` in kit.mjs.
        await again().catch(error => { if (!windows || web.screen().trimEnd().endsWith("serve")) throw error; t.note("the shell of Windows lost the first line after Ctrl+C"); return again(); });
        await isBack("found-next");
        assert.deepEqual((await t.moves.sessions(page)).filter(s => s.state === "running").map(s => s.id).sort(),running); web.close();
    });
    if (!docker) return t.skip("ccc in a container","no Docker here");
    if (!tmux) return t.skip("ccc in tmux","no tmux here");

    const profile = join(t.home,".ccc/profiles/default"), json = path => { try { return JSON.parse(readFileSync(path,"utf8")); } catch { return {}; } };
    await t.step("the container is there, and both tools are signed in",async () => {
        const one = ssh(), {code,text} = await one.run("ccc pwd",180000); assert.equal(code,0,text);
        const folder = /\/project\/\S+/.exec(one.screen())[0];
        for (const name of ["claude","codex"]) mkdirSync(join(profile,name),{recursive:true});
        writeFileSync(join(profile,"claude.json"),JSON.stringify({...json(join(profile,"claude.json")),...claude.settled(folder)}));
        writeFileSync(join(profile,"claude/settings.json"),JSON.stringify({skipDangerousModePermissionPrompt:true}));
        writeFileSync(join(profile,"codex/config.toml"),codex.settings(t.models.codex.port,folder)); one.close();
    });
    const count = async () => (await t.moves.sessions(page)).filter(s => s.state === "running").length;
    for (const [tool,command] of [["claude","ccc"],["codex","ccc codex"]]) await t.also(command + " in tmux lives through a break, another window size and typing on both sides",async () => {
        const given = text => t.said[tool].filter(s => (tool === "claude" ? s.text.split("\n").at(-1) : s) === text).length, all = await count();
        let one = await attach(tool,100,30); one.enter("clear; " + command); await one.sees(tool === "claude" ? /❯|bypass/ : /›|Codex/,90000); await delay(4000);
        // Newer versions of Claude Code ask this once.
        if (one.screen().includes("Make auto mode your default")) { one.type("\x1b"); await delay(1000); }
        // Codex takes an Enter right behind much text for a part of something pasted, so it comes when the words are to be seen.
        const enter = async (w, text) => { w.type(text); await w.sees(text,10000); await delay(400); w.type("\r"); };
        await enter(one,"tmux에서 한 말"); await one.sees("답: tmux에서 한 말",20000);
        one.type("쓰다가 끊긴 글"); await delay(500); one.hangUp(); await delay(2000);
        one = await attach(tool,70,20); await one.sees("쓰다가 끊긴 글",5000); await delay(1000); one.type("\r"); await one.sees("답: 쓰다가 끊긴 글",20000); assert.equal(given("쓰다가 끊긴 글"),1);
        assert.equal(await count(),all + 1);
        await page.locator(".tree .project",{hasText:"가게 shop"}).click(); await delay(1500); await t.picture(page,tool + "-project");
        const row = (await t.moves.sessions(page)).filter(s => s.state === "running" && s.refs?.runtime === tool && s.refs?.environment === "docker").at(-1); await t.moves.show(page,row.id); await its(page).field.waitFor(); await t.picture(page,tool + "-page");
        await say(page,"화면에서 한 말 " + tool); await one.sees("답: 화면에서 한 말 " + tool,20000);
        one.resize(120,35); await delay(1500); await enter(one,"넓어진 창에서 한 말"); await one.sees("답: 넓어진 창에서 한 말",20000);
        await its(page).log.getByText("답: 넓어진 창에서 한 말",{exact:true}).waitFor({timeout:15000}); await t.picture(page,tool + "-both");
        one.type("\x02d"); await one.sees("[detached",5000); one.close();
    });
    await t.also("ccc without tmux: the line breaks, and the session goes on in the page",async () => {
        const all = await count(), one = ssh(); one.enter("clear; ccc"); await one.sees(/❯|bypass/,90000); await delay(4000); one.type("줄이 끊기기 전의 말"); await one.sees("줄이 끊기기 전의 말",10000); await delay(400); one.type("\r"); await one.sees("답: 줄이 끊기기 전의 말",20000); one.hangUp(); await delay(8000);
        assert.equal(await count(),all + 1,"the session goes on");
        const row = (await t.moves.sessions(page)).filter(s => s.state === "running" && s.refs?.runtime === "claude" && s.refs?.environment === "docker").at(-1); await t.moves.show(page,row.id); await its(page).field.waitFor(); await say(page,"끊긴 뒤 화면에서"); await its(page).log.getByText("답: 끊긴 뒤 화면에서",{exact:true}).waitFor({timeout:20000}); await t.picture(page,"after-hangup");
    });
});
