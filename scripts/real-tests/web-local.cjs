// Local Chromium + real PTY and Git. Run from a built checkout with PW and BIN
// pointing to playwright-core and Chromium. Never mount or change a user repository.
const { chromium } = require(process.env.PW || "playwright-core");
const { spawn, execFileSync } = require("node:child_process");
const { mkdtempSync, realpathSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");

async function run() {
    const home = realpathSync(mkdtempSync(join(tmpdir(),"ccc-panel-")));
    const root = join(home,"sample");
    mkdirSync(root);
    const env = { HOME:home, CCC_PROFILE:"default", PATH:process.env.PATH, LANG:"en_US.UTF-8", SHELL:"/bin/sh",
        GIT_CONFIG_NOSYSTEM:"1", GIT_CONFIG_GLOBAL:"/dev/null", CCC_DEVICE_BROKER_AUTO_START:"0" };
    const git = (...args) => execFileSync("git",args,{cwd:root,env});
    const file = name=>join(root,name);
    let server, browser, page;
    try {
        git("init","-q");
        writeFileSync(file("기능.ts"),"first\n");git("add","기능.ts");
        writeFileSync(file("기능.ts"),"second\n");
        writeFileSync(file("large.txt"),"change\n".repeat(300000));
        server = spawn(process.execPath,[join(process.cwd(),"dist/index.js"),"agent","serve"],{cwd:root,env});
        const url = await new Promise((resolve,reject)=>{
            const alarm=setTimeout(()=>reject(Error("Missing coordinator")),8000);
            server.stdout.on("data",chunk=>{
                const m=String(chunk).match(/http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/);
                if(m){clearTimeout(alarm);resolve(m[0])}
            });
        });
        const post=(action,params,origin)=>fetch(url,{method:"POST",headers:{"Content-Type":"application/json",Origin:origin||new URL(url).origin},body:JSON.stringify({action,...params})});
        assert.equal((await post("terminalStart",{},"https://example.com")).status,403);
        assert.equal((await post("terminalStart",{client:crypto.randomUUID(),cols:80,rows:24,cwd:"/"})).status,409);
        assert.equal((await post("gitDiff",{id:"../secret"})).status,409);
        browser=await chromium.launch({executablePath:process.env.BIN,headless:true});
        const context=await browser.newContext({viewport:{width:1440,height:900}});
        page=await context.newPage();
        const cdp=await context.newCDPSession(page);
        const errors=[],calls=[];
        page.on("pageerror",e=>errors.push(e.message));
        page.on("request",r=>{if(r.method()==="POST")calls.push(r.postDataJSON().action)});
        page.setDefaultTimeout(5000);
        const loc=s=>page.locator(s);
        const current=".term-screen:not([hidden])";
        const readCount=()=>calls.filter(s=>s==="terminalRead").length;
        const waitScreen=text=>page.waitForFunction(({current,text})=>
            document.querySelector(current+" .xterm-rows")?.textContent.includes(text),{current,text});
        async function heap() {
            await cdp.send("HeapProfiler.collectGarbage");
            return ((await cdp.send("Runtime.getHeapUsage")).usedSize/1048576).toFixed(1);
        }
        async function line(text) {
            await loc(current+" textarea").focus();
            await page.keyboard.insertText(text);
            await page.keyboard.press("Enter");
        }
        await page.goto(url);
        await loc("#localSession").click();
        await loc("#openGit").click();
        const change=loc('.git-file[title="기능.ts"]');
        await change.first().waitFor();
        const center=loc("#docks .dv-groupview").filter({has:loc(".dv-tab").filter({hasText:"세션"})});
        const session=await center.boundingBox();
        assert((await loc("#git").boundingBox()).x>=session.x+session.width-1,"Git opens on the right");
        assert(!calls.includes("terminalList") && !calls.includes("gitDiff"));
        await change.first().click();
        await loc(".git-diff").getByText("+first",{exact:true}).waitFor();
        await change.last().click();
        await loc(".git-diff").getByText("+second",{exact:true}).waitFor();
        await loc('.git-file[title="large.txt"]').click();
        await loc(".git-note").getByText(/일부만 표시/).waitFor();
        assert.equal(await loc(".git-diff>div").count(),1500);
        await change.last().click();
        await loc("#openTerminal").click();
        const start=loc("#terminal [data-start]"),tabs=loc("#terminal [data-session]");
        await start.waitFor();
        const upper=await center.boundingBox();
        assert((await loc("#terminal").boundingBox()).y>=upper.y+upper.height-1,"terminal opens below session");
        assert(!calls.includes("terminalStart"));
        for(let n=1;n<=3;n++){
            await start.click();
            await tabs.nth(n-1).waitFor();
            await line("export TAB="+n+"; printf 'shell:%s\\n' \"$TAB\"");
            await waitScreen("shell:"+n);
            await loc(current+" textarea").focus();
            await page.keyboard.insertText("printf '%s' '");
            for(const text of ["ㅎ","하","한","한글"]) {
                await cdp.send("Input.imeSetComposition",{text,selectionStart:text.length,selectionEnd:text.length});
            }
            await cdp.send("Input.insertText",{text:"한글"});
            await delay(40);
            await line(n+"' > \"$TAB.result\"");
            const path=file(n+".result");
            for(let tries=0;!existsSync(path)&&tries<100;tries++)await delay(30);
            assert.equal(readFileSync(path,"utf8"),"한글"+n);
        }
        assert.equal((await (await post("terminalList",{})).json()).sessions.length,3);
        console.log("PASS staged, unstaged, bounded diff, 3 real shells with Korean composition");
        const before=await heap();
        for(let n=0;n<3;n++) {
            await tabs.nth(n).click();
            await line("seq 1 8000; printf 'done:%s\\n' \"$TAB\"");
        }
        for(let n=0;n<30;n++){
            await tabs.nth(n%3).click();
            await waitScreen("done:"+(1+n%3));
        }
        const after=await heap();
        assert.equal(await loc(".xterm").count(),3);
        await page.setViewportSize({width:1130,height:735});
        await delay(450);
        await line("stty size > dimensions");
        for(let tries=0;!existsSync(file("dimensions"))&&tries<100;tries++)await delay(35);
        const [rows,cols]=readFileSync(file("dimensions"),"utf8").trim().split(/\s+/).map(Number);
        assert(rows>2 && rows<=250 && cols>2 && cols<=500);
        console.log("PASS 30 switches, 24000 output lines; GC JS heap MiB before/after",before,after,"PTY cols/rows",cols,rows);
        if(process.env.CCC_WEB_TEST_ARTIFACTS)await page.screenshot({path:join(process.env.CCC_WEB_TEST_ARTIFACTS,"shell-git.png")});
        await loc("#inbox").click();
        await loc("#docks").waitFor({state:"hidden"});
        assert.equal(await loc("#usage").isVisible(),false);
        await delay(550);
        const count=readCount();
        await delay(800);
        assert.equal(readCount(),count);
        await loc("#localSession").click();
        await loc("#openTerminal").click();
        await waitScreen("done:3");
        await page.reload();
        await loc("#localSession").click();
        await loc("#openTerminal").click();
        await tabs.nth(2).click();
        await waitScreen("done:3");
        page.on("dialog",dialog=>dialog.accept());
        await loc("[data-claim]").click();
        await loc("[data-stop]:enabled").waitFor();
        await line("printf '%s' \"$TAB\" > resumed");
        for(let tries=0;!existsSync(file("resumed"))&&tries<100;tries++)await delay(35);
        assert.equal(readFileSync(file("resumed"),"utf8"),"3");
        for(let i=0;i<3;i++){
            if(i>0)await loc("[data-claim]").click();
            await loc("[data-stop]").click();
            await page.waitForFunction(n=>document.querySelectorAll(".ccc-terminal [data-session]").length===n,2-i);
        }
        assert.equal(calls.filter(v=>v==="terminalStart").length,3);
        assert.deepEqual(errors,[]);
        console.log("PASS hidden polling suspended, reattach, claim, stop; no duplicate starts");
    } catch(error) {
        if(page&&process.env.CCC_WEB_TEST_ARTIFACTS)await page.screenshot({path:join(process.env.CCC_WEB_TEST_ARTIFACTS,"err.png")});
        throw error;
    } finally {
        await browser?.close();
        if(server && server.exitCode===null) {
            const closed=once(server,"close");
            server.kill("SIGTERM");
            await Promise.race([closed,delay(2200)]);
            if(server.exitCode===null)server.kill("SIGKILL");
        }
        rmSync(home,{recursive:true,force:true});
    }
}
run().catch(e=>{console.error(e.stack.replace(/http:\/\/127\.0\.0\.1:\d+\/\w+/g,"[local]"));process.exitCode=1;});
