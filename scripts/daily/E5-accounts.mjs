// E5: two accounts side by side with the real CLIs, the second one in a container, and `ccc profile`. Every login is made up.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { task, until } from "./kit.mjs";

const require = createRequire(import.meta.url), {pickFrom} = require("../real-tests/pick.cjs");
const docker = (...args) => { try { return execFileSync("docker",args,{encoding:"utf8",stdio:["ignore","pipe","ignore"],windowsHide:true}).trim(); } catch { return ""; } };
/** What is left in a home after a person signed in with both CLIs: tokens that no service has given. */
function signIn(claude, state, codex, name, ports) {
    for (const folder of [claude,codex]) mkdirSync(folder,{recursive:true});
    const json = file => existsSync(file) ? JSON.parse(readFileSync(file,"utf8")) : {}, settings = join(claude,"settings.json");
    writeFileSync(join(claude,".credentials.json"),JSON.stringify({claudeAiOauth:{accessToken:"made-up-claude-" + name,refreshToken:"made-up",expiresAt:Date.now() + 8.64e7,scopes:["user:inference","user:profile"],subscriptionType:"max"}}),{mode:0o600});
    writeFileSync(state,JSON.stringify({...json(state),oauthAccount:{accountUuid:"account-" + name,emailAddress:name + "@example.com",organizationUuid:"org-" + name}}));
    writeFileSync(settings,JSON.stringify({...json(settings),env:{ANTHROPIC_BASE_URL:"http://127.0.0.1:" + ports.claude,DISABLE_AUTOUPDATER:"1",CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:"1"}}));
    writeFileSync(join(codex,"auth.json"),JSON.stringify({OPENAI_API_KEY:"made-up-codex-" + name}),{mode:0o600});
    const file = join(codex,"config.toml"), text = existsSync(file) ? readFileSync(file,"utf8") : "";
    writeFileSync(file,text.replace('wire_api = "responses"','wire_api = "responses"\nrequires_openai_auth = true'));
}

