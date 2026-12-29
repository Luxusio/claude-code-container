// G45: the usage of a subscriber runs out in the middle of work, as every day. Claude reports the end of its five hours or of its week, the work goes on in Codex,
// the limit ends and they come back. Codex reaches its own, the chosen model is gone, the login has run out, the service is overloaded. Each time the page says
// in Korean what helps, the unsent words stay, and no work is done twice.
import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { delay, task, until } from "./kit.mjs";

const hour = 3600000;
let claudeSays, codexSays;
/** What the service answers to a subscriber beside its words. `used`: of the five hours and of the week. */
function usage(five, week, resets) {
    const spent = five >= 1 ? "five_hour" : week >= 1 ? "seven_day" : undefined, u = "anthropic-ratelimit-unified-", state = n => n >= 1 ? "rejected" : n >= 0.9 ? "allowed_warning" : "allowed", at = ms => String(Math.floor(ms / 1000));
    return {[u + "status"]:spent ? "rejected" : state(Math.max(five,week)),[u + "representative-claim"]:spent ?? "five_hour",[u + "reset"]:at(spent === "seven_day" ? resets.week : resets.five),[u + "fallback-percentage"]:"0.5",
        [u + "5h-status"]:state(five),[u + "5h-utilization"]:String(five),[u + "5h-reset"]:at(resets.five),[u + "7d-status"]:state(week),[u + "7d-utilization"]:String(week),[u + "7d-reset"]:at(resets.week),
        [u + "overage-status"]:"rejected",[u + "overage-disabled-reason"]:"org_level_disabled",...(spent ? {"retry-after":"7200","x-should-retry":"true"} : {})};
}
await task("G45","사용량이 바닥나는 날",async t => {
    t.env.DOCKER_HOST = "tcp://127.0.0.1:9";
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}});
    t.settleClaude(project); t.settleCodex(project);
    // Signed in like a person with a subscription, not with a key: only then Claude speaks of its limits.
    for (const name of Object.keys(t.env)) if (name.startsWith("ANTHROPIC_")) delete t.env[name];
    const state = join(t.home,".claude.json"), settings = join(t.home,".claude/settings.json"), json = f => JSON.parse(readFileSync(f,"utf8"));
    const signIn = token => writeFileSync(join(t.home,".claude/.credentials.json"),JSON.stringify({claudeAiOauth:{accessToken:token,refreshToken:"made-up",expiresAt:Date.now() + 8.64e7,scopes:["user:inference","user:profile"],subscriptionType:"max"}}),{mode:0o600});
    signIn("made-up-first");
    writeFileSync(state,JSON.stringify({...json(state),oauthAccount:{accountUuid:"account-home",emailAddress:"home@example.com",organizationUuid:"org-home"}}));
    writeFileSync(settings,JSON.stringify({...json(settings),env:{ANTHROPIC_BASE_URL:"http://127.0.0.1:" + t.models.claude.port,DISABLE_AUTOUPDATER:"1",CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:"1"}}));
    const later = {five:Date.now() + 2 * hour,week:Date.now() + 72 * hour}, limit = {status:429,type:"rate_limit_error",message:"This request would exceed your account's rate limit. Please try again later."};
    const claude = (answer, ...used) => { claudeSays = answer; t.models.claude.tells(usage(...used)); };
    claude(undefined,0.6,0.4,later);
    const server = await t.step("ccc agent serve shows an address",() => t.serve(project)), {open} = await t.browser(), page = await open(server.url);
    const field = page.locator(".term").getByLabel("세션에 할 말"), log = page.getByRole("log",{name:"대화"}), at = {}; let shots = 0;
    const shot = async what => { await delay(400); await t.picture(page,String(++shots).padStart(2,"0") + "-" + what); };
    const say = async words => { await field.click(); await page.keyboard.press("ControlOrMeta+a"); await page.keyboard.insertText(words); await page.keyboard.press("Enter"); };
    /** How often the model was given these words as the newest ones. Those before them, to which no answer came, stand beside them. */
    const given = (tool, words) => t.said[tool].filter(s => (s.raw?.at(-1) ?? s).trim() === words).length;
    const tells = words => log.locator(".talk-mark").filter({hasText:words}).last().waitFor({timeout:10000}), answered = words => log.getByText("답: " + words,{exact:true}).waitFor({timeout:15000});
    const go = async name => { await page.evaluate(h => { location.hash = h; },at[name]); await log.waitFor(); };
    const begin = async (name, tool = "claude") => { await t.session(page,"가게 shop",tool); await say(name + " 시작"); await answered(name + " 시작"); at[name] = await page.evaluate(() => location.hash); };
    const line = async (title, words) => { await page.locator(".tree .project",{hasText:"가게 shop"}).click(); const row = page.locator(".thread-list .thread-row").filter({hasText:title}).first(); await until(async () => words.test(await row.innerText()),title + " says " + words,10000).catch(async e => { throw new Error(e.message + "; it is: " + await row.innerText()); }); };
    let end;
    await t.step("the five hours are used up: the page says in Korean that Claude goes on by itself",async () => {
        await begin("가격표"); end = Date.now() + 90000; claude(limit,1,0.5,{...later,five:end}); await say("가격표를 고쳐 줘");
        await tells(/사용량 한도에 도달해.*스스로 이어서/); await field.fill("그다음은 로고"); await shot("five-hours"); await line("가격표",/오류 발생|사용량 한도.*스스로 이어서/); await shot("list");
    });
    await t.also("the account says how much is left and when it is full again",async () => { await t.settings(page,"accounts"); await page.getByText("0% 남음",{exact:true}).waitFor({timeout:10000}); await shot("account"); });
    await t.step("the same work goes on in Codex, and the unsent words wait in the other session, also after a reload",async () => {
        await begin("코덱스","codex"); await say("가격표를 고쳐 줘"); await answered("가격표를 고쳐 줘"); assert.equal(given("codex","가격표를 고쳐 줘"),1);
        await go("가격표"); await page.reload(); await field.waitFor(); await until(async () => await field.inputValue() === "그다음은 로고","the unsent words",5000);
    });
    await t.also("Codex reaches its own limit, has no such model, and is overloaded: each has its own advice",async () => {
        await go("코덱스");
        codexSays = {refused:429,error:{type:"usage_limit_reached",message:"The usage limit has been reached",plan_type:"plus",resets_in_seconds:7200}}; await say("표 하나 더"); await tells(/Codex의 사용량 한도/);
        codexSays = {refused:503,error:{code:"server_is_overloaded",type:"service_unavailable_error",message:"Our servers are currently overloaded. Please try again later."}}; await say("바쁠 때"); await tells(/Codex가 답하지 못했습니다/);
        codexSays = {refused:400,error:{type:"invalid_request_error",code:"model_not_found",message:"The 'stand-in' model is not supported when using Codex with a ChatGPT account."}}; await say("없는 모델"); await tells(/Codex에서 고른 모델을 쓸 수 없어.*\/model/); await shot("codex");
        codexSays = undefined; await say("이제 된다"); await answered("이제 된다");
    });
    await t.step("words said before the limit ends are refused too, and Claude still goes on by itself",async () => {
        await go("가격표"); await say("그리고 간판도"); await log.getByText("그리고 간판도",{exact:true}).waitFor(); await until(async () => await log.locator(".talk-mark").filter({hasText:"스스로 이어서"}).count() === 2,"both say that Claude goes on",10000);
        assert.doesNotMatch(await log.innerText(),/풀린 뒤 다시 보내세요/); await field.fill("그다음은 로고"); await shot("hasty");
    });
    await t.step("the limit ends: Claude goes on by itself, and the work was given to it once",async () => {
        await go("가격표"); await until(() => Date.now() > end - 2000,"the end of the limit",120000); claude(undefined,0.01,0.5,later);
        await until(() => t.said.claude.some(s => s.text.includes("usage limit has reset")),"Claude goes on, which it does up to a minute after the limit",150000); await delay(2000); await shot("goes-on");
        for (const words of ["가격표를 고쳐 줘","그리고 간판도"]) assert.equal(given("claude",words),1); assert.equal(await field.inputValue(),"그다음은 로고"); await field.press("Enter"); await answered("그다음은 로고"); assert.equal(given("claude","그다음은 로고"),1); await line("가격표",/마지막 답/);
    });
    await t.also("the week is used up: nobody goes on by itself, and afterwards the page leads to the question of Claude",async () => {
        await begin("주간"); claude(limit,0.3,1,later); await say("주간 정리"); await tells(/사용량 한도.*다시 보내세요/); await shot("week"); claude(undefined,0.1,0.01,later);
        await say("주간 정리를 다시"); await delay(6500); await shot("week-over");
        // Claude asks once what to do about a limit this long, in its terminal, and takes no words before that.
        await log.getByRole("button",{name:"터미널 열기"}).click(); await t.sees(page,"What do you want to do?"); await shot("week-question"); await page.keyboard.press("Enter"); await delay(1000); await page.getByRole("button",{name:"대화로 보기"}).click();
        await answered("주간 정리를 다시"); assert.equal(given("claude","주간 정리를 다시"),1); await shot("week-answered");
    });
    await t.also("the chosen model is gone: the page says how to choose another one",async () => {
        await begin("모델"); claudeSays = {status:404,type:"not_found_error",message:"model: claude-gone-1"}; await say("모델 없이"); await tells(/모델을 쓸 수 없어.*\/model/); await shot("model"); await line("모델",/\/model/);
        await go("모델"); claudeSays = undefined; await say("다른 모델로"); await answered("다른 모델로");
    });
    await t.also("the login has run out: after the next one the same session goes on",async () => {
        await begin("로그인"); claudeSays = {status:401,type:"authentication_error",message:"OAuth token has expired. Please obtain a new token or refresh your existing token."}; await say("로그인 없이"); await tells(/로그인이 풀려.*로그인한 뒤/); await shot("login");
        claudeSays = undefined; signIn("made-up-second"); await say("다시 로그인했다"); await answered("다시 로그인했다"); assert.equal(given("claude","다시 로그인했다"),1);
    });
    await t.also("the service is overloaded for a while: the page shows the work, words wait, and each arrives once",async () => {
        await begin("붐빔"); claudeSays = {status:529,type:"overloaded_error",message:"Overloaded"}; await say("붐비는 일"); await page.getByRole("button",{name:"멈추기"}).waitFor(); await say("붐비는 다음 일"); await log.getByText("지금 하는 일이 끝나면 전달합니다").waitFor(); await delay(15000); await shot("overloaded");
        claudeSays = undefined; await log.getByText("답: 붐비는 일",{exact:true}).waitFor({timeout:45000}); await answered("붐비는 다음 일"); assert.equal(given("claude","붐비는 다음 일"),1); assert.equal(await log.getByText("붐비는 일",{exact:true}).count(),1);
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
},{claude:({text}) => text ? claudeSays : undefined,codex:() => codexSays});
