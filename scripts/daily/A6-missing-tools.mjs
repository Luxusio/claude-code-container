// A6: a computer without Git, Docker, Claude or Codex. Each is named with what helps, and the rest works.
import { strict as assert } from "node:assert";
import { task } from "./kit.mjs";

await task("A6","도구가 없을 때",async t => {
    const project = t.folder("가게",{files:{"읽어보기.md":"# 가게\n"}});
    t.settleClaude(project); t.settleCodex(project);
    const missing = ["git","docker","podman","claude","codex"];
    // A Mac without Apple's tools has a /usr/bin/git that only offers them. DAILY_GIT=offer: this is such a Mac.
    const offer = process.env.DAILY_GIT === "offer";
    t.without(...missing.filter(name => name !== "git" || !offer));
    await t.step("the terminal finds none of them, and ccc works",async () => {
        const terminal = t.terminal();
        for (const name of missing) if (name !== "git" || !offer) assert.notEqual((await terminal.run(t.windows ? `where.exe ${name}` : `command -v ${name}`)).code,0,name + " is still there");
        assert.equal((await terminal.run("ccc --version")).code,0);
        terminal.close();
    });
    const server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open} = await t.browser(), page = await open(server.url), dialog = page.locator("dialog[open]");
    await t.step("without Git the changes say how to get it",async () => {
        await page.getByRole("button",{name:/^변경/}).first().click();
        await page.getByRole("button",{name:"변경 기록 시작"}).click();
        await page.getByText("이 컴퓨터에 Git이 없습니다.").first().waitFor();
        await t.picture(page,"git");
        assert.equal(await page.getByText("CCC 내부 오류").count(),0);
    });
    await t.step("the main conversation says at once what is missing",async () => {
        const from = Date.now();
        await page.locator("textarea:visible").first().click();
        await page.keyboard.insertText("안녕"); await page.keyboard.press("Enter");
        await page.getByText("Docker가 설치되어 있지 않습니다.").waitFor();
        await t.picture(page,"main");
        assert.ok(Date.now() - from < 10000,"it took " + (Date.now() - from) + " ms");
    });
    const {newSession} = t.moves;
    for (const [tool,name] of [["claude","Claude Code"],["codex","Codex"]]) await t.also(`without ${name} its choice shows how to install it`,async () => {
        await newSession(page,"가게");
        await dialog.locator(`label:has(input[value="${tool}"])`).click();
        await dialog.getByRole("button",{name:name + " 설치"}).click();
        await page.getByRole("button",{name:"설치 시작"}).waitFor();
        await t.picture(page,"install-" + tool);
        await page.reload();
    });
    await t.step("a shell works all the same",async () => {
        await page.reload();
        await t.session(page,"가게","shell");
        await page.waitForTimeout(3000);
        await page.keyboard.type(t.windows ? "set /a 40+2" : "echo $((40+2))");
        await page.keyboard.press("Enter");
        await t.sees(page,"42");
        // The panel beside it still offers to begin.
        await page.getByRole("button",{name:"변경 기록 시작"}).waitFor();
        assert.equal(await page.getByText("최상위 폴더가 아닙니다").count(),0);
        await t.picture(page,"shell");
    });
    await t.step("the files of the project open",async () => {
        await page.getByRole("button",{name:/^파일/}).first().click();
        await page.getByText("읽어보기.md").first().waitFor();
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
