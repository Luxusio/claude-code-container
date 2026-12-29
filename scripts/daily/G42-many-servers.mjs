// G42: web development with several servers at once: a repository with three packages, each with a dev server and a watcher of tests. The person starts them in
// terminals of CCC, Claude starts one in the background. Some crash, print without end, do not listen to Ctrl+C or have children. What CCC closes must be gone.
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import { alive, delay, task, until, windows } from "./kit.mjs";

/** Dev server of a package: a compiler as its child, the next words after the port say how it misbehaves. */
const dev = `import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const [name, port, ...how] = process.argv.slice(2), is = what => how.includes(what);
const child = spawn(process.execPath, ["../../compiler.mjs", name, ...how], { stdio: "inherit" });
writeFileSync("pids", process.pid + " " + child.pid);
if (is("deaf")) for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => console.log(name + " hears " + s + " and goes on"));
const server = createServer((q, r) => {
  if (q.url === "/crash") { r.end(); throw new Error("Cannot read properties of undefined (reading 'cart')"); }
  r.setHeader("Content-Type", "text/html; charset=utf-8"); r.end("<!doctype html><title>" + name + "</title><h1>" + name + "</h1>");
});
server.on("error", e => { console.error("Error: " + e.code + ": port " + port + " is already in use"); child.kill(); process.exit(1); });
server.listen(Number(port), "127.0.0.1", () => console.log("\\n  VITE ready\\n\\n  Local:   http://localhost:" + port + "/\\n"));
if (is("loud")) { let n = 0; setInterval(() => { let s = ""; for (let i = 0; i < 400; i++) s += "[" + name + "] GET /assets/" + ++n + ".js 200 " + "x".repeat(60) + "\\n"; process.stdout.write(s); }, 5); }
`;
const compiler = `const [name, ...how] = process.argv.slice(2);
if (how.includes("deaf")) for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => undefined);
setInterval(() => undefined, 1000);
`;
/** Runs a dev server in a group of its own, as tools for repositories with many packages do, and ends it itself, after a while by force. */
const manage = `import { spawn } from "node:child_process";
const child = spawn(process.execPath, ["dev.mjs", ...process.argv.slice(2)], { stdio: "inherit", detached: true }), end = signal => { try { process.kill(-child.pid, signal); } catch {} };
let ending = false;
// A closed terminal can say it twice, once itself and once through its shell.
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => { if (ending) return; ending = true; end("SIGTERM"); setTimeout(() => { end("SIGKILL"); process.exit(); }, 3000); });
`;
const watch = `process.stdin.setRawMode(true); process.stdin.resume(); let n = 0;
const run = () => console.log("\\x1b[42;30m PASS \\x1b[0m run " + ++n + ", press a to run again, q to quit");
run(); process.stdin.on("data", d => { const c = String(d); if (c === "a") run(); if (c === "q" || c === "\\x03") process.exit(0); });
`;
const freePort = () => new Promise(done => { const s = createServer().listen(0,"127.0.0.1",() => { const {port} = s.address(); s.close(() => done(port)); }); });
const answers = async port => { try { return (await fetch(`http://127.0.0.1:${port}/`,{signal:AbortSignal.timeout(2000)})).ok; } catch { return false; } };

/** What Claude runs. */
let background = "";
function claude({text,results,use}) {
    if (text.includes("서버 켜 줘")) return [use("Bash",{command:background,description:"개발 서버 켜기",run_in_background:true})];
    const [,file] = /written to: (.+?\.output)/.exec(results.join("\n")) ?? [];
    if (file) return [use("Bash",{command:`sleep 2; grep Local "${file.replaceAll("\\","/")}"`,description:"주소 읽기"})];
    const [address] = /http:\/\/localhost:\d+\//.exec(results.join("\n")) ?? [];
    return address ? "켰습니다: " + address : undefined;
}

