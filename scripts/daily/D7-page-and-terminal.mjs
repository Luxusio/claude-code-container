// D7: a container that the page has opened, stopped and removed from a terminal.
import { strict as assert } from "node:assert";
import { delay, task, until } from "./kit.mjs";
import { cleanUp, containers, engine } from "./containers.mjs";

await task("D7","화면에서 연 컨테이너를 터미널에서 멈추기",async t => {
    if (engine === "podman") return t.skip("all","the page works with Docker only, see D2");
    t.env.CCC_RUNTIME = engine;
    const project = t.folder("가게 shop",{git:true,files:{"mise.toml":"[tools]\n"}}), only = () => containers(t.home)[0];
    try {
        const server = await t.serve(project), {open} = await t.browser(), page = await open(server.url), terminal = t.terminal(project);
        await t.step("a shell in a container from the page",async () => {
            await t.session(page,"가게 shop","shell","docker");
            await page.locator(".term:visible").getByText(/\/project\/\S+\$/).filter({visible:true}).first().waitFor({timeout:90000});
        });
        await t.step("ccc stop names the one session that is open",async () => {
            const {text,code} = await terminal.run("ccc stop");
            assert.notEqual(code,0);
            assert.match(text,/A session of .* is still open/);
        });
        for (const command of ["stop","rm"]) await t.step("after its end ccc " + command + " goes on",async () => {
            if (command === "stop") {
                await page.locator(".term:visible").first().click();
                await page.keyboard.type("exit"); await page.keyboard.press("Enter");
                await delay(3000);
                assert.equal(only().state,"running");
            }
            const {text,code} = await terminal.run("ccc " + command,60000);
            assert.equal(code,0,text);
            if (command === "stop") assert.equal(only().state,"exited"); else assert.equal(only(),undefined);
            await t.picture(page,"after-" + command);
        });
        await t.step("the page can open a shell again",async () => {
            await t.session(page,"가게 shop","shell","docker");
            await until(() => only()?.state === "running","the new container",90000);
            await page.locator(".term:visible").getByText(/\/project\/\S+\$/).filter({visible:true}).first().waitFor({timeout:90000});
        });
        await server.stop();
    } finally { cleanUp(t.home); }
});
