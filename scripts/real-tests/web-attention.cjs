// What an agent is doing, its name, and who holds the input, in a real browser. The CLIs are stand-ins that run the real
// hook commands CCC gives them. PW and BIN as in web-support.cjs. CCC_WEB_TEST_ARTIFACTS: folder for screenshots.
const assert = require("node:assert/strict");
const {randomUUID} = require("node:crypto");
const {join} = require("node:path");
const {sandbox,center} = require("./web-support.cjs");

/** A line is a prompt. `!Event {json}` is another event. Every hook gets it as the real CLI would send it. */
const cli = name => `
const {execFile}=require("node:child_process"),args=process.argv.slice(2),session_id="${randomUUID()}";
// Codex gets its hooks as TOML in arguments, Claude as JSON.
const codex=()=>Object.fromEntries(args.flatMap(arg=>{
 const [,event,groups]=/^hooks\\.([A-Z]\\w+)=(.*)$/s.exec(arg)??[];
 if(!event)return [];
 return [[event,[...groups.matchAll(/command=("(?:[^"\\\\]|\\\\.)*")/g)].map(m=>({hooks:[{command:JSON.parse(m[1])}]}))]];
}));
const hooks=${JSON.stringify(name)}==="claude"?JSON.parse(args[args.indexOf("--settings")+1]).hooks:codex();
const run=(command,input)=>new Promise(done=>{
 const child=execFile("/bin/sh",["-c",command],(_error,out)=>{if(out&&!out.includes("automatic commits"))console.log("HOOK SAID "+out);done()});
 child.stdin.end(JSON.stringify(input));
});
const send=async(event,more={})=>{
 for(const {matcher,hooks:list} of hooks[event]??[]){
  if(matcher&&!matcher.split("|").includes(more.notification_type))continue;
  for(const {command} of list)await run(command,{session_id,hook_event_name:event,...more});
 }
};
const enter=async line=>{
 const [,event,more]=/^!(\\w+) ?(.*)$/.exec(line)??[];
 await(event?send(event,JSON.parse(more||"{}")):send("UserPromptSubmit",{prompt:line}));
 console.log("did "+(event??"prompt"));
};
let text="",turn=Promise.resolve();process.stdin.setEncoding("utf8");console.log(${JSON.stringify(name)}+" ready");
process.stdin.on("data",data=>{
 text+=data;
 for(let end;(end=text.search(/[\\r\\n]/))>=0;){const line=text.slice(0,end);text=text.slice(end+1);if(line)turn=turn.then(()=>enter(line))}
});`;

