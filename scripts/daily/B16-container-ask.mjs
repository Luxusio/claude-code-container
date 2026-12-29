// B16: the same request where the main conversation works in the container of the project. Needs a running Docker with the image of CCC, and Codex and agy in it.
import { spawnSync } from "node:child_process";
import { strict as assert } from "node:assert";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as claude from "../real-tests/fixtures/claude-model.mjs";
import * as codex from "../real-tests/fixtures/codex-model.mjs";
import { asked, models, woken, words } from "./asking.mjs";
import { cleanUp, engine } from "./containers.mjs";
import { task } from "./kit.mjs";

await task("B16","다른 AI의 의견을 컨테이너에서 부탁하기",async t => {
    const {status,stdout} = spawnSync(engine,["info","--format","{{.OSType}}"],{encoding:"utf8",windowsHide:true});
    if (engine !== "docker" || status !== 0 || !stdout.startsWith("linux")) return t.skip("all","no Docker with Linux containers on this computer");
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게 shop\n","mise.toml":"[tools]\n"}});
    t.settleClaude(project);
    try {
        const terminal = t.terminal(project);
        await t.step("the container is there",async () => { const {code,text} = await terminal.run("ccc pwd",180000); assert.equal(code,0,text); });
        const folder = /\/project\/\S+/.exec(terminal.screen())[0], profile = join(t.home,".ccc/profiles/default"), file = join(profile,"claude.json");
        const json = () => { try { return JSON.parse(readFileSync(file,"utf8")); } catch { return {}; } };
        for (const tool of ["claude","codex"]) mkdirSync(join(profile,tool),{recursive:true,mode:0o700});
        writeFileSync(file,JSON.stringify({...json(),...claude.settled(folder)}));
        writeFileSync(join(profile,"claude/settings.json"),JSON.stringify({skipDangerousModePermissionPrompt:true}));
        writeFileSync(join(profile,"codex/config.toml"),codex.settings(t.models.codex.port,folder),{mode:0o600});
        const server = await t.serve(project), {open} = await t.browser(), page = await open(server.url);
        const main = page.getByLabel("메인 대화",{exact:true}).first(), log = main.getByRole("log",{name:"대화"}), field = main.getByRole("textbox").first();
        await t.step("all three answer from inside of the container",async () => {
            await page.getByText("가게 shop").first().click(); await field.waitFor(); await field.click();
            await page.keyboard.insertText(words + " Codex랑 agy, 다른 Claude한테도 물어보고 정리해 줘"); await page.keyboard.press("Enter");
            await log.getByText("세 곳에 물었습니다.").waitFor({timeout:90000}); await t.picture(page,"c1-asked");
            await log.getByText("정리: Codex:").waitFor({timeout:90000}); await t.picture(page,"c2-together");
            const said = await log.getByText("정리: Codex:").innerText();
            assert.match(said,/Codex: 서버에 저장하세요\. .*Claude: 브라우저에 저장하는 편이 간단합니다\./s); assert.deepEqual([[...asked].sort(),woken],[["claude","codex"],["claude"]]);
            console.log("     " + said); assert.equal(t.git(project,"status","--porcelain"),"","nothing was written");
        });
        await server.stop();
    } finally { cleanUp(t.home); }
},models(["codex","antigravity","claude"],["claude","antigravity"]));
