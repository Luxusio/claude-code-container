// The extension panel inside the real page, with a real server, real extension processes and a local Git server.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/extension-page.mjs
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createRequire } from "node:module";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { tsImport } from "tsx/esm/api";

const {sandbox} = createRequire(import.meta.url)("./web-support.cjs");
const {gitServer} = await tsImport("../../src/__tests__/helpers/git-http.ts",import.meta.url);
const picture = async (page, name) => { if (process.env.CCC_WEB_TEST_ARTIFACTS) await page.screenshot({path:join(process.env.CCC_WEB_TEST_ARTIFACTS,name + ".png")}); };
/** How the panel looks: position-independent styles and the size of every element in it. */
const look = page => page.locator(".ext").evaluate(root => [...root.querySelectorAll("*")].filter(e => e.tagName !== "STYLE").map(e => {
    const s = getComputedStyle(e), {width,height} = e.getBoundingClientRect();
    return [e.tagName + "." + e.className,Math.round(width),Math.round(height),...["display","color","backgroundColor","border","borderRadius","padding","margin","font","gap","minHeight","maxWidth","position","justifyContent","textAlign"].map(p => s[p])].join("|");
}));

await sandbox(async t => {
    const work = t.folder("work"), root = t.folder("repos"), one = t.folder("one");
    writeFileSync(join(work,"ccc-extension.json"),JSON.stringify({manifest:1,id:"test.remote",name:"원격 도구",description:"회사 저장소에서 설치한 예제",version:"1.0.0",sdk:"1.0",main:"main.mjs",capabilities:["settings","queries"],permissions:["session.read"]}));
    writeFileSync(join(work,"main.mjs"),`export function activate(c) {
        c.register("settings",{key:"name",title:"이름",type:"text",default:"기본"}); c.register("settings",{key:"token",title:"토큰",type:"secret",description:"외부 서비스 토큰"});
        c.register("settings",{key:"mode",title:"방식",type:"choice",choices:["빠르게","정확하게"]}); c.register("settings",{key:"on",title:"사용",type:"boolean"});
        c.register("queries",{id:"later",run:async () => { setTimeout(() => c.register("queries",{id:"extra",run:async () => 1}),500); }}); }`);
    const git = (cwd,...args) => execFileSync("/usr/bin/git",["-C",cwd,"-c","user.name=T","-c","user.email=t@t.test",...args],{env:{HOME:t.home,GIT_CONFIG_NOSYSTEM:"1"},stdio:"pipe"});
    git(work,"init","-q","-b","main"); git(work,"add","."); git(work,"commit","-qm","one"); git(root,"clone","-q","--bare",work,join(root,"tool.git")); git(one,"init","-q");

    // A server that still accepts connections, but no longer answers.
    const upstream = await gitServer(root), sockets = new Set();
    let silent = false;
    const front = createServer(socket => {
        sockets.add(socket);
        socket.on("error",() => undefined);
        if (silent) return;
        const back = connect(Number(new URL(upstream.url).port),"127.0.0.1").on("error",() => socket.destroy());
        socket.pipe(back).pipe(socket);
    }).listen(0,"127.0.0.1");
    await once(front,"listening");
    try {
        const server = await t.serve(one), {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1280,height:900}});
        const url = "http://127.0.0.1:" + front.address().port + "/tool.git";
        const installed = (await server.api("extensionInstallGit",{url,requestId:randomUUID()})).extensions[0];
        const page = await t.page(context,server.url + "#v/extensions"), card = page.locator(".ext article").filter({hasText:"원격 도구"}), button = name => card.getByRole("button",{name,exact:true});
        await button("확인하고 실행").waitFor();
        await picture(page,"page-review");
        await button("확인하고 실행").click();
        await card.getByText("사용 중",{exact:true}).first().waitFor();

        // One running and one that failed, so that every part of a card is shown.
        const broken = join(t.home,"broken");
        mkdirSync(broken);
        writeFileSync(join(broken,"ccc-extension.json"),JSON.stringify({manifest:1,id:"test.broken",name:"고장",version:"1.0.0",sdk:"1.0",main:"main.mjs",capabilities:[],permissions:[]}));
        writeFileSync(join(broken,"main.mjs"),"broken(");
        const second = (await server.api("extensionConnect",{path:broken})).extensions.find(e => e.id === "test.broken");
        await server.api("extensionApprove",{extension:"test.broken",revision:second.waiting.revision,permissions:[]}).catch(() => undefined);
        await page.reload();
        await page.getByText("실행하지 못했습니다").waitFor();
        const alone = await look(page);
        assert(alone.length > 40);

        assert.equal(await card.getByText("제공 기능:").count(),0,"no empty list");

        // The style sheets of all other panels stay loaded. None of them may change this one.
        const other = await t.page(context,server.url);
        await t.start(other,"one");
        for (const name of ["git","files","terminal","repositories","messages"]) { await other.locator(`[data-tool="${name}"]`).first().click(); await other.locator(`[data-panel="${name}"]`).waitFor(); }
        for (const name of ["graph","dashboard","inbox","automation","settings","accounts","integrations","environments","system"]) {
            await other.evaluate(n => { location.hash = "#v/" + n; },name);
            await t.delay(400);
        }
        const before = await other.evaluate(() => [...document.styleSheets].length);
        await other.evaluate(() => { location.hash = "#v/extensions"; });
        await other.locator(".ext").getByText("실행하지 못했습니다").waitFor();
        await t.delay(300);
        assert.deepEqual(await look(other),alone);
        await picture(other,"page-merged");
        await other.setViewportSize({width:420,height:860});
        await t.delay(200);
        assert(await other.locator(".ext").evaluate(e => e.scrollWidth <= e.clientWidth),"fits a narrow page");
        await picture(other,"page-narrow");
        await other.close();
        console.log("PASS same look alone and after all other panels were open, style sheets " + before);

        // The check for updates hangs. Everything else of the card stays usable.
        silent = true;
        const connections = sockets.size;
        await button("업데이트 확인").click();
        await card.getByText("확인 중…").waitFor();
        await t.until(() => sockets.size > connections,"the check waits for the Git server");
        assert.equal(await button("업데이트 확인").isDisabled(),true);
        for (const name of ["끄기","제거"]) assert.equal(await button(name).isDisabled(),false,name);
        await card.locator('[name="test.remote/name"]').fill("저장 가능");
        await button("설정 저장").click();
        await page.locator("#status").getByText("설정을 저장했습니다.").waitFor();
        await picture(page,"page-checking");
        await button("끄기").click();
        await card.getByText("꺼짐").waitFor();
        await t.until(async () => !(await card.getByText("확인 중…").count()),"the check ends");
        await t.delay(300);
        assert.equal(await page.locator("#alert").isVisible(),false,"ending the check is no error");
        await button("켜기").click();
        await card.getByText("사용 중",{exact:true}).first().waitFor();
        await button("업데이트 확인").click();
        await card.getByText("확인 중…").waitFor();
        await button("제거").click();
        await page.locator("dialog").getByRole("button",{name:"제거"}).click();
        await card.waitFor({state:"detached"});
        await t.delay(300);
        assert.equal(await page.locator("#alert").isVisible(),false);
        silent = false;
        console.log("PASS off, settings and removal through the page while the Git server does not answer");

        // The state cannot be read while an extension registers something. The page must keep its server.
        const again = (await server.api("extensionInstallGit",{url,requestId:randomUUID()})).extensions.find(e => e.id === installed.id);
        await server.api("extensionApprove",{extension:again.id,revision:again.waiting.revision,permissions:again.waiting.permissions});
        const state = join(t.home,".ccc/server/extensions/state.json"), saved = readFileSync(state,"utf8");
        const write = text => { writeFileSync(state + ".new",text,{mode:0o600}); renameSync(state + ".new",state); };
        await server.api("extensionQuery",{extension:again.id,query:"later"});
        write(JSON.stringify({...JSON.parse(saved),version:2}));
        await assert.rejects(server.api("extensionList"),{code:"state-newer"});
        await t.until(async () => (await server.api("extensionContributed",{kinds:["queries"]})).contributions.queries.some(q => q.id === "test.remote/extra"),"late registration");
        write(saved);
        assert.equal((await server.api("extensionList")).extensions.find(e => e.id === again.id).state,"running");
        console.log("PASS the server survives a late registration while its state cannot be read");

        // A Git action that changes something and forgets its answer. The Git panel must not call it a failure.
        const forgetful = t.folder("forgetful"), log = join(t.home,"forgetful.log");
        writeFileSync(join(forgetful,"ccc-extension.json"),JSON.stringify({manifest:1,id:"test.forgetful",name:"답 없음",version:"1.0.0",sdk:"1.0",main:"main.mjs",capabilities:["gitActions"],permissions:[]}));
        writeFileSync(join(forgetful,"main.mjs"),`import { appendFileSync } from "node:fs";
            const log = text => appendFileSync(${JSON.stringify(log)},text + "\\n");
            setInterval(() => log("alive " + process.pid),100);
            export function activate(c) { c.register("gitActions",{id:"tag",title:"표시 남기기",target:"checkout",effect:"write",run:async () => { log("done"); }}); }
            export function deactivate() { log("ended"); }`);
        const offered = (await server.api("extensionConnect",{path:forgetful})).extensions.find(e => e.id === "test.forgetful");
        await server.api("extensionApprove",{extension:"test.forgetful",revision:offered.waiting.revision,permissions:[]});
        writeFileSync(join(one,"a.txt"),"a\n"); git(one,"add","."); git(one,"commit","-qm","first");
        const gitPage = await t.page(context,server.url);
        await t.start(gitPage,"one");
        await gitPage.locator('[data-tool="git"]').first().click();
        await gitPage.locator('[data-panel="git"]').getByRole("tab",{name:"브랜치"}).click();
        const tree = gitPage.locator(".git-refs [role=option]",{hasText:"● one"}).first();
        await tree.click({button:"right"});
        await gitPage.getByRole("menuitem",{name:"표시 남기기"}).click();
        await gitPage.getByRole("button",{name:"실행",exact:true}).click();
        await gitPage.getByText("완료했습니다.").first().waitFor();
        await picture(gitPage,"page-git-action");
        const lines = () => readFileSync(log,"utf8").split("\n").filter(Boolean);
        assert.equal(lines().filter(line => line === "done").length,1);
        console.log("PASS a Git action without an answer is shown as done in the Git panel");

        // The user stops the server because its state is damaged. Nothing may stay behind.
        const pid = Number(lines().find(line => line.startsWith("alive")).slice(6)), alive = () => { try { process.kill(pid,0); return true; } catch { return false; } };
        await gitPage.close();
        await page.close();
        write(JSON.stringify({...JSON.parse(readFileSync(state,"utf8")),version:2}));
        const from = Date.now(), ended = await Promise.race([server.end("SIGTERM").then(() => true),t.delay(10000)]);
        assert(ended,"the server exits while the extension state cannot be read");
        assert.equal(alive(),false);
        assert.equal(lines().at(-1),"ended");
        console.log("PASS the server and its extensions end while the state cannot be read, after " + (Date.now() - from) + " ms");
    } finally {
        for (const socket of sockets) socket.destroy();
        front.close();
        upstream.close();
    }
});
