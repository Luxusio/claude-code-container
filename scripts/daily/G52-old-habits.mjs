// G52: somebody who used CCC before goes on with the same clicks and keys after an update, and wants none of the new parts: no asking of several AIs, no lent devices,
// no other computers. Everything stands where the hand expects it, takes as many presses as before, and what nobody set up starts nothing, opens no port and asks nothing.
// The task knows no part that is new, so it also runs with an earlier CCC (DAILY_CCC=<its prefix>): compare the pictures and the presses then.
import { strict as assert } from "node:assert";
import { existsSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { delay, mod, task, until } from "./kit.mjs";

await task("G52","전부터 쓰던 사람의 손에 익은 하루",async t => {
    t.env.DOCKER_HOST = "tcp://127.0.0.1:9";
    const shop = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n","a.txt":"하나\n"}}), blog = t.folder("blog",{git:true,files:{"b.txt":"글\n"}});
    t.settleClaude(shop,blog);
    const server = await t.serve(shop), {open} = await t.browser(), page = await open(server.url);
    const button = (name, where = page) => where.getByRole("button",{name,exact:typeof name === "string"}).filter({visible:true}).first(), press = (name, where) => button(name,where).click();
    const project = name => page.locator(".tree .project").filter({hasText:name}).first(), dialog = page.locator("dialog[open]"), finder = page.locator("dialog.commands[open]"), menu = page.locator("[popover]:popover-open");
    const field = page.locator(".term:visible").getByLabel("세션에 할 말").first(), log = page.getByRole("log",{name:"대화"}).filter({visible:true}).first(), place = name => page.getByPlaceholder(name + "에 말하기"), hash = () => page.evaluate(() => location.hash);
    let shots = 0, presses = 0;
    await page.exposeFunction("pressed",() => { presses++; });
    await page.evaluate(() => addEventListener("pointerdown",() => window.pressed(),true));
    /** `most`: the presses that it took before the update. Nothing of the new parts may have come into the way. */
    const habit = (name, most, body) => t.also(name,async () => {
        const before = presses, from = Date.now(); await body(); console.log("     " + (Date.now() - from) + " ms, " + (presses - before) + " presses");
        await delay(400); await t.picture(page,String(++shots).padStart(2,"0"));
        assert.ok(presses - before <= most,`${presses - before} presses instead of ${most}`);
        assert.equal(await dialog.count(),0,"nothing asks unasked");
        assert.doesNotMatch(await page.locator("body > aside, main > header, body > footer").allInnerTexts().then(all => all.join("\n")),/빌려|다른 컴퓨터|이 컴퓨터/,"no new part around the page");
    });
    const say = async text => { await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); await log.getByText("답: " + text,{exact:true}).waitFor(); };

    await habit("a second project, by its folder",4,async () => {
        await page.getByLabel("프로젝트 만들기").first().click(); await dialog.locator("[data-action=add-folder]").click(); await dialog.locator("input[name=path]").fill(blog);
        await dialog.locator("[data-action=use-folder]").click(); await dialog.locator("button[type=submit]").click(); await place("blog").waitFor();
    });
    await habit("from project to project",2,async () => { await project("blog").click(); await place("blog").waitFor(); await project("shop").click(); await place("가게 shop").waitFor(); });
    // The place is remembered, so only the first session of a user says where it runs: the menu, the tool, the fold, the list, its entry and the button.
    await habit("a new session of Claude on this computer",7,async () => { await t.session(page,"가게 shop","claude"); await field.waitFor(); });
    const first = await hash();
    await habit("words, and two lines with Shift+Enter",2,async () => {
        await say("안녕"); await field.click(); await page.keyboard.insertText("한 줄"); await page.keyboard.press("Shift+Enter"); await page.keyboard.insertText("두 줄"); await page.keyboard.press("Enter"); await log.getByText("답: 두 줄").waitFor();
    });
    await habit("the terminal and back",2,async () => { await press("터미널로 보기"); await page.locator(".term-screen:not([hidden])").first().waitFor(); await press("대화로 보기"); await field.waitFor(); });
    await habit("a second session begins where the first did",3,async () => { await project("shop").click({button:"right"}); await page.locator("[data-action=new]:visible").click(); await dialog.locator("button[type=submit]").click(); await dialog.waitFor({state:"detached"}); await field.waitFor(); });
    await habit("it answers, gets a name, and is archived",5,async () => {
        await say("둘째"); await press("더보기"); await menu.getByText("이름 변경",{exact:true}).click(); const name = dialog.locator("input").first(); await name.fill("새 이름"); await name.press("Enter"); await dialog.waitFor({state:"detached"});
        await page.locator("main > header").getByText("새 이름").waitFor(); await press("더보기"); await page.locator("[data-action=archive]:visible").first().click(); await page.locator("main > header").getByText("보관됨").waitFor();
    });
    await habit("a thread opens beside the main conversation, and its arrow leads back to the list",3,async () => {
        await project("shop").click(); await place("가게 shop").waitFor(); const thread = page.locator(".thread-main-button").filter({hasText:"안녕",visible:true}).first(); await thread.click(); await page.getByText("답: 두 줄").filter({visible:true}).waitFor(); await place("안녕").waitFor();
        await page.locator("[data-action=thread-list]").filter({visible:true}).click(); await thread.waitFor();
    });
    await habit("back and forward",2,async () => {
        await project("blog").click(); await place("blog").waitFor(); await page.goBack(); await place("가게 shop").waitFor(); await page.goForward(); await place("blog").waitFor(); await project("shop").click(); await place("가게 shop").waitFor();
    });
    await habit("a word to the main conversation, on this computer because Docker is off",2,async () => {
        await place("가게 shop").click(); await page.keyboard.insertText("메인에게"); await page.keyboard.press("Enter"); await press("이 컴퓨터에서 실행"); await page.getByText("답: 메인에게",{exact:true}).filter({visible:true}).waitFor();
    });
    await habit("Ctrl+K, a name, Enter",0,async () => { await page.keyboard.press(mod + "+k"); await finder.waitFor(); await page.keyboard.insertText("blog"); await page.keyboard.press("Enter"); await finder.waitFor({state:"detached"}); await place("blog").waitFor(); });
    await habit("the search in the side bar",2,async () => {
        const search = page.locator(".filter input"); await search.click(); await page.keyboard.insertText("안녕"); await page.locator(".tree [data-key^='s:']:visible").first().click(); await until(async () => await hash() === first,"the session"); await field.waitFor(); await search.fill("");
    });
    await habit("a file is opened, changed and saved",3,async () => {
        await press("파일"); await page.locator(".files").getByText("a.txt").click(); await page.locator(".editor .cm-content").click(); await page.keyboard.press(mod + "+End"); await page.keyboard.insertText("둘\n"); await page.keyboard.press(mod + "+s"); await until(() => readFileSync(join(shop,"a.txt"),"utf8").includes("둘"),"the file",10000);
    });
    await habit("the change is stored in Git",4,async () => {
        const panel = page.locator('[data-panel="git"]'); await press(/^변경/); await panel.locator(".git-graph .changes").click(); await panel.locator(".git-commit textarea").click(); await page.keyboard.insertText("둘을 더함"); await press("변경 저장",panel);
        await until(() => t.git(shop,"log","-1","--format=%s") === "둘을 더함","the commit",10000); await panel.getByText("작업 중인 변경 없음").waitFor({timeout:10000});
    });
    await habit("the side bar is folded and comes back",2,async () => { await press("사이드바 접기"); await project("shop").waitFor({state:"hidden"}); await press("사이드바 접기"); await project("shop").waitFor(); });
    await habit("홈",1,async () => { await press(/^홈/); await until(async () => await hash() === "#v/home","the page"); });
    await habit("the settings: every old section in the old order, one press each",9,async () => {
        await press("계정 및 설정"); const sections = page.locator(".sections"); await sections.waitFor();
        const old = ["일반","계정","AI 도구","플러그인","보관한 대화","실행 환경","서버","설정 파일"], names = await sections.locator("[data-section]").allTextContents();
        assert.deepEqual(names.filter(n => old.includes(n)),old); const shown = async name => { await sections.getByText(name,{exact:true}).click(); await page.locator(".section-panel:visible h2").getByText(name).first().waitFor(); };
        for (const name of ["계정","AI 도구","플러그인","보관한 대화"]) await shown(name);
        await sections.locator("summary").click(); await shown("서버"); await shown("일반"); await page.getByText("화면 테마").waitFor();
    });
    await habit("the dark look is chosen and kept",2,async () => {
        await page.getByRole("combobox",{name:"화면 테마"}).click(); await page.getByRole("option",{name:/어둡|다크/}).click(); const paper = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor.match(/\d+/g).slice(0,3).every(c => c < 80));
        await until(paper,"it is dark",5000); await page.goto(server.url); await project("shop").waitFor(); await until(paper,"still dark",5000);
    });
    await t.also("a narrow window: nothing is cut off, and the side bar opens over the page",async () => {
        await page.setViewportSize({width:420,height:800});
        for (const [name,at] of [["home","#v/home"],["project",first.split("/").slice(0,2).join("/")],["talk",first],["settings","#v/settings"]]) {
            await page.evaluate(to => { location.hash = to; },at); await delay(800); await t.picture(page,"narrow-" + name);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),name + " is wider than the window");
            assert.deepEqual(await page.locator("main button:visible").evaluateAll(all => all.filter(b => { const r = b.getBoundingClientRect(); return r.right > innerWidth + 1 || r.left < -1; }).map(b => b.innerText || b.ariaLabel)),[],name);
            await press("사이드바"); await project("blog").click(); await place("blog").waitFor(); await project("blog").waitFor({state:"hidden"});
        }
        await page.setViewportSize({width:1360,height:900});
    });
    if (process.platform !== "linux") t.skip("nothing runs or listens that nobody asked for","only Linux shows the programs and ports of one user");
    else await t.also("nothing runs or listens that nobody asked for",async () => {
        const ports = new Map(["tcp","tcp6","udp","udp6"].filter(kind => existsSync("/proc/net/" + kind)).flatMap(kind => readFileSync("/proc/net/" + kind,"utf8").trim().split("\n").slice(1).map(l => l.trim().split(/\s+/))
            .filter(c => c[3] === (kind.startsWith("tcp") ? "0A" : "07")).map(c => [c[9],kind + " " + c[1].split(":")[0]])));
        // A program that gave itself a name has no environment to read any more. The server and the owner of the terminals are known by their files.
        const known = [t.server()?.identity?.pid ?? t.server()?.pid,t.owner()?.identity?.pid].map(String), rows = [];
        const parentOf = pid => /^PPid:\s*(\d+)/m.exec(readFileSync(`/proc/${pid}/status`,"utf8"))[1], below = pid => { for (let at = pid; at > 1; at = parentOf(at)) if (known.includes(at)) return true; return false; };
        for (const pid of readdirSync("/proc").filter(p => /^\d+$/.test(p))) try {
            if (!below(pid) && !readFileSync(`/proc/${pid}/environ`,"utf8").includes("HOME=" + t.home + "\0")) continue;
            const held = known.includes(pid) || below(pid) ? readdirSync(`/proc/${pid}/fd`).map(fd => { try { return ports.get(/^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${pid}/fd/${fd}`))?.[1]); } catch { return undefined; } }).filter(Boolean) : [];
            rows.push({pid,command:readFileSync(`/proc/${pid}/cmdline`,"utf8").replaceAll("\0"," ").trim(),held});
        } catch { /* it ended meanwhile, or belongs to another user */ }
        console.log(rows.map(r => "     " + r.command.replaceAll(t.home,"~").slice(0,140) + " [" + r.held + "]").join("\n"));
        assert.ok(known.every(pid => rows.some(r => r.pid === pid && r.held.length)),"the server and the owner of the terminals are seen with their ports");
        assert.deepEqual(rows.flatMap(r => r.held).filter(p => p !== "tcp 0100007F"),[],"only this computer reaches CCC");
        assert.deepEqual(rows.filter(r => /adb|emulator|chrom|avahi|systemd-inhibit|caffeinate/i.test(r.command.split(" ")[0])).map(r => r.command),[]);
        assert.equal(existsSync(join(t.home,".config/systemd")) || existsSync(join(t.home,".android")),false,"nothing is set up in the home of the user");
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
