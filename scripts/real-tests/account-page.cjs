// The built page of a real server in real Chromium: the account panel next to all other styles, moving a login
// and putting it back, a held login next to an API key and during its renewal, and continuing a conversation. CLIs, logins and providers are stand-ins, nothing leaves this computer.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/account-page.cjs [screenshot folder]
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, center } = require("./web-support.cjs");

const shots = process.argv[2], outside = mkdtempSync("/tmp/ccc-f-");
// The server asks the providers for usage. In every process of this check they are answered here.
writeFileSync(join(outside,"providers.cjs"),`globalThis.fetch=async url=>{const {hostname}=new URL(url);
if(hostname!=="chatgpt.com")throw new Error("Unexpected request to "+hostname);
return Response.json({rate_limit:{primary_window:{used_percent:28,limit_window_seconds:18000,reset_at:Math.floor(Date.now()/1000)+3600}}});};`);
/** Reads its hooks and arguments as the real CLIs document them. Each input line is a prompt. */
const cli = name => `const {execFileSync}=require("node:child_process"),{randomUUID}=require("node:crypto");
const args=process.argv.slice(2),at=args.indexOf(${JSON.stringify(name === "claude" ? "--resume" : "resume")}),id=at<0?randomUUID():args[at+1];
const commands=${name === "claude" ? "JSON.parse(args[args.indexOf('--settings')+1]).hooks.UserPromptSubmit.map(g=>g.hooks[0].command)"
    : String.raw`[...args.find(a=>a.startsWith('hooks.UserPromptSubmit=')).matchAll(/command=("(?:[^"\\]|\\.)*")/g)].map(m=>JSON.parse(m[1]))`};
console.log((at<0?"NEW ":"RESUMED ")+id);
process.stdin.on("data",text=>{if(String(text).trim()==="exit")process.exit(0);
for(const command of commands)execFileSync("/bin/sh",["-c",command],{input:JSON.stringify({session_id:id,hook_event_name:"UserPromptSubmit",prompt:String(text)})});console.log("ANSWERED");});`;

sandbox(async t => {
    const one = t.folder("one"), profile = join(t.home,".ccc/profiles/work/codex"), file = join(profile,"auth.json");
    for (const name of ["claude","codex"]) t.program(name,cli(name));
    // CCC renews this login on the host, so the official program has to be there. The login is fresh, so it is not started.
    mkdirSync(join(t.home,".local/bin"),{recursive:true});
    writeFileSync(join(t.home,".local/bin/codex"),"#!/bin/sh\nexit 1\n"); chmodSync(join(t.home,".local/bin/codex"),0o755);
    mkdirSync(profile,{recursive:true,mode:0o700});
    const exp = Math.floor(Date.now() / 1000) + 7200, token = "x." + Buffer.from(JSON.stringify({exp,iat:exp - 7200,"https://api.openai.com/auth":{chatgpt_account_id:"stand-in",chatgpt_user_id:"stand-in"}})).toString("base64url") + ".x";
    const login = {auth_mode:"chatgpt",tokens:{account_id:"stand-in",access_token:token,id_token:token,refresh_token:"stand-in-refresh"},last_refresh:new Date().toISOString()};
    writeFileSync(file,JSON.stringify(login),{mode:0o600});

    // Which account the Claude login of this computer belongs to. There is no login behind it.
    const signedIn = account => writeFileSync(join(t.home,".claude.json"),JSON.stringify({oauthAccount:{accountUuid:account,organizationUuid:"stand-in"}}));
    signedIn("first");

    const server = await t.serve(one), {browser} = await t.browser();
    const context = await browser.newContext({viewport:{width:1280,height:900}}), page = await t.page(context,server.url);
    const l = s => page.locator(s), shot = async name => { if (shots) await page.screenshot({path:join(shots,name + ".png")}); };

    for (const [runtime,option] of [["claude","--resume"],["codex","resume"]]) {
        await t.start(page,"one",runtime);
        const id = await t.until(async () => /NEW ([a-f0-9-]{36})/.exec((await t.screen(page)).replace(/\n/g,""))?.[1],"conversation of " + runtime);
        await l(center + " .stage").click();
        await t.line(page,"안녕");
        await t.sees(page,"ANSWERED");
        assert.equal(await l("[data-action=resume]").count(),0,"not while it runs");
        await t.line(page,"exit");
        await l("[data-action=resume]").waitFor();
        await shot("ended-" + runtime);
        assert.match(await l("[data-action=resume]").getAttribute("title"),/이 컴퓨터에 지금 로그인된 계정으로 이어갑니다/);
        const first = page.url();
        if (runtime === "claude") {
            signedIn("second");
            await l("[data-action=resume]").click();
            await page.getByText("이 컴퓨터에 지금 로그인된 계정이 이 대화를 시작한 계정과 다르거나").waitFor();
            assert.equal(page.url(),first,"nothing was opened");
            await shot("other-login");
            signedIn("first");
        }
        await l("[data-action=resume]").click();
        await t.sees(page,"RESUMED " + id);
        assert.notEqual(page.url(),first,"the new session is selected");
        // The earlier session still offers it. A second CLI on one conversation is refused with the reason.
        const second = page.url();
        await page.goto(first);
        await l("[data-action=resume]").click();
        await page.getByText("이 대화는 다른 세션에서 이미 열려 있습니다").waitFor();
        await page.goto(second);
        await t.sees(page,"RESUMED");
        await l(center + " .stage").click();
        if (await l(center + " [data-action=claim]").isVisible()) await t.claim(page,center);
        await t.line(page,"exit");
        // Nothing was asked in this session, and still it can be continued.
        await l("[data-action=resume]").waitFor();
        assert.equal(await l(".tree .archive").count(),0,"a refused start leaves no entry");
        console.log("ok " + runtime + ": continues exactly the reported conversation with " + option + ", once at a time");
    }

    await l("#settings").click();
    await l("[data-section=accounts]").click();
    const work = page.locator(".acct section",{has:page.getByRole("heading",{name:"work",exact:true})}), preview = l(".acct-preview");
    await work.getByLabel("work에 연결할 로그인").selectOption("codex:work");
    const field = work.getByLabel("계정 별칭"), answer = Promise.withResolvers();
    // The usage arrives while the user types. The field keeps the focus, the text and the cursor.
    await page.route("**/api",async route => { if (route.request().postDataJSON()?.action === "accountUsage") await answer.promise; await route.continue(); });
    await page.getByRole("button",{name:"사용량 확인"}).click();
    await field.click();
    await page.keyboard.type("사");
    await page.keyboard.press("Home");
    const typed = await field.elementHandle(), arrived = page.waitForResponse(r => r.request().postDataJSON()?.action === "accountUsage");
    answer.resolve();
    await arrived;
    await t.until(async () => !await typed.evaluate(node => node.isConnected),"the list is drawn again");
    await page.keyboard.type("회");
    assert.equal(await field.inputValue(),"회사");
    await page.unroute("**/api");
    // A session event reads the list again while the usage is still on its way. The usage arrives all the same.
    await work.getByLabel("계정 별칭").fill("");
    await l("[data-section=accounts]").locator("xpath=preceding-sibling::*[1]").click();
    const slow = Promise.withResolvers(), listed = [], usages = [];
    await page.route("**/api",async route => {
        const action = route.request().postDataJSON()?.action;
        if (action === "accountList") listed.push(action);
        if (action === "accountUsage") {
            usages.push(route.request());
            await slow.promise;
        }
        await route.continue().catch(() => undefined);
    });
    await l("[data-section=accounts]").click();
    await t.until(() => usages.length === 1,"the usage is asked for");
    const before = listed.length;
    const [{id:project}] = (await server.api("projectList")).projects;
    await server.api("sessionStart",{project,environment:"local",runtime:"shell",client:randomUUID(),requestId:randomUUID(),cols:80,rows:24});
    await t.until(() => listed.length > before,"the event loads the list");
    await t.delay(200);
    assert.equal(usages[0].failure(),null,"the event cancels the usage lookup");
    const last = listed.length;
    slow.resolve();
    // The list is newer than this answer, so it is read once more.
    await t.until(() => listed.length === last + 1,"the list with the usage");
    assert.equal(usages.length,1);
    await page.unroute("**/api");
    console.log("ok a session event during the usage lookup does not cancel it");
    // An answer that arrives inside a Korean syllable waits until it is finished.
    await field.fill("");
    const later = Promise.withResolvers();
    await page.route("**/api",async route => { if (route.request().postDataJSON()?.action === "accountUsage") await later.promise; await route.continue(); });
    await page.getByRole("button",{name:"사용량 확인"}).click();
    await field.click();
    const compose = text => page.cdp.send("Input.imeSetComposition",{text,selectionStart:text.length,selectionEnd:text.length});
    await compose("ㅎ"); await compose("호");
    const composed = await field.elementHandle(), came = page.waitForResponse(r => r.request().postDataJSON()?.action === "accountUsage");
    later.resolve();
    await came; await t.delay(300);
    assert(await composed.evaluate(node => node.isConnected),"the field stays during a composition");
    await compose("회"); await page.cdp.send("Input.insertText",{text:"회"});
    await t.until(async () => !await composed.evaluate(node => node.isConnected),"the waiting answer is drawn");
    await page.keyboard.type("사");
    assert.equal(await field.inputValue(),"회사");
    await page.unroute("**/api");
    await work.getByRole("button",{name:"계정 연결"}).click();
    await preview.getByText("이전 버전의 CCC로 돌아가려면 먼저 연결을 해제하세요").waitFor();
    await shot("move");
    await preview.getByRole("button",{name:"적용"}).click();
    await work.getByText("72% 남음").waitFor();
    const now = () => JSON.parse(readFileSync(file,"utf8"));
    assert.equal(now().tokens.refresh_token,"");
    assert.equal(now().tokens.access_token,token);
    await shot("connected");
    // Other panels style .window, .row, .preview and more for the whole page. None of them may reach this panel.
    const foreign = await page.evaluate(async () => {
        const mine = new Set([...document.querySelectorAll(".acct,.acct *")].flatMap(e => [...e.classList]));
        const used = new Set();
        const walk = rules => { for (const rule of rules) { if (rule.cssRules?.length) walk(rule.cssRules); for (const [,name] of (rule.selectorText ?? "").matchAll(/\.([\w-]+)/g)) if (mine.has(name) && !rule.selectorText.includes("acct")) used.add(name); } };
        for (const sheet of document.styleSheets) walk(sheet.cssRules);
        return {mine:[...mine],used:[...used]};
    });
    assert.deepEqual(foreign.used,[]);
    assert(foreign.mine.every(name => name.startsWith("acct")),foreign.mine.join());
    for (const width of [1280,700,380]) {
        await page.setViewportSize({width,height:900});
        assert(await page.evaluate(() => { const e = document.querySelector(".acct"); return e.scrollWidth <= e.clientWidth; }),"no sideways scrolling at " + width);
        assert(await page.evaluate(() => [...document.querySelectorAll(".acct button")].every(b => b.getBoundingClientRect().height < 40 && getComputedStyle(b).borderTopWidth === "1px")),"buttons at " + width);
    }
    await shot("narrow");
    await page.setViewportSize({width:1280,height:900});
    await page.getByText("대화를 이어갈 수 있는 범위").click();
    await shot("resume-table");

    // Meanwhile the user signed in to another account there. The preview must not promise that the login comes back.
    const other = "x." + Buffer.from(JSON.stringify({exp,iat:exp - 7200,"https://api.openai.com/auth":{chatgpt_account_id:"other",chatgpt_user_id:"other"}})).toString("base64url") + ".x";
    writeFileSync(file,JSON.stringify({auth_mode:"chatgpt",tokens:{account_id:"other",access_token:other,id_token:other,refresh_token:"other-refresh"}}),{mode:0o600});
    await work.getByRole("button",{name:"연결 해제"}).click();
    await preview.getByText("옮겨 보관하던 로그인은 이 컴퓨터에 남겨 둡니다").waitFor();
    assert.equal(await preview.getByText("돌려놓습니다").count(),0);
    await shot("disconnect-with-another-login");
    await preview.getByRole("button",{name:"취소"}).click();
    rmSync(file);

    await work.getByRole("button",{name:"연결 해제"}).click();
    await preview.getByText("Profile work에 돌려놓습니다").waitFor();
    await preview.getByRole("button",{name:"적용"}).click();
    await page.getByRole("heading",{name:"연결하지 않은 로그인"}).waitFor();
    assert.deepEqual(now(),login);
    await shot("returned");
    console.log("ok the login moves after a preview and comes back complete; no style of another panel reaches this one");

    // Next to an API key the held login stays, and connecting it again is not announced as its loss.
    const connect = async (name, alias) => {
        await work.getByLabel("work에 연결할 로그인").selectOption("codex:work");
        await work.getByLabel("계정 별칭").fill(alias);
        await work.getByRole("button",{name:"계정 연결"}).click();
        await preview.getByRole("heading",{name:alias + " 계정을 work에 연결"}).waitFor();
        await shot(name);
    };
    const applied = async alias => { await preview.getByRole("button",{name:"적용"}).click(); await work.locator(".acct-item b",{hasText:alias}).waitFor(); };
    const heldFile = join(t.home,".ccc/server/account/logins/work/auth.json"), held = () => JSON.parse(readFileSync(heldFile,"utf8")).tokens;
    await connect("connect-again","회사");
    await applied("회사");
    const key = JSON.stringify({auth_mode:"apikey",OPENAI_API_KEY:"stand-in",tokens:null});
    writeFileSync(file,key,{mode:0o600});
    await work.getByRole("button",{name:"연결 해제"}).click();
    await preview.getByText("옮겨 보관하던 로그인은 이 컴퓨터에 남겨 둡니다").waitFor();
    await preview.getByRole("button",{name:"적용"}).click();
    await page.getByRole("heading",{name:"연결하지 않은 로그인"}).waitFor();
    await connect("api-key","회사");
    assert.equal(await preview.getByText("남겨 둔 다른 계정의 로그인을 지웁니다").count(),0);
    assert.equal(await preview.getByText("저장된 로그인은 지우거나 바꾸지 않습니다").count(),1);
    await applied("회사");
    assert.equal(held().refresh_token,"stand-in-refresh");
    assert.equal(readFileSync(file,"utf8"),key);
    console.log("ok a held login next to an API key is connected again without a false warning");

    // The official program is slow with the renewal of the held login while another sign-in should take its place.
    const jwt = (account, seconds) => "x." + Buffer.from(JSON.stringify({exp:Math.floor(Date.now() / 1000) + seconds,iat:Math.floor(Date.now() / 1000),"https://api.openai.com/auth":{chatgpt_account_id:account,chatgpt_user_id:account}})).toString("base64url") + ".x";
    const signIn = (account, seconds) => writeFileSync(file,JSON.stringify({auth_mode:"chatgpt",tokens:{account_id:account,access_token:jwt(account,seconds),id_token:jwt(account,seconds),refresh_token:account + "-refresh"}}),{mode:0o600});
    const go = join(t.home,"renewed");
    writeFileSync(join(t.home,".local/bin/codex"),`#!/bin/sh\ntouch "${go}.started"\nwhile [ ! -e "${go}" ]; do sleep 0.1; done\nexit 1\n`);
    signIn("third",60);
    // Not through the page, because that would first ask for the usage, and CCC reuses such an answer for a minute.
    const change = {kind:"connect",profile:"work",runtime:"codex",source:"work",alias:"셋째"};
    await server.api("accountApply",{change,stamp:(await server.api("accountPreview",{change})).stamp,requestId:randomUUID()});
    await work.locator(".acct-item b",{hasText:"셋째"}).waitFor();
    await page.getByRole("button",{name:"사용량 확인"}).click();
    await t.until(() => t.content("renewed.started") !== undefined,"renewal");
    signIn("fourth",7200);
    // The usage waits for the renewal. Opening the section again reads the list at once.
    await l("[data-section=accounts]").locator("xpath=preceding-sibling::*[1]").click();
    await l("[data-section=accounts]").click();
    await connect("fourth","넷째");
    await preview.getByRole("button",{name:"적용"}).click();
    await page.getByRole("alert").getByText("CCC가 보관한 로그인을 지금 갱신하고 있습니다. 잠시 뒤 다시 시도하세요.").waitFor();
    assert.equal(held().account_id,"third");
    await shot("renewing");
    writeFileSync(go,"");
    await t.until(() => { const folder = join(t.home,".ccc/run/logins"); return readdirSync(folder).filter(n => n.endsWith(".renewal")).every(n => readFileSync(join(folder,n),"utf8").trim().split("\n").length > 2); },"end of the renewal");
    await connect("fourth-again","넷째");
    await applied("넷째");
    assert.equal(held().account_id,"fourth");
    console.log("ok another sign-in waits for the renewal of the held login, with the right reason");
},{NODE_OPTIONS:"--require=" + join(outside,"providers.cjs")}).finally(() => rmSync(outside,{recursive:true,force:true}));