await task("E5","계정 두 개",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}});
    const ports = {claude:t.models.claude.port,codex:t.models.codex.port};
    t.settleClaude(project); t.settleCodex(project);
    // This computer is signed in like that of a person, not with a key in its environment, which the kit has.
    for (const name of Object.keys(t.env)) if (name.startsWith("ANTHROPIC_")) delete t.env[name];
    const codexSettings = readFileSync(join(t.home,".codex/config.toml"),"utf8");
    signIn(join(t.home,".claude"),join(t.home,".claude.json"),join(t.home,".codex"),"home",ports);
    const server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open} = await t.browser(), page = await open(server.url), dialog = page.locator("dialog[open]");
    const shot = name => t.picture(page,name), section = id => t.settings(page,id);
    const field = page.locator(".term").getByLabel("세션에 할 말"), log = page.getByRole("log",{name:"대화"});
    const terminal = t.terminal(project);
    await t.step("ccc profile adds, lists and removes",async () => {
        const run = async (command, code, words) => {
            const r = await terminal.run(command);
            assert.equal(r.code,code,command + ": " + r.text);
            assert.match(r.text,words);
        };
        await run("ccc profile add work",0,/"work" created/);
        await run("ccc profile add work",1,/already exists/);
        await run("ccc profile add 회사",1,/Invalid profile name/);
        await run("ccc profile list",0,/work/);
        await run("ccc profile rm default",1,/cannot be removed/);
        await section("accounts");
        await page.locator(".acct > details > summary").click();
        await page.getByRole("heading",{name:"work",exact:true}).waitFor();
        await shot("accounts");
        terminal.enter("ccc profile rm work");
        await terminal.sees("Proceed? [y/N]");
        terminal.enter("n");
        await terminal.sees("Nothing was removed.");
        await run("ccc profile rm work --yes",0,/"work" removed/);
        await run("ccc profile rm work",1,/does not exist/);
    });
    const say = async (tool, words, key) => {
        const before = t.asked[tool].length;
        await field.click();
        await page.keyboard.insertText(words);
        await page.keyboard.press("Enter");
        await log.getByText("답: " + words).waitFor({timeout:60000});
        const keys = [...new Set(t.asked[tool].slice(before).map(a => a.key))];
        assert.deepEqual(keys,[`made-up-${tool}-${key}`],tool + " used " + keys);
        return page.evaluate(() => location.hash);
    };
    const profiles = async () => { await section("accounts"); const all = page.locator(".acct > details"); if (!await all.evaluate(d => d.open)) await all.locator("> summary").click(); };
    const work = page.locator(".acct section",{has:page.getByRole("heading",{name:"work",exact:true})}), folder = join(t.home,".ccc/profiles/work");
    const opened = {};
    await t.step("the sessions of this computer use its own account",async () => {
        for (const tool of ["claude","codex"]) {
            await t.session(page,"가게 shop",tool);
            opened[tool] = await say(tool,"집에서 " + tool,"home");
        }
        await section("accounts");
        await page.getByText("home@example.com").first().waitFor();
        await page.getByRole("button",{name:"계정 추가"}).click();
        await dialog.getByText("서비스").waitFor();
        await shot("account-add");
        await dialog.getByRole("button",{name:"취소"}).click();
    });
    if (!docker("image","ls","-q","ccc:latest")) t.skip("a second account","it lives in a container, and here is no Docker with the image of CCC");
    else await second().finally(() => {
        for (const id of docker("ps","-aq","--filter","volume=" + folder + "/claude").split("\n").filter(Boolean)) docker("rm","-f",id);
    });
    async function second() {
        await t.step("a second account gets a profile and a name",async () => {
            await profiles();
            await page.getByRole("button",{name:"프로필 만들기"}).click();
            await dialog.getByLabel("이름").fill("work");
            await dialog.getByRole("button",{name:"계속"}).click();
            await dialog.getByRole("button",{name:"만들기"}).click();
            await work.waitFor();
            await shot("profile-new");
            writeFileSync(join(folder,"claude.json"),JSON.stringify({hasCompletedOnboarding:true,theme:"light"}));
            mkdirSync(join(folder,"codex"),{recursive:true});
            writeFileSync(join(folder,"codex/config.toml"),codexSettings);
            signIn(join(folder,"claude"),join(folder,"claude.json"),join(folder,"codex"),"work",ports);
        });
        /** In a new container both CLIs ask once whether the folder is trusted, and Claude about running without questions. */
        const ready = () => until(async () => {
            if (await field.isVisible()) return true;
            const text = await t.screen(page);
            if (!/trust|Yes, I accept/i.test(text)) return false;
            await page.locator(".term-screen:not([hidden]) .xterm-helper-textarea").focus();
            // The answer that leads on is not always the first one.
            await page.keyboard.press(/Yes/.test(text) && !/[❯›>] (\d\. )?Yes/.test(text) ? "ArrowDown" : "Enter");
            await page.waitForTimeout(1000);
        },"the CLI takes words",180000);
        await t.step("sessions of both accounts side by side never mix them",async () => {
            page.setDefaultTimeout(180000);
            const {newSession} = require("../real-tests/page-moves.cjs"), {choose} = require("../real-tests/web-support.cjs");
            for (const tool of ["claude","codex"]) {
                await newSession(page,"가게 shop");
                await choose(page,{runtime:tool,environment:"docker",profile:"work"});
                await shot("new-session-" + tool);
                await dialog.locator("button[type=submit]").click();
                await dialog.waitFor({state:"detached"});
                await ready();
                await shot("docker-" + tool);
                opened["work-" + tool] = await say(tool,"회사에서 " + tool,"work");
            }
            // Back to the first ones, and to the second again: every session stays with its account.
            for (const [name,key] of [["claude","home"],["work-claude","work"],["codex","home"],["work-codex","work"]]) {
                await page.evaluate(h => { location.hash = h; },opened[name]);
                await log.getByText("에서 " + name.split("-").at(-1)).first().waitFor();
                await say(name.split("-").at(-1),"다시 " + name,key);
            }
        });
        page.setDefaultTimeout(20000);
        await t.step("the account gets a name, another name, and none again while its sessions run",async () => {
            await profiles();
            await work.getByRole("button",{name:"계정 연결"}).click();
            await dialog.getByLabel("계정 별칭").fill("회사");
            await dialog.getByRole("button",{name:"계속"}).click();
            await dialog.locator(".acct-preview").waitFor();
            await shot("account-name");
            await dialog.getByRole("button",{name:"적용"}).click();
            await page.getByRole("button",{name:"회사 계정 메뉴"}).click();
            await page.getByRole("menuitem",{name:"이름 변경"}).click();
            await dialog.getByLabel("계정 별칭").fill("우리 회사의 아주 긴 이름을 가진 Claude 계정");
            await dialog.getByRole("button",{name:"저장"}).click();
            await work.getByText("우리 회사의 아주 긴 이름을 가진 Claude 계정").waitFor();
            await dialog.waitFor({state:"detached"});
            await shot("account-renamed");
            await work.getByRole("button",{name:/^우리 회사.* 메뉴$/}).click();
            await page.getByRole("menuitem",{name:"연결 해제"}).click();
            await dialog.locator(".acct-preview").waitFor();
            await shot("account-disconnect");
            await dialog.getByRole("button",{name:"연결 해제"}).click();
            await work.locator(".acct-item b",{hasText:"우리 회사"}).waitFor({state:"detached"});
            await page.evaluate(h => { location.hash = h; },opened["work-claude"]);
            await log.getByText("에서 claude").first().waitFor();
            await say("claude","이름을 뺀 뒤","work");
        });
        await t.step("a profile with open sessions is not removed, afterwards it is",async () => {
            const remove = words => until(async () => { const r = await terminal.run("ccc profile rm work --yes"); return words.test(r.text) && r; },"ccc profile rm says " + words,60000);
            await remove(/2 session\(s\) still use profile "work"\. Nothing was removed/);
            assert(existsSync(folder));
            for (const name of ["work-claude","work-codex"]) {
                await page.evaluate(h => { location.hash = h; },opened[name]);
                await log.getByText("회사에서 " + name.slice(5)).first().waitFor();
                await page.locator(".tools > [data-action=more]").click();
                await page.locator("#more [data-action=close]").click();
            }
            // The page keeps the container that it prepared. No session is to be seen then, so the command has to say where it ends.
            await remove(/Profile "work" is still in use[^]*실행 환경/);
            await section("environments");
            await pickFrom(page.locator('.environments [data-key="profile"]'),"work");
            await page.locator('.environments [data-key="stop"]').waitFor();
            await shot("container-of-work");
            await page.locator('.environments [data-key="stop"]').click();
            await dialog.locator("button[type=submit]").click();
            await dialog.waitFor({state:"detached"});
            await remove(/"work" removed/);
            assert.equal(existsSync(folder),false);
            await profiles();
            await work.waitFor({state:"detached"});
            await page.getByText("work@example.com").waitFor({state:"detached"});
            await shot("account-removed");
            await page.evaluate(h => { location.hash = h; },opened.claude);
            await log.getByText("집에서 claude").first().waitFor();
            await say("claude","집은 그대로","home");
        });
    }
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
