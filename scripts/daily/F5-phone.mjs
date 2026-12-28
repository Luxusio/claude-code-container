// F5: CCC on a screen of the size of a phone, with fingers instead of a mouse. A phone on another network cannot reach CCC yet, so only the size is tried.
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { task, until, windows } from "./kit.mjs";

/** What a finger cannot reach or hit: beyond the edge, or smaller than 24 px with the room around it that also counts. */
const missed = () => {
    const found = document.documentElement.scrollWidth > innerWidth ? ["the page is " + document.documentElement.scrollWidth + " px wide"] : [];
    const top = document.querySelector("dialog[open]") ?? (document.body.classList.contains("menu") ? document.querySelector("body>aside") : document.body);
    for (const e of top.querySelectorAll("button,a[href],input,textarea,summary")) {
        if (!e.checkVisibility({visibilityProperty:true,opacityProperty:true})) continue;
        const r = e.getBoundingClientRect(), name = (e.ariaLabel || e.innerText || e.dataset.tip || e.outerHTML).replace(/\s+/g," ").slice(0,60), after = getComputedStyle(e,"::after");
        if (r.bottom < 0 || r.top > innerHeight || !r.width) continue;
        const more = after.position === "absolute" && after.content !== "none" ? -2 * parseFloat(after.top) : 0;
        if (r.left < -1 || r.right > innerWidth + 1) found.push(name + " is beyond the edge");
        // A switch or a field is hit by its label too.
        else if (r.height + more < 24 && !e.closest("label")) found.push(`${name} is ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    return found;
};

await task("F5","휴대폰 크기 화면",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}});
    t.settleClaude(project);
    const server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open} = await t.browser({width:360,height:740,phone:true}), page = await open(server.url);
    const field = page.getByLabel("세션에 할 말").locator("visible=true"), log = page.getByRole("log",{name:"대화"}).locator("visible=true");
    const fits = async name => { await page.waitForTimeout(500); await t.picture(page,name); assert.deepEqual(await page.evaluate(missed),[],name); };
    const menu = () => page.getByRole("button",{name:"사이드바"}).tap();
    const say = async text => { await field.tap(); await page.keyboard.insertText(text); await page.getByRole("button",{name:"보내기"}).locator("visible=true").tap(); };

    await t.step("the first page",async () => { await field.waitFor(); await fits("first"); });
    await t.also("the menu",async () => { await menu(); await fits("menu"); });
    await t.also("the settings",async () => {
        await page.getByRole("button",{name:"계정 및 설정"}).tap();
        await fits("settings");
        await page.locator(".sections summary").tap();
        await fits("settings-more");
        const lines = await page.locator(".sections>button,.sections summary,.sections details button").evaluateAll(all => all.map(e => Math.round(e.getBoundingClientRect().left)));
        assert(lines.filter(x => x < 20).length > 1 && lines.slice(6).every((x,i) => x < 20 || x > lines[5 + i]),"the entries go on line after line: " + lines);
        await page.locator('.sections [data-section="environments"]').tap();
        await page.locator('[data-key="standard-environment"]').tap();
        await page.getByText("이 컴퓨터",{exact:true}).locator("visible=true").first().tap();
        await page.getByText("컨테이너 없이 내 계정 권한으로").waitFor();
        await fits("environments");
    });
    await t.step("a new Claude session",async () => {
        await menu();
        await page.locator(".tree .project").first().tap();
        await page.locator("[data-action=threads]:visible").tap();
        await fits("threads");
        await page.locator("[data-action=new-session]:visible").tap();
        await page.locator('dialog[open] label:has(input[value="claude"])').tap();
        await fits("new-session");
        await page.locator("dialog[open] button[type=submit]").tap();
        await page.locator("dialog[open]").waitFor({state:"detached"});
        await field.waitFor();
    });
    await t.step("an answer appears",async () => { await say("안녕"); await log.getByText("답: 안녕").waitFor(); await fits("talk"); });
    await t.step("a question can be answered while the keyboard covers half of the screen",async () => {
        await say("명령 하나 실행해 줘");
        await page.setViewportSize({width:360,height:400});
        await page.getByRole("button",{name:/^허[락용]/}).first().tap();
        await until(() => existsSync(join(project,"made-by-claude")),"the file of the command");
        await fits("keyboard");
        await page.setViewportSize({width:360,height:740});
    });
    await t.also("the changes",async () => { await page.locator("[data-tool=git]:visible").tap(); await page.getByText("작업 중인 변경 1개").tap(); await page.getByText("made-by-claude").locator("visible=true").first().waitFor(); await fits("git"); });
    await t.also("the files",async () => { await page.locator("[data-tool=files]:visible").tap(); await page.getByText("읽어보기.md").locator("visible=true").tap(); await fits("files"); });
    await t.also("a shell takes words",async () => {
        await page.locator("[data-tool=terminal]:visible").tap();
        await page.getByRole("button",{name:"새 터미널"}).tap();
        await page.locator('[data-panel="terminal"] .xterm-screen').tap();
        await page.keyboard.type(windows ? "echo %OS%px\r" : "echo $((40+2))px\r");
        await t.sees(page,windows ? "Windows_NTpx" : "42px",'[data-panel="terminal"]',15000);
        await fits("shell");
    });
    await t.also("a panel closes with a finger",async () => { await page.getByRole("button",{name:"파일 닫기"}).tap(); await page.getByRole("button",{name:"파일 닫기"}).waitFor({state:"detached"}); });
    await t.also("the home page",async () => { await menu(); await page.locator("[data-key='v:home']:visible").tap(); await fits("home"); });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
