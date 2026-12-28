// The messages panel inside the page of the built server, next to the other panels, whose styles are global.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/messages-page.mjs [screenshot folder]
import { pickFrom } from "./pick.cjs";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";
import { sandbox, terminals, until } from "./messages-support.mjs";
import { show } from "./page-moves.cjs";

const {chromium} = createRequire(import.meta.url)(process.env.PW ?? "playwright-core");
await sandbox(async ({serve,root,runs}) => {
    const server = await serve(), project = (await server.api("projectList")).projects[0].id;
    const {open} = terminals(() => server,project);
    const claude = await open("claude"), codex = await open("codex"), shell = await open("shell");
    const browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
    try {
        const page = await browser.newPage({viewport:{width:1440,height:1000}}), errors = [];
        page.setDefaultTimeout(30000);
        page.on("pageerror",e => errors.push(e.message));
        const shot = async name => { if (process.argv[2]) await page.screenshot({path:join(process.argv[2],name + ".png")}); };
        await page.goto(server.url);
        const select = id => show(page,id);
        const panel = page.locator(".msgs"), shows = what => until(async () => (await panel.innerText().catch(() => "")).includes(what),"panel shows " + what);
        const open = async name => {
            const button = page.locator(`[data-tool="${name}"]`);
            if (!await button.isVisible()) await page.locator(".tools > button").last().click();
            await button.click();
        };
        // Children, links and permissions are closed until somebody needs them.
        const unfold = () => page.evaluate(() => { for (const part of document.querySelectorAll(".msgs details")) part.open = true; });
        await select(claude.id);
        await open("messages");
        await shows("주고받은 메시지가 없습니다.");
        assert.deepEqual([await panel.locator("details").count(),await panel.locator("details[open]").count()],[3,0]);
        await unfold();

        await pickFrom(panel.getByLabel("연결할 세션"),codex.id);
        await panel.getByRole("button",{name:"연결",exact:true}).click();
        await panel.getByRole("button",{name:"해제"}).waitFor();
        await panel.getByLabel("보낼 메시지").fill("테스트를 먼저 고쳐 주세요.");
        await panel.getByRole("button",{name:"보내기"}).click();
        await shows("지금 1개가 기다립니다.");
        await claude.line("다음");
        await shows("도구가 받음");
        await claude.tool("send_agent_message",{id:codex.id,message:"검토를 부탁합니다.\n" + "긴_이름의_파일".repeat(20)});
        await shows("대기 중");
        // The other session has news. Its tool and the button in front of it say so until the messages are seen.
        const news = () => page.locator(".tools > .news").count();
        await open("files");
        await select(codex.id);
        await until(async () => await news() === 1,"a mark for the new message");
        await open("messages");
        await until(async () => await news() === 0,"no mark for messages in view");
        await select(claude.id);
        await panel.getByLabel("자식 세션이 할 일").fill("문서를 검토하세요");
        await pickFrom(panel.getByLabel("도구",{exact:true}),"codex");
        await panel.getByRole("button",{name:"자식 만들기"}).click();
        await shows("완료");
        await panel.getByRole("button",{name:"결과"}).click();
        await shows("done:문서를 검토하세요");
        await shows("CCC가 작업이 끝났다고 알렸습니다.");

        // A child is never allowed more than its parent, and the page says so.
        await server.api("delegateStart",{project,session:claude.id,requestId:randomUUID(),runtime:"claude",mode:"terminal",task:"지켜보세요"});
        const listed = (await server.api("sessionList",{project})).sessions, child = listed.find(s => s.parent === claude.id && s.mode === "pty");
        const create = {enabled:false,depth:2,children:2,runtimes:["claude"],environments:["local"]};
        await server.api("delegatePermit",{project,session:claude.id,create});
        await select(child.id);
        await until(() => panel.getByLabel("다른 세션을 만들 수 있음").isVisible(),"permissions of the child");
        await until(async () => !await panel.getByLabel("다른 세션을 만들 수 있음").isChecked(),"narrowed child");
        await panel.getByLabel("다른 세션을 만들 수 있음").check();
        await panel.getByRole("button",{name:"권한 저장"}).click();
        await page.getByText("부모 세션에 없는 권한은 줄여서 저장했습니다.").first().waitFor();
        await until(async () => !await panel.getByLabel("다른 세션을 만들 수 있음").isChecked(),"the reduced permission");
        await shot("messages-reduced");
        await select(claude.id);
        await shows("done:문서를 검토하세요").catch(() => shows("완료"));

        // Styles of other panels stay out, and nothing of this panel leaks into them.
        const measure = () => panel.evaluate(root => {
            const parts = ["main","plain","quiet","good","wait","bad","off"]; // variants of the shared parts
            const all = [...root.querySelectorAll("*")].filter(e => e.checkVisibility()), width = root.getBoundingClientRect().right;
            return {outside:all.filter(e => e.getBoundingClientRect().right > width + 1).map(e => e.tagName + "." + e.className),
                foreign:[...new Set(all.flatMap(e => [...e.classList]))].filter(c => !/^(msgs|ui-)/.test(c) && !parts.includes(c)),
                style:all.map(e => { const s = getComputedStyle(e); return [e.tagName,e.className,s.display,s.color,s.backgroundColor,s.padding,s.margin,s.fontSize,s.border].join(); }).join("\n")};
        });
        await page.mouse.move(700,500);
        const alone = await measure();
        assert.deepEqual([alone.outside,alone.foreign],[[],[]]);
        await shot("messages-page");
        // Every other panel, so that all styles are loaded.
        const tools = await page.locator("[data-tool]").evaluateAll(list => list.map(b => b.dataset.tool));
        // Without a repository there is no button for changes.
        for (const tool of tools.filter(t => t !== "messages" && t !== "git")) { await open(tool); await page.waitForTimeout(400); }
        await page.locator("#settings").click();
        await page.waitForTimeout(500);
        await select(claude.id);
        if (!await panel.isVisible()) await open("messages");
        await shows("완료");
        await page.mouse.move(700,500);
        const together = await measure();
        assert.deepEqual([together.outside,together.foreign],[[],[]]);
        await shot("messages-page-with-others");
        const lines = [alone,together].map(m => m.style.split("\n"));
        assert.deepEqual(lines[1].filter((line,i) => line !== lines[0][i]),[],"styles of other panels change this one");

        // Below: links, permission. Then a shell, and a narrow window.
        await panel.getByRole("button",{name:"권한 저장"}).scrollIntoViewIfNeeded();
        await shot("messages-page-permission");
        await select(shell.id);
        await shows("Shell에는 메시지를 받을 통로가 없습니다.");
        await shot("messages-page-shell");
        await select(claude.id);
        await page.setViewportSize({width:420,height:860});
        await page.locator('.dv-default-tab[data-tab="messages"]').click();
        await shows("완료");
        await until(async () => await panel.isVisible() && (await measure()).outside.length === 0,"the panel fits a narrow window");
        await shot("messages-page-narrow");
        // The panel offers a child also below an ended session.
        await claude.stop();
        await shows("종료됨. 메시지를 받을 수 없습니다.");
        await panel.getByLabel("자식 세션이 할 일").fill("마무리하세요");
        await panel.getByRole("button",{name:"자식 만들기"}).click();
        assert.equal((await until(() => runs().find(r => r.last.endsWith("마무리하세요")),"child of an ended session")).cwd,root);
        assert.deepEqual(errors,[]);
        console.log("PASS messages panel inside the page (" + tools.join(", ") + ")");
    } catch (error) {
        const page = browser.contexts()[0]?.pages()[0];
        if (process.argv[2]) await page?.screenshot({path:join(process.argv[2],"failed.png")}).catch(() => undefined);
        throw error;
    } finally { await browser.close(); }
});
