// D10: Docker ends while a talk and a shell are open in a container on the page, and comes back. DAILY_SWITCH: see D6.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as claude from "../real-tests/fixtures/claude-model.mjs";
import { cleanUp, containers, engine } from "./containers.mjs";
import { delay, task, until } from "./kit.mjs";

await task("D10","화면을 켜 둔 채 Docker가 꺼졌다 켜질 때",async t => {
    if (engine === "podman") return t.skip("all","the page works with Docker only, see D2");
    t.env.CCC_RUNTIME = engine;
    const program = process.env.DAILY_SWITCH;
    if (!program) return void t.skip("all","nobody may turn Docker off here (DAILY_SWITCH)");
    if (process.env.DAILY_PROXY) Object.assign(t.env,{HTTPS_PROXY:process.env.DAILY_PROXY,https_proxy:process.env.DAILY_PROXY,NO_PROXY:"localhost,127.0.0.1",no_proxy:"localhost,127.0.0.1"});
    const project = t.folder("가게 shop",{git:true,files:{"mise.toml":"[tools]\n"}}), turn = way => execFileSync(program,[way],{stdio:"inherit",timeout:120000});
    let isOff = false;
    try {
        const terminal = t.terminal(project);
        await t.step("the container is there",async () => { const {code,text} = await terminal.run("ccc pwd",180000); assert.equal(code,0,text); });
        const folder = /\/project\/\S+/.exec(terminal.screen())[0], profile = join(t.home,".ccc/profiles/default"), file = join(profile,"claude.json");
        mkdirSync(join(profile,"claude"),{recursive:true});
        let known = {}; try { known = JSON.parse(readFileSync(file,"utf8")); } catch { /* none yet */ }
        writeFileSync(file,JSON.stringify({...known,...claude.settled(folder)}));
        writeFileSync(join(profile,"claude/settings.json"),JSON.stringify({skipDangerousModePermissionPrompt:true}));
        const server = await t.serve(project), page = await (await t.browser()).open(server.url);
        const field = page.locator(".term:visible").getByLabel("세션에 할 말"), log = page.getByRole("log",{name:"대화"}).filter({visible:true}).first();
        const say = async text => { await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
        const words = async () => (await page.evaluate(() => document.body.innerText)).replace(/\n{2,}/g,"\n");
        let its;
        await t.step("a talk with Claude in the container",async () => {
            await t.session(page,"가게 shop","claude","docker"); await field.waitFor({timeout:120000}); await say("안녕"); await log.getByText("답: 안녕").waitFor(); its = await page.evaluate(() => location.hash); await t.picture(page,"1-talk");
        });
        await t.step("Docker ends: the page says that the session ended, and the words stay",async () => {
            await field.click(); await page.keyboard.insertText("쓰다 만 말"); await delay(700);
            turn("off"); isOff = true;
            await page.getByRole("button",{name:/이어가기/}).filter({visible:true}).first().waitFor({timeout:30000}); await delay(1500); await t.picture(page,"2-off");
            await log.getByText("답: 안녕").waitFor(); assert.equal(await field.inputValue(),"쓰다 만 말"); console.log("--- off\n" + await words());
        });
        await t.step("going on while Docker is off names what to do",async () => {
            await page.getByRole("button",{name:/이어가기/}).filter({visible:true}).first().click();
            await until(async () => /Docker[^\n]*(?:켜|실행|시작|응답)/.test(await words()),"what to do about Docker",40000); await delay(500); await t.picture(page,"3-tried"); console.log("--- tried\n" + await words());
        });
        await t.step("with Docker again the talk goes on, once",async () => {
            turn("on"); isOff = false; await delay(3000);
            for (let i = 0; i < 3 && await page.locator("dialog[open]").count(); i++) { await page.keyboard.press("Escape"); await delay(500); }
            await t.picture(page,"4-on");
            // One press: the page starts the stopped container itself, as for a new session, and shows the new session.
            const again = page.getByRole("button",{name:/이어가기/}).filter({visible:true}).first(), refused = page.getByText("컨테이너가 실행 중이 아닙니다").filter({visible:true}).first();
            await again.click();
            await until(async () => await refused.count() || await page.evaluate(() => location.hash) !== its && await field.isVisible(),"the talk in its new session",120000);
            await delay(1500); await t.picture(page,"5-again"); assert.equal(await refused.count(),0,"The page leaves it to the user to start the container.");
            assert.equal(await field.inputValue(),"쓰다 만 말"); const off = page.getByText("플러그인이 꺼져 있거나").filter({visible:true}), began = Date.now();
            // Claude still starts. A page that calls its plugin off by then misleads, but the words wait.
            console.log("said while Claude starts: " + (await off.count() ? "the plugin is off" : "nothing")); await until(async () => !await off.count(),"Claude to listen",60000); console.log("it listens after " + (Date.now() - began) + " ms"); await delay(500);
            await field.fill("다시 왔어"); await field.press("Enter"); await log.getByText("답: 다시 왔어").waitFor(); assert.equal(await log.getByText("답: 안녕",{exact:true}).count(),1); await t.picture(page,"6-goes-on");
            assert.equal(containers(t.home).filter(c => c.state === "running").length,1);
        });
        await t.step("the server ends",() => server.stop({all:true}));
    } finally { if (isOff) turn("on"); cleanUp(t.home); }
});
