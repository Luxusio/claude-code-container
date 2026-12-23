// Real CCC server, plugin process and Chromium. The user adds the plugin that comes with CCC, without a path.
// Run: PW=<playwright-core> BIN=<chromium> node scripts/real-tests/plugin-shipped.mjs [screenshot folder]
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
const { sandbox } = createRequire(import.meta.url)("./web-support.cjs");

await sandbox(async t => {
    const server = await t.serve(t.folder("shop-api")), {browser} = await t.browser();
    const page = await t.page(await browser.newContext({viewport:{width:1440,height:900},deviceScaleFactor:Number(process.env.SCALE ?? 1)}),server.url + "#v/plugins");
    const dialog = page.locator("dialog"), card = page.locator(".plugin-card").filter({hasText:"Slack"});
    const shot = async name => { if (process.argv[2]) await page.screenshot({path:join(process.argv[2],name + ".png")}); };
    await page.getByRole("button",{name:"플러그인 추가"}).click();
    await dialog.getByRole("heading",{name:"Slack"}).waitFor();
    await shot("shipped-add");
    await dialog.getByRole("button",{name:"추가",exact:true}).click();
    await dialog.waitFor({state:"detached"});
    await card.getByRole("checkbox",{name:"모든 프로젝트"}).check();
    await shot("shipped-review");
    await card.getByRole("button",{name:"확인하고 켜기"}).click();
    await card.getByText("사용 중",{exact:true}).first().waitFor();
    await shot("shipped-on");
    assert.deepEqual((await server.api("pluginList")).shipped,[]);
    await page.getByRole("button",{name:"플러그인 추가"}).click();
    await dialog.locator("[name=path]").waitFor();
    assert.equal(await dialog.getByRole("tab",{name:"CCC 제공"}).count(),0,"it is not offered twice");
    console.log("PASS the Slack plugin is added without a path and then runs");
});
