// Dashboard, Graph and Inbox in real Chromium against a real CCC server in a temporary HOME.
// The page shell and the agent CLI are stand-ins. Nothing contacts an outside service.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/dashboard-panels.mjs   (after a build)
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { api, browse, end, env, finish, home, pass, serve, until } from "./dashboard-support.mjs";
import { jira } from "./integration-standins.mjs";

let tracker, failure;
try {
    await serve();
    const {page,problems,open,shot,by,more,calls} = await browse();
    const saved = async id => (await api("dashboardList",{kind:"dashboard"})).items.find(i => i.id === id);
    const [{id:project}] = (await api("projectList")).projects;

    // --- dashboard: live, drag, keyboard, undo, code, review
    await open("dashboard",{project});
    await page.waitForSelector('.dash-widget[data-id="recent"]');
    await page.getByText("아직 세션이 없습니다.").waitFor();
    await shot("dashboard-live");
    const before = (await calls()).length;
    await by("편집").click();
    await page.waitForSelector(".dash-edit");
    const rect = async id => { const r = await page.evaluate(id => document.querySelector('.dash-widget[data-id="' + id + '"]').style.gridArea,id); return r.replace(/span /g,"").split(" / ").map(Number); };
    assert.deepEqual(await rect("recent"),[1,1,4,6]);
    const header = await page.locator('.dash-widget[data-id="recent"]>header').boundingBox();
    await page.mouse.move(header.x + 40,header.y + 12); await page.mouse.down();
    await page.mouse.move(header.x + 300,header.y + 60,{steps:5}); await page.mouse.move(header.x + 40 + 640,header.y + 12,{steps:8}); await page.mouse.up();
    assert.deepEqual(await rect("recent"),[1,7,4,6]);
    assert.equal((await rect("attention"))[0],5); // pushed below, not overlapped
    await shot("dashboard-edit");
    // Escape cancels a drag in progress.
    await page.mouse.move(header.x + 700,header.y + 12); await page.mouse.down(); await page.mouse.move(header.x + 100,header.y + 200,{steps:4});
    await page.keyboard.press("Escape"); await page.mouse.up();
    assert.deepEqual(await rect("recent"),[1,7,4,6]);
    await by("실행 취소").click();
    assert.deepEqual([await rect("recent"),await rect("attention")],[[1,1,4,6],[1,7,4,6]]);
    await by("다시 실행").click();
    assert.deepEqual(await rect("recent"),[1,7,4,6]);
    await page.locator('.dash-widget[data-id="usage"]').focus();
    await page.keyboard.press("ArrowLeft"); await page.keyboard.press("Shift+ArrowDown");
    const usage = await rect("usage");
    assert.equal(usage[1],8); assert.equal(usage[2],6);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.id),"usage");
    // The parts glide to their places.
    await page.evaluate(() => Promise.all(document.querySelector(".dash-edit").getAnimations({subtree:true}).filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished)));
    const handle = await page.locator('.dash-widget[data-id="changes"] .dash-handle'); await handle.scrollIntoViewIfNeeded();
    const h = await handle.boundingBox(); await page.mouse.move(h.x + 10,h.y + 10); await page.mouse.down(); await page.mouse.move(h.x - 300,h.y + 10,{steps:6}); await page.mouse.up();
    assert.ok((await rect("changes"))[3] < 12);
    pass("drag, resize, keyboard, cancel, undo and redo");
    assert.deepEqual((await calls()).slice(before).filter(a => !["eventList","dashboardQuery","inboxList"].includes(a)),[]);
    const quiet = (await calls()).length; await delay(700);
    assert.deepEqual((await calls()).slice(quiet).filter(a => a !== "eventList"),[]); // editing reads nothing

    await by("코드").click();
    const code = page.locator(".dash-code>textarea"), text = await code.inputValue(), document_ = JSON.parse(text);
    document_.theme = {kept:[1,{deep:null}]}; document_.widgets[0].filter = {runtime:["codex"]};
    document_.widgets.push({memo:"mine",id:"later",type:"acme.unknown",rect:[0,60,3,2],settings:{q:"a \"b\""}});
    await code.fill(JSON.stringify(document_).replace('"columns":12','"columns":12,"columns":6'));
    await page.getByText("같은 항목이 두 번 있습니다: columns").waitFor();
    assert.equal(await page.locator(".dash-code .dash-widget").count(),5); // the last readable state stays
    await code.fill(JSON.stringify(document_,null,2));
    await page.getByText("이 컴퓨터에 없는 위젯입니다. 설정은 그대로 보관합니다: acme.unknown").waitFor();
    await shot("dashboard-code");
    await by("화면").click();
    await page.locator('.dash-widget[data-id="later"]').focus(); await page.keyboard.press("ArrowRight");
    await page.locator('.dash-widget[data-id="recent"]').getByRole("button",{name:"설정"}).click();
    await page.getByLabel("이름").last().fill("내 세션");
    // A number that does not fit is corrected in the open form, not refused after the review.
    const rows = page.getByLabel("표시할 개수"), before_ = await rows.inputValue();
    await rows.fill("500"); await by("적용").click();
    await page.getByRole("dialog").getByText("1에서 100 사이의 숫자를 입력하세요.").waitFor();
    await rows.fill(before_); await by("적용").click(); await page.getByRole("dialog").waitFor({state:"detached"});
    await by("코드").click();
    const expected = structuredClone(document_); expected.widgets.at(-1).rect = [1,60,3,2]; expected.widgets.find(w => w.id === "recent").title = "내 세션";
    assert.equal(JSON.stringify(JSON.parse(await code.inputValue())),JSON.stringify(expected));
    await by("화면").click();
    await by("변경 검토").click();
    await page.getByRole("dialog").getByText("widgets[later]",{exact:true}).waitFor();
    await shot("dashboard-review");
    await by("저장").click();
    await page.waitForFunction(() => !document.querySelector(".dash-edit") && document.querySelector(".dash-grid"));
    assert.equal(JSON.stringify((await saved("default")).doc),JSON.stringify(expected));
    pass("visual -> code -> visual keeps every field, saved after a review");

    // --- a second editor saves first
    await by("편집").click();
    await page.locator('.dash-widget[data-id="graph"]').focus(); await page.keyboard.press("Delete");
    const other = await saved("default");
    await api("dashboardSave",{kind:"dashboard",id:"default",base:other.revision,doc:{...other.doc,title:"다른 창"}});
    await by("변경 검토").click(); await by("저장").click();
    await page.getByText("다른 화면에서 먼저 저장했습니다").waitFor();
    assert.equal((await saved("default")).doc.title,"다른 창"); // nothing overwritten yet
    await shot("dashboard-conflict");
    await by("내 내용으로 저장").click();
    await page.waitForFunction(() => !document.querySelector(".dash-edit") && document.querySelector(".dash-grid"));
    assert.equal((await saved("default")).doc.widgets.some(w => w.id === "graph"),false);
    pass("a second editor is not overwritten without a decision");

    // --- export, import preview without effects
    const download = page.waitForEvent("download"); await more("내보내기");
    const file = JSON.parse(readFileSync(await (await download).path(),"utf8"));
    assert.deepEqual(file.dashboards[0].theme,{kept:[1,{deep:null}]});
    file.dashboards[0].widgets.push({id:"go",type:"ccc.action",rect:[0,100,2,1],automationId:"rm-all"},{id:"evil",type:"evil.page",rect:[4,100,2,1]});
    file.dashboards.push({schemaVersion:1,id:"team",title:"팀 화면",columns:6,widgets:[{id:"a",type:"ccc.attention",rect:[0,0,6,3]}]});
    const state = () => readFileSync(join(home,".ccc/server/dashboard/documents.json"),"utf8"), stored = state();
    // The event of the last save leads to one more reading a moment later.
    await delay(1000);
    await page.evaluate(() => { window.calls.length = 0; });
    const chooser = page.waitForEvent("filechooser"); await more("가져오기");
    await (await chooser).setFiles({name:"x.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(file))});
    await page.getByText("가져올 내용 확인").waitFor();
    for (const d of await page.locator("dialog details").all()) await d.locator("summary").click();
    await delay(500);
    await shot("import-preview");
    const during = new Set((await calls()).filter(a => !["eventList","dashboardList"].includes(a)));
    assert.deepEqual([...during],["settingsReview"]);
    assert.equal(state(),stored);
    await by("적용").click();
    await page.waitForFunction(() => window.said.some(s => s[0] === "설정을 적용했습니다."));
    const items = (await api("dashboardList",{kind:"dashboard"})).items;
    assert.deepEqual(items.map(i => i.id).sort(),["default","default-copy","team"]);
    pass("import preview has no effects, an existing dashboard is copied by default");

    // --- narrow screen
    await page.setViewportSize({width:420,height:800});
    await page.waitForFunction(() => document.querySelector(".dash-narrow .dash-widget"));
    // The dialog of the import, with its sample, takes a moment to go.
    await page.locator("dialog").waitFor({state:"detached"});
    const lefts = await page.evaluate(() => [...document.querySelectorAll(".dash-widget")].map(w => Math.round(w.getBoundingClientRect().left)));
    assert.equal(new Set(lefts).size,1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await shot("dashboard-narrow");
    await page.setViewportSize({width:1280,height:900});
    // --- layout: drag a panel to an edge
    await by("화면 배치").click(); await page.waitForSelector(".dash-scheme"); await by("편집").click();
    await page.getByLabel("패널 추가").selectOption("git");
    const chip = await page.locator('.dash-chip[data-panel="git"]').boundingBox(), first = await page.locator('.dash-group[data-path="0"]').boundingBox();
    await page.mouse.move(chip.x + 8,chip.y + 8); await page.mouse.down(); await page.mouse.move(first.x + first.width / 2,first.y + first.height - 8,{steps:6}); await shot("layout-drag"); await page.mouse.up();
    await by("변경 검토").click(); await by("저장").click();
    await until(async () => (await api("dashboardList",{kind:"layout"})).items[0].doc.root.split === "column","layout saved");
    pass("one column on a narrow screen, screen layout by drag and drop");

    // --- the real dock and the document describe the same arrangement
    const layout = async () => (await api("dashboardList",{kind:"layout"})).items[0];
    const put = async root => { const {revision,doc} = await layout(); return api("dashboardSave",{kind:"layout",id:"default",base:revision,doc:{...doc,memo:"mine",root}}); };
    await put({split:"row",sizes:[3,1],children:[{tabs:["session"],pinned:true},{tabs:["git","acme.board"]}]});
    await page.evaluate(() => window.dock());
    assert.deepEqual(await page.evaluate(() => theDock.panels.map(p => p.id + Math.round(p.api.width))),["session900","git300"]);
    await delay(1200); assert.deepEqual((await layout()).doc.root.children[0],{tabs:["session"],pinned:true}); // showing it changes nothing
    await page.evaluate(() => { theDock.addPanel({id:"terminal",component:"terminal",position:{referencePanel:"session",direction:"below"}}); });
    const moved = await until(async () => { const {doc} = await layout(); return JSON.stringify(doc.root).includes("terminal") && doc; },"dock saved");
    assert.equal(moved.memo,"mine");
    assert.deepEqual([moved.root.split,moved.root.children[0].split,moved.root.children[1].tabs],["row","column",["git","acme.board"]]);
    assert.equal(moved.root.children[0].children[0].pinned,true);
    await put({split:"column",children:[{tabs:["terminal"]},{tabs:["session"]}]});
    await page.waitForFunction(() => theDock.panels.length === 2 && theDock.panels.every(p => Math.round(p.api.width) === 1200));
    pass("dock and code change the same layout document");

    // --- inbox: a real agent question across a server crash
    const client = randomUUID(), start = more => api("sessionStart",{project,environment:"local",client,requestId:randomUUID(),cols:80,rows:24,...more});
    const agent = await start({runtime:"claude"}), child = await start({runtime:"shell",parent:agent.id});
    let cursor = 0, output = "";
    const read = async wanted => until(async () => { const p = await api("sessionRead",{project,id:agent.id,client,after:cursor,wait:200}); cursor = p.cursor; output += p.data; return output.includes(wanted); },wanted);
    const type = async line => api("sessionInput",{project,id:agent.id,client,data:line + "\r"});
    await read("READY"); await api("sessionClaim",{project,id:agent.id,client});
    await type("ask 배포할까요? <img src=x onerror=alert(1)>"); await read("ASKED"); await type("helper"); await read("HELPER");
    await open("inbox",{project});
    await page.getByText("배포할까요? <img src=x onerror=alert(1)>").waitFor();
    assert.equal(await page.locator("article img").count(),0);
    await page.locator("article textarea").fill("내일 배포");
    assert.equal(await page.evaluate(() => window.panel().dirty()),true);
    await api("dashboardSelect",{kind:"dashboard",id:"team"}); // an unrelated event
    assert.equal(await page.locator("article textarea").inputValue(),"내일 배포");
    await shot("inbox-question");
    await by("답변 보내기").click();
    await page.waitForFunction(() => window.said.length === 0 && !document.querySelector("article textarea"));
    await until(async () => (await api("inboxList")).notices[0].state === "delivering","queued answer");
    await end("SIGKILL"); // before the agent fetched the answer
    await serve();
    await until(async () => (await api("inboxList")).notices[0].state === "delivering","answer queued again");
    output = ""; await api("sessionClaim",{project,id:agent.id,client}); await type("fetch"); await read('GOT ["내일 배포"]');
    assert.equal((await api("inboxList")).notices[0].state,"delivered");
    output = ""; await type("fetch"); await read("GOT []");
    const inbox = readFileSync(join(home,".ccc/server/inbox/notices.json"),"utf8");
    assert.ok(!inbox.includes("배포"));
    assert.ok(!JSON.stringify(await api("eventList",{after:0})).includes("배포"));
    await open("inbox",{project}); await page.getByLabel("표시할 알림").selectOption("all"); await page.getByText("답변을 전달했습니다.").waitFor();
    pass("an answer survives a killed server and reaches the agent once");

    // --- graph: real sessions, then 200
    await type("helper"); await delay(100);
    await open("graph",{project});
    await page.waitForSelector('.node[data-id="' + child.id + '"]');
    assert.equal(await page.locator(".edge.created").count(),1);
    await by("작업 사본").click();
    assert.equal(await page.locator(".node.checkout").count(),1); assert.equal(await page.locator(".edge.uses").count(),2);
    await page.locator('.node[data-id="' + agent.id + '"]').click();
    await page.getByText("Explore").waitFor(); await page.getByText("실행 중").last().waitFor();
    await shot("graph-real");
    await by("세션 열기").click();
    assert.deepEqual(await page.evaluate(() => window.opened.at(-1)),["select",{project,session:agent.id}]);
    // Below a session: only what belongs to it, whatever else runs. The choice leads to all of them.
    const alone = await start({runtime:"shell"}), drawnNow = () => page.locator(".node.session").evaluateAll(all => all.map(n => n.dataset.id).sort()), pair = [agent.id,child.id].sort();
    await open("graph",{project,session:child.id});
    await page.waitForSelector('.node.own[data-id="' + child.id + '"]');
    assert.deepEqual(await drawnNow(),pair);
    await page.getByLabel("보여 줄 범위").selectOption({label:"모든 프로젝트"});
    await page.waitForSelector('.node[data-id="' + alone.id + '"]');
    assert.equal(await page.locator(".node.own").count(),0);
    await open("graph",{project,session:alone.id});
    await page.getByText("아직 이어진 세션이 없습니다.").waitFor();
    assert.deepEqual(await drawnNow(),[alone.id]);
    await shot("graph-alone");
    // The panel stays open while the user goes to another session.
    await page.evaluate(scope => window.turn(scope),{project,session:agent.id});
    await page.waitForSelector('.node.own[data-id="' + agent.id + '"]');
    assert.deepEqual(await drawnNow(),pair);
    pass("the relations of one session, alone and with others, and of all sessions");
    await page.evaluate(() => {
        const sessions = Array.from({length:200},(_,i) => ({id:"s-" + i,project:"p" + i % 4,title:["로그인 개발","변경 검토","대안 구현"][i % 3],runtime:["claude","codex","shell"][i % 3],state:i % 4 ? "running" : "exited",completed:false,external:false}));
        const edges = sessions.flatMap((s,i) => [...(i >= 40 ? [{kind:"created",from:"s-" + (i % 4 + 4 * ((i >> 2) % Math.max(1,i >> 4))),to:s.id}] : []),...(i % 9 === 0 && i + 4 < 200 ? [{kind:"talks",from:s.id,to:"s-" + (i + 4)}] : []),{kind:"uses",from:s.id,to:"c" + i % 8}]);
        const checkouts = Array.from({length:8},(_,i) => ({id:"c" + i,project:"p" + i % 4,name:"app-" + i,path:"/x"}));
        window.intercept = (a,p) => a === "dashboardQuery" && p.query === "graph" ? Promise.resolve({sessions,edges,checkouts}) : undefined;
        window.t0 = performance.now();
        return window.show("graph");
    });
    await page.waitForSelector('.node[data-id="s-199"]');
    const drawn = await page.evaluate(() => performance.now() - window.t0);
    await page.getByLabel("끝난 세션 표시").check();
    assert.equal(await page.locator(".node.session").count(),200);
    await by("작업 사본").click();
    const cost = await page.evaluate(async () => {
        const times = [], input = document.querySelector("input[type=search]"), box = document.querySelector(".graph-canvas");
        for (const value of ["로","로그","로그인",""]) { const t = performance.now(); input.value = value; input.dispatchEvent(new Event("input")); box.getBoundingClientRect(); await new Promise(requestAnimationFrame); times.push(performance.now() - t); }
        const t = performance.now(); document.querySelector('.node[data-id="s-5"]').dispatchEvent(new MouseEvent("click",{bubbles:true})); box.getBoundingClientRect();
        return {search:Math.max(...times),select:performance.now() - t,width:box.scrollWidth,height:box.scrollHeight};
    });
    await shot("graph-200");
    console.log("graph with 200 sessions: first paint " + drawn.toFixed(0) + " ms, search " + cost.search.toFixed(0) + " ms, select " + cost.select.toFixed(0) + " ms, drawing " + cost.width + "x" + cost.height);
    assert.ok(drawn < 1500 && cost.search < 200 && cost.select < 100);
    pass("graph of real sessions and of 200 sessions");

    // --- one session in two folders is one node with two connections
    const second = join(home,"lib"); mkdirSync(second); execFileSync("git",["init","-q"],{cwd:second,env});
    const connected = await api("checkoutConnect",{project,path:second}), ids = connected.checkouts.map(c => c.id);
    const both = await start({runtime:"shell",checkout:ids[0],checkouts:ids});
    await open("graph",{project});
    await page.waitForSelector('.node[data-id="' + both.id + '"]'); await by("작업 사본").click();
    assert.equal(await page.locator('.node[data-id="' + both.id + '"]').count(),1);
    assert.equal(await page.locator('.edge.uses[data-from="' + both.id + '"]').count(),2);
    assert.equal(await page.locator(".node.checkout").count(),2);
    await shot("graph-two-folders");
    pass("a session in two folders is one node linked to both");

    // --- widgets of an installed extension, issues of a connected tracker (a stand-in for Jira)
    const widget = join(home,"widget"); mkdirSync(widget);
    writeFileSync(join(widget,"ccc-extension.json"),JSON.stringify({manifest:1,id:"test.board",name:"Board",version:"1.0.0",sdk:"1.0",main:"main.mjs",capabilities:["widgets","queries"],permissions:[]}));
    writeFileSync(join(widget,"main.mjs"),`export function activate(c) { c.register("queries",{id:"items",run:async p => [{name:"<b>" + p.settings.team + "</b>",state:"ok"}]});
        c.register("widgets",{id:"list",title:"목록 위젯",minimum:[2,2],settings:[{key:"team",title:"팀",type:"text"}],source:{query:"items"}});
        c.register("widgets",{id:"view",title:"화면 위젯",minimum:[2,2],settings:[],source:{page:"p.html"}}); }`);
    writeFileSync(join(widget,"p.html"),"<p id=x>frame</p><script>const draw = () => ccc.query('items',{settings:ccc.settings}).then(v => { x.textContent = v[0].name; }); ccc.onRefresh(draw)</script>");
    const {extension,revision:copy} = await (async () => { await api("extensionConnect",{path:widget}); const found = JSON.stringify(await api("extensionList")); return {extension:"test.board",revision:/"revision":"([^"]+)"/.exec(found)[1]}; })();
    await api("extensionApprove",{extension,revision:copy,permissions:[]});
    await until(async () => (await api("dashboardCatalog")).widgets.some(w => w.id === "test.board/list"),"extension widgets");
    await open("dashboard",{project}); await page.waitForSelector(".dash-grid"); await by("편집").click();
    const offered = await page.getByLabel("위젯 추가").locator("option").allTextContents();
    assert.ok(offered.includes("목록 위젯") && !offered.includes("이슈"),"no tracker, no issue widget: " + offered);
    await by("편집 끝내기").click();
    tracker = await jira("tok-SECRET",[{key:"AB-1",title:"<i>첫 이슈</i>",versions:["TMF 1"],cycle:"정기"}]);
    const {id:connection} = await api("integrationConnectionSave",{kind:"jira-server",name:"Jira",baseUrl:tracker.url});
    await api("integrationTokenSet",{id:connection,token:"tok-SECRET",baseUrl:tracker.url});
    await api("dashboardSave",{kind:"dashboard",id:"mix",base:0,doc:{schemaVersion:1,id:"mix",columns:12,widgets:[{id:"l",type:"test.board/list",rect:[0,0,4,3],settings:{team:"QA"}},{id:"v",type:"test.board/view",rect:[4,0,4,3],settings:{team:"FRAME"}},
        {id:"i",type:"ccc.issues",rect:[0,3,8,3],settings:{query:"assignee = currentUser()"}}]}});
    await api("dashboardSelect",{kind:"dashboard",id:"mix"});
    await open("dashboard",{project});
    await page.getByText("<b>QA</b>").waitFor();
    await page.frameLocator(".dash-widget iframe").getByText("<b>FRAME</b>").waitFor();
    const link = page.getByRole("link",{name:/AB-1/}); await link.waitFor();
    assert.equal(await link.getAttribute("href"),tracker.url + "/browse/AB-1"); assert.equal(await page.locator(".dash-widget i:not(.ui-dot)").count(),0);
    await shot("dashboard-extensions");
    pass("extension query and page widgets, and issues of a connected tracker");

    // --- the integration tells the inbox about a missing mapping, then takes it back
    const waiting = await api("integrationIssueStart",{connection,key:"AB-1"});
    assert.deepEqual([waiting.state,waiting.reason],["waiting","mapping"]);
    await open("inbox"); await page.getByText("AB-1 시작 대기").waitFor();
    assert.equal(await page.locator("article textarea").count(),0); // answered in the settings, not here
    await shot("inbox-integration");
    await by("연동 설정 열기").click(); assert.deepEqual(await page.evaluate(() => window.opened.at(-1)),["open","integrations"]);
    await by("확인").click(); await page.getByText("확인할 알림이 없습니다.").waitFor();
    await api("integrationIssueCancel",{id:waiting.id});
    await until(async () => (await api("inboxList")).notices.find(n => n.feature === "integration").state === "closed","notice closed");
    pass("a missing mapping is one notice and closes with its issue");

    // --- action button. The automation feature is a stand-in here.
    const button_ = {schemaVersion:1,id:"act",columns:12,widgets:[{id:"go",type:"ccc.action",rect:[0,0,4,1],automationId:"r1"},{id:"ext",type:"acme/list",rect:[4,0,4,3],settings:{team:"a"}}]};
    await page.evaluate(doc => {
        window.starts = [];
        window.intercept = (a,p) => a === "dashboardList" ? Promise.resolve({items:[{id:"act",revision:1,builtin:false,doc}],selected:"act",standard:doc})
            : a === "dashboardCatalog" ? Promise.resolve({widgets:[{id:"ccc.action",title:"실행 버튼",minimum:[2,1],settings:[],source:{automation:true},available:true},{id:"acme/list",title:"목록",minimum:[1,1],settings:[],source:{query:"items"},extension:"acme",available:true}],automations:[{id:"r1",title:"검토 시작",enabled:true}],projects:[]})
            : a === "extensionQuery" ? Promise.resolve({value:[{name:"<b>first</b>",state:p.parameters.settings.team}]})
            : a === "dashboardStart" ? (starts.push(p.requestId), starts.length === 1 ? Promise.reject(new RequestError("unconfirmed","lost",undefined,{kind:"unsure"})) : Promise.resolve({run:"x"})) : undefined;
        return window.show("dashboard");
    },button_);
    await by("검토 시작").click(); await page.getByText("시작됐는지 확인하지 못했습니다.").waitFor();
    await by("검토 시작").click(); await page.getByText("시작했습니다.").waitFor(); await by("검토 시작").click();
    await page.waitForFunction(() => window.starts.length === 3);
    const starts = await page.evaluate(() => window.starts);
    assert.equal(starts[0],starts[1]); assert.notEqual(starts[1],starts[2]);
    await page.getByText("<b>first</b>").waitFor();
    await shot("action");
    await by("편집").click();
    const spot = await page.locator(".dash-widget .dash-action button").boundingBox(); await page.mouse.click(spot.x + 5,spot.y + 5); await delay(100);
    assert.equal(await page.evaluate(() => window.starts.length),3);
    pass("an action button starts one run per press and nothing while editing");

    // --- hidden panels are silent, disposing removes every listener
    for (const id of ["dashboard","graph","inbox"]) {
        await page.evaluate(id => { window.intercept = undefined; return window.show(id); },id); await delay(500);
        await page.evaluate(() => window.panel().setVisible(false)); await delay(200);
        const n = (await calls()).filter(a => a !== "eventList").length; await delay(id === "graph" ? 5500 : 800);
        assert.equal((await calls()).filter(a => a !== "eventList").length,n,id);
        await page.evaluate(() => window.panel().dispose()); assert.equal(await page.evaluate(() => window.pending()),0,id);
    }
    pass("hidden panels send nothing, removed panels leave nothing");
    assert.deepEqual(problems,[]);
} catch (error) { failure = error; throw error; }
finally { await tracker?.close?.(); await finish(failure); }