sandbox(async t => {
    for (const name of ["claude","codex"]) t.program(name,cli(name));
    const shop = t.folder("shop");
    let server = await t.serve(shop);
    const project = (await server.api("projectList")).projects[0].id;
    const {browser} = await t.browser();
    const context = await browser.newContext({viewport:{width:1440,height:900}});
    // Chromium without a window shows no notices, so they are written down instead.
    await context.addInitScript(() => {
        window.notices = [];
        window.Notification = class {
            static permission = "default";
            static async requestPermission() { return this.permission = "granted"; }
            constructor(title,{body,tag}) { window.notices.push({title,body,tag,click:() => this.onclick()}); }
            close() {}
        };
    });
    const page = await t.page(context,server.url,{search:"shop"}), l = (s, more) => page.locator(s,more);
    const pictures = process.env.CCC_WEB_TEST_ARTIFACTS;
    const picture = async name => { if (pictures) await page.screenshot({path:join(pictures,"attention-" + name + ".png")}); };
    const row = id => l(`.tree [data-key="s:${id}"]`), look = async id => (await row(id).locator(".dot").getAttribute("class")).replace("dot ","");
    const looks = (id, wanted) => t.until(async () => await look(id) === wanted,id.slice(0,4) + " looks " + wanted);
    const order = () => l(".tree .session .clip").allTextContents();
    const listed = async () => (await server.api("sessionList",{project})).sessions;
    const start = async runtime => (await server.api("sessionStart",{
        project,environment:"local",runtime,client:randomUUID(),requestId:randomUUID(),cols:100,rows:30,
    })).id;
    /** Types into a session that no window shows. */
    const say = async (id, line) => {
        const client = randomUUID();
        await server.api("sessionClaim",{project,id,client});
        await server.api("sessionInput",{project,id,client,data:line + "\r"});
    };

    // 1. Nothing is claimed before an agent said something. The first prompt gives the name.
    // The page may hear of the agent before its terminal is listed. The focus must still get there.
    let early = true;
    const late = async route => {
        if (!early || route.request().method() !== "POST" || route.request().postDataJSON().action !== "sessionList") return route.fallback();
        const response = await route.fetch(), {sessions} = await response.json();
        await route.fulfill({response,json:{sessions:sessions.map(s => ({...s,source:"external"}))}});
    };
    await page.route(/\/api$/,late);
    await t.create(page,"shop","claude");
    await l(center + " .session-info").getByText(/직접 연 세션/).waitFor();
    early = false;
    const [{id:first}] = await listed();
    await server.api("sessionComplete",{project,id:first,completed:false});
    await t.until(() => page.evaluate(() => !!document.activeElement?.closest(".term-screen")),"the focus in the new terminal");
    await page.unroute(/\/api$/,late);
    await t.sees(page,"claude ready");
    assert.equal(await look(first),"running");
    assert.match(await row(first).getAttribute("data-tip"),/^Claude 1 · 실행 중$/);
    assert.equal(await l("[data-action=notices]").isVisible(),false,"no control for something that cannot happen yet");
    await t.line(page,"로그인 오류를 고쳐줘");
    await looks(first,"working");
    await row(first).getByText("로그인 오류를 고쳐줘").waitFor();
    assert.equal(await row(first).locator(".dot").getAttribute("data-tip"),"작업 중");
    assert.match(await row(first).getAttribute("data-tip"),/Claude 1/,"which tool it is stays in the tip");
    await l("main>header strong").getByText("로그인 오류를 고쳐줘").waitFor();
    await l("[data-action=notices]").waitFor();
    await t.line(page,"!Stop");
    await looks(first,"idle"); // the user watches, so its end is no news
    // Nobody works, and the window is hidden before the page hears of the next prompt.
    await t.hidden(page,true);
    await say(first,"다음 일");
    await say(first,"!PermissionRequest");
    await t.until(async () => /^\(1\) CCC/.test(await page.title()),"the title of a page that was hidden while all were idle");
    await t.hidden(page,false);
    await say(first,"!PostToolUse");
    await say(first,"!Stop");
    await looks(first,"idle");
    const second = await start("codex"), third = await start("claude");
    await say(second,"결제 테스트를 추가해줘");
    await say(third,"password: hunter2");
    await looks(third,"working");
    await row(second).getByText("결제 테스트를 추가해줘").waitFor();
    assert.deepEqual(await order(),["로그인 오류를 고쳐줘","결제 테스트를 추가해줘","Claude 3"]);
    assert(!JSON.stringify([await listed(),await server.api("eventList",{after:0})]).includes("hunter2"));
    console.log("PASS names from the first prompt, and none from a line with a password");

    // 2. Whoever waits comes first, in the list and in the title of the tab.
    await say(second,"!PermissionRequest {\"tool_name\":\"Bash\"}");
    await looks(second,"waiting");
    assert.deepEqual((await order())[0],"결제 테스트를 추가해줘");
    await row(second).locator('[data-tip="답변 필요"]').waitFor();
    assert.match(await page.title(),/^\(1\) CCC/);
    await say(third,"!Notification {\"notification_type\":\"elicitation_dialog\"}");
    await t.until(async () => /^\(2\) CCC/.test(await page.title()),"two wait");
    await picture("waiting");
    await page.setViewportSize({width:390,height:800});
    const button = await l('main>header [data-tip="사이드바"]').evaluate(b => getComputedStyle(b,"::after").content);
    assert.equal(button,'""',"the button of the hidden side bar says that somebody waits");
    await page.setViewportSize({width:1440,height:900});
    await say(third,"!PostToolUse");
    await looks(third,"working");
    await say(third,"!Stop");
    await looks(third,"ready");
    await row(third).locator('[data-tip="확인하세요"]').waitFor();
    // The message that the user looked is lost once.
    let lost = 0;
    await page.route("**/api",route => {
        if (route.request().postDataJSON()?.action !== "sessionSeen" || lost++) return route.continue();
        return route.abort("connectionreset");
    });
    await row(third).click();
    await looks(third,"idle");
    assert.equal(lost,2,"told again after a failure, and once");
    await page.unroute("**/api");
    assert.match(await page.title(),/^\(1\) CCC/);
    for (const id of [first,second,third]) {
        const {data} = await server.api("sessionRead",{project,id,client:randomUUID(),after:0});
        assert(!data.includes("HOOK SAID"),"the hooks print nothing but the rule about commits");
    }
    console.log("PASS working, waiting, ready and idle, in the tree and the title");

    // 3. The dashboard and the graph say the same.
    await page.evaluate(() => { location.hash = "#v/dashboard"; });
    await l('.dash-widget .ui-row',{hasText:"결제 테스트를 추가해줘"}).first().getByText("답변 필요").waitFor();
    await picture("dashboard");
    await row(second).click();
    await t.tool(page,"graph");
    await l(`[data-panel=graph] .node[data-id="${second}"]`).getByText("답변 필요").waitFor();
    assert.equal(await l(`[data-panel=graph] .node[data-id="${second}"] circle.wait`).count(),1);
    await picture("graph");

    // 4. A name of the user, with the keyboard alone. An empty one returns to the automatic name.
    const rename = async (id, text) => {
        await row(id).focus();
        await page.keyboard.press("F2");
        await l("dialog input").waitFor();
        await l("dialog input").fill(text);
        await page.keyboard.press("Enter");
        await l("dialog").waitFor({state:"detached"});
    };
    await rename(first,"로그인 담당");
    await row(first).getByText("로그인 담당").waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.dataset.key),"s:" + first,"the focus returns to the row");
    await rename(first,"");
    await row(first).getByText("로그인 오류를 고쳐줘").waitFor();
    await rename(third,"문서 담당");
    await row(third).getByText("문서 담당").waitFor();
    console.log("PASS a session is renamed and gets its automatic name back");

    // The states of others change while the user presses a row, so the list is drawn anew and in another order.
    const opened = async id => (await page.evaluate(() => location.hash)).endsWith(id);
    await row(second).click();
    // In one step, because the list may be drawn anew at any time.
    const [x,y] = await page.evaluate(key => {
        const r = document.querySelector(`.tree [data-key="${key}"]`).getBoundingClientRect();
        return [r.x + r.width / 2,r.y + r.height / 2];
    },"s:" + first);
    await page.mouse.move(x,y);
    await page.mouse.down();
    await say(third,"!PermissionRequest");
    await t.delay(1500);
    await page.mouse.up();
    assert(await opened(first),"a click counts though the list changed meanwhile");
    await looks(third,"waiting");
    await row(second).focus();
    await page.keyboard.down(" ");
    await say(third,"!PostToolUse");
    await t.delay(1500);
    await page.keyboard.up(" ");
    assert(await opened(second),"so does the space bar");
    await looks(third,"working");
    const pencil = l(`.tree [data-key="s:${second}"] + .icon`);
    await row(second).focus();
    await page.keyboard.press("Tab");
    assert(await pencil.evaluate(b => b === document.activeElement));
    await say(third,"!PermissionRequest");
    await looks(third,"waiting");
    assert(await pencil.evaluate(b => b === document.activeElement),"the pencil keeps the focus");
    await say(third,"!PostToolUse");
    await looks(third,"working");
    await row(first).dblclick();
    await l("dialog input").waitFor();
    await page.keyboard.press("Escape");
    await l("dialog").waitFor({state:"detached"});
    await l(".filter input").fill("codex 2");
    assert.deepEqual(await order(),["결제 테스트를 추가해줘"]);
    await t.search(page,"shop");
    await row(third).click();
    console.log("PASS rows can be used while others change, and are found by tool and number");

    // 5. Notices, only while nobody sees the page. They say who and where, not what.
    await t.hidden(page,true);
    await say(third,"다시 시작");
    await say(third,"!Stop");
    await t.delay(1500);
    assert.deepEqual(await page.evaluate(() => window.notices.length),0,"off until the user turns them on");
    await say(third,"또 시작");
    await say(third,"!PermissionRequest");
    await t.until(async () => /^\(2\) CCC/.test(await page.title()),"the title of a tab in the background");
    await t.hidden(page,false);
    await l("[data-action=notices]").click();
    await l("[data-action=notices][aria-pressed=true]").waitFor();
    await say(third,"!PostToolUse");
    await looks(third,"working");
    await say(third,"!PermissionRequest");
    await looks(third,"waiting");
    assert.equal(await page.evaluate(() => window.notices.length),0,"none while the page is visible");
    await say(third,"!PostToolUse");
    await looks(third,"working");
    // A tab that is shown and hidden while the browser is slow to grant what it asks for lets go of all of it.
    const another = await context.newPage();
    await another.addInitScript(() => {
        const request = navigator.locks.request.bind(navigator.locks);
        navigator.locks.request = async (name, ...rest) => {
            if (name === "ccc-visible") await new Promise(done => setTimeout(done,1500));
            return request(name,...rest);
        };
    });
    await another.goto(server.url);
    await t.search(another,"shop");
    await another.locator(".tree .session").first().waitFor();
    const seen = async () => (await another.evaluate(() => navigator.locks.query())).held.filter(l => l.name === "ccc-visible").length;
    await t.until(async () => await seen() > 1,"two visible tabs");
    await another.bringToFront();
    await t.hidden(page,true);
    await t.delay(600);
    await say(third,"!PermissionRequest");
    await looks(third,"waiting");
    await t.delay(500);
    assert.equal(await page.evaluate(() => window.notices.length),0,"none while another tab is in front");
    await t.hidden(another,true);
    await say(third,"!PostToolUse");
    await t.delay(800);
    await say(third,"!Stop");
    const told = tab => tab.evaluate(() => window.notices.map(({title,body}) => title + " | " + body));
    const notices = async () => [...await told(page),...await told(another)];
    await t.until(async () => (await notices()).length,"a notice");
    await t.delay(700);
    assert.deepEqual(await notices(),["문서 담당 | shop · 확인하세요"],"one browser, one notice");
    const teller = await page.evaluate(() => window.notices.length) ? page : another;
    await teller.evaluate(() => window.notices[0].click());
    assert((await teller.evaluate(() => location.hash)).endsWith(third));
    // Two hidden tabs: both titles are right, and the one that takes over does not repeat what the other said.
    await t.hidden(another,false);
    await t.hidden(page,false);
    await another.evaluate(() => { Notification.permission = "granted"; });
    await looks(third,"idle");
    const listens = tab => tab.evaluate(async () => (await navigator.locks.query()).held.find(l => l.name === "ccc-attention")?.clientId);
    await t.until(async () => !await listens(page),"nobody listens while a tab is visible");
    await t.hidden(another,true);
    const leader = await t.until(() => listens(another),"the first hidden tab listens");
    await t.hidden(page,true);
    const before = await told(page);
    await say(third,"!PermissionRequest");
    for (const tab of [another,page]) await t.until(async () => /^\(2\) CCC/.test(await tab.title()),"the title of every hidden tab");
    await t.until(async () => (await told(another)).at(-1) === "문서 담당 | shop · 답변 필요","the notice of the first tab");
    await another.close();
    await t.until(async () => { const now = await listens(page); return now && now !== leader; },"the second tab takes over");
    await t.delay(3000);
    assert.deepEqual(await told(page),before,"the second tab repeats nothing");
    await t.hidden(page,false);
    console.log("PASS notices come once, only while CCC is not visible, and open the session");

    // 6. Another server knows what the last one knew, as long as the session runs.
    // Nobody sees the page meanwhile. It still finds the next server and tells what happens there.
    await looks(second,"waiting");
    await t.hidden(page,true);
    await t.until(() => listens(page),"the hidden page listens");
    await server.end("SIGTERM");
    await t.delay(1500);
    server = await t.serve(shop);
    const earlier = (await told(page)).length;
    await say(third,"!PostToolUse");
    await t.until(async () => /^\(1\) CCC/.test(await page.title()),"the count of a page hidden during a restart",15000);
    await say(third,"!PermissionRequest");
    await t.until(async () => /^\(2\) CCC/.test(await page.title()),"the count goes on");
    await t.until(async () => (await told(page)).length > earlier,"a notice from the next server");
    assert.deepEqual((await told(page)).slice(earlier),["문서 담당 | shop · 답변 필요"]);
    await t.hidden(page,false);
    const after = new Map((await listed()).map(s => [s.id,s]));
    assert.equal(after.get(second).activity.state,"waiting");
    assert.equal(after.get(second).title,"결제 테스트를 추가해줘");
    assert.equal(after.get(third).title,"문서 담당");
    await say(second,"!PostToolUse");
    await t.until(async () => (await listed()).find(s => s.id === second).activity.state === "working","the agent reaches the new server");
    await t.until(async () => await look(second) === "working","the page follows",20000);
    console.log("PASS states and names survive a server change");

    // 7. The input. A reload keeps it. A tab that was closed leaves it to the next one, an open one never.
    await row(first).click();
    await t.owns(page,center);
    await page.reload();
    await l(center + " .stage[data-owner=true]").waitFor();
    const holder = await page.evaluate(() => sessionStorage.getItem("ccc-client"));
    const next = await t.page(context,page.url().replace(/^[^#]*/,server.url),{search:"shop"});
    const stage = next.locator(center + " .stage");
    await next.locator(center + " .stage[data-owner=false]").waitFor();
    await t.hidden(page,true);
    await t.delay(26000);
    assert.equal(await stage.getAttribute("data-owner"),"false","the other tab is open, though in the background");
    assert(await next.locator(center + " [data-action=claim]").isVisible());
    await next.locator(".filter input").focus();
    await page.close();
    await next.locator(center + " .stage[data-owner=true]").waitFor({timeout:12000});
    assert.equal(await next.evaluate(() => document.activeElement.type),"search","taking the input moves no focus");
    assert.notEqual(await next.evaluate(() => sessionStorage.getItem("ccc-client")),holder);
    // A window of another browser reads and is not robbed.
    const stranger = await t.page(await browser.newContext(),next.url(),{search:"shop"});
    await stranger.locator(center + " .stage[data-owner=false]").waitFor();
    await t.delay(9000);
    assert.equal(await stranger.locator(center + " .stage").getAttribute("data-owner"),"false");
    assert.equal(await stage.getAttribute("data-owner"),"true");
    console.log("PASS the input survives a reload, and passes on only from a window that is gone");
});
