// G59: Claude asks something of its own before it takes the words of somebody who does not read English. The conversation names the question, and beside the terminal stands what each answer
// means and which key gives it: the first start, the automatic mode, the mode without questions, the login, the limit of the week. For a question that CCC does not know the general words stay.
import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { delay, task, until } from "./kit.mjs";

let claudeSays;
await task("G59","Claude가 먼저 묻는 것에 답하기",async t => {
    t.env.DOCKER_HOST = "tcp://127.0.0.1:9";
    const names = ["첫날","자동","묻지 않기","로그인","모르는 물음","한도"], [first,auto,bypass,login,unknown,limit] = names.map(name => t.folder(name,{files:{"읽어보기.md":"# 일\n"}}));
    writeFileSync(join(unknown,".mcp.json"),JSON.stringify({mcpServers:{one:{command:"true"},two:{command:"true"}}}));
    const {open} = await t.browser(), state = join(t.home,".claude.json"), settings = join(t.home,".claude/settings.json"), json = f => JSON.parse(readFileSync(f,"utf8")), general = "시작하기 전에 답할 것이 있습니다";
    /** Claude does not hear a key in the first moment of a question. */
    const press = async (page, ...keys) => { await delay(700); for (const key of keys) { await page.keyboard.press(key); await delay(150); } };
    const card = page => page.locator(".term .opening:not([hidden])"), status = page => page.locator(".talk-status").filter({visible:true}).first();
    /** The card is in sight, and covers no line of the list that it is about. */
    const explains = async (page, title, ...lines) => {
        await card(page).getByText(title,{exact:true}).waitFor({timeout:10000}); for (const line of lines) await card(page).getByText(line).waitFor({timeout:3000});
        const box = await card(page).boundingBox(), {height} = page.viewportSize(); assert.ok(box.y >= 0 && box.y + box.height <= height,"the card is cut: " + JSON.stringify(box));
        const covered = await page.evaluate(() => { const c = document.querySelector(".term .opening:not([hidden])").getBoundingClientRect(); return [...document.querySelectorAll(".term-screen:not([hidden]) .xterm-rows>div")].filter(r => { const b = r.getBoundingClientRect(); return b.bottom > c.top + 2 && b.top < c.bottom - 2 && /❯|No, |Yes|Trust this|to confirm/.test(r.textContent); }).map(r => r.textContent); });
        assert.deepEqual(covered,[],"the card covers what it is about");
    };
    const say = async (page, project, words) => { await page.getByPlaceholder(project + "에 말하기").click(); await page.keyboard.insertText(words); await page.keyboard.press("Enter"); await page.getByRole("button",{name:"이 컴퓨터에서 실행"}).click({timeout:15000}); };
    const answer = async page => { await page.getByRole("button",{name:"터미널에서 답하기"}).filter({visible:true}).click(); await page.locator(".term-screen:not([hidden])").click(); };
    const asks = async (page, title) => { await status(page).filter({hasText:title}).waitFor({timeout:30000}); };
    const arrived = async (page, project, words) => { await page.locator(".tree .project",{hasText:project}).click(); await page.getByRole("log",{name:"대화"}).first().getByText("답: " + words).waitFor({timeout:20000}); };

    const server = await t.step("ccc agent serve in a folder where Claude never was",() => t.serve(first)), page = await open(server.url);
    await t.step("the conversation names the first question, and every one after it is explained",async () => {
        await say(page,"첫날","안녕 반가워"); await asks(page,"Claude가 터미널에서 쓸 색을 묻습니다"); assert.equal(await page.getByText(general).count(),0); await t.picture(page,"1-conversation");
        await answer(page); await explains(page,"Claude가 터미널에서 쓸 색을 묻습니다"); await t.picture(page,"2-theme"); await press(page,"Enter");
        await explains(page,"Claude가 이 컴퓨터에 설정된 API 키를 쓸지 묻습니다","지금 Enter · ‘No’"); await t.picture(page,"3-key"); await press(page,"ArrowUp"); await card(page).getByText("지금 Enter · ‘Yes’").waitFor({timeout:3000}); await press(page,"Enter");
        await explains(page,"Claude가 시작하기 전에 주의할 점을 알립니다"); await t.picture(page,"4-notes"); await press(page,"Enter");
    });
    await t.step("Enter would end Claude: the page says so, and follows the arrow",async () => {
        // Where the folder of all trials lies in a repository itself, Claude asks about that.
        const shown = () => page.evaluate(() => /Trust this (folder|repository)/.exec(document.querySelector(".term-screen:not([hidden]) .xterm-rows").textContent.replaceAll("\u00a0"," "))?.[1]);
        const trust = await until(shown,"Claude asks about the folder",10000) === "repository"
            ? "Claude가 이 저장소 전체를 믿어도 되는지 묻습니다" : "Claude가 이 폴더를 믿어도 되는지 묻습니다";
        await explains(page,trust,"지금 Enter · ‘No, exit’: Claude를 끝냅니다.","↓ 키로 고르고 Enter · ‘Yes, I trust’"); await t.picture(page,"5-trust");
        const size = page.viewportSize(); await page.setViewportSize({width:390,height:640}); await delay(1500); await explains(page,trust,"지금 Enter · ‘No, exit’: Claude를 끝냅니다."); await t.picture(page,"5-trust-small"); await page.setViewportSize(size); await delay(1000);
        await press(page,"ArrowDown"); await card(page).getByText("지금 Enter · ‘Yes, I trust’").waitFor({timeout:3000}); await press(page,"Enter"); await card(page).waitFor({state:"hidden",timeout:10000});
        if (await t.sees(page,"Make auto mode",undefined,3000).then(() => true,() => false)) await press(page,"Escape");
        await arrived(page,"첫날","안녕 반가워");
    });
    await server.stop();
    /** The same user in another folder, trusted already. `mode`: how Claude starts there. */
    async function inFolder(folder, name, mode, more, run) {
        t.settleClaude(folder); writeFileSync(settings,JSON.stringify({permissions:{defaultMode:mode}}));
        const own = await t.serve(folder,more), at = await open(own.url); await at.locator(".tree .project",{hasText:name}).click();
        try { await run(at); } catch (error) { await t.picture(at,"last-" + name); throw error; } finally { await own.stop(); await at.close(); }
    }
    await t.also("the automatic mode: what it does, and how to stay with the present one",() => inFolder(auto,"자동","default",{},async at => {
        // With first words Claude starts without this question, so this is a thread that nothing was said to yet.
        // Claude takes words all the same, so the conversation comes to the front. It names the question and leads back to it.
        await t.session(at,"자동","claude"); await at.locator(".term").getByLabel("세션에 할 말").waitFor({timeout:15000}); await delay(8000); await t.picture(at,"6-auto-conversation");
        await asks(at,"Claude가 앞으로 자동 모드로 시작할지 묻습니다"); await at.getByRole("button",{name:"터미널에서 답하기"}).filter({visible:true}).click();
        await explains(at,"Claude가 앞으로 자동 모드로 시작할지 묻습니다","지금 Enter · ‘Yes, set auto mode’","↓ 키로 고르고 Enter · ‘No, keep’"); await t.picture(at,"6-auto"); await at.locator(".term-screen:not([hidden])").click();
        await press(at,"ArrowDown"); await card(at).getByText("지금 Enter · ‘No, keep’").waitFor({timeout:3000}); await press(at,"Enter"); await card(at).waitFor({state:"hidden",timeout:10000});
        await at.getByRole("button",{name:"대화로 보기"}).click(); const field = at.locator(".term").getByLabel("세션에 할 말"); await field.click({timeout:10000}); await at.keyboard.insertText("가격 확인"); await at.keyboard.press("Enter"); await at.locator(".term").getByText("답: 가격 확인").waitFor({timeout:15000});
    }));
    await t.also("the mode without questions: Enter would end Claude there too",() => inFolder(bypass,"묻지 않기","bypassPermissions",{},async at => {
        await say(at,"묻지 않기","재고 확인"); await asks(at,"Claude가 허락을 묻지 않고 일해도 되는지 묻습니다"); await answer(at);
        await explains(at,"Claude가 허락을 묻지 않고 일해도 되는지 묻습니다","지금 Enter · ‘No, exit’: Claude를 끝냅니다."); await t.picture(at,"7-bypass");
        await press(at,"ArrowDown","Enter"); await card(at).waitFor({state:"hidden",timeout:10000}); if (await t.sees(at,"Make auto mode",undefined,3000).then(() => true,() => false)) await press(at,"Escape"); await arrived(at,"묻지 않기","재고 확인");
    }));
    await t.also("the login: the three ways, and what to do while the browser is open",() => inFolder(login,"로그인","default",{env:{ANTHROPIC_API_KEY:"",ANTHROPIC_BASE_URL:""}},async at => {
        writeFileSync(state,JSON.stringify({...json(state),hasCompletedOnboarding:false}));
        await say(at,"로그인","안녕"); await asks(at,"Claude가 터미널에서 쓸 색을 묻습니다"); await answer(at); await explains(at,"Claude가 터미널에서 쓸 색을 묻습니다"); await press(at,"Enter");
        await explains(at,"Claude가 어떻게 로그인할지 묻습니다","지금 Enter · ‘Claude account with subscription’","↓ 키로 고르고 Enter · ‘Anthropic Console account’"); await t.picture(at,"8-login");
        await press(at,"Enter"); await explains(at,"Claude가 브라우저에서 로그인하기를 기다립니다"); await t.picture(at,"9-code");
    }));
    await t.also("a question that CCC does not know keeps the general words",() => inFolder(unknown,"모르는 물음","default",{},async at => {
        await say(at,"모르는 물음","안녕"); await asks(at,general); await delay(3000); await asks(at,general); await answer(at); await t.sees(at,"MCP servers found"); await delay(1000);
        assert.equal(await card(at).count(),0); await t.picture(at,"10-unknown");
    }));
    // Signed in like a person with a subscription, as in G45: only then Claude speaks of its limits.
    for (const name of Object.keys(t.env)) if (name.startsWith("ANTHROPIC_")) delete t.env[name];
    await t.also("the limit of the week: words that wait say which question they wait for",() => inFolder(limit,"한도","default",{},async at => {
        const later = String(Math.floor(Date.now() / 1000) + 72 * 3600), u = "anthropic-ratelimit-unified-";
        const used = week => ({[u + "status"]:week < 1 ? "allowed" : "rejected",[u + "representative-claim"]:"seven_day",[u + "reset"]:later,[u + "fallback-percentage"]:"0.5",[u + "5h-status"]:"allowed",[u + "5h-utilization"]:"0.1",[u + "5h-reset"]:later,
            [u + "7d-status"]:week < 1 ? "allowed" : "rejected",[u + "7d-utilization"]:String(week),[u + "7d-reset"]:later,[u + "overage-status"]:"rejected",[u + "overage-disabled-reason"]:"org_level_disabled",...(week < 1 ? {} : {"retry-after":"7200","x-should-retry":"true"})});
        writeFileSync(join(t.home,".claude/.credentials.json"),JSON.stringify({claudeAiOauth:{accessToken:"made-up",refreshToken:"made-up",expiresAt:Date.now() + 8.64e7,scopes:["user:inference","user:profile"],subscriptionType:"max"}}),{mode:0o600});
        writeFileSync(state,JSON.stringify({...json(state),oauthAccount:{accountUuid:"account-home",emailAddress:"home@example.com",organizationUuid:"org-home"}}));
        writeFileSync(settings,JSON.stringify({permissions:{defaultMode:"default"},env:{ANTHROPIC_BASE_URL:"http://127.0.0.1:" + t.models.claude.port,DISABLE_AUTOUPDATER:"1",CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:"1"}}));
        t.models.claude.tells(used(0.1)); await t.session(at,"한도","claude"); const field = at.locator(".term").getByLabel("세션에 할 말"), log = at.getByRole("log",{name:"대화"}).filter({visible:true}).first();
        await until(async () => await field.isVisible() || await card(at).count() > 0,"Claude is there",20000); if (await card(at).count()) await press(at,"Escape");
        const send = async words => { await field.click(); await at.keyboard.insertText(words); await at.keyboard.press("Enter"); };
        await send("주간 시작"); await log.getByText("답: 주간 시작").waitFor({timeout:15000});
        claudeSays = {status:429,type:"rate_limit_error",message:"This request would exceed your account's rate limit. Please try again later."}; t.models.claude.tells(used(1)); await send("주간 정리"); await log.getByText(/사용량 한도/).last().waitFor({timeout:10000}); claudeSays = undefined; t.models.claude.tells(used(0.1));
        await send("다시 정리"); await log.getByText("Claude가 사용량 한도가 풀릴 때까지 어떻게 할지 묻습니다. 터미널에서 답하면 전달됩니다.").waitFor({timeout:12000}); await t.picture(at,"11-limit");
        await log.getByRole("button",{name:"터미널 열기"}).click(); await explains(at,"Claude가 사용량 한도가 풀릴 때까지 어떻게 할지 묻습니다","지금 Enter · ‘Stop and wait for limit’"); await t.picture(at,"12-limit-question");
        await at.locator(".term-screen:not([hidden])").click(); await press(at,"Enter"); await card(at).waitFor({state:"hidden",timeout:10000}); await at.getByRole("button",{name:"대화로 보기"}).click(); await log.getByText("답: 다시 정리",{exact:true}).waitFor({timeout:15000});
    }));
},{claude:({text}) => text ? claudeSays : undefined});
