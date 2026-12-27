// Nothing that is on the screen moves because something else arrived late. The browser itself reports what moved, and every answer of
// the server is held back a little, so that whatever is late is late. PW=<playwright-core> BIN=<chromium> node scripts/real-tests/page-steady.cjs
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, section } = require("./web-support.cjs");

/** Shares of the window, as the browser measures them. Smaller moves are those of a single line. */
const allowed = 0.004;
sandbox(async t => {
    for (const name of ["claude","codex"]) t.program(name,"process.stdin.resume();");
    const folder = t.folder("shop-api"), git = (...args) => execFileSync("git",["-C",folder,"-c","user.name=Test","-c","user.email=test@example.com",...args]);
    git("init","-q");
    for (const name of ["a","b","c"]) { writeFileSync(join(folder,name + ".txt"),name); git("add","."); git("commit","-qm","Add " + name); }
    writeFileSync(join(folder,"a.txt"),"changed");
    const server = await t.serve(folder), [project] = (await server.api("projectList")).projects;
    const start = async title => {
        const {id} = await server.api("sessionStart",{project:project.id,environment:"local",runtime:"shell",client:randomUUID(),requestId:randomUUID(),cols:80,rows:24});
        await server.api("sessionRename",{project:project.id,session:id,title});
        return id;
    };
    const first = await start("첫 작업"), second = await start("둘째 작업");
    const doc = {schemaVersion:1,id:"mine",title:"내 홈",columns:12,home:{order:["work","notices"],hidden:["plan"]},widgets:[{id:"changes",type:"ccc.changedRepositories",rect:[0,0,12,2]}]};
    await server.api("dashboardSave",{kind:"dashboard",id:"mine",base:0,doc});
    await server.api("dashboardSelect",{kind:"dashboard",id:"mine"});
    const {browser} = await t.browser(), failed = [];
    for (const late of [0,150,900]) {
        const context = await browser.newContext({viewport:{width:1360,height:900}});
        await context.addInitScript(() => {
            window.moves = [];
            const name = node => { const e = node?.nodeType === 1 ? node : node?.parentElement; return e ? e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + "." + e.className + " “" + (e.textContent ?? "").slice(0,24) + "”" : "?"; };
            new PerformanceObserver(list => { for (const e of list.getEntries()) window.moves.push({value:e.value,what:e.sources.map(s => name(s.node) + " " + [s.previousRect.x,s.previousRect.y,s.currentRect.x,s.currentRect.y].map(Math.round).join())}); })
                .observe({type:"layout-shift",buffered:true});
        });
        const page = await t.page(context,"about:blank".replace(/.*/,server.url + "#v/home")), l = s => page.locator(s);
        await page.route("**/api",async route => { await t.delay(late * (0.6 + Math.random() * 0.8)); await route.fallback().catch(() => undefined); });
        const step = async (name, run) => {
            await run();
            await t.delay(late * 2.5 + 700);
            const moves = await page.evaluate(() => window.moves.splice(0)), sum = moves.reduce((n,m) => n + m.value,0);
            if (sum > allowed) failed.push(name + " (" + late + " ms): " + sum.toFixed(4) + "\n  " + moves.map(m => m.value.toFixed(4) + " " + m.what.join(" | ")).join("\n  "));
        };
        await step("홈",() => page.reload().then(() => l('.home [data-job], .tiles-board .tile').first().waitFor()));
        await step("프로젝트",() => l('.tree .project button').first().click());
        await step("세션",() => t.show(page,first));
        await step("다른 세션",() => t.show(page,second));
        await step("변경",() => t.tool(page,"git"));
        await step("파일",() => t.tool(page,"files"));
        await step("새 세션 창",async () => { await t.newSession(page,"shop-api"); await l("dialog .further").waitFor(); });
        await step("창 닫기",() => page.keyboard.press("Escape"));
        await step("설정",() => l("#settings").click());
        for (const id of ["accounts","integrations","environments","system","settings-file"]) await step("설정 " + id,() => section(page,id));
        await step("홈으로",() => l('[data-key="v:home"]').click());
        await context.close();
    }
    assert.deepEqual(failed,[],"something moved:\n" + failed.join("\n"));
    console.log("PASS nothing on the screen moves when answers come at once, a little late or very late");
});
