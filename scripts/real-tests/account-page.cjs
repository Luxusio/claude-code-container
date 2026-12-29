// The built page of a real server in real Chromium: continuing a conversation, what a CLI told about its limits, and the account panel
// next to all other styles, with answers that arrive late. CLIs and logins are stand-ins, nothing leaves this computer.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/account-page.cjs [screenshot folder]
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { chmodSync, mkdirSync, rmSync, statSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, center, section } = require("./web-support.cjs");
const { contrast, foreign } = require("./environment-look.cjs");

const shots = process.argv[2];
/** Reads its hooks and arguments as the real CLIs document them. Each input line is a prompt. */
const cli = name => `const {execFileSync}=require("node:child_process"),{randomUUID}=require("node:crypto");
const args=process.argv.slice(2),at=args.indexOf(${JSON.stringify(name === "claude" ? "--resume" : "resume")}),id=at<0?randomUUID():args[at+1];
const commands=${name === "claude" ? "JSON.parse(args[args.indexOf('--settings')+1]).hooks.UserPromptSubmit.map(g=>g.hooks[0].command)"
    : String.raw`[...args.find(a=>a.startsWith('hooks.UserPromptSubmit=')).matchAll(/command=("(?:[^"\\]|\\.)*")/g)].map(m=>JSON.parse(m[1]))`};
console.log((at<0?"NEW ":"RESUMED ")+id);
process.stdin.on("data",text=>{if(String(text).trim()==="exit")process.exit(0);
for(const command of commands)execFileSync("/bin/sh",["-c",command],{input:JSON.stringify({session_id:id,hook_event_name:"UserPromptSubmit",prompt:String(text)})});console.log("ANSWERED");
${name === "claude" ? 'execFileSync("/bin/sh",["-c",JSON.parse(args[args.indexOf("--settings")+1]).statusLine.command],{input:JSON.stringify({rate_limits:{five_hour:{used_percentage:28,resets_at:Math.floor(Date.now()/1000)+3600}}})});' : ""}});`;

sandbox(async t => {
    const one = t.folder("one"), profile = join(t.home,".ccc/profiles/work/codex"), file = join(profile,"auth.json");
    for (const name of ["claude","codex"]) t.program(name,cli(name));
    // Nobody may open it. CCC only looks whether it is there.
    mkdirSync(profile,{recursive:true,mode:0o700});
    writeFileSync(file,"stand-in",{mode:0o600}); chmodSync(file,0);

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
        assert.match(await l("[data-action=resume]").getAttribute("data-tip"),/이 컴퓨터에 지금 로그인된 계정으로 이어갑니다/);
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
        await t.owns(page,center);
        await t.line(page,"exit");
        // Nothing was asked in this session, and still it can be continued.
        await l("[data-action=resume]").waitFor();
        const [,project] = /#p\/([^/]+)/.exec(page.url());
        assert.deepEqual((await server.api("sessionList",{project})).sessions.filter(s => s.source === "external"),[],"a refused start leaves no entry");
        console.log("ok " + runtime + ": continues exactly the reported conversation with " + option + ", once at a time");
    }

    await l("#settings").click();
    await section(page,"accounts");
    await l(".acct > details > summary").click();
    const work = page.locator(".acct section",{has:page.getByRole("heading",{name:"work",exact:true})}), preview = l(".acct-preview");
    const dialog = l("dialog"), field = dialog.getByLabel("계정 별칭"), answer = Promise.withResolvers();
    const press = name => dialog.getByRole("button",{name,exact:true}).click();
    const release = async () => { await work.getByRole("button",{name:/^(?!work ).* 메뉴$/}).first().click(); await page.getByRole("menuitem",{name:"연결 해제"}).click(); };
    const [{id:project}] = (await server.api("projectList")).projects;
    /** What a session tells makes the page read its list again. Here a shell that is opened and ended. */
    const told = async () => {
        const client = randomUUID(), {id} = await server.api("sessionStart",{project,environment:"local",runtime:"shell",client,requestId:randomUUID(),cols:80,rows:24});
        await server.api("sessionStop",{project,id,client});
    };
    const listed = () => page.waitForResponse(r => r.request().postDataJSON()?.action === "accountList");
    /** Holds the next lists back until `go`, and changes them. */
    const holding = async (edit = () => undefined) => {
        const gate = Promise.withResolvers();
        await page.route("**/api",async route => {
            if (route.request().postDataJSON()?.action !== "accountList") return route.continue();
            await gate.promise;
            const response = await route.fetch(), body = await response.json();
            edit(body);
            await route.fulfill({response,json:body});
        });
        return gate.resolve;
    };
    // The status line of Claude on this computer told it.
    await page.getByText("72% 남음").first().waitFor();
    console.log("ok the limits that Claude told are shown");
    // A new list arrives while the user types. The field keeps the focus, the text and the cursor.
    let go = await holding();
    await work.getByRole("button",{name:"계정 연결"}).click();
    await field.click();
    await page.keyboard.type("사");
    await page.keyboard.press("Home");
    const typed = await field.elementHandle();
    let arrived = listed();
    await told();
    go();
    await arrived;
    await t.delay(200);
    await page.keyboard.type("회");
    assert.equal(await field.inputValue(),"회사");
    assert(await typed.evaluate(node => node.isConnected));
    await page.unroute("**/api");
    await press("취소");
    // The list is drawn again below the button that has the focus.
    const opener = work.getByRole("button",{name:"계정 연결"}), node = await opener.elementHandle();
    await opener.focus();
    go = await holding(body => { body.profiles.find(p => p.name === "work").separate = true; });
    go();
    await told();
    await t.until(async () => !await node.evaluate(n => n.isConnected),"the card is drawn again");
    assert.equal(await opener.evaluate(b => b === document.activeElement),true,"the focus stays");
    await page.unroute("**/api");
    // An answer that arrives inside a Korean syllable does not disturb it.
    go = await holding();
    await work.getByRole("button",{name:"계정 연결"}).click();
    await field.click();
    const compose = text => page.cdp.send("Input.imeSetComposition",{text,selectionStart:text.length,selectionEnd:text.length});
    await compose("ㅎ"); await compose("호");
    arrived = listed();
    await told();
    go();
    await arrived; await t.delay(300);
    await compose("회"); await page.cdp.send("Input.insertText",{text:"회"});
    await page.keyboard.type("사");
    assert.equal(await field.inputValue(),"회사");
    await page.unroute("**/api");
    await press("계속");
    await preview.getByText("로그인은 건드리지 않습니다").waitFor();
    await shot("connect");
    await press("적용");
    await work.locator(".acct-item b",{hasText:"회사"}).waitFor();
    await page.getByText("72% 남음").first().waitFor();
    await shot("connected");
    // A list arrives while a menu is open.
    const entry = page.getByRole("menuitem",{name:"연결 해제"});
    go = await holding(body => { for (const real of body.real) if (real.account) real.usage = {state:"ready",windows:[{label:"5시간",remaining:33}]}; });
    arrived = listed();
    await told();
    await work.getByRole("button",{name:"회사 메뉴"}).click();
    await entry.waitFor();
    go();
    await arrived; await t.delay(300);
    assert.equal(await entry.isVisible(),true,"an open menu stays");
    await page.keyboard.press("Escape");
    await page.getByText("33% 남음").first().waitFor();
    await page.unroute("**/api");
    // The preview arrives after the user opened another settings page.
    const seen = Promise.withResolvers();
    await page.route("**/api",async route => { if (route.request().postDataJSON()?.action === "accountPreview") await seen.promise; await route.continue(); });
    const previewed = page.waitForResponse(r => r.request().postDataJSON()?.action === "accountPreview");
    await release();
    await section(page,"environments");
    seen.resolve();
    await previewed; await t.delay(200);
    assert.equal(await dialog.count(),0,"a question opens over another page");
    await page.unroute("**/api");
    await section(page,"accounts");
    // Back in the browser closes the question, also the first step of a new profile.
    const left = async () => {
        await page.goBack();
        await dialog.waitFor({state:"detached"});
        assert.equal(await l("[data-section=environments]").getAttribute("aria-pressed"),"true");
        await section(page,"accounts");
    };
    const inTab = Promise.withResolvers();
    await page.route("**/api",async route => { if (route.request().postDataJSON()?.action === "accountPreview") await inTab.promise; await route.continue(); });
    const shownLater = page.waitForResponse(r => r.request().postDataJSON()?.action === "accountPreview");
    await release();
    await t.hidden(page,true);
    inTab.resolve();
    await shownLater; await t.delay(200);
    await t.hidden(page,false);
    await preview.waitFor();
    await page.unroute("**/api");
    await left();
    await page.getByRole("button",{name:"프로필 만들기"}).click();
    await dialog.waitFor();
    await left();
    console.log("ok an open menu survives a new list, a late preview opens after a hidden tab but not over another page, and Back closes it");
    // Styles of other panels stay in the page after they were opened once. None of them may reach this panel.
    for (const name of await l(".sections [data-section]").evaluateAll(all => all.map(b => b.dataset.section))) { await section(page,name); await t.delay(120); }
    await section(page,"accounts");
    await page.getByText("72% 남음").first().waitFor();
    assert.deepEqual(await foreign(page,".acct",["acct","account-","usage-"]),[]);
    assert.deepEqual(await contrast(page,".acct"),[]);
    for (const width of [1280,700,380]) {
        await page.setViewportSize({width,height:900});
        assert(await page.evaluate(() => { const e = document.querySelector(".acct"); return e.scrollWidth <= e.clientWidth; }),"no sideways scrolling at " + width);
        const small = await page.evaluate(() => [...document.querySelectorAll(".acct button")].filter(b => b.checkVisibility()).map(b => b.getBoundingClientRect()).filter(r => r.height < 28 || r.width < 28 || r.height > 40).length);
        assert.equal(small,0,"buttons at " + width);
    }
    await shot("narrow");
    await page.setViewportSize({width:1280,height:900});

    await release();
    await preview.getByText("로그인은 건드리지 않습니다").waitFor();
    await press("연결 해제");
    await work.locator(".acct-item b",{hasText:"회사"}).waitFor({state:"detached"});
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.card),"p:work","the card of the profile has the focus, no other button of it");
    assert.equal(statSync(file).mode & 0o777,0,"the login is as its CLI left it");
    console.log("ok connecting and disconnecting leave the login alone; no style of another panel reaches this one");
});
