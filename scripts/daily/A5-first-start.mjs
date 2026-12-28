// A5: the first start with an empty home, up to the first words to a Claude that was never used here.
import { strict as assert } from "node:assert";
import { task } from "./kit.mjs";

await task("A5","처음 켜기",async t => {
    t.folder("문서"); t.folder("내 가게");
    const server = await t.step("ccc agent serve shows an address",() => t.serve());
    const {open} = await t.browser();
    let page;
    await t.step("the first screen is there at once and asks for a folder",async () => {
        const from = Date.now();
        page = await open(server.url);
        await page.getByRole("heading",{name:"어느 폴더에서 일할까요?"}).waitFor();
        await page.getByRole("button",{name:"내 가게"}).waitFor();
        assert.ok(Date.now() - from < 5000,"it took " + (Date.now() - from) + " ms");
        await t.picture(page,"first");
    });
    await t.step("a click on a folder and one on the button make the first project",async () => {
        await page.getByRole("button",{name:"내 가게"}).click();
        await page.getByRole("button",{name:"내 가게에서 시작"}).click();
        await page.locator(".tree .project").filter({hasText:"내 가게"}).waitFor();
        // Nothing stands between the folder and its main conversation.
        await page.getByPlaceholder("내 가게에 말하기").or(page.getByLabel("내 가게에 말하기")).first().waitFor();
        assert.equal(await page.locator("dialog[open]").count(),0);
        await t.picture(page,"project");
    });
    await t.step("a Claude that was never used shows its own first questions",async () => {
        await t.session(page,"내 가게","claude");
        await t.sees(page,"Let's get started",undefined,10000);
        await t.picture(page,"claude");
    });
    await t.step("the page says the same after a reload",async () => {
        await page.reload();
        await page.locator(".tree .project").filter({hasText:"내 가게"}).waitFor();
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
