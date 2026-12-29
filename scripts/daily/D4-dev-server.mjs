// D4: a web app under development: its server runs in a session, the person opens it, clicks in it, changes a file, stops it.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { delay, task, until } from "./kit.mjs";

/** What a dev server does: says where it is, shows a changed file by itself, and tells its terminal about presses. */
const dev = `import { createServer } from "node:http";
import { readFileSync, statSync } from "node:fs";
const [port, host] = process.argv.slice(2), page = () => readFileSync("index.html", "utf8"), version = () => String(statSync("index.html").mtimeMs);
// The page brings its own version along: the file can change before the page asks for the first time.
const reload = () => "<script>const v='" + version() + "';setInterval(async()=>{if(await(await fetch('/version')).text()!==v)location.reload()},200)</script>";
createServer((q, r) => {
  if (q.url === "/version") return r.end(version());
  if (q.method === "POST") { console.log("주문 " + q.url.slice(1)); return r.end(); }
  r.setHeader("Content-Type", "text/html; charset=utf-8"); r.end(page() + reload());
}).listen(Number(port), host, () => console.log("\\n  준비됨\\n\\n  Local:   http://localhost:" + port + "/\\n"));
`;
const html = name => `<!doctype html><meta charset="utf-8"><title>${name}</title><body style="font:20px sans-serif;padding:32px"><h1>${name}</h1>
<button id="order" style="font:inherit;padding:16px" onclick="fetch('/'+(++n),{method:'POST'});order.textContent=n+'개 주문함'">주문하기</button><script>let n=0</script>`;
const freePort = () => new Promise(done => { const s = createServer().listen(0,"127.0.0.1",() => { const {port} = s.address(); s.close(() => done(port)); }); });
const answers = async address => { try { return (await fetch(address,{signal:AbortSignal.timeout(2000)})).ok; } catch { return false; } };

const image = () => { try { return !!execFileSync("docker",["image","ls","-q","ccc:latest"],{encoding:"utf8",stdio:["ignore","pipe","ignore"],windowsHide:true}).trim(); } catch { return false; } };

