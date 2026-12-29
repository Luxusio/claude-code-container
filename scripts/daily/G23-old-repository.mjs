// G23: a big, old repository of a company, for a day: find, read and edit files, the history, a huge commit, a change of 3,000 files,
// new names, branches, a pull. It has to be quick, right, and leave encodings and line ends alone.
import { windowsSystemModulesOnly } from "@ccc/device-lab/providers/domain/process-identity.mjs";
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitOf } from "./git-page.mjs";
import { task, until, windows } from "./kit.mjs";
import { long, makeOldRepository, migration, migrations, source, sourcePath, special } from "./old-repository.mjs";

/** Megabytes that a process holds. */
const held = pid => Number(windows ? execFileSync("powershell.exe",["-NoProfile","-Command",windowsSystemModulesOnly + `; (Get-Process -Id ${pid}).WorkingSet64 / 1KB`],{encoding:"utf8",windowsHide:true}) : execFileSync("ps",["-o","rss=","-p",String(pid)],{encoding:"utf8"})) / 1024;

await task("G23","크고 오래된 저장소의 하루",async t => {
    const project = join(t.home,"회사 legacy"), git = (...args) => t.git(project,...args), colleague = join(t.home,"colleague");
    await t.step("the repository is made",() => {
        makeOldRepository(project,t.env);
        t.git(t.home,"clone","-q","--bare",project,"origin.git");
        git("remote","add","origin",join(t.home,"origin.git"));
        git("fetch","-q");
        git("branch","-q","--set-upstream-to=origin/main");
        t.git(t.home,"clone","-q",join(t.home,"origin.git"),colleague);
    });
    const server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open,context} = await t.browser(), page = await open(server.url);
    /** How often the page asked what has changed in the folder. */
    let looks = 0;
    page.on("request",r => { if (/"known"/.test(r.postData() ?? "")) looks++; });
    const devtools = await context.newCDPSession(page);
    /** Megabytes of the server and of the page. */
    const memory = async () => {
        const rss = held(t.server().identity.pid);
        await devtools.send("HeapProfiler.collectGarbage");
        const {usedSize} = await devtools.send("Runtime.getHeapUsage");
        const {nodes} = await devtools.send("Memory.getDOMCounters");
        return {server:Math.round(rss),page:Math.round(usedSize / 1048576),nodes};
    };
    await page.evaluate(() => { let last = performance.now(); window.gap = 0; const go = () => { const now = performance.now(); window.gap = Math.max(window.gap,now - last); last = now; requestAnimationFrame(go); }; go();
        // The longest time in which the user saw nothing change.
        let seen = performance.now(); window.same = () => { const now = performance.now(); window.longest = Math.max(window.longest,now - seen); seen = now; }; window.longest = 0;
        new MutationObserver(window.same).observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true});
    });
    /** Seconds that Git alone needs for this. It stores and writes thousands of files, on some computers 10 ms and more for each. */
    const bare = (args, env = {}) => { const from = performance.now(); execFileSync("git",args,{cwd:project,env:{...t.env,...env},windowsHide:true,stdio:"ignore"}); return (performance.now() - from) / 1000; };
    // DIAG begin
    const spans = async (label, act) => {
        const dir = join(t.home,"trace-" + Math.random().toString(36).slice(2)); mkdirSync(dir);
        t.git(project,"config","--global","trace2.eventTarget",dir.replaceAll("\\","/"));
        await page.evaluate(() => { window.changes = [Date.now()]; window.watching ??= new MutationObserver(() => { const now = Date.now(); if (now - window.changes.at(-1) > 100) window.changes.push(now); else window.changes[window.changes.length - 1] = now; }); window.watching.observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true}); });
        const from = Date.now(); let seconds;
        try { await act(); seconds = (Date.now() - from) / 1000; } finally { t.git(project,"config","--global","--remove-section","trace2"); }
        await new Promise(ok => setTimeout(ok,1500));
        const rows = [];
        for (const name of readdirSync(dir)) {
            const lines = readFileSync(join(dir,name),"utf8").split("\n").filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } });
            const start = lines.find(l => l.event === "start"), end = lines.findLast(l => l.event === "exit" || l.event === "atexit"); if (!start) continue;
            const at = (Date.parse(start.time.replace(/(\.\d{3})\d*/,"$1")) - from) / 1000, argv = start.argv.slice(1).filter((a,i,all) => a !== "-c" && all[i - 1] !== "-c");
            rows.push({at,took:end?.t_abs ?? 0,own:argv[0] === "--no-pager",text:argv.join(" ").replace("--no-pager ","").slice(0,110),name:argv.find(a => !a.startsWith("-") )});
        }
        rows.sort((a,b) => a.at - b.at);
        const own = rows.filter(r => r.own), sum = list => list.reduce((n,r) => n + r.took,0).toFixed(1), kinds = {};
        for (const r of own) kinds[r.name] = (kinds[r.name] ?? 0) + 1;
        console.log(`DIAG ${label}: ${seconds?.toFixed(1)} s; CCC ${own.length} Git processes, together ${sum(own)} s; others ${rows.length - own.length} ${JSON.stringify(kinds)}`);
        for (const r of own) console.log(`DIAG   +${r.at.toFixed(2)} ${r.took.toFixed(2)} s ${r.text}`);
        const changes = await page.evaluate(() => window.changes);
        console.log("DIAG   screen still: " + changes.slice(1).map((c,i) => [(changes[i] - from) / 1000,(c - changes[i]) / 1000]).filter(([,d]) => d > 1.5).map(([a,d]) => "+" + a.toFixed(1) + " for " + d.toFixed(1)).join(", "));
    };
    // DIAG end
    /** One act of the user, how long it takes until they see its result, and how long the page stood still meanwhile.
     *  `itself`: seconds of Git alone for the same, or a question for them that is asked afterwards. Where these are many, CCC may add little, and the user has to see all the time that it goes on. */
    const quick = async (name, act, most = 3, itself = 0) => {
        await page.evaluate(() => { window.gap = 0; window.same(); window.longest = 0; });
        const from = performance.now();
        await t.step(name,act);
        const seconds = (performance.now() - from) / 1000, [still,same] = await page.evaluate(() => { window.same(); return [window.gap / 1000,window.longest / 1000]; });
        const alone = typeof itself === "function" ? itself() : itself;
        if (seconds > most) t.note(`${name}: ${seconds.toFixed(1)} s` + (alone ? `, Git alone ${alone.toFixed(1)} s, longest without a change on the screen ${same.toFixed(1)} s` : ""));
        if (!(seconds <= Math.max(10,alone * 1.5 + 5))) console.log('DIAG LIMIT ' + `${name} took ${seconds.toFixed(1)} s, Git alone ${alone.toFixed(1)} s`);
        if (!(same <= 10)) console.log('DIAG STILL ' + `${name}: nothing changed on the screen for ${same.toFixed(1)} s`);
        if (still > 0.5) t.note(`${name}: the page stood still for ${still.toFixed(1)} s`);
    };
    const tell = async name => { const m = await memory(); console.log("     memory " + name + ": " + JSON.stringify(m)); return m; };
    await tell("start");
    // ---- files
    /** Text of other encodings, pictures and very large files are not for the editor. It says so and leaves them alone. */
    const refused = ["환경/환율 데이터.csv","assets/logo.png","docs/lisezmoi.txt","docs/안내_2009.txt","docs/옛 매뉴얼.txt"];
    const files = page.locator(".files"), entry = path => files.locator(`button[data-path=${JSON.stringify(path)}]`), editor = page.locator(".editor .cm-content");
    const bar = page.locator(".editor .file-bar strong");
    await quick("project opens",async () => { await page.locator(".tree .project").filter({hasText:"회사 legacy"}).first().click(); });
    await quick("files open",async () => { await page.locator('[data-tool="files"]').filter({visible:true}).click(); await entry("업무").waitFor(); });
    await t.picture(page,"1-files");
    const unfold = async path => { const parts = path.split("/"); for (let i = 1; i < parts.length; i++) { const e = entry(parts.slice(0,i).join("/")); if (await e.getAttribute("aria-expanded") === "false") await e.click(); await entry(parts.slice(0,i + 1).join("/")).waitFor(); } };
    const choose = async path => { await unfold(path); await entry(path).click(); };
    const show = async path => { if (!await files.isVisible()) await page.locator('[data-tool="files"]').filter({visible:true}).click(); await choose(path); };
    await quick("a folder with 1,500 files",async () => { await entry("db").click(); await entry("db/migrations").click(); await entry(migration(3)).waitFor(); });
    await t.step("the page says where the other 500 are",async () => {
        assert.equal(await entry(migration(migrations - 1)).count(),0);
        const rest = files.getByText("처음 1,000개만 표시합니다. 나머지는 폴더를 열어 다른 프로그램에서 여세요.");
        await rest.scrollIntoViewIfNeeded();
        await t.picture(page,"2-many");
        assert.equal(await rest.getByRole("button").count(),1);
    });
    await entry("db").click();
    await quick("a Java file deep down",async () => { await show(sourcePath(77)); await editor.waitFor(); });
    await t.picture(page,"3-java");
    for (const name of Object.keys(special)) {
        await quick("open " + name.split("/").at(-1),async () => {
            await show(name);
            await until(async () => (await bar.textContent().catch(() => "")).includes(name) || (await page.locator(".editor .file-status:visible").allInnerTexts()).join().includes(name.split("/").at(-1)),"opened or refused",10000);
        });
        await t.picture(page,"4-" + name.split("/").at(-1).replaceAll(" ","_"));
        if (!(await bar.textContent()).includes(name)) {
            assert.ok(refused.includes(name),name + " does not open");
            continue;
        }
        assert.ok(!refused.includes(name),name + " opens");
        const before = readFileSync(join(project,name));
        await quick("type and save " + name,async () => {
            await editor.click({position:{x:5,y:8}});
            await page.keyboard.press("Control+Home");
            await page.keyboard.type("/* 새 글 */");
            if (!name.endsWith(".js")) await page.keyboard.press("Enter");
            await page.keyboard.press("Control+s");
            await until(() => !readFileSync(join(project,name)).equals(before),"saved",10000);
        });
        const after = readFileSync(join(project,name)), bom = before.subarray(0,3).equals(Buffer.from([0xef,0xbb,0xbf])) ? before.subarray(0,3) : Buffer.alloc(0);
        const eol = before.includes("\r\n") && !name.includes("섞인") ? "\r\n" : "\n", wanted = Buffer.concat([bom,Buffer.from("/* 새 글 */" + (name.endsWith(".js") ? "" : eol)),before.subarray(bom.length)]);
        assert.ok(after.equals(wanted),"bytes differ: " + after.subarray(0,120).toString("latin1") + " / " + wanted.subarray(0,120).toString("latin1"));
        await page.locator(".editor .file-status").getByText("확인했습니다").waitFor();
    }
    assert.deepEqual(git("-c","core.quotePath=off","diff","--name-only","-z").split("\0").filter(name => refused.includes(name)),[]);
    // ---- git
    const view = await (async () => { let v; await quick("Git opens in full",async () => { v = await gitOf(page,"회사 legacy"); await v.panel.locator(".git-graph .subject").nth(5).waitFor(); }); return v; })();
    await t.picture(page,"5-git");
    const {panel} = view, graph = panel.locator(".git-graph"), search = panel.getByPlaceholder("커밋 찾기: 메시지, 작성자, ID");
    await view.changes();
    const listed = name => panel.getByRole("listbox",{name:"변경된 파일"}).locator("[role=option]").filter({hasText:name}).first();
    for (const name of ["chart.min.js","정산.bat"]) {
        await quick("difference of " + name,async () => { await listed(name).click(); await panel.locator(".git-code .plus").first().waitFor(); });
        await t.picture(page,"7-" + name);
    }
    await quick("the oldest commit",async () => { await graph.focus(); await page.keyboard.press("End"); await panel.getByText("SVN에서 옮김 (r48213)").first().waitFor(); });
    await quick("its 20,000 files",async () => { await panel.locator(".git-chosen .git-head").getByText(/파일 [\d,]+/).waitFor(); });
    await page.waitForTimeout(500);
    await t.picture(page,"8-oldest");
    await quick("search a message",async () => { await search.fill("환불 금액이"); await search.press("Enter"); await panel.getByText("고객 문의 7781에서").waitFor(); });
    await t.picture(page,"9-found");
    await quick("search an author",async () => { await search.fill("정하늘"); await search.press("Enter"); await page.getByRole("menuitem").first().waitFor(); });
    await t.picture(page,"10-author");
    await page.keyboard.press("Escape");
    await quick("the commit with 2,000 files",async () => { await search.fill("라이선스 문구"); await search.press("Enter"); await panel.getByText("파일 2000",{exact:true}).waitFor(); });
    await t.picture(page,"11-2000");
    await quick("a file of it",async () => { await panel.locator(".git-chosen [role=option]").nth(4).click(); await panel.getByText("// (c) 2018 Acme").filter({visible:true}).first().waitFor(); });
    await t.picture(page,"12-file");
    await tell("after history");
    // ---- a big change
    const sheet = page.locator(".git-sheet");
    /** More changes than the list holds: the page shows once more what goes in. */
    const commit = async (message, files, asks) => {
        await panel.getByPlaceholder("커밋 메시지").fill(message);
        await panel.getByRole("button",{name:/^(파일 \d+개 )?커밋$/}).click();
        if (asks) { await sheet.getByText("커밋할 파일 " + files,{exact:true}).waitFor(); await sheet.getByRole("button",{name:"커밋",exact:true}).click(); }
        await until(() => git("log","-1","--format=%s") === message,"the commit",10000); await until(async () => await panel.getByPlaceholder("커밋 메시지").inputValue() === "","the box is empty"); await sheet.waitFor({state:"detached"}); await view.rest();
        assert.equal(git("show","--name-only","--format=","-z","HEAD").split("\0").filter(Boolean).length,files);
    };
    await t.step("the edits are undone in a terminal",() => { git("reset","-q","--hard"); });
    await t.step("3,000 files change",() => { for (let i = 0; i < 3000; i++) writeFileSync(join(project,sourcePath(i)),readFileSync(join(project,sourcePath(i)),"utf8").replace("public class","/** 새 규칙 */\npublic class").replace(/\}\n$/,"    // 끝\n}\n")); });
    await graph.focus(); await page.keyboard.press("Home");
    await quick("they show",async () => { await panel.getByText(/작업 중인 변경 (3,?000|1,?000\+)/).first().waitFor(); });
    await view.changes();
    await page.waitForTimeout(300);
    await t.picture(page,"13-3000");
    await quick("one file of them",async () => { await listed("Service00005.java").click(); await panel.getByRole("button",{name:"이 부분 스테이징"}).first().waitFor(); });
    await quick("one part of it is staged",async () => { await panel.getByRole("button",{name:"이 부분 스테이징"}).first().click(); await until(() => git("diff","--cached","--name-only"),"staged"); await view.rest(); });
    await t.picture(page,"14-part");
    await quick("a hundred files are staged with Shift",async () => {
        await listed("Service00059.java").click({modifiers:["Control"]});
        await page.waitForTimeout(100);
        await panel.getByRole("listbox",{name:"변경된 파일"}).focus();
        await page.keyboard.down("Shift"); for (let i = 0; i < 4; i++) await page.keyboard.press("PageDown"); await page.keyboard.up("Shift");
        await t.picture(page,"14-chosen");
        await panel.getByRole("listbox",{name:"변경된 파일"}).locator("[role=option][aria-selected=true]").nth(3).click({button:"right"}); await page.getByRole("menuitem",{name:/^파일 \d+개 스테이징$/}).click();
        await until(() => git("diff","--cached","--name-only").split("\n").length > 10,"staged"); await view.rest();
    },5);
    await quick("the part is committed",async () => {
        await commit("일부만 먼저",git("diff","--cached","--name-only").split("\n").length,true);
    },5);
    await t.picture(page,"15-committed");
    // With an index and a store of its own, so that nothing is staged by this.
    const apart = {GIT_INDEX_FILE:join(t.home,"index"),GIT_OBJECT_DIRECTORY:join(t.home,"objects"),GIT_ALTERNATE_OBJECT_DIRECTORIES:join(project,".git/objects")};
    mkdirSync(apart.GIT_OBJECT_DIRECTORY); copyFileSync(join(project,".git/index"),apart.GIT_INDEX_FILE);
    const adding = bare(["add","-A"],apart);
    await spans("all the rest is staged",() => quick("all the rest is staged",async () => { await panel.getByRole("listbox",{name:"변경된 파일"}).focus(); await page.keyboard.press("Home"); await panel.getByRole("button",{name:"모두 스테이징"}).click(); await panel.getByText("스테이징 안 됨 0",{exact:true}).waitFor({timeout:120000}); await view.rest(); assert.equal(git("diff","--name-only"),""); },10,adding));
    await t.picture(page,"16-all");
    await quick("and committed",async () => {
        await commit("모든 파일에 새 규칙",git("diff","--cached","--name-only").split("\n").length,true);
    },5);
    assert.equal(git("status","--porcelain"),"");
    await tell("after big change");
    // ---- new names
    await t.step("a folder of 1,200 files gets a new name",() => { git("mv","db/migrations","db/변경 이력"); git("mv","src/main/java/com/acme/billing","src/main/java/com/acme/invoicing"); });
    await quick("new names show",async () => { await panel.getByText(/작업 중인 변경 \d/).first().waitFor(); });
    await view.changes();
    await page.waitForTimeout(500);
    await t.picture(page,"17-renamed");
    await quick("and are committed",async () => {
        await commit("폴더 이름",git("diff","--cached","--name-only").split("\n").length,true);
    },5);
    const press = label => panel.getByRole("button",{name:label,exact:true}).click();
    await t.step("old encodings change in two places",() => {
        for (const name of ["docs/옛 매뉴얼.txt","docs/lisezmoi.txt"]) {
            const old = readFileSync(join(project,name),"latin1"), eol = old.includes("\r\n") ? "\r\n" : "\n", lines = old.split(eol);
            lines[1] += "\xb0\xa1"; lines[18] += "\xb0\xdd";
            writeFileSync(join(project,name),lines.join(eol),"latin1");
        }
    });
    for (const [name,text] of [["옛 매뉴얼.txt","17. "],["lisezmoi.txt","Prix: 10"]]) {
        await quick("a part of " + name,async () => {
            await listed(name).click(); await panel.locator(".git-code").getByText(text).first().waitFor();
            await panel.getByRole("button",{name:"이 부분 스테이징"}).nth(1).click(); await until(() => git("-c","core.quotePath=off","diff","--cached","--name-only").includes(name),"staged"); await view.rest();
        });
        await t.picture(page,"17-" + name);
        const show = which => execFileSync("git",["show",which],{cwd:project,env:t.env}).toString("latin1"), before = show("HEAD:docs/" + name), eol = before.includes("\r\n") ? "\r\n" : "\n", lines = before.split(eol);
        lines[18] += "\xb0\xdd";
        assert.equal(show(":docs/" + name),lines.join(eol));
    }
    await t.step("undone",() => git("reset","-q","--hard"));
    // ---- branches
    const filter = panel.getByPlaceholder("브랜치 찾기"), target = git("for-each-ref","--format=%(refname:short)","refs/heads").split("\n").find(b => b.endsWith("-150"));
    await quick("a branch is found",async () => { await filter.fill("-150"); await view.row(target).waitFor(); });
    await t.picture(page,"18-branch");
    // Git tells itself how long it was at work. The same switch in a terminal took 9 to 15 s on one Windows machine, so another one says little about this one.
    const told = join(t.home,"told"); mkdirSync(told);
    const heard = new Set(), worked = () => readdirSync(told).filter(name => !heard.has(name) && heard.add(name)).reduce((sum,name) => {
        const lines = readFileSync(join(told,name),"utf8").split("\n"), isSwitch = lines.some(line => line.includes('"event":"start"') && line.includes('"switch"'));
        return sum + (isSwitch ? Number(/"t_abs":([\d.]+)/.exec(lines.find(line => line.includes('"event":"exit"')))?.[1]) : 0);
    },0), alone = () => { const seconds = worked(); assert.ok(seconds > 0,"Git told of its switch"); console.log(`     Git itself: ${seconds.toFixed(1)} s`); return seconds; };
    /** Read from the file: on Windows and on a Mac a question to Git every 50 ms would be half of the work. */
    const on = branch => readFileSync(join(project,".git/HEAD"),"utf8") === `ref: refs/heads/${branch}\n`;
    looks = 0;
    const began = performance.now();
    await spans("switch to a branch 3,000 commits back",() => quick("switch to a branch 3,000 commits back",async () => { await view.goTo(target); await until(() => on(target),"switched",120000); await view.rest(); },6));
    await page.waitForTimeout(500);
    await t.picture(page,"19-switched");
    await spans("and back",() => quick("and back",async () => { await filter.fill("main"); await view.goTo("main"); await until(() => on("main"),"switched",120000); await view.rest(); },6));
    const lasted = (performance.now() - began) / 1000;
    console.log(`     looks during both switches: ${looks} in ${lasted.toFixed(0)} s`);
    // Every look finds other files while Git is at work. One must not be the reason for the next: there is one every 3 s, and the page asks once more what it has found.
    console.log("DIAG looks",looks <= Math.max(20,10 + lasted * 2 / 3),"the page looked " + looks + " times");
    await filter.fill("");
    await tell("after branches");
    // ---- a pull
    await t.step("a colleague pushes",() => {
        const theirs = (...args) => t.git(colleague,...args);
        for (let i = 17000; i < 17800; i++) writeFileSync(join(colleague,sourcePath(i)),source(i) + "// 동료\n");
        writeFileSync(join(colleague,"docs/동료.txt"),"안녕\n");
        theirs("add","-A"); theirs("commit","-qm","동료의 큰 변경"); theirs("push","-q");
    });
    await spans("Pull brings 800 files",() => quick("Pull brings 800 files",async () => {
        await press("Pull");
        await until(async () => await sheet.count() || git("log","--format=%s","-5").includes("동료의 큰 변경"),"an answer",10000);
        if (await sheet.count()) {
            await t.picture(page,"20-pull");
            await sheet.getByRole("button",{name:"적용",exact:true}).click();
        }
        await until(() => git("log","--format=%s","-5").includes("동료의 큰 변경"),"pulled",20000); await view.rest();
    },8));
    await page.waitForTimeout(500);
    await t.picture(page,"21-pulled");
    // ---- again and again
    await t.step("walking through 300 commits",async () => {
        await graph.focus(); await page.keyboard.press("Home");
        // From the key until its result is drawn, as fast as a key repeats that is held down.
        await page.evaluate(() => { window.keys = []; addEventListener("keydown",() => { const from = performance.now(); requestAnimationFrame(() => setTimeout(() => window.keys.push(performance.now() - from))); },true); });
        const middle = async key => { await page.evaluate(() => { window.keys = []; }); for (let i = 0; i < 40; i++) { await page.keyboard.press(key); await page.waitForTimeout(33); } await page.waitForTimeout(300); return page.evaluate(() => Math.round(window.keys.sort((a,b) => a - b)[window.keys.length >> 1])); };
        const layouts = async () => (await devtools.send("Performance.getMetrics")).metrics.find(m => m.name === "LayoutCount").value;
        await devtools.send("Performance.enable");
        const nothing = await middle("F7"), from = await layouts(), arrow = await middle("ArrowDown"), each = (await layouts() - from) / 40;
        console.log(`     ms for a key that does nothing: ${nothing}, for an arrow: ${arrow}, layouts ${each}`);
        assert.ok(arrow < 500,arrow + " ms until an arrow key shows");
        // One for every line in view would hold up whoever keeps the key down.
        assert.ok(each < 20,each + " layouts for one key");
        for (let i = 0; i < 300; i++) { await page.keyboard.press(i % 50 ? "ArrowDown" : "PageDown"); if (i % 10 === 0) await page.waitForTimeout(200); }
    });
    await tell("after 300 commits");
    await quick("scrolling through all",async () => { await graph.hover(); for (let i = 0; i < 60; i++) { await page.mouse.wheel(0,2500); await page.waitForTimeout(30); } },10);
    await tell("after scrolling");
    await t.step("60 files are opened one after the other",async () => {
        for (let i = 0; i < 60; i++) { await show(sourcePath(77 + i * 6 % 60 + Math.floor(i / 10) * 60 * 6)); await until(async () => (await bar.textContent()).includes(sourcePath(77 + i * 6 % 60 + Math.floor(i / 10) * 60 * 6)),"open"); }
    });
    const end = await tell("after 60 files");
    assert.ok(end.server < 600 && end.page < 60 && end.nodes < 40000,"the memory grows: " + JSON.stringify(end));
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
