// The accounts panel of the built page in real Chromium: a settings file of the home folder that cannot be read is
// named as such, and neither it nor the settings of the profile are changed.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/account-facts.cjs [screenshot folder]
const assert = require("node:assert/strict");
const { mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, section } = require("./web-support.cjs");

const shots = process.argv[2];
void sandbox(async t => {
    const root = t.folder("app"), folder = join(t.home,".ccc/profiles/work"), shared = join(t.home,".claude.json"), own = join(folder,"claude.json");
    mkdirSync(folder,{recursive:true,mode:0o700});
    writeFileSync(own,JSON.stringify({mcpServers:{mine:{url:"http://127.0.0.1:1"}}}),{mode:0o600});
    const {url} = await t.serve(root), {browser} = await t.browser();
    const page = await t.page(await browser.newContext({viewport:{width:1280,height:900}}),url);
    const before = readFileSync(own,"utf8"), damaged = '{"mcpServers":{"home":';
    writeFileSync(shared,damaged);
    await page.locator("#settings").click();
    await section(page,"accounts");
    await page.locator(".acct > details > summary").click();
    const separate = async () => {
        await page.getByRole("button",{name:"work 프로필 메뉴"}).click();
        await page.getByRole("menuitem",{name:"설정 분리"}).click();
    };
    await separate();
    await page.getByText("홈 폴더의 .claude.json 파일을 읽을 수 없어").first().waitFor();
    if (shots) await page.screenshot({path:join(shots,"damaged-settings.png")});
    assert.deepEqual([readFileSync(shared,"utf8"),readFileSync(own,"utf8")],[damaged,before]);
    assert.deepEqual(t.problems,[]);
    console.log("ok a damaged settings file is named, nothing is changed");
});
