// E4: a plugin is added, used by a Claude session, turned off and removed. Then two accounts of Claude on one computer.
import { strict as assert } from "node:assert";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { task, until } from "./kit.mjs";

const example = join(dirname(fileURLToPath(import.meta.url)),"../../packages/plugin-sdk/example");

await task("E4","플러그인과 계정",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}}), work = t.folder("플러그인 작업"), notes = join(work,"내 메모");
    cpSync(example,notes,{recursive:true});
    t.settleClaude(project);
    // Which account this computer is signed in to. There is no login behind it: the model is a stand-in.
    const settings = join(t.home,".claude.json");
    const signedIn = (account, emailAddress) => writeFileSync(settings,JSON.stringify({...JSON.parse(readFileSync(settings,"utf8")),oauthAccount:{accountUuid:account,organizationUuid:"stand-in",emailAddress}}));
    signedIn("first","hong@example.com");
    const server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open} = await t.browser(), page = await open(server.url);
    const dialog = page.locator("dialog[open]"), card = page.locator('.plugin-card[data-id="notes"]'), field = page.locator(".term").getByLabel("세션에 할 말");
    const log = page.getByRole("log",{name:"대화"}), press = (name, where = page) => where.getByRole("button",{name,exact:true}).click();
    const say = async text => { await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    async function section(name) { await page.locator("#settings").click(); await page.locator(".sections").getByText(name,{exact:true}).click(); }
    async function talk(text) { await t.session(page,"가게 shop","claude"); await field.waitFor(); await say(text); await log.getByText("답: " + text).waitFor(); }

    await t.step("a wrong folder is refused with a reason",async () => {
        await section("플러그인");
        await press("플러그인 추가");
        await dialog.getByRole("tab",{name:"폴더"}).click();
        await dialog.getByLabel("폴더의 전체 경로").fill(join(work,"없음"));
        await press("추가",dialog);
        await dialog.getByText(/없습니다/).waitFor();
        await t.picture(page,"wrong-folder");
    });
    await t.step("a plugin is added and says what it can do before it runs",async () => {
        await dialog.getByLabel("폴더의 전체 경로").fill(notes);
        await press("추가",dialog);
        await card.getByText("켜기 전에 확인하세요").waitFor();
        await page.waitForTimeout(500);
        await t.picture(page,"review");
    });
    await t.step("it is turned on for the project",async () => {
        await card.getByText("모든 프로젝트",{exact:true}).click();
        await press("확인하고 켜기",card);
        await card.getByText("사용 중",{exact:true}).waitFor();
        await t.picture(page,"on");
    });
    await t.step("a new Claude session has its skill and its tools",async () => {
        await talk("거기 있니");
        assert(t.models.claude.knows("notes_add"),"the tool");
        assert(t.models.claude.knows("Save and read short notes"),"the skill");
        await t.picture(page,"session-with");
    });
    await t.step("turned off, the next session has neither",async () => {
        await section("플러그인");
        await press("끄기",card);
        await card.getByText("꺼짐",{exact:true}).waitFor();
        await t.picture(page,"off");
        await talk("아직 있니");
        assert(!t.models.claude.knows("notes_add")); assert(!t.models.claude.knows("Save and read short notes"));
    });
    await t.step("removed, it is gone from the list and its folder stays",async () => {
        await section("플러그인");
        await press("제거",card);
        await dialog.waitFor();
        await page.waitForTimeout(400);
        await t.picture(page,"remove");
        await press("제거",dialog);
        await card.waitFor({state:"detached"});
        assert(existsSync(join(notes,"plugin.json")));
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
    // With a key in the environment, as the model needs it, there is no login of this computer. So once more without, and without Docker.
    const again = await t.serve(project,{env:{ANTHROPIC_API_KEY:"",ANTHROPIC_BASE_URL:"",DOCKER_HOST:"tcp://127.0.0.1:1"}}), next = await open(again.url), advanced = next.locator(".acct > details > summary");
    const accounts = async () => { await next.locator("#settings").click(); await next.locator(".sections").getByText("계정",{exact:true}).click(); };
    await t.step("the account of this computer is in the list",async () => {
        await accounts();
        await next.getByText("hong@example.com").first().waitFor();
        await t.picture(next,"account-one");
    });
    await t.step("after another login only the new account is there",async () => {
        signedIn("second","kim@example.com");
        await next.locator(".sections").getByText("일반",{exact:true}).click(); await accounts();
        await next.getByText("kim@example.com").first().waitFor();
        assert.equal(await next.getByText("hong@example.com").count(),0);
        await t.picture(next,"account-two");
    });
    await t.step("a profile keeps another login apart",async () => {
        await advanced.click();
        await press("프로필 만들기",next);
        const box = next.locator("dialog[open]");
        await box.getByLabel("이름").fill("company");
        await press("계속",box);
        await box.locator(".acct-preview").waitFor();
        await next.waitForTimeout(400);
        await t.picture(next,"profile-new");
        await press("만들기",box);
        const own = next.locator(".acct section",{has:next.getByRole("heading",{name:"company",exact:true})});
        await own.getByText("아직 로그인하지 않았습니다.").waitFor();
        // Another account of Claude that signed in in there. CCC only looks whether the file of the login is there.
        const folder = join(t.home,".ccc/profiles/company");
        mkdirSync(join(folder,"claude"),{recursive:true});
        writeFileSync(join(folder,"claude/.credentials.json"),"{}",{mode:0o600});
        writeFileSync(join(folder,"claude.json"),JSON.stringify({oauthAccount:{accountUuid:"third",organizationUuid:"stand-in",emailAddress:"lee@example.com"}}),{mode:0o600});
        await next.reload();
        await next.getByText("lee@example.com").first().waitFor();
        await next.getByText("kim@example.com").first().waitFor();
        await advanced.click().catch(() => undefined);
        await next.waitForTimeout(400);
        await t.picture(next,"accounts-apart");
    });
    await t.step("adding an account without Docker says what to do, and opens Claude on this computer",async () => {
        const box = next.locator("dialog[open]");
        await press("계정 추가",next);
        await press("로그인 화면 열기",box);
        await box.getByText(/Docker가 (꺼져 있거나|설치되어 있지 않습니다)/).waitFor();
        await t.picture(next,"account-no-docker");
        await press("이 컴퓨터에서 실행",box);
        await press("로그인 화면 열기",box);
        await box.waitFor({state:"detached"});
        // It takes commands only in its terminal.
        await t.sees(next,"Claude Code");
        await next.locator(".term-screen:visible").click();
        await next.keyboard.type("/login");
        await next.waitForTimeout(500);
        await next.keyboard.press("Enter");
        await t.sees(next,"Select login method");
        await t.picture(next,"account-login");
    });
    await t.step("the server ends again",() => again.stop());
});
