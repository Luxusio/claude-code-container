// A8: first words to a Claude and a Codex that were never used, from the home folder and from a project folder. Docker is off, and nobody has used Claude or Codex yet.
import { strict as assert } from "node:assert";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { delay, task } from "./kit.mjs";

await task("A8","처음 쓰는 Claude와 Codex에 말하기",async t => {
    // Like Docker Desktop that nobody has started: the command is there, and nothing answers.
    t.env.DOCKER_HOST = "tcp://127.0.0.1:9";
    const shop = t.folder(join("문서","내 가게"),{files:{"읽어보기.md":"# 가게\n"}}), {open} = await t.browser();
    const field = (page, name) => page.getByPlaceholder(name + "에 말하기"), log = page => page.getByRole("log",{name:"대화"}).first();
    /** The questions of a Claude that was never used, answered with the keyboard in the terminal of the page. */
    async function answerClaude(page, name) {
        // Claude does not hear a key in the first moment of a question. Nobody has read it by then.
        const sees = async text => { await t.sees(page,text,undefined,10000); await delay(700); }, press = async (...keys) => { for (const key of keys) await page.keyboard.press(key); };
        await sees("Choose the text style");
        await t.picture(page,name + "-theme");
        await page.locator(".term-screen:not([hidden])").click();
        await press("Enter");
        await sees("Do you want to use this API key?");
        await press("ArrowUp","Enter");
        await sees("Press Enter to continue");
        await press("Enter");
        await sees("Trust this folder?");
        await t.picture(page,name + "-trust");
        await press("ArrowDown","Enter");
    }

    const first = await t.step("from the home folder: the terminal says what to do",async () => {
        const server = await t.serve();
        await server.terminal.sees("Run ccc agent serve in a project folder to add it.");
        return server;
    });
    const page = await open(first.url);
    await t.step("the first screen asks for a folder",async () => {
        await page.getByRole("heading",{name:"어느 폴더에서 일할까요?"}).waitFor({timeout:10000});
        await page.getByRole("button",{name:"문서"}).waitFor();
        assert.equal(await page.getByRole("button",{name:"폴더를 고르세요"}).getAttribute("aria-disabled"),"true");
        await t.picture(page,"home");
    });
    await t.step("the folder is found with the mouse, also after a wrong turn",async () => {
        for (const name of ["문서","내 가게"]) await page.getByRole("button",{name,exact:true}).click();
        await page.getByRole("button",{name:"내 가게에서 시작"}).waitFor();
        await page.getByRole("button",{name:"상위 폴더"}).click();
        await page.getByRole("button",{name:"문서에서 시작"}).waitFor();
        await page.getByRole("button",{name:"내 가게",exact:true}).click();
        await page.getByRole("button",{name:"내 가게에서 시작"}).dblclick();
        await field(page,"내 가게").waitFor();
        assert.equal(await page.locator(".tree .project").count(),1);
    });
    await t.step("a new Claude session shows its first questions at once, and talks after them",async () => {
        await page.getByRole("button",{name:"새 스레드"}).first().click();
        await page.locator("dialog[open]").getByText("이 컴퓨터를 골랐습니다").waitFor({timeout:10000});
        await t.picture(page,"first-session");
        await page.locator("dialog[open] button[type=submit]").click();
        await answerClaude(page,"session");
        const say = page.locator(".term").getByLabel("세션에 할 말");
        await say.waitFor();
        await t.picture(page,"after-questions");
        await say.fill("안녕");
        await page.keyboard.press("Enter");
        await page.locator(".term").getByText("답: 안녕").waitFor();
    });
    await t.step("a Codex that does not know the folder talks there too",async () => {
        // With a rule for approvals in its settings it may not ask what a new user is asked. Codex 0.180 asks nothing about the folder.
        const settings = join(t.home,".codex","config.toml");
        writeFileSync(settings,readFileSync(settings,"utf8").replace(/^approval_policy.*\n/m,""));
        await t.session(page,"내 가게","codex");
        const say = page.locator(".term").getByLabel("세션에 할 말");
        await say.waitFor();
        await say.fill("안녕 코덱스");
        await page.keyboard.press("Enter");
        await page.locator(".term").getByText("답: 안녕 코덱스").waitFor();
        await t.picture(page,"codex");
    });
    await t.step("the server ends with Ctrl+C",() => first.stop());

    // Another person, whose home is empty too.
    const home = join(t.home,"h2"), folder = join(home,"내 일"), windows = t.windows ? {USERPROFILE:home,APPDATA:join(home,"AppData","Roaming"),LOCALAPPDATA:join(home,"AppData","Local"),CODEX_HOME:join(home,".codex")} : {};
    for (const path of [folder,...Object.values(windows)]) mkdirSync(path,{recursive:true});
    const second = await t.step("from a project folder: the project is there",() => t.serve(folder,{env:{HOME:home,...windows}}));
    const other = await open(second.url);
    await t.step("words are not lost while Docker is off, and the page says within 10 seconds what to do",async () => {
        await field(other,"내 일").click();
        await t.picture(other,"project");
        await other.keyboard.insertText("안녕 반가워");
        await other.keyboard.press("Enter");
        await log(other).getByText("안녕 반가워").waitFor({timeout:1000});
        await other.getByRole("button",{name:"이 컴퓨터에서 실행"}).waitFor({timeout:10000});
        await other.getByText("아직 보내지 않았습니다").waitFor();
        await t.picture(other,"docker-off");
    });
    await t.step("this computer is chosen, and the words are on their way",async () => {
        await other.getByRole("button",{name:"이 컴퓨터에서 실행"}).click();
        await other.getByRole("button",{name:"보내지 않기"}).waitFor({state:"detached"});
        assert.equal(await other.getByText("아직 보내지 않았습니다").count(),0,"nothing is left to choose");
    });
    await t.step("the conversation leads to the questions of Claude, and the words arrive once after them",async () => {
        await other.getByText("시작하기 전에 답할 것이 있습니다").waitFor({timeout:20000});
        await t.picture(other,"asks-first");
        await other.getByRole("button",{name:"터미널에서 답하기"}).click();
        await answerClaude(other,"main");
        await other.locator(".tree .project").click();
        await log(other).getByText("답: 안녕 반가워").waitFor();
        assert.equal(await log(other).getByText("안녕 반가워",{exact:true}).count(),1);
        await t.picture(other,"answered");
    });
    await t.step("a Codex without a login shows the way to sign in",async () => {
        await t.session(other,"내 일","codex");
        await t.sees(other,"Sign in with ChatGPT",undefined,10000);
        await t.picture(other,"codex-login");
    });
    await t.step("words for that Codex wait, and the conversation leads to the login",async () => {
        await other.locator(".tree .project").click();
        await other.locator(".thread-main .ui-select").click();
        await other.locator('.ui-menu[role="listbox"]:popover-open').getByRole("option",{name:"Codex"}).click();
        await field(other,"내 일").fill("코덱스야 안녕");
        await other.keyboard.press("Enter");
        // A new main conversation begins, so the place is asked about once more.
        await other.getByRole("button",{name:"이 컴퓨터에서 실행"}).click();
        await other.getByText("시작하기 전에 답할 것이 있습니다").waitFor({timeout:20000});
        assert.equal(await log(other).getByText("코덱스야 안녕",{exact:true}).count(),1);
        await t.picture(other,"codex-asks-first");
        await other.getByRole("button",{name:"터미널에서 답하기"}).click();
        await t.sees(other,"Sign in with ChatGPT",undefined,10000);
    });
    await t.step("the second server ends too",() => second.stop());
    await t.step("nothing was put into the folders",() => { assert.deepEqual([readdirSync(shop),readdirSync(folder)],[["읽어보기.md"],[]]); });
});
