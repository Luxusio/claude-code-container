// The Git panel in the real page of a built server: beside a shell at about 400 px and as a wide tab. It has to look the
// same as alone although the page has styles for the same elements, and it must not change the page. Local Git only.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/git-page.cjs [picture folder]
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:net");
const { join } = require("node:path");
const { sandbox, center } = require("./web-support.cjs");
const { trialHome } = require("./trial-home.cjs");

sandbox(async t => {
    const root = t.folder("app"), env = {...process.env,...trialHome(t.home),GIT_CONFIG_NOSYSTEM:"1"}, put = (name,text) => { mkdirSync(join(root,name,".."),{recursive:true}); writeFileSync(join(root,name),text); };
    const git = (...args) => execFileSync("git",args,{cwd:root,env,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trimEnd();
    writeFileSync(join(t.home,".gitconfig"),"[user]\n\tname = 김 개발\n\temail = dev@example.org\n[init]\n\tdefaultBranch = main\n");
    const lines = Array.from({length:40},(_,i) => `const value${i} = ${i};`);
    git("init","-q"); put("src/login.ts",lines.join("\n") + "\n"); put("notes.md","1\n"); git("add","."); git("commit","-qm","처음 버전");
    for (const [i,name] of ["feature/login","feature/session-list","fix/late-answer"].entries()) { git("switch","-qc",name); put("part" + i,"1\n"); git("add","."); git("commit","-qm","가지 " + name); git("switch","-q","main"); put("main" + i,"1\n"); git("add","."); git("commit","-qm","본류 작업 " + i); if (i < 2) git("merge","-q","--no-ff","-m","병합 " + name,name); }
    git("switch","-q","feature/login"); put("src/login.ts",lines.join("\n").replace("value5 = 5","value5 = 'side'") + "\n"); git("commit","-qam","로그인 값"); git("switch","-q","main"); git("tag","v1.0");
    const server = await t.serve(root), {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1360,height:860}}), page = await t.page(context,server.url);
    const l = s => page.locator(s), panel = l('[data-panel="git"]'), sheet = l(".git-sheet"), shot = async name => { if (process.argv[2]) await page.screenshot({path:join(process.argv[2],name + ".png")}); };
    const button = name => panel.getByRole("button",{name,exact:true}), row = name => panel.locator(".git-work .git-row",{hasText:name});
    const box = async where => (await where.boundingBox());
    const chrome = () => page.evaluate(() => ["header strong","aside button","footer","small"].map(s => { const e = document.querySelector(s), c = getComputedStyle(e); return [s,c.color,c.font,c.padding,c.display].join(" "); }));
    page.setDefaultTimeout(70000); // on a busy computer the panel looks for outside changes less often, at most every minute
    await t.start(page,"app"); const before = await chrome();

    await l('[data-tool="git"]').click(); await panel.locator(".git-bar .git-branch",{hasText:"main"}).waitFor();
    const drag = async (from,to) => { await page.mouse.move(...from); await page.mouse.down(); await page.mouse.move(...to,{steps:20}); await page.mouse.move(to[0] + 1,to[1]); await t.delay(250); await page.mouse.up(); await t.delay(200); };
    // Wide: where the user works and what can be done there share a line, and the short name of the branch is whole.
    let at = await box(panel); await drag([at.x - 1,at.y + 300],[at.x + at.width - 800,at.y + 300]); at = await box(panel); assert(at.width > 765,"wide panel of " + at.width);
    const middles = await panel.locator(".git-place > *,.git-acts > button:visible").evaluateAll(all => all.map(e => { const r = e.getBoundingClientRect(); return Math.round(r.top + r.height / 2); })); assert(Math.max(...middles) - Math.min(...middles) < 3,"one line: " + middles);
    assert(await panel.locator(".git-branch .ui-label").evaluate(e => e.scrollWidth <= e.clientWidth),"name of the branch is whole");
    const subjects = await panel.locator(".git-graph .git-row:not(.changes) .subject").evaluateAll(all => all.map(e => e.clientWidth)); assert(subjects.length && Math.min(...subjects) > 40,"subjects of commits can be read: " + subjects); await shot("wide-work");
    at = await box(panel); await drag([at.x - 1,at.y + 300],[at.x + at.width - 400,at.y + 300]); at = await box(panel); assert(Math.abs(at.width - 400) < 12,"side panel of " + at.width);
    put("src/login.ts",lines.join("\n").replace("value7 = 7","value7 = 'mine'") + "\n// 추가\n"); put("docs/아주 긴 이름의 새 문서 파일입니다.md","x\n"); put("notes.md","2\n"); git("add","notes.md");
    await row("login.ts").waitFor(); assert.deepEqual(await chrome(),before,"the panel does not restyle the page");
    const fits = async what => { const wide = await page.evaluate(() => [document.querySelector('[data-panel="git"]'),...document.querySelectorAll("dialog[open]")].flatMap(p => { const own = p.getBoundingClientRect(); return [...p.querySelectorAll(".git-bar *,.git-tabs *,.git-head *,.git-commit *,.git-sheet *,.git-op *,.git-notice *")].filter(e => { const r = e.getBoundingClientRect(); return r.width && !e.closest("pre,ul") && (r.right > own.right + 1 || r.left < own.left - 1); }).map(e => e.className || e.textContent); })); assert.deepEqual(wide,[],what + " fits");
        assert.deepEqual(await page.locator('[data-panel="git"] button:not(.git-branch), .git-sheet button').evaluateAll(all => all.filter(b => b.offsetWidth && b.scrollWidth > b.clientWidth + 1).map(b => b.textContent)),[],what + " shows the whole text of its buttons"); };
    await fits("work"); await shot("side-work");
    // One tab each, with the text in the middle, and no text of a button cut off.
    const tabs = await panel.locator(".git-tabs button").evaluateAll(all => all.map(b => { const r = document.createRange(); r.selectNodeContents(b); const x = r.getBoundingClientRect(), y = b.getBoundingClientRect(); return Math.abs(x.left - y.left - (y.right - x.right)); })); assert(await panel.locator(".git-group button").evaluateAll(all => all.every(b => b.offsetHeight <= b.closest(".git-row").offsetHeight)),"buttons fit into their rows"); assert(tabs.length === 3 && tabs.every(off => off < 3),"tabs " + tabs);
    await row("login.ts").click(); await panel.locator(".git-code .plus",{hasText:"mine"}).waitFor(); await fits("diff"); await shot("side-diff");
    // Choosing a line changes the buttons above the lines and moves nothing.
    { const head = panel.locator(".git-diff .git-head"), line = panel.locator(".git-code .plus",{hasText:"mine"}), places = async () => [(await box(head)).height,(await box(line)).y], was = await places();
      await line.locator(".gutter").click(); await button("선택한 1줄 스테이징").waitFor(); await fits("chosen line"); assert.deepEqual(await places(),was,"the lines stay where they are"); assert(was[0] < 60,"head of " + was[0]); await shot("side-chosen");
      await button("선택 해제").click(); await button("나란히").waitFor(); }
    await panel.getByRole("tab",{name:"기록"}).click(); await panel.locator(".git-graph .subject",{hasText:"처음 버전"}).waitFor();
    const lane = await panel.locator(".git-graph .lanes svg").evaluateAll(all => all.map(s => { const r = s.getBoundingClientRect(); return [Math.round(r.width) === Number(s.getAttribute("width")),Math.round(r.height) === Number(s.getAttribute("height"))]; }).flat()); assert(lane.length && lane.every(Boolean),"lines of the graph have their own size, not that of icons");
    await fits("graph"); await shot("side-graph"); await panel.getByRole("tab",{name:"브랜치"}).click(); await panel.locator(".git-refs .git-row",{hasText:"feature/login"}).waitFor(); await fits("branches"); await shot("side-branches");
    const branch = panel.locator(".git-refs .git-row",{hasText:"feature/login"}); await branch.hover(); await branch.getByRole("button",{name:"메뉴"}).click(); await shot("side-menu"); await page.keyboard.press("Escape");
    console.log("PASS beside a shell at",Math.round(at.width),"px");

    // A partial commit and a merge with a conflict, both only with this panel.
    await panel.getByRole("tab",{name:"변경"}).click(); await panel.locator(".git-commit textarea").fill("메모 고침"); await button(/커밋…$/).click(); await sheet.getByText("커밋할 파일 1").waitFor(); await fits("commit sheet"); await shot("side-commit");
    await sheet.getByRole("button",{name:"커밋",exact:true}).click(); await sheet.waitFor({state:"detached"}); assert.equal(git("show","--format=%s","--name-only"),"메모 고침\n\nnotes.md");
    // A hook that puts everything aside and then refuses. The message stays.
    const hook = join(root,".git/hooks/pre-commit"); writeFileSync(hook,"#!/bin/sh\ngit stash push -q --keep-index; echo 'lint: 1 error' >&2; git stash pop -q; exit 1\n"); chmodSync(hook,0o755); await server.allowGit();
    // The state after the commit moves the other rows up, away from the pointer.
    await panel.locator(".git-group",{hasText:"스테이징됨 1"}).waitFor({state:"detached"});
    await row("login.ts").hover(); await row("login.ts").getByRole("button",{name:"스테이징"}).click(); await panel.locator(".git-group",{hasText:"스테이징됨 1"}).waitFor(); await panel.locator(".git-commit textarea").fill("값 바꿈"); await button(/커밋…$/).click(); await sheet.getByText("커밋할 파일 1").waitFor(); await sheet.getByRole("button",{name:"커밋",exact:true}).click();
    await sheet.locator(".git-message",{hasText:"lint: 1 error"}).waitFor(); await fits("refused commit"); await shot("side-refused"); await sheet.getByRole("button",{name:"닫기"}).click(); assert.equal(await panel.locator(".git-commit textarea").inputValue(),"값 바꿈"); assert.equal(git("log","-1","--format=%s"),"메모 고침");
    writeFileSync(hook,"#!/bin/sh\nexit 0\n"); await server.allowGit(); await panel.locator(".git-op",{hasText:"확인 필요"}).waitFor({state:"hidden"}); await button(/커밋…$/).click(); await sheet.getByText("커밋할 파일 1").waitFor(); await sheet.getByRole("button",{name:"커밋",exact:true}).click(); await sheet.waitFor({state:"detached"});
    console.log("PASS partial commit; a refusal of a hook that stashes keeps the message");

    // The diff on the screen counts, also if the list is older. The user's own staging is no news about the file.
    const head = panel.locator(".git-diff .git-head"), note = panel.locator(".git-diff .git-head .note"), own = readFileSync(join(root,"src/login.ts"),"utf8").trimEnd().split("\n"), long = i => own.map((line,k) => k === 2 || k === 33 ? line.replace("= ","= 1" + i) : line).join("\n") + "\n";
    // The list of before the commit still has a row of this file, which disappears a moment later.
    await panel.locator(".git-group",{hasText:"스테이징됨 1"}).waitFor({state:"detached"});
    put("src/login.ts",long(0)); await row("login.ts").first().click(); await panel.locator(".git-code .plus",{hasText:"= 1033"}).waitFor();
    for (const i of [1,2,3]) { put("src/login.ts",long(i)); await row("login.ts").first().click(); await panel.locator(".git-code .plus",{hasText:"= 1" + i + "33"}).waitFor(); await row("login.ts").first().getByRole("button",{name:"스테이징",exact:true}).click(); await panel.locator(".git-group",{hasText:"스테이징됨 1"}).waitFor({timeout:8000}); assert.equal(git("show",":src/login.ts") + "\n",long(i)); git("reset","-q"); await panel.locator(".git-group",{hasText:"스테이징 안 됨 2"}).waitFor(); }
    await row("login.ts").first().click(); await panel.locator(".git-code .plus",{hasText:"= 1333"}).waitFor(); await t.delay(300); const tall = (await box(head)).height;
    await panel.locator(".git-code .hunk").first().getByRole("button",{name:"이 부분 스테이징"}).click(); await panel.locator(".git-group",{hasText:"스테이징됨 1"}).waitFor(); await panel.locator(".git-code .plus",{hasText:"= 132"}).waitFor({state:"detached"}); await t.delay(4000);
    assert.deepEqual([await note.textContent(),(await box(head)).height],["스테이징 안 됨",tall],"own staging is no news"); await shot("side-own-staging");
    // Lines of a commit are named as such, and do not stay below the working changes.
    await panel.getByRole("tab",{name:"기록"}).click(); await panel.locator(".git-graph .subject",{hasText:"값 바꿈"}).click(); await panel.locator(".git-detail").waitFor(); await panel.locator(".git-chosen .git-row",{hasText:"login.ts"}).click(); await panel.locator(".git-code .plus",{hasText:"mine"}).waitFor();
    assert.equal(await note.textContent(),"커밋 " + git("rev-parse","HEAD").slice(0,8)); await shot("side-commit-diff"); assert.equal(await panel.getByRole("tab",{name:"기록"}).getAttribute("aria-selected"),"true"); await panel.getByLabel("커밋 상세 닫기").click(); await panel.getByRole("tab",{name:"변경",exact:true}).click(); await panel.locator(".git-group",{hasText:"스테이징 안 됨 2"}).waitFor(); assert(!await panel.locator(".git-diff").isVisible(),"the diff of the commit is closed");
    // The commit is made, but its answer is lost.
    const lose = async (action,run) => { await page.route("**/api",async route => { if (route.request().postDataJSON()?.action !== action) return route.continue(); await route.fetch(); await route.abort("connectionreset"); }); await run(); await page.unroute("**/api"); };
    await panel.locator(".git-commit textarea").fill("답을 잃은 커밋\n\n본문"); await button(/커밋…$/).click(); await sheet.getByText("커밋할 파일 1").waitFor();
    await lose("gitRun",async () => { await sheet.getByRole("button",{name:"커밋",exact:true}).click(); await panel.getByText(/커밋된 것을 확인했습니다: [0-9a-f]{8}/).waitFor(); }); await sheet.waitFor({state:"detached"}); assert.deepEqual([git("log","-1","--format=%s"),await panel.locator(".git-commit textarea").inputValue()],["답을 잃은 커밋",""]); await fits("found commit"); await shot("side-commit-found");
    // It never arrived. Nothing old is shown as the present state, and the message stays.
    git("add","src"); await panel.locator(".git-group",{hasText:"스테이징됨 1"}).waitFor(); await panel.locator(".git-commit textarea").fill("아직 없는 커밋"); await button(/커밋…$/).click(); await sheet.getByText("커밋할 파일 1").waitFor();
    await page.route("**/api",route => route.request().postDataJSON()?.action === "gitRun" ? route.abort("connectionreset") : route.continue()); await sheet.getByRole("button",{name:"커밋",exact:true}).click(); await sheet.getByText(/이 창을 닫고 변경 목록과 기록에서 상태를 확인한 뒤/).waitFor(); await page.unroute("**/api");
    assert.equal(await sheet.getByText("커밋할 파일 1").count(),0); await fits("lost answer"); await shot("side-commit-lost"); await sheet.getByRole("button",{name:"닫기"}).click(); assert.equal(await panel.locator(".git-commit textarea").inputValue(),"아직 없는 커밋");
    // Git works in this folder for somebody else: nothing can be pressed that the server would refuse.
    writeFileSync(hook,"#!/bin/sh\nwhile [ -e " + join(t.home,"wait") + " ]; do sleep .1; done\n"); await server.allowGit(); writeFileSync(join(t.home,"wait"),""); put("notes.md","slow\n"); await row("notes.md").waitFor();
    const [{id:project}] = (await server.api("projectList")).projects, slow = {kind:"commit",message:"느린 훅"}, {ids} = await server.api("gitPreview",{project,request:slow}), work = server.api("gitRun",{project,request:slow,seen:ids,requestId:crypto.randomUUID()});
    await panel.locator(".git-op",{hasText:"Git 실행 중"}).waitFor(); for (const b of [button("모두 스테이징").first(),button("Stash…"),panel.locator(".git-commit .main"),button("확인 후 커밋…"),row("notes.md").locator("button.more")]) assert(await b.isDisabled(),"nothing to press while Git runs"); await shot("side-running");
    rmSync(join(t.home,"wait")); await work; await t.until(() => row("notes.md").locator("button.more").isEnabled(),"free again",70000); await row("notes.md").hover(); await row("notes.md").getByRole("button",{name:"스테이징",exact:true}).click(); await panel.locator(".git-group",{hasText:"스테이징됨 1"}).waitFor(); git("commit","-qm","메모"); await panel.locator(".git-commit textarea").fill(""); rmSync(hook);
    console.log("PASS diffs that are named and current, a lost answer, and a folder in which Git runs");

    // A conflict that another program left behind, here and in the wide tab.
    git("branch","clash","HEAD~4"); const merge = () => { const head = git("rev-parse","HEAD"), copy = join(t.home,"copy"); if (!existsSync(copy)) { git("worktree","add","-q",copy,"clash"); writeFileSync(join(copy,"src/login.ts"),lines.join("\n").replace("value7 = 7","value7 = 'other'") + "\n"); execFileSync("git",["commit","-qam","다른 값"],{cwd:copy,env}); } try { git("merge","clash"); } catch { /* conflict */ } return head; };
    const conflict = async name => { const head = merge(); await panel.getByText("병합 진행 중").waitFor(); await row("login.ts").first().click(); await panel.locator(".git-conflict textarea").waitFor(); await fits("conflict"); await shot(name);
        const parts = await panel.locator(".git-sides :is(h4,pre,button),.git-conflict textarea").evaluateAll(all => all.map(e => e.getBoundingClientRect())); for (const [i,a] of parts.entries()) for (const b of parts.slice(i + 1)) assert(a.bottom <= b.top + 1 || b.bottom <= a.top + 1 || a.right <= b.left + 1 || b.right <= a.left + 1,"no part of the conflict covers another"); assert((await panel.locator(".git-sides pre").first().boundingBox()).height >= 120,"six lines of each side can be read");
        // An own file in the place of the folder: neither one side nor the abort may replace it.
        const aside = join(t.home,"aside"); renameSync(join(root,"src"),aside); put("src","MINE"); await panel.getByText("파일이 바뀌어 다시 읽었습니다").waitFor(); await panel.getByRole("button",{name:"이쪽 전체 사용"}).first().click(); await panel.getByText("폴더가 있던 자리에 파일이 있습니다. 먼저 다른 곳으로 옮기세요: src").waitFor(); await fits("refused side"); await shot(name + "-side-refused");
        await button("중단").click(); await sheet.getByText(/덮어쓰게 됩니다.*: src$/).waitFor(); assert(await sheet.getByRole("button",{name:"중단"}).isDisabled()); await fits("refused abort"); await shot(name + "-abort-refused"); await page.keyboard.press("Escape"); await sheet.waitFor({state:"detached"});
        assert.equal(readFileSync(join(root,"src"),"utf8"),"MINE"); rmSync(join(root,"src")); renameSync(aside,join(root,"src"));
        await button("중단").click(); await sheet.getByText("되돌아가는 파일 1").waitFor(); await fits("abort sheet"); await sheet.getByRole("button",{name:"중단"}).click(); await sheet.waitFor({state:"detached"}); assert.equal(git("rev-parse","HEAD"),head); assert(!existsSync(join(root,".git/MERGE_HEAD"))); };
    await conflict("side-conflict"); console.log("PASS conflict and abort in the side panel");

    // A series that somebody else started: a commit in the middle leaves the rest of it in view, and a file in the way leaves out nothing.
    const other = join(t.home,"series"), there = (...args) => execFileSync("git",args,{cwd:other,env,encoding:"utf8",stdio:["ignore","pipe","pipe"]}); git("worktree","add","-q","-b","series",other);
    for (const [name,text] of [["notes.md","series\n"],["main0","series\n"],["main1","series\n"]]) { writeFileSync(join(other,name),text); there("commit","-qam","연속 " + name); }
    put("notes.md","3\n"); git("commit","-qam","메모 3"); const begin = git("rev-parse","HEAD"), pick = () => { try { git("cherry-pick","main..series"); assert.fail("no conflict"); } catch (error) { if (error.code === "ERR_ASSERTION") throw error; } };
    // The server reads the changed files before the operation, so one state can hold the files from before the cherry-pick.
    const stopped = async () => {
        await panel.getByText("Cherry-pick 진행 중").waitFor();
        await panel.locator(".git-group",{hasText:"충돌 1"}).waitFor();
    };
    const op = panel.locator(".git-op"), run = async name => { await sheet.getByRole("button",{name,exact:true}).click(); };
    pick(); await stopped(); await row("notes.md").first().click(); await panel.getByRole("button",{name:"이쪽 전체 사용"}).last().click(); await panel.locator(".git-group",{hasText:"스테이징됨 1"}).waitFor();
    await panel.locator(".git-commit textarea").fill("직접 해결"); await button(/커밋…$/).click(); await sheet.getByText("2개 더 남아 있습니다").waitFor(); await fits("commit in a series"); await shot("side-series-commit"); await run("커밋"); await sheet.waitFor({state:"detached"});
    await op.getByText(/다음 커밋 · [0-9a-f]{8} 연속 main0/).waitFor(); await fits("series"); await shot("side-series"); put("main0","MINE\n"); await row("main0").waitFor();
    await button("계속").click(); await sheet.getByText("이어서 처리할 커밋 2").waitFor(); await fits("continue sheet"); await shot("side-series-continue"); await run("계속"); await sheet.locator(".git-message",{hasText:"main0"}).waitFor(); await fits("stopped series"); await shot("side-series-stopped"); await sheet.getByRole("button",{name:"닫기"}).click();
    await op.getByText(/다음 커밋 · [0-9a-f]{8} 연속 main0/).waitFor(); assert.equal(readFileSync(join(root,"main0"),"utf8"),"MINE\n"); git("checkout","-q","main0"); await row("main0").waitFor({state:"detached"});
    await button("계속").click(); await sheet.getByText("이어서 처리할 커밋 2").waitFor(); await run("계속"); await sheet.waitFor({state:"detached"}); await op.waitFor({state:"hidden"}); assert.equal(git("log","--format=%s",begin + ".."),"연속 main1\n연속 main0\n직접 해결"); git("reset","-q","--hard",begin);
    // An own edit stops the next commit. It can be put aside here, and a commit from a terminal does not make the panel forget anything.
    for (const aside of [true,false]) {
        pick(); await stopped(); await row("notes.md").first().click(); await panel.getByRole("button",{name:"이쪽 전체 사용"}).last().click(); await panel.locator(".git-group",{hasText:"스테이징됨 1"}).waitFor(); put("main0","1\nMINE\n"); await row("main0").waitFor();
        await button("계속").click(); await sheet.getByText("이어서 처리할 커밋 2").waitFor(); await run("계속"); await sheet.locator(".git-message",{hasText:"main0"}).waitFor(); await sheet.getByRole("button",{name:"닫기"}).click(); await op.getByText(/다음 커밋 · [0-9a-f]{8} 연속 main0/).waitFor();
        if (aside) { await button("Stash…").click(); await sheet.getByText("stash에 넣을 변경 1").waitFor(); await run("Stash"); await sheet.waitFor({state:"detached"}); await op.getByText(/다음 커밋 · [0-9a-f]{8} 연속 main0/).waitFor(); await button("계속").click(); await sheet.getByText("이어서 처리할 커밋 2").waitFor(); await run("계속"); await sheet.waitFor({state:"detached"}); await op.waitFor({state:"hidden"}); assert.equal(git("log","--format=%s",begin + ".."),"연속 main1\n연속 main0\n연속 notes.md"); assert.equal(git("show","stash@{0}:main0"),"1\nMINE"); git("stash","drop","-q"); }
        else { git("commit","-qam","내 수정"); await op.getByText(/확인할 수 없는 커밋 · [0-9a-f]{8} 연속 main0/).waitFor(); await fits("unsure series"); await shot("side-series-unsure"); await button("계속").click(); await sheet.getByText(/확인할 수 없습니다: [0-9a-f]{8} 연속 main0\./).waitFor(); await sheet.getByText("이어서 처리할 커밋 2").waitFor(); await fits("unsure continue"); await shot("side-series-unsure-continue"); await page.keyboard.press("Escape"); await sheet.waitFor({state:"detached"});
            await button("건너뛰기").click(); await sheet.getByText(/적용하지 않고 계속합니다: [0-9a-f]{8} 연속 main0/).waitFor(); await run("건너뛰기"); await sheet.waitFor({state:"detached"}); await op.waitFor({state:"hidden"}); assert.equal(git("log","--format=%s",begin + ".."),"연속 main1\n내 수정\n연속 notes.md"); }
        git("reset","-q","--hard",begin);
    }
    // A merge commit in a series cannot begin. The panel names the way on, and leaving it out names it once more.
    there("switch","-qc","joined","main"); for (const name of ["앞","뒤"]) { if (name === "뒤") { there("switch","-qc","joining","main"); writeFileSync(join(other,"joined"),"1\n"); there("add","joined"); there("commit","-qm","합칠 파일"); there("switch","-q","joined"); there("merge","-q","--no-ff","-m","합친 커밋","joining"); } writeFileSync(join(other,name),"1\n"); there("add",name); there("commit","-qm",name); }
    try { git("cherry-pick","joined~2","joined~1","joined"); assert.fail("no stop"); } catch (error) { if (error.code === "ERR_ASSERTION") throw error; } await op.getByText(/다음 커밋 · [0-9a-f]{8} 합친 커밋/).waitFor();
    await button("계속").click(); await sheet.getByText(/^병합 커밋은 .*: [0-9a-f]{8} 합친 커밋\. 터미널에서 git cherry-pick -m 1 [0-9a-f]{8}을 실행/).waitFor(); assert(await sheet.getByRole("button",{name:"계속",exact:true}).isDisabled()); assert.equal(await sheet.getByText("이미 들어 있어").count(),0); await fits("merge in a series"); await shot("side-series-merge"); await page.keyboard.press("Escape"); await sheet.waitFor({state:"detached"});
    await button("건너뛰기").click(); await sheet.getByText(/적용하지 않고 계속합니다: [0-9a-f]{8} 합친 커밋/).waitFor(); await fits("leave out a merge"); await shot("side-series-merge-skip"); await page.keyboard.press("Escape"); await sheet.waitFor({state:"detached"});
    git("cherry-pick","-m","1","joined~1"); await op.getByText(/다음 커밋 · [0-9a-f]{8} 뒤/).waitFor(); await button("계속").click(); await sheet.getByText("이어서 처리할 커밋 1").waitFor(); await run("계속"); await sheet.waitFor({state:"detached"}); await op.waitFor({state:"hidden"});
    assert.equal(git("log","--format=%s",begin + ".."),"뒤\n합친 커밋\n앞"); assert(existsSync(join(root,"joined"))); git("reset","-q","--hard",begin);
    // A folder in the place of a file that is like the one with the conflict.
    const same = lines.join("\n") + "\n"; put("api/config.ini",same); put("web/config.ini",same); git("add","."); git("commit","-qm","설정"); git("switch","-qc","topic"); put("web/config.ini",same + "topic\n"); git("commit","-qam","topic"); git("switch","-q","main"); put("web/config.ini",same + "main\n"); git("commit","-qam","main"); git("switch","-q","topic");
    try { git("rebase","main"); } catch { /* conflict */ } rmSync(join(root,"api/config.ini")); put("api/config.ini/notes.txt","MINE"); await panel.getByText("Rebase 진행 중").waitFor(); await row("notes.txt").waitFor();
    for (const name of ["건너뛰기","중단"]) { await button(name).click(); await sheet.getByText(/덮어쓰게 됩니다.*: api\/config\.ini\/notes\.txt$/).waitFor(); assert(await sheet.getByRole("button",{name,exact:true}).isDisabled()); await fits("refused " + name); await shot("side-like-" + (name === "중단" ? "abort" : "skip")); await page.keyboard.press("Escape"); await sheet.waitFor({state:"detached"}); }
    assert.equal(readFileSync(join(root,"api/config.ini/notes.txt"),"utf8"),"MINE"); rmSync(join(root,"api/config.ini"),{recursive:true}); const tip = git("rev-parse","--short=8","topic"); await button("중단").click(); await sheet.locator(".git-fact",{hasText:"대상"}).getByText(tip,{exact:true}).waitFor(); await shot("side-rebase-abort"); await page.keyboard.press("Escape"); await sheet.waitFor({state:"detached"}); git("rebase","--abort"); git("switch","-q","main"); git("reset","-q","--hard",begin); await op.waitFor({state:"hidden"});
    console.log("PASS a series of commits and a folder in the place of a similar file");

    // As a tab of the middle, over the whole width.
    const tab = await box(l('.dv-default-tab[data-tab="git"]')), middle = await box(l(center)); await drag([tab.x + 12,tab.y + 12],[middle.x + middle.width / 2,middle.y + middle.height / 2]);
    await t.until(async () => (await box(panel))?.width > 1000,"wide tab"); await panel.locator(".git-graph .subject",{hasText:"값 바꿈"}).waitFor(); await fits("wide"); await shot("wide"); await conflict("wide-conflict");
    // Everything below its line moves when it goes, also away from under the mouse.
    await panel.locator(".git-op").waitFor({state:"hidden"});
    await branch.hover(); await branch.getByRole("button",{name:"메뉴"}).click(); await page.getByRole("menuitem",{name:"main에 병합"}).click(); await sheet.getByText(/^공통 조상/).waitFor(); await shot("wide-merge"); await sheet.getByRole("button",{name:"병합",exact:true}).click(); await sheet.waitFor({state:"detached"});
    assert.match(git("log","-1","--format=%s"),/^Merge branch 'feature\/login' into main/);
    put("src/login.ts",readFileSync(join(root,"src/login.ts"),"utf8").replace("value20 = 20","value20 = 'wide'").replace("const value30 = 30;\n","")); await row("login.ts").first().click(); await panel.locator(".git-code .plus",{hasText:"wide"}).waitFor(); await shot("wide-diff");
    await button("나란히").click(); await panel.locator(".git-code.split .empty").first().waitFor(); assert(await panel.locator(".git-code.split .cell").evaluateAll(all => all.every(c => Math.round(c.getBoundingClientRect().height) === 20)),"every line of the split view has one height"); await shot("wide-split");
    console.log("PASS wide tab");

    // A remote that never answers can be stopped after other work replaced its message.
    const sockets = [], silent = createServer(s => { s.on("error",() => {}); sockets.push(s); }).listen(0,"127.0.0.1"); await new Promise(r => silent.once("listening",r));
    try {
        git("remote","add","origin",`git://127.0.0.1:${silent.address().port}/x`); await t.until(() => button("Fetch").isEnabled(),"remote known",70000); await button("Fetch").click(); await t.until(() => sockets.length,"fetch");
        await row("login.ts").first().hover(); await row("login.ts").first().getByRole("button",{name:"스테이징"}).click(); await panel.locator(".git-group",{hasText:"스테이징됨 1"}).waitFor(); await fits("fetch"); await shot("wide-fetch");
        await button("origin 가져오기 취소").click(); await panel.getByText("가져오기를 취소했습니다.").waitFor(); assert(await button("Fetch").isEnabled()); assert.equal(await button("origin 가져오기 취소").count(),0);
    } finally { silent.close(); for (const s of sockets) s.destroy(); }
    assert(!existsSync(join(root,".git/index.lock"))); console.log("PASS a silent fetch is stopped after other work");
    await context.close(); await server.end("SIGTERM");
});
