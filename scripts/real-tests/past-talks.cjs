// Conversations that Claude and Codex kept before, and `ccc` commands of other terminals, in the real page and server. The files are written
// as the CLIs write them, the CLIs themselves are stand-ins that show how they were started. All of it is in a temporary HOME.
// Env: PW (playwright-core), BIN (Chromium), SHOTS (folder for pictures).
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdirSync, rmSync, utimesSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const { spawn } = require("node:child_process");
const { sandbox } = require("./web-support.cjs");

sandbox(async t => {
    const folder = t.folder("shop-api"), { getProjectId } = await import("@ccc/device-lab/project-identity.js");
    const { encodeSessionClaim } = await import("../../dist/session/domain/session-claims.js"), { readStableProcessStart } = await import("@ccc/device-lab/device-lab-process-identity.js");
    for (const name of ["claude","codex"]) t.program(name,`console.log("${name} started with " + process.argv.slice(-2).join(" "));setInterval(() => {},1000);`);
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
    const [project] = (await server.api("projectList")).projects, rows = page.locator(".past .ui-row-main"), open = () => page.locator(`.tree [data-key="p:${project.id}"]`).click();
    await open();
    await rows.first().waitFor();
    assert.equal(await rows.count(),8);
    assert.match(await rows.first().textContent(),/^결제 실패 원인 찾기Claude · /);
    await shot("list");
    await page.locator(".past").getByRole("button",{name:"모두 보기 11"}).click();
    assert.equal(await rows.count(),11);
    console.log("PASS the newest conversations of both tools, on this computer and in the container");

    await rows.filter({hasText:"결제 실패"}).click();
    await t.sees(page,"claude started with --resume " + pay.id);
    assert.match(await page.locator(".tree .session").first().textContent(),/결제 실패 원인 찾기/);
    await shot("resumed");
    await open();
    await rows.first().filter({hasText:"장바구니"}).waitFor();
    await rows.first().click();
    await t.sees(page,"codex started with resume " + test.id);
    console.log("PASS one click goes on with exactly that conversation, and it is listed as that session only");

    await open();
    await rows.filter({hasText:"지울 대화"}).waitFor();
    rmSync(gone.path);
    await rows.filter({hasText:"지울 대화"}).click();
    await page.getByText("이 대화의 기록이 더 이상 없습니다").first().waitFor();
    await rows.filter({hasText:"지울 대화"}).waitFor({state:"detached"});
    console.log("PASS one that is gone says so, starts nothing and leaves the list");

    // A command in another terminal, as its claim tells.
    const other = spawn(process.execPath,["-e","setInterval(() => {},1000)"],{stdio:"ignore"}), id = randomUUID(), locks = join(t.home,".ccc/run/locks");
    try {
        mkdirSync(locks,{recursive:true,mode:0o700});
        writeFileSync(join(locks,getProjectId(folder) + "--" + id + ".lock"),encodeSessionClaim(other.pid,readStableProcessStart(other.pid)),{mode:0o600});
        const row = page.locator(`.tree [data-key="s:${id}"]`);
        await row.waitFor({timeout:20000});
        assert.match(await row.textContent(),/다른 터미널/);
        await row.click();
        await page.getByText("사용자의 터미널에서 직접 연 세션입니다").waitFor();
        await shot("elsewhere");
    } finally { other.kill("SIGKILL"); }
    await page.locator(`.tree [data-key="s:${id}"]`).waitFor({state:"detached",timeout:20000});
    console.log("PASS a ccc command of another terminal is shown while it runs");
});
