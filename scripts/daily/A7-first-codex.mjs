// A7: Codex is opened in a folder it does not know, which has a hook. A newer version of it is out. CCC explains in Korean what Codex asks, and decides nothing.
import { strict as assert } from "node:assert";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { delay, task, until, windows } from "./kit.mjs";

await task("A7","Codex를 처음 열기",async t => {
    const project = t.folder("가게 shop",{git:true,files:{".codex/hooks.json":JSON.stringify({hooks:{Stop:[{hooks:[{type:"command",command:"echo hi"}]}]}})}});
    t.settleCodex();
    const config = join(t.home,".codex/config.toml"), trusted = () => readFileSync(config,"utf8").includes("trust_level");
    writeFileSync(config,readFileSync(config,"utf8").replace(/check_for_update.*\n/,""));
    mkdirSync(join(t.home,".codex"),{recursive:true}); writeFileSync(join(t.home,".codex/version.json"),JSON.stringify({latest_version:"99.0.0",last_checked_at:new Date().toISOString()}));
    const server = await t.serve(project), {open} = await t.browser(), page = await open(server.url);
    const screen = page.locator('[data-panel="session"] .term-screen:not([hidden])'), field = page.locator(".term").getByLabel("세션에 할 말");
    const folder = page.getByText("Codex가 이 폴더를 믿어도 되는지 묻습니다"), sandbox = page.getByText("Codex가 이 컴퓨터를 어떻게 보호할지 묻습니다"), hooks = page.getByText("Codex가 훅을 실행해도 되는지 묻습니다");
    const press = async key => { await delay(700); await screen.click({position:{x:300,y:20}}); await page.keyboard.press(key); };
    await t.step("the first question is about the folder, not about an update, and is explained",async () => {
        await t.session(page,"가게 shop","codex"); await folder.waitFor(); await delay(300); await t.picture(page,"folder");
        assert.match(await t.screen(page),/Trust this folder\?/);
    });
    await t.step("a folder that is not trusted stays so",async () => { await press("Control+c"); await folder.waitFor({state:"hidden"}); assert.equal(trusted(),false); await t.picture(page,"left"); });
    await t.step("a trusted one leads to the question about its hooks",async () => {
        await t.session(page,"가게 shop","codex"); await folder.waitFor(); await press("Enter");
        // Windows only, once: Codex asks for a sandbox after its first question about the hooks. Without one it would ask before every change of a file.
        if (windows) {
            await hooks.waitFor(); await press("3"); await sandbox.waitFor(); await delay(300); await t.picture(page,"sandbox"); await press("2"); await press("Enter");
            await until(() => /^sandbox = "unelevated"/m.test(readFileSync(config,"utf8")),"Codex keeps the answer"); await sandbox.waitFor({state:"hidden"});
        }
        await hooks.waitFor(); await delay(300); await t.picture(page,"hooks");
        assert.equal(trusted(),true);
    });
    await t.step("the user can look at the hooks first and go on to the conversation",async () => {
        await press("1"); await until(async () => (await t.screen(page)).includes("Lifecycle hooks"),"the hooks",10000); await hooks.waitFor({state:"hidden"}); await delay(1500); await t.picture(page,"list");
        assert.ok(await screen.isVisible(),"the list stays on the screen");
        await press("Escape"); await page.getByRole("button",{name:"대화로 보기"}).click(); await field.waitFor();
    });
    await t.step("without the hooks the conversation begins by itself",async () => {
        await t.session(page,"가게 shop","codex"); await hooks.waitFor();
        // The explanation is clicked first, and the key that it names still works.
        await delay(700); await hooks.click(); await page.keyboard.press("3"); await field.waitFor();
        await field.click(); await page.keyboard.insertText("안녕하세요"); await page.keyboard.press("Enter");
        await page.getByRole("log",{name:"대화"}).getByText("답: 안녕하세요").waitFor(); await t.picture(page,"talk");
    });
});