await task("D4","개발 서버 보기",async t => {
    const shop = t.folder("가게 앱",{files:{"dev.mjs":dev,"index.html":html("초록상점")}}), cafe = t.folder("cafe",{files:{"dev.mjs":dev,"index.html":html("카페")}});
    t.settleClaude(shop,cafe);
    // The app hands links to the browser of the user, on Linux through xdg-open.
    const opened = join(t.home,"opened-links"), helpers = join(t.home,"helpers");
    if (process.env.DAILY_APP === "1") {
        mkdirSync(helpers); writeFileSync(join(helpers,"xdg-open"),`#!/bin/sh\nprintf '%s\\n' "$1" >> '${opened}'\n`,{mode:0o755});
        t.env.PATH = helpers + ":" + t.env.PATH;
    }
    const server = await t.serve(shop), {open} = await t.browser(), page = await open(server.url), {context} = t.app ? await t.browser({other:true}) : {context:page.context()};
    /** The page that a press on a link opens. */
    const follow = async press => {
        if (!t.app) return (await Promise.all([context.waitForEvent("page",{timeout:5000}),press()]))[0];
        rmSync(opened,{force:true}); await press();
        const address = await until(() => existsSync(opened) && readFileSync(opened,"utf8").trim(),"the link goes to the browser",5000), next = await context.newPage();
        await next.goto(address); return next;
    };
    const at = port => `http://localhost:${port}/`, shown = ".term-screen:not([hidden])";
    const type = async line => { await page.locator(shown + " .xterm-helper-textarea").focus(); await page.keyboard.type(line); await page.keyboard.press("Enter"); };
    /** A shell of a project in which commands arrive. */
    async function shell(project, environment = "local", patience = 30000) {
        const before = await page.evaluate(() => location.hash);
        await page.bringToFront();
        // The first container of a project takes longer than a click.
        page.setDefaultTimeout(patience);
        try { await t.session(page,project,"shell",environment); } finally { page.setDefaultTimeout(20000); }
        await until(async () => await page.evaluate(() => location.hash) !== before,"the new session is shown");
        await until(async () => /[$>#%]\s*$/.test((await t.screen(page)).trimEnd()),"a prompt",patience);
        return page.evaluate(() => location.hash);
    }
    const back = async hash => { await page.bringToFront(); await page.evaluate(h => { location.hash = h; },hash); await delay(500); };
    const edit = (folder, from, to) => { const file = join(folder,"index.html"); writeFileSync(file,readFileSync(file,"utf8").replace(from,to)); };
    const visit = async (address, name) => { const app = await context.newPage(); await app.goto(address); await app.getByRole("heading",{name}).waitFor(); return app; };

    /** The same day with an app, for a session here or in a container on this network. */
    async function day(where, environment, patience) {
        const first = await freePort(), second = await freePort();
        let app, one, two;
        await t.step(where + ": a shell session starts the server and shows its address",async () => {
            one = await shell("가게 앱",environment,patience);
            await type("node dev.mjs " + first + " localhost");
            await t.sees(page,at(first));
            await t.picture(page,environment + "-1-started");
        });
        await t.step(where + ": the app opens, and a press in it reaches the server",async () => {
            app = await visit(at(first),"초록상점");
            await app.getByRole("button",{name:"주문하기"}).dblclick();
            await app.getByRole("button",{name:"2개 주문함"}).waitFor();
            await t.sees(page,"주문 2");
        });
        await t.step(where + ": a changed file shows up by itself",async () => {
            edit(shop,"<h1>초록상점","<h1>새 초록상점");
            await app.getByRole("heading",{name:"새 초록상점"}).waitFor({timeout:5000});
        });
        await t.step(where + ": a second app on the same port says why it does not start, and runs on another",async () => {
            two = await shell("cafe",environment,patience);
            await type("node dev.mjs " + first + " localhost");
            await t.sees(page,"EADDRINUSE");
            await t.picture(page,environment + "-2-port-used");
            await type("node dev.mjs " + second + " 0.0.0.0");
            await t.sees(page,at(second));
            const other = await visit(at(second),"카페");
            await other.getByRole("button",{name:"주문하기"}).click();
            await t.sees(page,"주문 1");
            await other.close();
            assert(await answers(at(first)),"the first app still runs");
        });
        await t.step(where + ": Ctrl+C ends one server, not the other, and frees the port",async () => {
            await back(one);
            await page.locator(shown + " .xterm-helper-textarea").focus();
            await page.keyboard.press("Control+c");
            await until(async () => !await answers(at(first)),"the first app ended",5000);
            assert(await answers(at(second)),"the second app still runs");
            await type("node dev.mjs " + first + " localhost");
            await until(() => answers(at(first)),"the app is back on its port",10000);
            await app.bringToFront();
            await app.reload();
            await app.getByRole("heading",{name:"새 초록상점"}).waitFor();
            await app.close();
        });
        return {one,two,first,second};
    }
    /** Closes the shown sessions from their menu. Their programs may go on for 30 seconds, so that a wrong click can be taken back. */
    const close = (where, {first,second}, ...sessions) => t.also(where + ": closed sessions leave no server behind",async () => {
        for (const hash of sessions) {
            await back(hash);
            await page.locator(".tools > [data-action=more]").click();
            await page.locator("#more [data-action=close]").click();
            const sure = page.locator("dialog[open]").getByRole("button",{name:"닫기",exact:true});
            if (await sure.isVisible({timeout:1000}).catch(() => false)) await sure.click();
            await until(async () => await page.evaluate(() => location.hash) !== hash,"the page leaves the closed session",5000);
        }
        await t.picture(page,where.includes("container") ? "docker-7-closed" : "local-5-closed");
        await until(async () => !await answers(at(first)) && !await answers(at(second)),"both ports are free",45000);
    });
    async function panel(name) {
        await page.locator('.tools [data-tool="live"]').evaluate(e => e.click());
        await delay(3000);
        await t.picture(page,name);
        return page.locator(".live-nothing").innerText();
    }
    await t.step("the second app is a project too",async () => {
        const terminal = t.terminal(cafe,{cols:220});
        terminal.enter("ccc agent serve");
        await page.locator(".tree .project").filter({hasText:"cafe"}).first().waitFor();
        terminal.close();
    });
    const containers = () => execFileSync("docker",["ps","-aq","--filter","volume=" + shop,"--filter","volume=" + cafe],{encoding:"utf8"}).trim();
    const here = await day("on this computer","local");
    await t.also("the panel 앱 화면 says why a session on this computer has none",async () => { assert.match(await panel("local-3-panel"),/컨테이너에서 실행하는 세션의 앱만/); });
    await t.also("the address in an answer of Claude opens the app",async () => {
        await t.session(page,"가게 앱","claude");
        const field = page.locator(".term").getByLabel("세션에 할 말");
        await field.click();
        await page.keyboard.insertText("앱 주소는 " + at(here.first));
        await page.keyboard.press("Enter");
        const link = page.getByRole("log",{name:"대화"}).getByRole("link",{name:at(here.first)}).last();
        await link.waitFor();
        await t.picture(page,"local-4-answer");
        const next = await follow(() => link.click());
        await next.getByRole("heading",{name:"새 초록상점"}).waitFor();
        await next.close();
    });
    await close("on this computer",here,here.one,here.two);
    if (process.platform !== "linux" || !image()) return t.skip("in a container","needs Linux, Docker and the image of CCC");
    edit(shop,"<h1>새 초록상점","<h1>초록상점");
    // After the pictures of a failure, which would otherwise show the end of the containers instead of its cause.
    t.after(() => { for (const id of containers().split(/\s+/).filter(Boolean)) execFileSync("docker",["rm","-f",id],{stdio:"ignore"}); });
    const there = await day("in a container","docker",300000);
    let viewer;
    await t.step("in a container: the panel 앱 화면 shows a Linux app within seconds and passes presses on",async () => {
        const word = "주문 1", said = async () => (await t.screen(page)).split(word).length - 1;
        await back(there.one);
        const before = await said();
        assert.match(await panel("docker-3-no-app"),/이 컴퓨터의 브라우저에서 여세요/);
        viewer = await shell("가게 앱","docker",60000);
        await type("chromium --no-sandbox --user-data-dir=/tmp/shop --app=" + at(there.first) + " 2>/dev/null");
        const canvas = page.locator(".live-screen.ready canvas");
        await canvas.waitFor({timeout:12000});
        await delay(2000);
        const box = await canvas.boundingBox(), scale = box.width / 1024;
        // Some versions of Chromium show a bar above the page, about its flags.
        for (const height of [244,311]) {
            await page.mouse.click(box.x + 96 * scale,box.y + height * scale);
            await delay(500);
        }
        await t.picture(page,"docker-4-app");
        await back(there.one);
        await until(async () => await said() === before + 1,"the press reaches the server");
        // The other project has a container of its own.
        await back(there.two);
        await page.locator(".live-nothing").getByText("켜져 있는 앱이 없습니다").waitFor();
    });
    await close("in a container",there,there.one,there.two,viewer);
    await t.step("ccc rm takes the containers away",async () => {
        // The last session was closed after the others, and its 30 seconds are not over yet.
        await until(() => !t.running().some(({command}) => /docker\b.*\bexec\b/.test(command)),"every closed session has ended",40000);
        for (const folder of [shop,cafe]) {
            // No session is left in it. That the page prepared it keeps nobody from removing it.
            const terminal = t.terminal(folder), {text,code} = await terminal.run("ccc rm");
            assert.equal(code,0,text);
            terminal.close();
        }
        assert.equal(containers(),"");
    });
});
