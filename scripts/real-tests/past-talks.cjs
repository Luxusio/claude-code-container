// Conversations that Claude and Codex kept before, and `ccc` commands of other terminals, in the real page and server. The files are written
// as the CLIs write them, the CLIs themselves are stand-ins that show how they were started. All of it is in a temporary HOME.
// Env: PW (playwright-core), BIN (Chromium), SHOTS (folder for pictures).
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const { spawn } = require("node:child_process");
const { sandbox } = require("./web-support.cjs");

sandbox(async t => {
    const folder = t.folder("shop-api"), { getProjectId } = await import("@ccc/device-lab/project-identity.js");
    const { encodeSessionClaim } = await import("../../dist/session/domain/session-claims.js"), { readStableProcessStart } = await import("@ccc/device-lab/device-lab-process-identity.js");
    // They write down how they were started, and say it.
    for (const name of ["claude","codex"]) t.program(name,`require("node:fs").appendFileSync(process.env.HOME + "/started",JSON.stringify(["${name}",...process.argv.slice(2)]) + "\\n");console.log("${name} started");setInterval(() => {},1000);`);
    const started = tool => (t.content("started") ?? "").split("\n").filter(Boolean).map(l => JSON.parse(l)).filter(([name]) => name === tool);
    const now = Date.now() / 1000, write = (path, lines, age) => {
        mkdirSync(dirname(path),{recursive:true});
        writeFileSync(path,lines.map(l => JSON.stringify(l)).join("\n") + "\n");
        utimesSync(path,now - age,now - age);
        return path;
    };
    const inside = "/project/" + getProjectId(folder), profile = tool => join(t.home,".ccc/profiles/default",tool);
    const claude = (title, age, home = join(t.home,".claude"), cwd = folder, id = randomUUID()) => ({id,path:write(join(home,"projects",cwd.replace(/[^A-Za-z0-9]/g,"-"),id + ".jsonl"),
        [{type:"user",cwd,entrypoint:"cli",message:{role:"user",content:title}}],age)});
    const codex = (title, age, home = join(t.home,".codex"), cwd = folder, id = randomUUID()) => ({id,path:write(join(home,"sessions/2026/12/20","rollout-2026-12-20T10-00-00-" + id + ".jsonl"),
        [{type:"session_meta",payload:{id,cwd,source:"cli"}},{type:"response_item",payload:{type:"message",role:"user",content:[{type:"input_text",text:title}]}}],age)});
    const pay = claude("결제 실패 원인 찾기",3600), test = codex("장바구니 테스트 추가",7200), gone = claude("지울 대화",9000);
    claude("컨테이너에서 하던 배포 정리",86400,profile("claude"),inside);
    for (let n = 1; n <= 7; n++) codex("지난 작업 " + n,86400 * (n + 1),profile("codex"),inside);

    const server = await t.serve(folder), {browser} = await t.browser(), page = await t.page(await browser.newContext({viewport:{width:1280,height:800}}),server.url);
    const shot = name => process.env.SHOTS ? page.screenshot({path:join(process.env.SHOTS,"past-" + name + ".png")}) : undefined;
    const [project] = (await server.api("projectList")).projects, rows = page.locator(".thread-list .thread-row"), row = title => rows.filter({hasText:title}), side = page.locator(".thread-open");
    const open = () => page.locator(`.tree [data-key="p:${project.id}"]`).click(), before = [pay,test].map(talk => readFileSync(talk.path,"utf8"));
    await open();
    await row("결제 실패 원인 찾기").waitFor();
    const older = page.locator("[data-action=done-threads]");
    if (await older.count() && await older.getAttribute("aria-expanded") === "false") await older.click();
    await shot("list");
    assert.equal(await rows.count(),11);
    for (const title of ["장바구니 테스트 추가","컨테이너에서 하던 배포 정리","지난 작업 7"]) assert.equal(await row(title).count(),1,title);
    assert.deepEqual([started("claude"),started("codex")],[[],[]],"showing them starts nothing");
    console.log("PASS the conversations of both tools, on this computer and in the container, are the threads of their project");

    await row("결제 실패 원인 찾기").locator(".thread-main-button").click();
    await side.locator(".thread-head").getByText("결제 실패 원인 찾기").waitFor();
    await side.locator("textarea").fill("이어서 확인해 줘");
    await page.keyboard.press("Enter");
    const [run] = await t.until(() => started("claude").length && started("claude"),"Claude goes on");
    assert.equal(run[run.indexOf("--resume") + 1],pay.id);
    await shot("resumed");
    await side.locator("[data-action=thread-list]").click();
    await t.until(async () => await rows.count() === 11 && await row("결제 실패 원인 찾기").count() === 1,"it is still the same one thread");
    console.log("PASS what the user says there goes on with exactly that conversation, and it stays one thread");

    await row("장바구니 테스트 추가").locator(".thread-main-button").click();
    await side.locator("textarea").fill("이것도 이어서 해 줘");
    await page.keyboard.press("Enter");
    const [codexRun] = await t.until(() => { const all = started("codex").filter(args => args.includes("resume")); return all.length && all; },"Codex goes on");
    assert(codexRun.includes(test.id),"" + codexRun);
    await t.delay(1500);
    assert(await side.isVisible(),"the thread stays open");
    assert.equal(await page.locator(".ui-toast:not(.leaving)").count(),0,"and nothing is said to have failed");
    assert.deepEqual([pay,test].map(talk => readFileSync(talk.path,"utf8")),before,"CCC writes nothing into the files of the tools");
    console.log("PASS so does one of Codex, and the files of the tools stay as they were");

    await side.locator("[data-action=thread-list]").click();
    await row("지울 대화").waitFor();
    rmSync(gone.path);
    // The page looks at the files again once in a while.
    await row("지울 대화").waitFor({state:"detached",timeout:150000});
    console.log("PASS one that is gone leaves the list");

    // A command in another terminal, as its claim tells.
    const other = spawn(process.execPath,["-e","setInterval(() => {},1000)"],{stdio:"ignore"}), id = randomUUID(), locks = join(t.home,".ccc/run/locks");
    const elsewhere = page.locator(`.thread-list [data-thread="${id}"]`);
    try {
        mkdirSync(locks,{recursive:true,mode:0o700});
        writeFileSync(join(locks,getProjectId(folder) + "--" + id + ".lock"),encodeSessionClaim(other.pid,readStableProcessStart(other.pid)),{mode:0o600});
        await elsewhere.waitFor({timeout:20000});
        assert.match(await elsewhere.textContent(),/다른 터미널/);
        await elsewhere.click();
        await page.getByText("사용자의 터미널에서 직접 연 세션입니다").waitFor();
        await shot("elsewhere");
    } finally { other.kill("SIGKILL"); }
    await open();
    await elsewhere.waitFor({state:"detached",timeout:20000});
    console.log("PASS a ccc command of another terminal is shown while it runs");
});