await task("G42","서버 여러 개로 웹 개발하기",async t => {
    const names = ["web","api","admin"], files = {"package.json":JSON.stringify({name:"shop",private:true,workspaces:["packages/*"]}),"compiler.mjs":compiler,".gitignore":"pids\n"};
    const port = {}; for (const n of [...names,"claude"]) port[n] = await freePort();
    for (const n of names) Object.assign(files,{[`packages/${n}/dev.mjs`]:dev,[`packages/${n}/manage.mjs`]:manage,[`packages/${n}/watch.mjs`]:watch,[`packages/${n}/package.json`]:JSON.stringify({name:n,version:"1.0.0",scripts:{dev:`node dev.mjs ${n} ${port[n]}`,test:"node watch.mjs"}})});
    const shop = t.folder("shop",{git:true,files}), pack = n => join(shop,"packages",n);
    const pids = n => { try { return readFileSync(join(pack(n),"pids"),"utf8").split(" ").map(Number); } catch { return []; } }, left = n => pids(n).filter(alive);
    // npm is a batch file on Windows, which asks after Ctrl+C whether it should end.
    const run = n => windows ? `node dev.mjs ${n} ${port[n]}` : "npm run dev";
    const known = new Set();
    // The system gives numbers again, so only the environment tells whose a program is. Windows does not show that, and has numbers enough.
    const still = () => windows ? [...known].filter(alive) : t.running().filter(p => /dev\.mjs|compiler\.mjs/.test(p.command)).map(p => p.pid + " " + p.command);
    if (windows) t.after(() => { for (const pid of known) if (alive(pid)) try { process.kill(pid,"SIGKILL"); } catch { /* ended */ } });
    const started = async (n, at = port[n]) => { await until(() => answers(at),n + " answers",15000); pids(n).forEach(p => known.add(p)); };
    t.settleClaude(shop);
    writeFileSync(join(t.home,".claude/settings.json"),JSON.stringify({permissions:{defaultMode:"default",allow:["Bash"]}}));
    let server = await t.serve(shop); const {open} = await t.browser(); let page = await open(server.url), shots = 0;
    const shot = name => t.picture(page,String(++shots).padStart(2,"0") + "-" + name), shown = ".term-screen:not([hidden])", hash = () => page.evaluate(() => location.hash);
    const prompt = () => until(async () => /[$>#%]\s*$/.test((await t.screen(page)).trimEnd()),"a prompt",10000);
    const type = async line => { await page.locator(shown + " .xterm-helper-textarea").focus(); await page.keyboard.type(line); await page.keyboard.press("Enter"); };
    const shell = async () => { const before = await hash(); await t.session(page,"shop","shell"); await until(async () => await hash() !== before,"the new session"); await prompt(); return hash(); };
    const go = async h => { await page.evaluate(x => { location.hash = x; },h); await until(async () => (await t.screen(page)).trim(),"the terminal",10000); };
    const press = async key => { await page.locator(shown + " .xterm-helper-textarea").focus(); await page.keyboard.press(key); };
    const close = async () => {
        const before = await hash(); await page.locator(".tools > [data-action=more]").click(); await page.locator("#more [data-action=close]").click();
        const sure = page.locator("dialog[open]").getByRole("button",{name:"닫기",exact:true}); if (await sure.isVisible({timeout:1000}).catch(() => false)) { await shot("sure"); await sure.click(); }
        await until(async () => await hash() !== before,"the page leaves the closed session",5000);
    };
    const state = async h => { const s = (await t.moves.sessions(page)).find(one => h.endsWith(one.id)); return s && JSON.stringify({state:s.state,exited:s.exited,exitCode:s.exitCode,ending:s.ending}); };
    const at = {};

    await t.step("three servers and a watcher in four terminals",async () => {
        for (const n of names) { at[n] = await shell(); await type(`cd packages/${n} && ${run(n)}`); await started(n); await t.sees(page,`http://localhost:${port[n]}/`); }
        at.test = await shell(); await type("cd packages/web && node watch.mjs"); await t.sees(page,"run 1"); await shot("four");
    });
    await t.also("a server that is started twice says that its port is taken, and the first goes on",async () => {
        const h = await shell(); await type("cd packages/web && node dev.mjs web " + port.web); await t.sees(page,"is already in use"); await prompt(); assert.ok(await answers(port.web)); await shot("taken"); await close();
    });
    await t.also("a crash is seen in its terminal, and the server starts again in the same place",async () => {
        await go(at.admin); pids("admin").forEach(p => known.add(p)); const [,child] = pids("admin");
        await fetch(`http://127.0.0.1:${port.admin}/crash`).catch(() => undefined); await t.sees(page,"reading 'cart'"); await prompt(); await shot("crash");
        // Its shell does not know it any more, so it stays in every terminal. The person ends it.
        if (alive(child)) process.kill(child); await type(run("admin")); await started("admin");
    });
    await t.also("a server that prints without end: Ctrl+C is heard, others go on, the port is free",async () => {
        const h = await shell(), p = await freePort(); await type(`cd packages/api && node dev.mjs api ${p} loud`); await started("api",p); await delay(3000);
        const from = Date.now(); await go(at.test); await press("a"); await t.sees(page,"run 2",undefined,3000); t.note("another terminal after " + (Date.now() - from) + " ms");
        await go(h); const pressed = Date.now(); await press("Control+c"); await until(async () => !await answers(p),"the port is free",5000); await prompt(); t.note("Ctrl+C and prompt after " + (Date.now() - pressed) + " ms"); await shot("loud");
        await type(`node dev.mjs api ${p} loud`); await started("api",p); await delay(1500); const mine = pids("api"); await close(); await until(() => !mine.some(alive),"the loud server ended",45000); assert.equal(await answers(p),false);
    });
    await t.also("a server that does not listen to Ctrl+C is gone when its terminal is closed",async () => {
        await shell(); const p = await freePort(); await type(`cd packages/api && node dev.mjs api ${p} deaf`); await started("api",p); await press("Control+c"); await t.sees(page,"hears SIGINT"); assert.ok(await answers(p)); await shot("deaf");
        const mine = pids("api"); await close(); await until(async () => !await answers(p),"the port is free",45000); await until(() => !mine.some(alive),"the compiler too",3000);
    });
    if (!windows) await t.also("the same behind a program that runs servers and ends them itself",async () => {
        await shell(); const p = await freePort(); await type(`cd packages/api && node manage.mjs api ${p} deaf`); await started("api",p);
        const mine = pids("api"); await close(); await until(async () => !await answers(p),"the port is free",45000); await until(() => !mine.some(alive),"the compiler too",3000);
    });
    let talk;
    background = `cd packages/web && node dev.mjs claude ${port.claude} deaf`;
    await t.also("Claude starts a server in the background and tells its address, which opens it",async () => {
        await t.session(page,"shop","claude"); const field = page.locator(".term").getByLabel("세션에 할 말"); await field.waitFor(); await field.click(); await page.keyboard.insertText("서버 켜 줘"); await page.keyboard.press("Enter");
        await started("web",port.claude); talk = await hash(); const link = page.getByRole("log",{name:"대화"}).getByRole("link",{name:`http://localhost:${port.claude}/`}).last(); await link.waitFor(); await shot("claude");
        const [next] = await Promise.all([page.context().waitForEvent("page"),link.click()]); await next.getByRole("heading",{name:"claude"}).waitFor(); await next.close();
    });
    await t.also("CCC is ended and started again: every server runs on, every terminal says so",async () => {
        await page.close(); await server.stop(); for (const n of ["web","admin","claude"]) assert.ok(await answers(port[n]),n + " answers without CCC");
        server = await t.serve(shop); page = await open(server.url); for (const n of names) { assert.ok(await answers(port[n]),n); console.log("     " + n + " " + await state(at[n])); }
        await go(at.web); await t.sees(page,`http://localhost:${port.web}/`); await shot("again"); await press("Control+c"); await until(async () => !await answers(port.web),"Ctrl+C after coming back",5000);
    });
    await t.also("the closed session of Claude leaves no server behind, even one that does not listen",async () => {
        const mine = pids("web").filter(alive); console.log("     " + mine); await go(talk).catch(() => undefined); await close();
        await until(async () => !await answers(port.claude),"the port of Claude's server is free",45000); await until(() => !mine.some(alive),"and its compiler",3000);
    });
    if (windows) for (const how of ["deaf",""]) for (const who of ["bare","ccc"]) await t.also("MEASURE " + who + " " + how,async () => {
        const p = await freePort(), folder = join(shop,"packages","m" + who + how), tree = () => execFileSync("powershell.exe",["-NoProfile","-Command","Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'node|claude|bash|cmd|powershell|conhost|OpenConsole|sleep|tail' } | ForEach-Object { \"$($_.ProcessId) < $($_.ParentProcessId) $($_.Name) $($_.CommandLine)\".Substring(0,[Math]::Min(170,\"$($_.ProcessId) < $($_.ParentProcessId) $($_.Name) $($_.CommandLine)\".Length)) }"],{encoding:"utf8"});
        mkdirSync(folder); writeFileSync(join(folder,"dev.mjs"),dev); background = `cd packages/m${who + how} && node dev.mjs web ${p} ${how}`; let end;
        if (who === "bare") {
            const terminal = t.terminal(shop); terminal.enter("claude"); await terminal.sees(/Make auto mode your default|\? for shortcuts|❯/); await delay(1500); if (terminal.screen().includes("Make auto mode")) { terminal.type("\x1b"); await delay(1000); }
            terminal.type("서버 켜 줘"); await delay(500); terminal.enter(); await terminal.sees("켰습니다"); end = () => terminal.hangUp();
        } else { await t.session(page,"shop","claude"); const field = page.locator(".term").getByLabel("세션에 할 말"); await field.waitFor(); await field.click(); await page.keyboard.insertText("서버 켜 줘"); await page.keyboard.press("Enter"); await page.getByRole("log",{name:"대화"}).getByRole("link",{name:`http://localhost:${p}/`}).last().waitFor(); end = close; }
        const mine = readFileSync(join(folder,"pids"),"utf8").split(" ").map(Number); mine.forEach(x => known.add(x)); console.log("     pids " + mine + "\n" + tree());
        const from = Date.now(); let last = ""; await end(); console.log("     closed after " + (Date.now() - from));
        while (Date.now() - from < 25000) { const now = mine.map(alive).join(); if (now !== last) console.log("     " + (Date.now() - from) + " ms: server, compiler " + (last = now)); await delay(100); }
        console.log(tree());
    });
    await t.also("closed terminals leave nothing behind",async () => {
        for (const h of [at.api,at.admin,at.test,at.web]) { await go(h); await close(); }
        await until(async () => !(await Promise.all(names.map(n => answers(port[n])))).some(Boolean),"every port is free",45000);
        await until(() => !still().length,"every program ended",5000).catch(error => { throw new Error(error.message + ": " + still().join(", ")); });
    });
    await server.stop();
},{claude});
