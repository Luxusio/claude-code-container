// Acceptance scenario 5: a user connects a plugin of their own, uses its panel, command, session tool and widget,
// edits the dashboard in the form and in the code, updates, breaks, recovers, returns, turns off and removes the plugin.
//   node scripts/acceptance/5.mjs [folder for pictures]      (dist must be built; PW and BIN choose another browser)
// Everything runs in a temporary HOME. Prints one line per clause and exits non-zero on a FAIL.
//   real       a real server, terminal owner, shells, plugin processes, Git and Chromium. The plugin is a small one
//              written here. Nothing in this scenario needs a provider CLI, Jira, GitHub or GitLab.
// Every action goes through the page or the folder of the plugin. The API only observes what the server stored.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

process.chdir(join(dirname(fileURLToPath(import.meta.url)),"../.."));
process.env.PW ||= "/opt/homebrew/lib/node_modules/openclaw/node_modules/playwright-core";
if (!process.env.BIN) {
    const root = join(homedir(),"Library/Caches/ms-playwright/chromium-1247");
    for (const folder of existsSync(root) ? readdirSync(root).filter(n => n.startsWith("chrome-mac")) : [])
        process.env.BIN = join(root,folder,"Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
}
const {sandbox,center,alive} = createRequire(import.meta.url)("../real-tests/web-support.cjs");
const {viewIn} = createRequire(import.meta.url)("../real-tests/plugin-kit.cjs");
const pictures = process.argv[2];
if (pictures) { mkdirSync(pictures,{recursive:true}); process.env.CCC_WEB_TEST_ARTIFACTS = pictures; }

const began = Date.now(), results = [];
function report(verdict, name, kind, text) {
    results.push({verdict,name});
    console.log(verdict.padEnd(12) + " " + name + " [" + kind + "] " + String(text).split("\n").slice(0,8).join(" | ").replace(/http:\/\/127\.0\.0\.1:\d+\/\w+/g,"[page]"));
}
let picture = async () => undefined;
/** A clause that failed does not stop the others. `needs` are results without which it would prove nothing. */
async function clause(name, run, ...needs) {
    if (needs.includes(false)) { report("NOT VERIFIED",name,"real","an earlier step that it depends on failed"); return false; }
    try { report("PASS",name,"real",await run()); return true; }
    catch (error) { report("FAIL",name,"real",error.message); await picture("failed").catch(() => undefined); return false; }
}
const run = (file, ...args) => { try { return execFileSync(file,args,{encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim(); } catch { return ""; } };
const started = pid => run("/bin/ps","-o","lstart=","-p",String(pid));
/** Processes of this run with their start time, so that none can be mistaken for a later one with the same PID. */
const mine = new Map(), own = (...pids) => { for (const pid of pids) if (pid && !mine.has(pid)) mine.set(pid,started(pid)); };
const remaining = () => [...mine].filter(([pid,at]) => alive(pid) && started(pid) === at).map(([pid]) => pid);

const id = "acceptance.memo", tile = id + "/tile", board = "plugin:" + id + "/board";
/** The code for CCC. Every fact is one line in its private folder: starts, a timer and heard session events. */
const mainSource = version => `import { appendFileSync } from "node:fs";
        const version = ${JSON.stringify(version)}, note = (what, more) => appendFileSync("facts.jsonl",JSON.stringify({what,version,pid:process.pid,at:Date.now(),...more}) + "\\n");
        let timer;
        export function activate(c) {
            note("start");
            timer = setInterval(() => note("tick"),200);
            c.register("gitActions",{id:"stamp",title:"메모 남기기",target:"checkout",effect:"write",run:async t => { await c.call("tools.call",{project:t.project,tool:"stamp",input:{path:t.path}}); return {text:"메모를 남겼습니다"}; }});
            c.register("runtimes",{id:"tool",title:"메모 도구",command:async () => ({argv:["/bin/sh","-c","echo memo-tool-${version}; exec cat"]})});
            c.register("sessionListeners",{id:"heard",events:["session.started","session.ended"],handle(e) { note("heard",{type:e.type,session:e.session}); }});
        }
        export function deactivate() { clearInterval(timer); note("end"); }`;
/** The server keeps what the command wrote and shows it in both views. */
const serverSource = `import { appendFileSync, existsSync, readFileSync } from "node:fs";
        import { join } from "node:path";
        import { createInterface } from "node:readline";
        const file = join(process.env.PLUGIN_DATA,"stamps.jsonl"), {version} = JSON.parse(readFileSync(new URL("../plugin.json",import.meta.url),"utf8")), state = "memo://state", mimeType = "text/html;profile=mcp-app";
        const send = m => process.stdout.write(JSON.stringify({jsonrpc:"2.0",...m}) + "\\n"), object = {type:"object",properties:{}};
        const read = () => ({version,greeting:process.env.GREETING,stamps:existsSync(file) ? readFileSync(file,"utf8").trim().split("\\n").length : 0});
        const page = name => ({uri:"ui://memo/" + name,mimeType});
        const methods = {
            initialize:({protocolVersion}) => ({protocolVersion,capabilities:{tools:{},resources:{subscribe:true}},serverInfo:{name:"memo",version}}),
            ping:() => ({}),"resources/subscribe":() => ({}),"resources/unsubscribe":() => ({}),
            "tools/list":() => ({tools:[...["board","tile"].map(name => ({name,description:"Opens " + name,inputSchema:object,annotations:{readOnlyHint:true},_meta:{ui:{resourceUri:page(name).uri}}})),
                {name:"stamp",description:"Writes one memo",inputSchema:{type:"object",properties:{path:{type:"string"}}}}]}),
            "tools/call":({name,arguments:input}) => {
                if (name === "stamp") { appendFileSync(file,JSON.stringify({what:"stamp",path:input.path}) + "\\n"); send({method:"notifications/resources/updated",params:{uri:state}}); }
                return {content:[{type:"text",text:JSON.stringify(read())}]};
            },
            "resources/list":() => ({resources:[...["board","tile"].map(name => ({...page(name),name})),{uri:state,name:"state",mimeType:"application/json"}]}),
            "resources/read":({uri}) => ({contents:[uri === state ? {uri,mimeType:"application/json",text:JSON.stringify(read())} : {uri,mimeType,text:readFileSync(new URL("./view.html",import.meta.url),"utf8").replaceAll("VIEW",uri.split("/").at(-1))}]}),
        };
        for await (const line of createInterface({input:process.stdin})) {
            const {id,method,params} = JSON.parse(line);
            if (id !== undefined) send(methods[method] ? {id,result:methods[method](params ?? {})} : {id,error:{code:-32601,message:"Method not found"}});
        }`;
const viewSource = `<!doctype html><h3 id=head>-</h3><p id=text></p><script>
        const post = m => parent.postMessage({jsonrpc:"2.0",...m},"*"), show = ({content}) => { const s = JSON.parse(content[0].text); head.textContent = "VIEW" === "tile" ? "버전 " + s.version : s.greeting + " " + s.version; text.textContent = "명령 " + s.stamps + "회"; };
        let count = 0;
        addEventListener("message",({source,data}) => {
            if (source !== parent) return;
            if (data.id === "start") post({method:"ui/notifications/initialized",params:{}});
            else if (data.method === "ui/resource-teardown") post({id:data.id,result:{}});
            else if (data.method === "ui/notifications/tool-result") show(data.params);
            else if (data.method === "io.github.luxusio.ccc/notifications/state-changed") post({id:"read" + ++count,method:"tools/call",params:{name:"VIEW",arguments:{}}});
            else if (data.result?.content) show(data.result);
        });
        post({id:"start",method:"ui/initialize",params:{protocolVersion:"2026-01-26",appInfo:{name:"memo",version:"1"},appCapabilities:{}}});</script>`;
function source(folder, version, {permissions = ["session.events","session.provide"], code = mainSource(version)} = {}) {
    mkdirSync(join(folder,"server"),{recursive:true});
    const files = {"server/view.html":viewSource,"server/main.mjs":serverSource,"main.mjs":code,
        "mcp.json":JSON.stringify({$schema:"https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",mcpServers:{memo:{type:"stdio",command:"node",args:["${PLUGIN_ROOT}/server/main.mjs"]}}}),
        "plugin.json":JSON.stringify({$schema:"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",name:id,version,description:"인수 시험용 플러그인",extensions:{"io.github.luxusio.ccc":{api:"0.1",title:"메모 플러그인",
            main:"main.mjs",provides:["gitActions","runtimes","sessionListeners"],permissions,settings:[{key:"greeting",title:"인사말",type:"text",default:"메모",env:"GREETING"}],
            views:[{id:"board",title:"메모판",tool:"board",place:["panel"]},{id:"tile",title:"메모 위젯",tool:"tile",place:["widget"]}],state:["memo://state"]}}},null,2)};
    for (const [path,text] of Object.entries(files)) writeFileSync(join(folder,path),text);
}

let home;
await sandbox(async t => {
    home = t.home;
    const app = t.folder("app"), folder = t.folder("memo-plugin");
    const git = (...args) => execFileSync("/usr/bin/git",["-C",app,"-c","user.name=T","-c","user.email=t@example.org",...args],{env:{HOME:home,GIT_CONFIG_NOSYSTEM:"1"},stdio:"pipe"});
    git("init","-q","-b","main"); writeFileSync(join(app,"a.txt"),"a\n"); git("add","."); git("commit","-qm","first");
    source(folder,"1.0.0");

    let server = await t.serve(app);
    const {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1440,height:900}});
    const page = await t.page(context,server.url), l = (...at) => page.locator(...at);
    let shots = 0;
    picture = async name => { if (pictures) { await t.delay(250); await page.screenshot({path:join(pictures,String(++shots).padStart(2,"0") + "-" + name + ".png")}); } };
    let serverPid = (await server.api("systemState")).pid;
    own(serverPid);

    // What the server and this Mac say. Only children of our own server count: other work uses the same dist.
    const processes = () => { const pids = run("/usr/bin/pgrep","-P",String(serverPid),"-f","plugin/composition/host-process").split("\n").filter(Boolean).map(Number); own(...pids); return pids; };
    const installed = async () => (await server.api("pluginList")).plugins.find(e => e.id === id);
    const kinds = ["gitActions","runtimes","sessionListeners","settings"];
    const contributed = async () => Object.entries((await server.api("pluginContributed",{kinds})).contributions).flatMap(([kind,list]) => list.filter(c => c.plugin?.id === id).map(c => kind + " " + c.id)).concat((await installed())?.state === "running" ? ["view board","view tile"] : []).sort();
    const data = () => run("/usr/bin/find",join(home,".ccc/server"),"(","-name","facts.jsonl","-o","-name","stamps.jsonl",")").split("\n").filter(Boolean);
    const facts = what => data().flatMap(file => readFileSync(file,"utf8").split("\n").filter(Boolean).map(line => JSON.parse(line))).filter(f => f.what === what);
    /** Timers that beat now, by process. */
    const beating = async () => { const from = Date.now(); await t.delay(1100); const ticks = facts("tick").filter(f => f.at > from); return [...new Set(ticks.map(f => f.pid))].map(pid => ({pid,version:ticks.find(f => f.pid === pid).version,ticks:ticks.filter(f => f.pid === pid).length})); };
    const dashboard = async () => (await server.api("dashboardList",{kind:"dashboard"})).items.find(i => i.id === "default");
    const layout = async () => (await server.api("dashboardList",{kind:"layout"})).items[0].doc;
    const sessions = async () => (await server.api("sessionList",{project:(await server.api("projectList")).projects[0].id})).sessions;

    // Ways of the user through the page.
    const show = async s => { await l(`.tree [data-key="s:${s.id}"]`).click(); await page.waitForFunction(k => document.querySelector(".tree [aria-current]")?.dataset.key === k,"s:" + s.id); };
    const card = l(".plugin-card").filter({hasText:"메모 플러그인"}), press = name => card.getByRole("button",{name,exact:true}).click();
    const openCard = async () => { await l("#settings").click(); await l('[data-section="plugins"]').click(); await page.getByRole("button",{name:"플러그인 추가"}).waitFor(); };
    const dash = name => l(".dash-root:visible").getByRole("button",{name,exact:true}), code = l(".dash-code>textarea");
    const openDashboard = async () => { await l('[data-key="v:dashboard"]').click(); await dash("편집").waitFor(); };
    const widget = name => l(`.dash-widget[data-id="${name}"]:visible`), tileFrame = viewIn(page,'.dash-widget[data-id="tile"]');
    const boardFrame = viewIn(page,`[data-panel="${board}"]`);
    const tab = name => l(`#docks .dv-default-tab[data-tab="${name}"]`);
    const saveDashboard = async () => { await dash("변경 검토").click(); await l("dialog").getByRole("button",{name:"저장",exact:true}).click(); await dash("편집").waitFor(); };
    /** What the user sees of the arrangement: every group with its tabs, the shown tab and its share of the window. */
    const arrangement = (where = page) => where.evaluate(() => { const all = document.querySelector("#docks").getBoundingClientRect(), part = n => Math.round(n * 50) / 50;
        return [...document.querySelectorAll("#docks .dv-groupview")].map(g => { const r = g.getBoundingClientRect(); return {tabs:[...g.querySelectorAll(".dv-default-tab")].map(e => e.dataset.tab),front:g.querySelector(".dv-active-tab .dv-default-tab")?.dataset.tab,
            at:[(r.left - all.left) / all.width,(r.top - all.top) / all.height,r.width / all.width,r.height / all.height].map(part)}; }).sort((a,b) => a.at[1] - b.at[1] || a.at[0] - b.at[0]); });
    /** An arrangement may differ by rounding, not by more. */
    const alike = (a, b) => a.length === b.length && a.every((g,i) => JSON.stringify([g.tabs,g.front]) === JSON.stringify([b[i].tabs,b[i].front]) && g.at.every((n,k) => Math.abs(n - b[i].at[k]) <= .021));
    const same = async (expected, what) => { let now; try { await t.until(async () => alike(now = await arrangement(),expected),what); } catch { assert.fail(what + ": " + JSON.stringify(now) + " instead of " + JSON.stringify(expected)); } };

    await t.start(page,"app");
    const [shell] = await sessions();
    own(shell.pid,t.ownerPid());

    const connected = await clause("Connect a local folder on the page and approve it; nothing of it runs before",async () => {
        await openCard();
        await page.getByRole("button",{name:"플러그인 추가"}).click();
        await l("dialog [name=path]").fill(folder);
        await l("dialog").getByRole("button",{name:"추가",exact:true}).click();
        await card.getByRole("button",{name:"확인하고 켜기"}).waitFor();
        for (const text of ["세션이 시작되고 끝날 때 알림 받기","새 세션에서 실행할 명령 정하기"]) await card.getByText(text).waitFor();
        await picture("review");
        assert.deepEqual([processes(),await contributed(),data()],[[],[],[]]);
        await card.getByRole("checkbox",{name:"모든 프로젝트"}).check();
        await press("확인하고 켜기");
        await card.getByText("사용 중",{exact:true}).first().waitFor();
        assert.equal(processes().length,1);
        await picture("running");
        return "two permissions shown, 0 processes before and 1 after the approval";
    });
    if (!connected) return report("NOT VERIFIED","Everything after the connection","real","the plugin did not start");
    const all = await contributed();

    /** Right click on the working copy in the Git panel. Before its state has arrived the panel has no menu. */
    const gitMenu = async () => {
        await page.waitForFunction(() => { const b = [...document.querySelectorAll('[data-panel="git"] button')].find(e => e.textContent === "main"); return b && b.getAttribute("aria-disabled") !== "true"; });
        await l(".git-refs [role=option]",{hasText:"● app"}).first().click({button:"right"});
        await page.getByRole("menuitem").first().waitFor();
        return page.getByRole("menuitem",{name:"메모 남기기"});
    };
    let tool;
    const used = await clause("Its panel, its command in the Git panel and its tool for a new session work next to a running shell",async () => {
        await show(shell);
        await t.tool(page,board);
        await boardFrame.getByText("메모 1.0.0").waitFor();
        await t.tool(page,"git");
        await l('[data-panel="git"]').getByRole("tab",{name:"브랜치"}).click();
        await (await gitMenu()).click();
        await page.getByRole("button",{name:"실행",exact:true}).click();
        await page.getByText("메모를 남겼습니다").first().waitFor();
        await picture("git-command");
        assert.deepEqual(facts("stamp").map(f => f.path),[app]);
        await page.getByLabel("app에 새 세션").click();
        await l("dialog select[name=runtime]").selectOption(id + "/tool");
        await l("dialog button[type=submit]").click();
        await t.sees(page,"memo-tool-1.0.0");
        tool = (await sessions()).find(s => s.refs.runtime === id + "/tool");
        own(tool.pid);
        await tab(board).click();
        await boardFrame.getByText("명령 1회").waitFor();
        await picture("panel-and-tool");
        assert(alive(shell.pid));
        return "panel, one written memo, a session with memo-tool-1.0.0";
    });

    // --- the dashboard: form, code, form
    let saved;
    const edited = await clause("Dashboard edited in the form, in the code and in the form again: every field stays, also of the widget of the plugin",async () => {
        await openDashboard();
        await dash("편집").click();
        await l(".dash-root:visible").getByLabel("위젯 추가").selectOption(tile);
        await widget("tile").getByRole("button",{name:"설정"}).click();
        await l("dialog").getByLabel("이름",{exact:true}).fill("화면에서 지은 이름");
        await l("dialog").getByRole("button",{name:"적용"}).click();
        await picture("form");
        await dash("코드").click();
        const written = JSON.parse(await code.inputValue()), added = written.widgets.find(w => w.id === "tile");
        assert.deepEqual([added.type,added.title],[tile,"화면에서 지은 이름"]);
        // By hand: notes that nobody knows, a widget of another computer, a deep setting, another order.
        written.memo = {why:"손으로 쓴 메모",list:[1,null,{deep:"끝"}],"":"empty name"};
        added.settings = {extra:{colors:["빨강",null],size:1.5}};
        added.title = "코드에서 지은 이름";
        added.note = "tile note";
        written.widgets.unshift({comment:"먼저",type:"other.computer/list",id:"foreign",rect:[8,12,4,2],settings:{q:"a \"b\" <i>"}});
        await code.fill(JSON.stringify(written,null,4));
        await l(".dash-code").getByText("이 컴퓨터에 없는 위젯입니다. 설정은 그대로 보관합니다: other.computer/list").waitFor();
        await picture("code");
        await dash("화면").click();
        await widget("tile").scrollIntoViewIfNeeded();
        const from = await widget("tile").locator("header").boundingBox(), grid = await l(".dash-grid:visible").boundingBox(), column = (grid.width + 10) / 12;
        await page.mouse.move(from.x + 30,from.y + 12); await page.mouse.down();
        await page.mouse.move(from.x + 30 + column * 2,from.y + 14,{steps:6}); await page.mouse.move(from.x + 30 + column * 4,from.y + 12,{steps:6}); await page.mouse.up();
        await widget("recent").getByRole("button",{name:"설정"}).click();
        await l("dialog").getByLabel("이름",{exact:true}).fill("내 세션");
        await l("dialog").getByRole("button",{name:"적용"}).click();
        await widget("tile").getByRole("button",{name:"설정"}).click();
        await l("dialog").getByLabel("이름",{exact:true}).fill("마지막 이름");
        await l("dialog").getByRole("button",{name:"적용"}).click();
        const expected = structuredClone(written), now = expected.widgets.find(w => w.id === "tile");
        now.rect = [4,...now.rect.slice(1)]; now.title = "마지막 이름"; expected.widgets.find(w => w.id === "recent").title = "내 세션";
        await picture("form-again");
        await dash("코드").click();
        // As text, so that the order of the fields counts too.
        assert.equal(JSON.stringify(JSON.parse(await code.inputValue())),JSON.stringify(expected));
        await saveDashboard();
        await widget("tile").locator("header").getByText("마지막 이름").waitFor();
        await tileFrame.getByText("버전 1.0.0").waitFor();
        await widget("foreign").getByText("이 컴퓨터에 없는 위젯입니다. 설정은 그대로 보관합니다.").waitFor();
        assert.equal(JSON.stringify((await dashboard()).doc),JSON.stringify(expected));
        await widget("tile").scrollIntoViewIfNeeded();
        await picture("widget-live");
        saved = JSON.stringify(expected);
        return "form, code, form, code: identical text, saved like that, the widget shows its name";
    });

    // --- the arrangement
    let placed;
    const arranged = await clause("Panels arranged by dragging stay after a reload of the page, with the panel of the plugin",async () => {
        await show(shell);
        const from = await tab(board).boundingBox(), to = await l('[data-panel="session"]').boundingBox();
        await page.mouse.move(from.x + 20,from.y + 12); await page.mouse.down();
        await page.mouse.move(to.x + to.width / 2,to.y + to.height / 2,{steps:8}); await page.mouse.move(to.x + to.width / 2,to.y + to.height - 12,{steps:8});
        await picture("dragging"); await page.mouse.up();
        await t.until(async () => (await arrangement()).length === 3,"the panel has its own group");
        placed = await arrangement();
        assert.deepEqual(placed.map(g => g.tabs).sort(),[["git"],["session"],[board]].sort());
        await t.until(async () => { const {root} = await layout(); return root.children?.[0]?.children?.length === 2; },"the server keeps the arrangement");
        await page.reload();
        await same(placed,"After a reload");
        await boardFrame.getByText("명령 1회").waitFor();
        await picture("arranged");
        return placed.map(g => g.tabs.join("+") + " " + g.at.map(n => Math.round(n * 100)).join("/")).join(", ");
    });

    const laid = await clause("The arrangement edited in the code and in the form keeps every field and the place of the panel of the plugin",async () => {
        await openDashboard();
        await dash("화면 배치").click();
        await dash("코드").click();
        const written = JSON.parse(await code.inputValue()), text = JSON.stringify(written);
        assert(text.includes(board));
        written.memo = {by:"hand",list:[null,"배치 메모"]};
        written.root.children[0].children[1].pinned = true;
        await code.fill(JSON.stringify(written,null,3));
        await dash("화면").click();
        // There and back by keyboard, as in the drawing.
        await l('.dash-chip[data-panel="git"]').focus();
        await page.keyboard.press("ArrowLeft");
        await dash("실행 취소").click();
        await picture("layout-form");
        await dash("코드").click();
        assert.equal(JSON.stringify(JSON.parse(await code.inputValue())),JSON.stringify(written));
        await saveDashboard();
        assert.equal(JSON.stringify(await layout()),JSON.stringify(written));
        await dash("대시보드").click();
        await widget("recent").waitFor();
        await show(shell);
        await same(placed,"After the code of the arrangement was saved");
        return "identical text, the open panels did not move";
    },arranged);
    await clause("The editor of the arrangement knows the running panel of the plugin",async () => {
        await openDashboard();
        await dash("화면 배치").click();
        const chip = l(`.dash-chip[data-panel="${board}"]:visible`);
        await chip.waitFor();
        const seen = {text:await chip.textContent(),title:await chip.getAttribute("title"),missing:(await chip.getAttribute("class")).includes("missing")};
        await picture("layout-names");
        await dash("대시보드").click();
        await widget("recent").waitFor();
        assert.deepEqual(seen,{text:"메모판",title:"",missing:false},"The panel is open and running, but the editor shows " + JSON.stringify(seen));
        return "shown as 메모판";
    },arranged);

    // --- nothing doubles
    const about = ["pluginContributed","pluginViews","pluginOpen","pluginAsk","pluginRead","dashboardList","dashboardCatalog"];
    const tally = list => Object.fromEntries([...new Set(list)].sort().map(name => [name,list.filter(n => n === name).length]));
    let greeting = "메모", other;
    /** Until the page has asked everything that the last step caused. Otherwise that would count for the next one. */
    async function quiet() {
        const asked = () => page.calls.filter(name => about.includes(name)).length;
        for (let before = -1; before !== asked();) {
            before = asked();
            await t.delay(1500);
        }
    }
    /** A setting saved in a second window is one event. What this page asks because of it shows how often it listens. */
    async function reaction() {
        await quiet();
        const next = "인사 " + Math.random().toString(36).slice(2,6), from = page.calls.length;
        await other.locator(`[name="${id}/greeting"]`).fill(next);
        await other.locator(".plugin-card").getByRole("button",{name:"설정 저장"}).click();
        await boardFrame.getByText(next).waitFor();
        greeting = next;
        await quiet();
        return tally(page.calls.slice(from).filter(name => about.includes(name)));
    }
    async function measure() {
        await show(shell);
        await boardFrame.getByText(greeting).waitFor();
        const asked = await reaction();
        const from = page.calls.length, at = Date.now(), beats = await beating();
        // Two rounds of the lists that are read every 10 s, so that one more or less changes the rate by half as much.
        await t.delay(20000 - (Date.now() - at));
        const took = Date.now() - at, calls = tally(page.calls.slice(from)), {gitStatus = 0,...others} = calls;
        const perMinute = Math.round(Object.values(others).reduce((sum,n) => sum + n,0) * 60000 / took);
        // The Git panel waits 3 s after each answer, the number of changes at its button 10 s, and both longer after a slow one.
        // So their rate follows the load, but one of each has a highest one.
        assert(gitStatus <= Math.ceil(took / 3000) + Math.ceil(took / 10000),"gitStatus " + gitStatus + " times in " + took + " ms");
        await page.cdp.send("HeapProfiler.collectGarbage");
        return {contributions:await contributed(),processes:processes(),beats:beats.map(b => b.pid),asked,calls,perMinute,listeners:(await page.cdp.send("Memory.getDOMCounters")).jsEventListeners,
            connections:run("/usr/sbin/lsof","-nP","-a","-p",String(serverPid),"-iTCP","-sTCP:ESTABLISHED","-Fn").split("\n").filter(line => line.startsWith("n")).length};
    }
    const rate = m => `${m.contributions.length} contributions, ${m.processes.length} process, ${m.beats.length} timer, ${m.listeners} listeners, ${m.connections} connections, ${m.perMinute} requests/min`;
    let before;
    const single = await clause("Nothing doubles after 6 reloads of the page and 8 openings of its panel: contributions, process, timer, listeners, requests",async () => {
        other = await t.page(context,server.url + "#v/plugins");
        await other.locator(`[name="${id}/greeting"]`).waitFor();
        // A browser gives a tab behind another one little time: on a busy computer a reload there took 23 s instead of 0.1 s.
        await page.bringToFront();
        // Both measurements see a page that has shown the dashboard once.
        const round = async () => { await openDashboard(); await widget("tile").locator("header").getByText("마지막 이름").waitFor(); await show(shell); };
        await round();
        before = await measure();
        assert.deepEqual([before.contributions,before.processes.length,before.beats],[all,1,before.processes]);
        for (let n = 0; n < 6; n++) { await page.reload(); await boardFrame.getByText(greeting).waitFor(); }
        for (let n = 0; n < 8; n++) await round();
        const after = await measure();
        assert.deepEqual([after.contributions,after.processes,after.beats],[before.contributions,before.processes,before.beats]);
        // One reading may answer several events, so a setting asks for the contributions once more or less. Doubled readings are more than that.
        for (const [name,count] of Object.entries(after.asked))
            assert(count <= (before.asked[name] ?? 0) + (name === "pluginContributed" ? 1 : 0),`One saved setting asks ${name} ${count} times, before ${before.asked[name] ?? 0}`);
        // One listener left behind by each of the 8 openings would already be too many. Lists are read every 10 s, so one round more or less is normal.
        for (const [what,slack] of [["listeners",7],["connections",2],["perMinute",18]])
            assert(after[what] <= before[what] + slack,`${what}: ${before[what]} before, ${after[what]} after. ${JSON.stringify(before.calls)} ${JSON.stringify(after.calls)}`);
        await same(placed,"After 6 reloads");
        return "before: " + rate(before) + "; after: " + rate(after) + "; one saved setting asks " + JSON.stringify(before.asked) + " before and " + JSON.stringify(after.asked) + " after";
    },used,edited,arranged);

    await clause("A session that starts after the reloads is announced to the plugin once, not once per reload",async () => {
        await t.start(page,"app");
        const extra = (await sessions()).find(s => ![shell.id,tool.id].includes(s.id));
        own(extra.pid);
        await t.inMenu(page,"stop").click();
        await l("dialog button",{hasText:"종료"}).last().click();
        await t.until(() => facts("heard").some(f => f.session === extra.id && f.type === "session.ended"),"the end is heard");
        await t.delay(300);
        const heard = facts("heard").map(f => f.type + " " + f.session);
        assert.deepEqual(heard.sort(),["session.ended " + extra.id,"session.started " + extra.id,"session.started " + tool.id].sort());
        return "3 session events of this run, each heard once";
    },used,arranged);

    // --- update
    const shows = async version => {
        await show(shell);
        await boardFrame.getByText(greeting + " " + version,{exact:true}).waitFor();
        await openDashboard();
        await tileFrame.getByText("버전 " + version,{exact:true}).waitFor();
        await widget("tile").locator("header").getByText("마지막 이름").waitFor();
    };
    const updated = await clause("Saved files update the panel and the widget at once; the running session keeps its version; a new permission waits for the user",async () => {
        await openDashboard();
        source(folder,"1.1.0");
        await tileFrame.getByText("버전 1.1.0").waitFor(); // while the user looks at it
        await shows("1.1.0");
        assert.deepEqual((await beating()).map(b => b.version).sort(),["1.0.0","1.1.0"]);
        assert.equal(processes().length,2);
        await show(tool);
        await t.sees(page,"memo-tool-1.0.0");
        assert(alive(tool.pid));
        await t.inMenu(page,"stop").click();
        await l("dialog button",{hasText:"종료"}).last().click();
        await t.until(() => processes().length === 1,"the earlier version ends with its session");
        assert.deepEqual((await beating()).map(b => b.version),["1.1.0"]);
        source(folder,"1.2.0",{permissions:["session.events","session.provide","project.read"]});
        await openCard();
        await card.getByText("버전 1.1.0 → 1.2.0").waitFor();
        await card.getByText("새로 추가: 프로젝트 이름과 연결된 폴더 목록 보기").waitFor();
        await picture("new-permission");
        await shows("1.1.0");
        await openCard();
        await press("업데이트 적용");
        await card.locator("header").getByText("1.2.0").waitFor();
        await shows("1.2.0");
        assert.deepEqual([await contributed(),processes().length],[all,1]);
        return "1.0.0 → 1.1.0 without a reload of the page, 1.2.0 after the approval, settings of the widget kept, 1 process";
    },used,edited,arranged);

    // --- break and recover
    const recovered = await clause("A broken version and a killed process do not take the panel or the widget away; the corrected version follows",async () => {
        source(folder,"1.3.0",{permissions:["session.events","session.provide","project.read"],code:"export function activate( {"});
        await openCard();
        await card.getByText("새 버전을 불러오지 못해 이전 버전을 계속 사용합니다").waitFor();
        await picture("broken");
        await shows("1.2.0");
        const [pid] = processes();
        process.kill(pid,"SIGKILL");
        await t.until(() => { const now = processes(); return now.length === 1 && now[0] !== pid && facts("start").some(f => f.pid === now[0]); },"the process starts again");
        await shows("1.2.0");
        assert.deepEqual((await beating()).map(b => b.pid),processes());
        source(folder,"1.3.1",{permissions:["session.events","session.provide","project.read"]});
        await shows("1.3.1");
        await openCard();
        await card.locator("header").getByText("1.3.1").waitFor();
        assert.equal(await card.locator(".plugin-problem").count(),0);
        assert.deepEqual([await contributed(),processes().length],[all,1]);
        return "1.2.0 went on, one new process after the kill, then 1.3.1 without a message left";
    },updated);

    // --- the earlier version
    const returned = await clause("The user returns to an earlier version; later changes of the folder do not replace it",async () => {
        await openCard();
        await card.getByText(/^버전 \d+개$/).click();
        await picture("versions");
        await card.locator(".ui-row",{hasText:"1.1.0"}).getByRole("button",{name:"되돌리기"}).click();
        await card.getByText("되돌린 버전을 사용 중입니다").waitFor();
        await shows("1.1.0");
        source(folder,"1.4.0");
        await t.delay(1500);
        await shows("1.1.0");
        const {versions,active} = await installed();
        assert.deepEqual([await contributed(),processes().length,versions.find(v => v.revision === active)?.version],[all,1,"1.1.0"]);
        return "1.1.0 runs, 1.4.0 in the folder is left alone";
    },recovered);

    await clause("After all of this the arrangement and the dashboard are what the user made",async () => {
        await show(shell);
        await same(placed,"After the updates");
        assert.equal(JSON.stringify((await dashboard()).doc),saved);
        const {memo,root} = await layout();
        assert.deepEqual([memo,root.children[0].children[1].pinned],[{by:"hand",list:[null,"배치 메모"]},true]);
        return "same groups, tabs and sizes, identical dashboard text, the notes in the arrangement are kept";
    },edited,arranged,laid);

    // --- another server
    const restarted = await clause("After a restart of the server the arrangement, the dashboard and the chosen version are there, also in a new window",async () => {
        const old = processes(), origin = new URL(server.url).origin;
        await other.close();
        await l("#settings").click();
        await l("[data-section=system]").click();
        await l(".sys-panel").getByText("PID " + serverPid).waitFor();
        await l(".sys-panel").getByRole("button",{name:"다시 시작",exact:true}).click();
        await l("dialog button",{hasText:"다시 시작"}).last().click();
        await l(".sys-panel [role=status]").getByText("서버를 다시 시작했습니다.").waitFor({timeout:30000});
        const url = page.url().split("#")[0];
        server = {...server,url,api:async (action, params = {}) => {
            const response = await fetch(url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:origin},body:JSON.stringify({action,...params})}), value = await response.json();
            if (!response.ok) throw Object.assign(new Error(action + " " + value.code + " " + value.message),{code:value.code});
            return value;
        }};
        const next = (await server.api("systemState")).pid;
        assert.notEqual(next,serverPid);
        serverPid = next; own(next);
        await t.until(async () => (await installed())?.state === "running" && processes().length === 1,"the plugin runs again");
        assert(old.every(pid => !alive(pid)),"The process of the former server ended");
        await shows("1.1.0");
        await show(shell);
        await same(placed,"In the open page");
        const fresh = await t.page(await browser.newContext({viewport:{width:1440,height:900}}),server.url);
        await fresh.locator(`.tree [data-key="s:${shell.id}"]`).click();
        await viewIn(fresh,`[data-panel="${board}"]`).getByText(greeting + " 1.1.0").waitFor();
        await t.until(async () => alike(await arrangement(fresh),placed),"the same arrangement in a new window");
        await fresh.context().close();
        assert.equal(JSON.stringify((await dashboard()).doc),saved);
        assert.deepEqual([await contributed(),(await beating()).map(b => b.pid)],[all,processes()]);
        assert(alive(shell.pid));
        await picture("after-restart");
        return "restarted from the page. The shell goes on, 1 process, " + all.length + " contributions";
    },returned);

    // --- off and on
    const gone = "이 컴퓨터에 없는 위젯입니다. 설정은 그대로 보관합니다.";
    /** Form, code and form again while the plugin is missing. Everything else must stay as it was written. */
    async function editWithout(title) {
        const expected = JSON.parse(saved);
        await openDashboard();
        await widget("tile").getByText(gone).waitFor();
        await dash("편집").click();
        await widget("tile").focus(); await page.keyboard.press("ArrowLeft"); // to the free side, so that nothing makes room
        await dash("코드").click();
        const written = JSON.parse(await code.inputValue());
        written.memo.title = title; expected.memo.title = title;
        await code.fill(JSON.stringify(written));
        await dash("화면").click();
        await widget("tile").focus(); await page.keyboard.press("ArrowRight");
        await widget("attention").getByRole("button",{name:"설정"}).click();
        await l("dialog").getByLabel("이름",{exact:true}).fill(title);
        await l("dialog").getByRole("button",{name:"적용"}).click();
        expected.widgets.find(w => w.id === "attention").title = title;
        await saveDashboard();
        saved = JSON.stringify(expected);
        assert.equal(JSON.stringify((await dashboard()).doc),saved);
    }
    const off = await clause("Turned off: its process, panel, command, tool and widget are gone; the dashboard can be edited and keeps the widget",async () => {
        await openCard();
        await press("끄기");
        await card.getByText("꺼짐").waitFor();
        assert.deepEqual([processes(),await contributed()],[[],[]]);
        await show(shell);
        await tab(board).waitFor({state:"detached"});
        assert.equal(await l(`.tools [data-plugin="${board}"]`).count(),0);
        await l('[data-panel="git"]').getByRole("tab",{name:"브랜치"}).click();
        // The Git panel was hidden. It reads the commands again when it is shown, which takes a moment.
        let offered = 1;
        for (const end = Date.now() + 2000; offered && Date.now() < end;) { offered = await (await gitMenu()).count(); await page.keyboard.press("Escape"); }
        await page.getByLabel("app에 새 세션").click();
        await l("dialog select[name=runtime]").waitFor();
        const tools = await l("dialog select[name=runtime] option").evaluateAll(all => all.map(o => o.value));
        await l("dialog").getByRole("button",{name:"취소"}).click();
        await editWithout("꺼진 동안");
        await widget("tile").scrollIntoViewIfNeeded();
        await picture("off");
        assert(!tools.includes(id + "/tool"),"The new session dialog still offers the tool");
        assert.equal(offered,0,"The Git menu still offers the command 2 s after the plugin was turned off");
        return "0 processes, 0 contributions, form and code edits saved around the widget";
    },restarted);
    const on = await clause("Turned on again: the widget shows its settings, everything is registered once",async () => {
        await openCard();
        await press("켜기");
        await card.getByText("사용 중",{exact:true}).first().waitFor();
        await openDashboard();
        await widget("tile").locator("header").getByText("마지막 이름").waitFor();
        await tileFrame.getByText("버전 1.1.0").waitFor();
        assert.deepEqual([await contributed(),(await beating()).map(b => b.pid)],[all,processes()]);
        assert.equal(processes().length,1);
        return "version 1.1.0 with the name from the dashboard";
    },off);
    await clause("Turned on again: its panel is back at the place that the user gave it",async () => {
        await show(shell);
        await t.delay(1000);
        const open = await tab(board).count();
        await picture("on-again-before-reload"); await same(placed,"before a reload"); assert.equal(open,1,"open before a reload");
        await page.reload();
        await t.delay(1500);
        await picture("on-again");
        await same(placed,`Its tab is ${open ? "open" : "missing"} before a reload. After off, on and a reload`);
        return "same groups";
    },on);

    // --- removal
    const removed = await clause("Removed: nothing of it is left except the entry of its widget with all settings, which survives the form and the code",async () => {
        await openCard();
        await press("제거");
        await picture("remove-question");
        await l("dialog").getByRole("button",{name:"제거"}).click();
        await card.waitFor({state:"detached"});
        assert.deepEqual([processes(),await contributed(),data(),await installed()],[[],[],[],undefined]);
        assert.equal(run("/usr/bin/find",join(home,".ccc/server/plugins"),"-name","*memo*"),"");
        assert(existsSync(join(folder,"main.mjs")));
        await editWithout("제거한 뒤");
        await page.reload();
        await widget("tile").getByText(gone).waitFor();
        await widget("tile").scrollIntoViewIfNeeded();
        await picture("removed");
        const kept = (await dashboard()).doc.widgets.find(w => w.id === "tile");
        assert.deepEqual(kept,{id:"tile",type:tile,rect:JSON.parse(saved).widgets.find(w => w.id === "tile").rect,title:"마지막 이름",settings:{extra:{colors:["빨강",null],size:1.5}},note:"tile note"});
        assert(alive(shell.pid));
        return "0 processes, contributions and stored files. The folder of the user is untouched. The widget says that it is missing and keeps its settings";
    },off);
    await clause("Connected once more: the kept widget works again with its former settings",async () => {
        await openCard();
        await page.getByRole("button",{name:"플러그인 추가"}).click();
        await l("dialog [name=path]").fill(folder);
        await l("dialog").getByRole("button",{name:"추가",exact:true}).click();
        await card.getByRole("checkbox",{name:"모든 프로젝트"}).check();
        await press("확인하고 켜기");
        await card.getByText("사용 중",{exact:true}).first().waitFor();
        await openDashboard();
        await widget("tile").locator("header").getByText("마지막 이름").waitFor();
        await tileFrame.getByText("버전 1.4.0").waitFor();
        assert.deepEqual([await contributed(),processes().length],[all,1]);
        return "1.4.0 of the folder with the name from the dashboard";
    },removed);
    await clause("The pages reported no error",() => { assert.deepEqual(t.problems,[]); return "no exception and no console error"; });
    processes();
    // The first server is only the parent of its successor now. Its end takes the successor along.
    await server.end("SIGTERM");
});
await clause("Every process of this run has ended and its folder is gone",async () => {
    for (const end = Date.now() + 5000; Date.now() < end && remaining().length;) await new Promise(done => setTimeout(done,100));
    const still = remaining();
    for (const pid of still) process.kill(pid,"SIGKILL");
    assert.deepEqual(still,[]);
    assert(!existsSync(home));
    return mine.size + " processes";
});
const failed = results.filter(r => r.verdict === "FAIL").length, open = results.filter(r => r.verdict === "NOT VERIFIED").length;
console.log(`${results.length} clauses, ${failed} failed, ${open} not verified, ${Math.round((Date.now() - began) / 1000)} s`);
if (failed) process.exitCode = 1;
