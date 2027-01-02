// G59: the lid is opened after hours, and the user writes at once, into a talk with Claude and one with Codex. Nothing may be refused, and all of it arrives once.
// The clock of CCC goes on by hours while its programs stand still. The one of this computer stays as it is.
import { strict as assert } from "node:assert";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { delay, task, until, windows } from "./kit.mjs";
await task("G59","덮개를 열고 바로 쓰기",async t => {
    if (windows) return t.skip("the sleep","it stops the programs with signals of Unix");
    const project = t.folder("가게 shop",{git:true}), offset = join(t.home,"offset"), clock = join(t.home,"clock.cjs"), set = by => writeFileSync(offset,String(by));
    set(0); t.settleClaude(project); t.settleCodex(project);
    writeFileSync(clock,`const { readFileSync } = require("node:fs"), Real = Date; let read = 0, by = 0;
const now = () => { const at = Real.now(); if (Math.abs(at - read) > 100) { read = at; by = Number(readFileSync(${JSON.stringify(offset)},"utf8")) || 0; } return at + by; };
globalThis.Date = class Date extends Real { constructor(...a) { if (a.length) super(...a); else super(now()); } static now() { return now(); } };\n`);
    t.env.NODE_OPTIONS = "--require=" + clock;
    const server = await t.serve(project), {open} = await t.browser(), page = await open(server.url), said = {claude:[],codex:[]}, refused = {claude:0,codex:0}, longest = {claude:0,codex:0};
    const log = page.getByRole("log",{name:"대화"}).filter({visible:true}).last(), field = page.getByLabel("세션에 할 말").filter({visible:true}).last();
    const say = async words => { await field.click(); await page.keyboard.insertText(words); await page.keyboard.press("Enter"); };
    let ahead = 0; const times = Number(process.env.DAILY_TIMES ?? 6);
    for (const tool of ["codex","claude"]) await t.also("words right after waking are taken: " + tool,async () => {
        await t.session(page,"가게 shop",tool); await field.waitFor(); await say("안녕 " + tool); await log.getByText("답: 안녕 " + tool,{exact:true}).waitFor(); said[tool].push("안녕 " + tool);
        // From the page of its project the thread is written to in another way.
        await page.locator(".tree .project").first().click(); const list = page.getByRole("button",{name:"스레드 목록"}); await delay(1000); if (await list.isVisible()) await list.click(); await page.locator(".thread-list").getByText("안녕 " + tool,{exact:true}).click(); await field.waitFor();
        await delay(95_000);
        for (let n = 1; n <= times; n++) {
            const words = tool + " " + n + "번째 아침", pids = [server.terminal.pid,...t.running().filter(r => !r.command.includes("--user-data-dir")).map(r => r.pid)];
            for (const pid of pids) try { process.kill(pid,"SIGSTOP"); } catch { /* ended */ }
            ahead += 3 * 3_600_000; set(ahead); await delay(500);
            for (const pid of pids.reverse()) try { process.kill(pid,"SIGCONT"); } catch { /* ended */ }
            await delay(150 + n * 20); await say(words); said[tool].push(words); const again = log.getByRole("button",{name:"다시 보내기"}), answer = log.getByText("답: " + words,{exact:true});
            await until(async () => await again.isVisible() || await answer.isVisible(),"an answer");
            if (await again.isVisible()) { if (!refused[tool]++) { t.note(tool + ": " + (await log.innerText()).split("\n").slice(-4).join(" / ")); await t.picture(page,"refused-" + tool); } const from = Date.now(); while (!await answer.isVisible()) { assert(Date.now() - from < 60_000,"refused for a minute"); await delay(2000); if (await again.isVisible()) await again.click(); await delay(300); } longest[tool] = Math.max(longest[tool],Math.round((Date.now() - from) / 1000)); }
            await answer.waitFor(); await delay(3000);
        }
        for (const words of said[tool]) { assert.equal(await log.getByText(words,{exact:true}).count(),1,"it stands there once: " + words); assert.equal(t.said[tool].filter(s => (s.text ?? s).trim().split("\n").at(-1) === words).length,1,"it arrived once: " + words); }
        t.note(tool + ": refused " + refused[tool] + " of " + times + ", for up to " + longest[tool] + " s"); assert.equal(refused[tool],0,"nothing is refused");
    });
    for (const tool of ["codex","claude"]) await t.also("a question that was open during the sleep can be answered right after it: " + tool,async () => {
        await page.locator(".tree .project").first().click(); const list = page.getByRole("button",{name:"스레드 목록"}); await delay(1000); if (await list.isVisible()) await list.click(); await page.locator(".thread-list").getByText("안녕 " + tool,{exact:true}).click(); await field.waitFor();
        await say("명령 하나 실행해 줘"); const yes = log.getByRole("button",{name:"허락",exact:true}); await yes.waitFor();
        const pids = [server.terminal.pid,...t.running().filter(r => !r.command.includes("--user-data-dir")).map(r => r.pid)];
        for (const pid of pids) try { process.kill(pid,"SIGSTOP"); } catch { /* ended */ }
        ahead += 9 * 3_600_000; set(ahead); await delay(3000);
        for (const pid of pids.reverse()) try { process.kill(pid,"SIGCONT"); } catch { /* ended */ }
        await delay(200); await t.picture(page,"question-" + tool); await yes.click(); await until(() => existsSync(join(project,"made-by-" + tool)),"the command runs",15000); await yes.waitFor({state:"detached"});
        await log.getByText(/결과를 받았습니다/).last().waitFor(); assert.equal(t.said[tool].filter(s => (s.text ?? s).trim().split("\n").at(-1) === "명령 하나 실행해 줘").length,1); await t.picture(page,"answered-" + tool);
    });
    await server.stop();
});
