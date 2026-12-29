// D2: Claude and Codex in a container, from the page. With Podman, which only a terminal can use, the page says so and works on this computer. DAILY_PROXY: a proxy that the tools in the container need to be installed.
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as claude from "../real-tests/fixtures/claude-model.mjs";
import * as codex from "../real-tests/fixtures/codex-model.mjs";
import { delay, task, until } from "./kit.mjs";
import { cleanUp, containers, engine, run } from "./containers.mjs";

await task("D2","컨테이너에서 Claude와 Codex",async t => {
    t.env.CCC_RUNTIME = engine;
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n","mise.toml":"[tools]\n"}});
    if (process.env.DAILY_PROXY) Object.assign(t.env,{HTTPS_PROXY:process.env.DAILY_PROXY,https_proxy:process.env.DAILY_PROXY,NO_PROXY:"localhost,127.0.0.1",no_proxy:"localhost,127.0.0.1"});
    try {
        const terminal = t.terminal(project);
        // The user has worked with both tools in containers before: they are signed in and trust the folder.
        await t.step("the container is there",async () => { const {code,text} = await terminal.run("ccc pwd",180000); assert.equal(code,0,text); });
        const folder = /\/project\/\S+/.exec(terminal.screen())[0], profile = join(t.home,".ccc/profiles/default");
        const json = path => { try { return JSON.parse(readFileSync(path,"utf8")); } catch { return {}; } };
        for (const name of ["claude","codex"]) mkdirSync(join(profile,name),{recursive:true});
        writeFileSync(join(profile,"claude.json"),JSON.stringify({...json(join(profile,"claude.json")),...claude.settled(folder)}));
        writeFileSync(join(profile,"claude/settings.json"),JSON.stringify({skipDangerousModePermissionPrompt:true}));
        writeFileSync(join(profile,"codex/config.toml"),codex.settings(t.models.codex.port,folder));
        let server = await t.step("ccc agent serve shows an address",() => t.serve(project));
        const {open} = await t.browser(), page = await open(server.url);
        const log = page.getByRole("log",{name:"대화"}), field = page.locator(".term:visible").getByLabel("세션에 할 말");
        const say = async text => { await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
        if (engine === "podman") {
            const why = /웹에서는 Docker 컨테이너만 쓸 수 있습니다\. 지금은 Podman이 선택돼 있습니다\.[^\n]*CCC_RUNTIME=docker/, words = () => page.evaluate(() => document.body.innerText);
            t.settleClaude(project);
            await t.step("ccc claude talks in a container of Podman, and the page shows it",async () => {
                terminal.enter("clear; ccc claude"); await terminal.sees(/bypass permissions on|for shortcuts/,120000); await delay(2000);
                terminal.type("안녕"); await delay(400); terminal.enter(); await terminal.sees("답: 안녕");
                await page.locator(".tree .project",{hasText:"가게 shop"}).click();
                await page.locator("main").getByText("안녕",{exact:true}).first().click(); await log.getByText("답: 안녕").first().waitFor(); await t.picture(page,"podman-1-from-terminal");
                assert.equal(containers(t.home).length,1);
            });
            await t.step("once it ended, the page cannot go on in Podman and says what to do",async () => {
                terminal.enter("/exit"); await until(() => containers(t.home)[0].state !== "running","the container stops",30000);
                await page.locator("small",{hasText:"이어갈 수 있음"}).waitFor();
                const more = page.getByPlaceholder("안녕에 말하기",{exact:true}); await more.click(); await page.keyboard.insertText("이어서"); await page.keyboard.press("Enter");
                await until(async () => why.test(await words()),"why and what to do"); await delay(500); await t.picture(page,"podman-2-go-on"); console.log(await words());
                for (let i = 0; i < 3 && await page.locator("dialog[open]").count(); i++) { await page.keyboard.press("Escape"); await delay(500); }
            });
            await t.step("a new session chose this computer, and says why a container cannot be chosen",async () => {
                const dialog = page.locator("dialog[open]");
                await t.moves.newSession(page,"가게 shop"); await dialog.getByText("웹에서는 Podman을 쓸 수 없어 이 컴퓨터를 골랐습니다.").waitFor(); await t.picture(page,"podman-3-new");
                await dialog.locator("button[type=submit]").click(); await dialog.waitFor({state:"detached"});
                await field.waitFor(); await say("여기서 하자"); await log.getByText("답: 여기서 하자").waitFor(); await t.picture(page,"podman-4-here");
            });
            await t.step("the server ends with Ctrl+C",() => server.stop());
            return;
        }
        for (const tool of ["claude","codex"]) {
            await t.step("a new " + tool + " session in the container is ready for words",async () => {
                await t.session(page,"가게 shop",tool,"docker");
                await page.waitForTimeout(1500);
                await t.picture(page,tool + "-starting");
                await field.waitFor({timeout:120000});
                await t.picture(page,tool + "-ready");
            });
            await t.step("an answer of " + tool + " appears once",async () => {
                await say("안녕");
                await log.getByText("답: 안녕").waitFor();
                assert.equal(await log.getByText("답: 안녕").count(),1);
            });
            await t.step(tool + " works in the project",async () => {
                await say("컨테이너에서 명령 하나 실행해 줘");
                const file = join(project,"made-by-" + tool);
                await until(() => existsSync(file),"the file of the command",20000);
                await t.picture(page,tool + "-command");
            });
        }
        await t.step("closing the page and opening it again keeps the talk",async () => {
            // The app is closed and opened again.
            if (t.app) { await server.stop(); server = await t.serve(project); } else await page.close();
            const again = await open(server.url);
            await again.waitForTimeout(1500);
            await t.picture(again,"again");
            await again.getByRole("log",{name:"대화"}).getByText("답: 안녕").first().waitFor();
        });
        await t.step("one container for all, and it is still there",async () => {
            assert.equal(containers(t.home).length,1);
            assert.equal(containers(t.home)[0].state,"running");
            console.log(run("exec",containers(t.home)[0].id,"ls","-la",folder));
        });
        await t.step("the server ends with Ctrl+C",() => server.stop());
    } finally { cleanUp(t.home); }
});
