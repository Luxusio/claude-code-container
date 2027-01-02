import { strict as assert } from "node:assert";
import { createRequire } from "node:module";

const {pickFrom,offeredBy} = createRequire(import.meta.url)("../pick.cjs");

const list = {id:"w",type:"ccc.issues",rect:[0,0,6,5],automationId:"r",settings:{connection:"c",connectionName:"Jira",query:"project = A"}};
const doc = {schemaVersion:1,id:"one",title:"홈",columns:12,widgets:[list],home:{order:[],hidden:[]}};
/** The editor of a home with one list of issues in it. */
async function begin(t,{issues = [],projects = [{id:"p",name:"가게"}],connections = [{id:"c",name:"Jira",kind:"jira-cloud",token:true,tracks:true}]} = {},panel = "dashboard") {
    const answers = {dashboardList:{items:[{id:"one",revision:1,builtin:false,doc}],selected:"one",standard:{...doc,id:"standard"}},appletList:{applets:[]},
        dashboardCatalog:{automations:[{id:"r",title:"개발",enabled:true}],projects:projects.map(({id,name}) => ({id,name})),widgets:[{id:"ccc.issues",title:"이슈",minimum:[4,2],settings:[],source:{query:"issues"},available:true}]},
        projectList:{projects},integrationState:{connections,watches:[]},boardIssues:{connection:"c",more:false,issues},
        boardProgress:{progress:Object.fromEntries(issues.flatMap(i => i.progress ? [[i.key,i.progress]] : []))}};
    for (const [action,answer] of Object.entries(answers)) await t.on(action,{answer});
    await t.panel(panel,{});
    await t.settle();
}
/** The same list as a tile of 홈, where questions about an issue are answered. */
async function tile(t,notices,options) {
    const answers = {assistantRead:{agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries:[],more:false,work:{},rules:{}},
        inboxList:{notices},dashboardQuery:{rows:[]},automationRuns:{runs:[]},taskList:{tasks:[]},automationList:{rules:[]},boardReviews:{services:[]}};
    for (const [action,answer] of Object.entries(answers)) await t.on(action,{answer});
    await begin(t,options,"home");
}

export const parts = {
    async "the folder of a session without a project is no choice for the work on an issue"(t) {
        await begin(t,{projects:[{id:"p",name:"가게"},{id:"l",name:"20261228-1",loose:true},{id:"q",name:"창고"}]});
        await t.page.getByRole("button",{name:"목록 설정"}).click();
        await pickFrom(t.page.getByRole("combobox",{name:/개발 시작/}),"new:claude");
        assert.deepEqual(await offeredBy(t.page.getByRole("combobox",{name:"프로젝트"})),["가게","창고"]);
    },
    async "a form without words for the agent shows the field that is missing them"(t) {
        await begin(t);
        await t.page.getByRole("button",{name:"목록 설정"}).click();
        await pickFrom(t.page.getByRole("combobox",{name:/개발 시작/}),"new:claude");
        const more = t.page.getByText("에이전트에게 보낼 말",{exact:true}), words = t.page.getByRole("textbox",{name:"첫 메시지"});
        await more.click();
        await words.fill("");
        await more.click();
        await t.page.getByRole("button",{name:"저장",exact:true}).click();
        await t.page.getByText("에이전트에게 보낼 말을 입력하세요.").waitFor();
        assert.ok(await words.evaluate(e => e === document.activeElement));
    },
    async "an issue whose work begins or stops keeps the focus, and a second Enter does nothing"(t) {
        const issue = n => ({key:"A-" + n,title:"이슈 " + n,status:"To Do",url:"https://j.example/A-" + n});
        await begin(t,{issues:[issue(1),issue(2)]});
        const at = () => t.page.evaluate(() => document.activeElement.matches("button,a") ? "a control of " + document.activeElement.innerText : document.activeElement.querySelector("[data-issue]").dataset.issue);
        await t.page.getByRole("button",{name:"개발 시작"}).first().focus();
        const goes = async progress => { await t.on("boardProgress",{answer:{progress:{"A-1":progress}}}); await t.tell("board.changed"); await t.settle(); };
        await t.on("boardStart",{answer:{progress:{state:"doing",run:"u"}}});
        await t.on("boardProgress",{answer:{progress:{"A-1":{state:"doing",run:"u"}}}});
        await t.page.keyboard.press("Enter");
        await t.page.getByRole("button",{name:"열기",exact:true}).waitFor();
        assert.equal(await at(),"A-1");
        await goes({state:"attention",why:"failed",run:"u"});
        assert.equal(await at(),"A-1");
        await t.page.getByRole("link",{name:/이슈 2/}).focus();
        await goes({state:"done",over:true,run:"u"});
        assert.match(await at(),/^a control of 이슈 2/);
        await t.page.getByRole("button",{name:"개발 시작"}).focus();
        await t.on("boardIssues",{answer:{connection:"c",more:false,issues:[issue(1)]}});
        await t.tell("integration.changed");
        await t.page.getByText("이슈 2").waitFor({state:"detached"});
        assert.equal(await t.page.evaluate(() => document.activeElement.className),"dash-content");
    },
    async "the focus stays with the issues after a question about one is answered by keyboard"(t) {
        const doing = {state:"attention",why:"waiting",session:{project:"p",session:"s"}}, issue = progress => ({key:"A-1",title:"이슈 1",status:"To Do",url:"https://j.example/A-1",progress});
        const asked = {id:"n",revision:1,kind:"question",state:"open",title:"어디에?",text:"어디에?",at:1,feature:"session",project:"p",session:"s",attention:true,answerable:true,read:false,choices:[{id:"1",label:"시험 서버"},{id:"2",label:"운영 서버"}]};
        await tile(t,[asked],{issues:[issue(doing)]});
        await t.on("inboxAnswer",{answer:{}});
        await t.on("inboxList",{answer:{notices:[]}});
        await t.on("boardProgress",{answer:{progress:{"A-1":{...doing,state:"doing",why:undefined}}}});
        const choice = t.page.getByRole("button",{name:"운영 서버"});
        await choice.press("Enter");
        await t.tell("inbox.changed");
        await choice.waitFor({state:"detached"});
        await t.settle();
        await t.page.getByText(/A-1 · /).getByText("진행 중").waitFor();
        assert.equal(await t.page.evaluate(() => !!document.activeElement.closest(".board") && document.activeElement.checkVisibility() && !document.activeElement.matches("button,a,input,textarea")),true);
    },
    async "a press on an issue counts when its list is drawn anew in the middle of it"(t) {
        const issue = n => ({key:"A-" + n,title:"이슈 " + n,status:"To Do",url:"https://j.example/A-" + n});
        await begin(t,{issues:[issue(1),issue(2)]});
        await t.on("boardStart",{answer:{progress:{state:"doing",run:"u"}}});
        await t.on("boardProgress",{answer:{progress:{"A-2":{state:"doing",run:"v"}}}});
        await t.slowly(t.page.getByRole("button",{name:"개발 시작"}).first(),() => t.tell("board.changed"),"boardProgress");
        assert.deepEqual((await t.calls("boardStart")).map(c => c.params.key),["A-1"]);
        await t.page.getByText(/A-2 · /).getByText("진행 중").waitFor();
    },
    async "a connection without its token is not told as one that does not exist"(t) {
        const other = {id:"d",name:"다른",kind:"github",token:true,tracks:true};
        await begin(t,{connections:[{id:"c",name:"Jira",kind:"jira-cloud",token:false,tracks:true},other]});
        await t.page.getByText("‘Jira’ 연결에 저장한 토큰이 없습니다.").waitFor();
        await t.on("integrationState",{answer:{connections:[other],watches:[]}});
        await t.tell("integration.changed");
        await t.page.getByText("‘Jira’ 연결이 이 컴퓨터에 없습니다.").waitFor();
    },
    async "optimistic boardStart does not stick when boardProgress returns unchanged failure state, and stage finder initializes aria-expanded false (Step 4 P4C-4 & P4C-6)"(t) {
        // P4C-4: boardProgress already holds attention/failed; clicking 다시 시작 optimistically sets doing inside following.during(),
        // then follow-up boardProgress returns the SAME attention/failed JSON -> must restore attention instead of staying stuck on 진행 중!
        const failed = {state:"attention",why:"failed",run:"u",over:true};
        const issue = {key:"A-1",title:"이슈 1",status:"To Do",url:"https://j.example/A-1",progress:failed};
        await begin(t,{issues:[issue]});
        await t.on("boardStart",{answer:{progress:{state:"doing",run:"u"}}});
        await t.on("boardProgress",{answer:{progress:{"A-1":failed}}});
        await t.page.getByRole("button",{name:"다시 시작"}).click();
        await t.settle();
        assert.equal(await t.page.getByText(/A-1 · .*진행 중/).count(),0,"optimistic doing must not stick when refreshed boardProgress keeps unchanged failure state");
        await t.page.getByRole("button",{name:"다시 시작"}).waitFor();

        // P4C-6: Stage search toggle starts with aria-expanded="false" and toggles cleanly on click.
        await t.close();
        await tile(t,[],{issues:[{key:"A-1",title:"이슈 1",status:"To Do",url:"https://j.example/A-1"}]});
        const finder = t.page.getByRole("button",{name:"이슈 찾기"});
        await finder.waitFor();
        assert.equal(await finder.getAttribute("aria-expanded"),"false","finder must initialize aria-expanded=false");
        await finder.click();
        assert.equal(await finder.getAttribute("aria-expanded"),"true");
        await finder.click();
        assert.equal(await finder.getAttribute("aria-expanded"),"false");
    },
    async "dashboard grid defers live widget disposal while confirm dialog is open (R6 L6) and stage notices use live project names (R6 coverage)"(t) {
        // R6 L6: On dashboard panel, an open modal dialog (such as "다시 시작" confirm) must prevent grid.ts from disposing/recreating the issue widget when its automation changes!
        const finished = {key:"A-1",title:"이슈 1",status:"Done",url:"https://j.example/A-1",progress:{state:"done",over:true,run:"u"}};
        await begin(t,{issues:[finished]});
        const widget = t.page.locator('.dash-widget[data-id="w"]');
        await widget.waitFor();
        await widget.evaluate(el => { el.dataset.marker = "kept"; });
        // Open a real modal dialog mimicking the "다시 시작" confirmation dialog:
        await t.page.evaluate(() => {
            const d = document.createElement("dialog");
            d.id = "r6-l6-confirm";
            d.textContent = "다시 시작 확인";
            document.body.append(d);
            d.showModal();
        });
        const catBeforeL6 = (await t.calls("dashboardCatalog")).length;
        await t.on("dashboardCatalog",{answer:{automations:[{id:"r",title:"바뀐 개발 자동화",enabled:false}],projects:[{id:"p",name:"가게"}],widgets:[{id:"ccc.issues",title:"이슈",minimum:[4,2],settings:[],source:{query:"issues"},available:true}]}});
        await t.tell("automation.rules",{});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "dashboardCatalog").length > n,catBeforeL6);
        await t.settle();
        assert.equal(await widget.getAttribute("data-marker"),"kept","dashboard grid must NOT dispose/replace live widget while dialog[open] is open");
        // Closing the dialog lets the deferred renewal complete:
        await t.page.evaluate(() => { const d = document.getElementById("r6-l6-confirm"); d?.close(); d?.remove(); });
        await t.page.waitForFunction(() => document.querySelector('.dash-widget[data-id="w"]')?.dataset?.marker !== "kept");

        // R6 stage.ts live project name coverage: renaming project updates notice detail without remounting the board tile!
        await t.close();
        const doing = {state:"attention",why:"waiting",session:{project:"p",session:"s"}};
        const issue = {key:"A-1",title:"이슈 1",status:"To Do",url:"https://j.example/A-1",progress:doing};
        const asked = {id:"n",revision:1,kind:"question",state:"open",title:"어디에?",text:"어디에?",at:1,feature:"session",project:"p",session:"s",attention:true,answerable:true,read:false,choices:[{id:"1",label:"시험"}]};
        await tile(t,[asked],{issues:[issue],projects:[{id:"p",name:"가게"}]});
        const head = t.page.locator(".board .inbox-card .notice-head");
        await head.getByText("A-1 · 가게").waitFor();
        const boardTile = t.page.locator('[data-part="widget:w"]');
        await boardTile.evaluate(el => { el.dataset.marker = "kept"; });
        const catBefore = (await t.calls("dashboardCatalog")).length;
        await t.on("dashboardCatalog",{answer:{automations:[{id:"r",title:"개발",enabled:true}],projects:[{id:"p",name:"새가게"}],widgets:[{id:"ccc.issues",title:"이슈",minimum:[4,2],settings:[],source:{query:"issues"},available:true}]}});
        await t.on("projectList",{answer:{projects:[{id:"p",name:"새가게"}]}});
        await t.tell("project.changed",{});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "dashboardCatalog").length > n,catBefore);
        await t.settle();
        assert.equal(await boardTile.getAttribute("data-marker"),"kept","renaming project must not remount the board tile");
        await t.tell("inbox.changed",{});
        await head.getByText("A-1 · 새가게").waitFor();
        assert.equal(await head.getByText("A-1 · 가게").count(),0,"old project name must be replaced by live project name");
    },
    async "Pass 16 boards: saving an existing board whose widget was deleted concurrently rejects with not-found instead of recreating it (Pass 16 boards #1)"(t) {
        await begin(t);
        await t.page.getByRole("button",{name:"목록 설정"}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        // Widget "w" is deleted concurrently on the server before user submits save:
        const emptyDoc = {...doc,widgets:[]};
        await t.on("dashboardList",{answer:{items:[{id:"one",revision:2,builtin:false,doc:emptyDoc}],selected:"one",standard:{...doc,id:"standard"}}});
        await dlg.getByRole("button",{name:"저장",exact:true}).click();
        await dlg.getByText("이 위젯은 그 사이 삭제되었습니다.").waitFor();
        assert.equal((await t.calls("dashboardSave")).length,0,"deleted board widget must never be recreated on save");
    },
    async "Pass 17 boards: locked or missing connection names truncate surrogate-safely at 100 UTF-16 units (Pass 17 W3A)"(t) {
        const longConn = "c".repeat(99) + "😀" + "tail";
        const longDoc = {...doc,widgets:[{...list,settings:{connection:"c-locked",connectionName:longConn,query:"project = A"}}]};
        await t.on("dashboardList",{answer:{items:[{id:"one",revision:1,builtin:false,doc:longDoc}],selected:"one",standard:{...longDoc,id:"standard"}}});
        await t.on("appletList",{answer:{applets:[]}});
        await t.on("dashboardCatalog",{answer:{automations:[{id:"r",title:"개발",enabled:true}],projects:[{id:"p",name:"가게"}],widgets:[{id:"ccc.issues",title:"이슈",minimum:[4,2],settings:[],source:{query:"issues"},available:true}]}});
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게"}]}});
        // Keep one working connection so issuesConnected=true and mountIssues mounts, while widget targets locked/missing connection!
        const okConn = {id:"c-ok",name:"Working Jira",kind:"jira-cloud",token:true,tracks:true};
        await t.on("integrationState",{answer:{connections:[okConn,{id:"c-locked",name:longConn,kind:"jira-cloud",token:false,tracks:true}],watches:[]}});
        await t.panel("dashboard",{});
        const setupText = await t.page.locator(".dash-content").getByText(/토큰이 없습니다/).innerText();
        assert.equal(setupText.isWellFormed(),true,"locked connection setup message must not split UTF-16 surrogate pairs");

        // Also missing connection branch:
        await t.on("integrationState",{answer:{connections:[okConn],watches:[]}});
        await t.tell("integration.changed",{});
        const missingText = await t.page.locator(".dash-content").getByText(/이 컴퓨터에 없습니다/).innerText();
        assert.equal(missingText.isWellFormed(),true,"missing connection setup message must not split UTF-16 surrogate pairs");
    },
    async "Pass 18 boards: disabled plugin opens plugins, service switch clears stale query error, and Escape closes search without collapsing tile (Pass 18 #18-#20)"(t) {
        // #18: disabled plugin tracker shows "플러그인 설정" button opening "plugins"!
        const plugDoc = {...doc,widgets:[{...list,settings:{connection:"c-plug",connectionName:"플러그인 트래커",query:"q"}}]};
        await t.on("dashboardList",{answer:{items:[{id:"one",revision:1,builtin:false,doc:plugDoc}],selected:"one",standard:{...plugDoc,id:"standard"}}});
        await t.on("appletList",{answer:{applets:[]}});
        await t.on("dashboardCatalog",{answer:{automations:[{id:"r",title:"개발",enabled:true}],projects:[{id:"p",name:"가게"}],widgets:[{id:"ccc.issues",title:"이슈",minimum:[4,2],settings:[],source:{query:"issues"},available:true}]}});
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게"}]}});
        const okConn = {id:"c-ok",name:"Working Jira",kind:"jira-cloud",token:true,tracks:true};
        await t.on("integrationState",{answer:{connections:[okConn,{id:"c-plug",name:"플러그인 트래커",kind:"plg/tracker",token:false,tracks:true}],watches:[]}});
        await t.panel("dashboard",{});
        const plugBtn = t.page.locator(".dash-content").getByRole("button",{name:"플러그인 설정"});
        await plugBtn.waitFor();
        await plugBtn.click();
        assert.deepEqual((await t.opened()).at(-1),["plugins",undefined],"disabled plugin board must open plugins settings");

        // #19: switching 서비스 in board form clears stale empty-condition error!
        await t.close();
        await begin(t,{connections:[
            {id:"c",name:"Jira",kind:"jira-cloud",token:true,tracks:true},
            {id:"g",name:"GitHub",kind:"github",token:true,tracks:true},
        ]});
        await t.page.getByRole("button",{name:"목록 설정"}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        const queryArea = dlg.locator("textarea").first();
        await queryArea.fill("");
        await dlg.getByRole("button",{name:"저장",exact:true}).click();
        await dlg.getByText("이슈를 찾을 조건을 입력하세요.").waitFor();
        assert.equal(await queryArea.getAttribute("aria-invalid"),"true");
        await pickFrom(dlg.getByRole("combobox",{name:"서비스"}),"g");
        assert.equal(await dlg.getByText("이슈를 찾을 조건을 입력하세요.").count(),0,"switching service must clear stale empty-condition error");
        assert.equal(await queryArea.getAttribute("aria-invalid"),null,"switching service must clear aria-invalid on auto-filled query");
        await t.page.keyboard.press("Escape");
        await dlg.waitFor({state:"detached"});

        // #20: Escape in expanded board tile search input closes/clears search and focuses finder WITHOUT collapsing [data-open] tile!
        await t.close();
        const smallDoc = {...doc,home:{order:["widget:w"],hidden:[],sizes:{"widget:w":"small"}}};
        await t.on("dashboardList",{answer:{items:[{id:"one",revision:1,builtin:false,doc:smallDoc}],selected:"one",standard:{...smallDoc,id:"standard"}}});
        await t.on("appletList",{answer:{applets:[]}});
        await t.on("dashboardCatalog",{answer:{automations:[{id:"r",title:"개발",enabled:true}],projects:[{id:"p",name:"가게"}],widgets:[{id:"ccc.issues",title:"이슈",minimum:[4,2],settings:[],source:{query:"issues"},available:true}]}});
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게"}]}});
        await t.on("integrationState",{answer:{connections:[{id:"c",name:"Jira",kind:"jira-cloud",token:true,tracks:true}],watches:[]}});
        await t.on("boardIssues",{answer:{connection:"c",more:false,issues:[
            {key:"A-1",title:"알파 이슈",status:"Open",url:"https://j.example/A-1"},
            {key:"B-2",title:"베타 이슈",status:"Open",url:"https://j.example/B-2"},
        ]}});
        await t.on("boardProgress",{answer:{progress:{}}});
        await t.on("assistantRead",{answer:{agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries:[],more:false,work:{},rules:{}}});
        await t.on("inboxList",{answer:{notices:[]}});
        await t.on("dashboardQuery",{answer:{rows:[]}});
        await t.on("automationRuns",{answer:{runs:[]}});
        await t.on("taskList",{answer:{tasks:[]}});
        await t.on("automationList",{answer:{rules:[]}});
        await t.on("boardReviews",{answer:{services:[]}});
        await t.panel("home",{});
        const boardTile = t.page.locator('.tile[data-part="widget:w"]');
        await boardTile.locator(".tile-open").click();
        await t.page.locator('.tile[data-part="widget:w"][data-open]').waitFor();
        const finderBtn = boardTile.getByRole("button",{name:"이슈 찾기"});
        await finderBtn.click();
        const searchBox = boardTile.getByRole("searchbox",{name:"이슈 찾기"});
        await searchBox.fill("알파");
        assert.equal(await boardTile.getByText("베타 이슈").count(),0);
        await searchBox.press("Escape");
        await searchBox.waitFor({state:"hidden"});
        assert.equal(await boardTile.evaluate(el => el.hasAttribute("data-open")),true,"Escape in board search must not collapse expanded tile");
        await boardTile.getByText("베타 이슈").waitFor();
        assert.equal(await finderBtn.evaluate(el => el === document.activeElement),true,"Escape in board search must return focus to 이슈 찾기 button");
    },
    async "Pass 19 boards: stage defers setup transition while pointer pressed, keeps focus off BODY via keepAt, and keeps setup DOM intact on search input (Pass 19 #13)"(t) {
        const smallDoc = {...doc,home:{order:["widget:w"],hidden:[],sizes:{"widget:w":"large"}}};
        await t.on("dashboardList",{answer:{items:[{id:"one",revision:1,builtin:false,doc:smallDoc}],selected:"one",standard:{...smallDoc,id:"standard"}}});
        await t.on("appletList",{answer:{applets:[]}});
        await t.on("dashboardCatalog",{answer:{automations:[{id:"r",title:"개발",enabled:true}],projects:[{id:"p",name:"가게"}],widgets:[{id:"ccc.issues",title:"이슈",minimum:[4,2],settings:[],source:{query:"issues"},available:true}]}});
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게"}]}});
        await t.on("integrationState",{answer:{connections:[{id:"c",name:"Jira",kind:"jira-cloud",token:true,tracks:true}],watches:[]}});
        await t.on("boardIssues",{answer:{connection:"c",more:false,issues:[{key:"A-1",title:"알파 이슈",status:"Open",url:"https://j.example/A-1"}]}});
        await t.on("boardProgress",{answer:{progress:{}}});
        await t.on("assistantRead",{answer:{agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries:[],more:false,work:{},rules:{}}});
        await t.on("inboxList",{answer:{notices:[]}});
        await t.on("dashboardQuery",{answer:{rows:[]}});
        await t.on("automationRuns",{answer:{runs:[]}});
        await t.on("taskList",{answer:{tasks:[]}});
        await t.on("automationList",{answer:{rules:[]}});
        await t.on("boardReviews",{answer:{services:[]}});
        await t.panel("home",{});

        const boardTile = t.page.locator('.tile[data-part="widget:w"]');
        const startBtn = boardTile.getByRole("button",{name:"개발 시작"});
        await startBtn.waitFor();
        await startBtn.focus();
        const box = await startBtn.boundingBox();
        await t.page.mouse.move(box.x + box.width / 2,box.y + box.height / 2);
        await t.page.mouse.down();

        // Integration removed while pointer is down -> stage must defer replacing content until mouse.up()!
        await t.on("integrationState",{answer:{connections:[],watches:[]}});
        await t.tell("integration.changed",{});
        await t.settle();
        assert.equal(await startBtn.count(),1,"setup notice must not destroy pressed issue button mid-press");
        await t.page.mouse.up();
        const setupBtn = boardTile.getByRole("button",{name:"연동 설정 열기"});
        await setupBtn.waitFor();
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","rendering setup notice after replacing focused issue button must keep focus off BODY");

        // Typing into search while setup is shown must NOT recreate setup DOM node!
        await setupBtn.evaluate(el => { el.dataset.sameSetup = "1"; });
        await boardTile.getByRole("button",{name:"이슈 찾기"}).click();
        await boardTile.getByRole("searchbox",{name:"이슈 찾기"}).fill("foo");
        await t.settle();
        assert.equal(await boardTile.locator('button[data-same-setup="1"]').count(),1,"unrelated draw() while !known must keep setup DOM node intact");
    },
    async "Pass 20 boards: stale boardIssues response preserves newer boardProgress state and stays in sync on later polls (Pass 20 #16)"(t) {
        const boardDoc = {...doc,home:{order:["widget:w"],hidden:[],sizes:{"widget:w":"large"}}};
        await t.on("dashboardList",{answer:{items:[{id:"one",revision:1,builtin:false,doc:boardDoc}],selected:"one",standard:{...boardDoc,id:"standard"}}});
        await t.on("appletList",{answer:{applets:[]}});
        await t.on("dashboardCatalog",{answer:{automations:[{id:"r",title:"개발",enabled:true}],projects:[{id:"p",name:"가게"}],widgets:[{id:"ccc.issues",title:"이슈",minimum:[4,2],settings:[],source:{query:"issues"},available:true}]}});
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게"}]}});
        await t.on("integrationState",{answer:{connections:[{id:"c",name:"Jira",kind:"jira-cloud",token:true,tracks:true}],watches:[]}});
        await t.on("boardIssues",{answer:{connection:"c",more:false,issues:[{key:"A-1",title:"알파 이슈",status:"Open",url:"https://j.example/A-1",progress:{state:"doing"}}]}});
        await t.on("boardProgress",{answer:{progress:{"A-1":{state:"doing"}}}});
        await t.on("assistantRead",{answer:{agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries:[],more:false,work:{},rules:{}}});
        await t.on("inboxList",{answer:{notices:[]}});
        await t.on("dashboardQuery",{answer:{rows:[]}});
        await t.on("automationRuns",{answer:{runs:[]}});
        await t.on("taskList",{answer:{tasks:[]}});
        await t.on("automationList",{answer:{rules:[]}});
        await t.on("boardReviews",{answer:{services:[]}});
        await t.panel("home",{});

        const boardTile = t.page.locator('.tile[data-part="widget:w"]');
        await boardTile.getByText("진행 중").first().waitFor();

        // Hold a boardIssues refresh, advance progress to "done" via boardProgress, then resolve stale boardIssues with "doing"!
        await t.on("boardIssues",{held:true});
        await t.tell("integration.changed",{});
        const staleIssues = await t.open("boardIssues");
        await t.on("boardProgress",{answer:{progress:{"A-1":{state:"done"}}}});
        await t.tell("board.changed",{});
        await boardTile.getByText("A-1 · 완료").waitFor({state:"attached"});

        // Resolve stale boardIssues with DIFFERENT JSON (updated title + OLD progress "doing") so reading.ts does NOT dedup it -> source.draw() MUST preserve "done"!
        await t.answer(staleIssues.number,{connection:"c",more:false,issues:[{key:"A-1",title:"알파 이슈 (갱신)",status:"Open",url:"https://j.example/A-1",progress:{state:"doing"}}]});
        await boardTile.getByText("알파 이슈 (갱신)").waitFor({state:"attached"});
        await t.settle();
        assert.equal(await boardTile.getByText("A-1 · 완료").count(),1,"stale boardIssues response must not overwrite newer boardProgress state");
        assert.equal(await boardTile.getByText("진행 중").count(),0,"old progress from stale boardIssues must stay suppressed");

        // Fresh boardIssues updates progress to "attention" AND syncs following.know so returning to "done" via next boardProgress poll is NOT dropped by dedup!
        await t.on("boardIssues",{answer:{connection:"c",more:false,issues:[{key:"A-1",title:"알파 이슈 (갱신)",status:"Open",url:"https://j.example/A-1",progress:{state:"attention",why:"asks"}}]}});
        await t.tell("integration.changed",{});
        await boardTile.getByText(/A-1 · 확인 필요/).waitFor();

        await t.on("boardProgress",{answer:{progress:{"A-1":{state:"done"}}}});
        await t.tell("board.changed",{});
        await boardTile.getByText("A-1 · 완료").waitFor({state:"attached"});
        assert.equal(await boardTile.getByText(/A-1 · 확인 필요/).count(),0,"following.know sync must allow next boardProgress returning to done to redraw");
    },
    async "Pass 21 boards: stale boardProgress cannot roll back newer boardIssues, and title refresh updates/filters asks notices (Pass 21 #31, #33)"(t) {
        const doing = {state:"attention",why:"waiting",session:{project:"p",session:"s"}};
        const asked = {id:"n-p21",revision:1,kind:"question",state:"open",title:"질문",text:"어디에 배포할까요?",at:1,feature:"session",project:"p",session:"s",attention:true,answerable:true,read:false,choices:[{id:"1",label:"시험"}]};
        await tile(t,[asked],{issues:[{key:"A-1",title:"알파 이슈",status:"Open",url:"https://j.example/A-1",progress:doing}]});
        const boardTile = t.page.locator('.tile[data-part="widget:w"]');
        await boardTile.getByText("알파 이슈").first().waitFor();

        // #33: Update issue title with same session -> asks notice card title must update AND obey search filter!
        await t.on("boardIssues",{answer:{connection:"c",more:false,issues:[{key:"A-1",title:"베타 제목",status:"Open",url:"https://j.example/A-1",progress:doing}]}});
        await t.tell("integration.changed",{});
        await boardTile.getByText("베타 제목").first().waitFor();

        await boardTile.getByRole("button",{name:"이슈 찾기"}).click();
        await boardTile.getByRole("searchbox",{name:"이슈 찾기"}).fill("베타");
        await t.settle();
        assert.equal(await boardTile.getByText("어디에 배포할까요?").count(),1,"matching notice must stay visible under search");

        // Now change title to 감마 (no longer matches 베타) with same session -> asks notice must be filtered out!
        await t.on("boardIssues",{answer:{connection:"c",more:false,issues:[{key:"A-1",title:"감마 제목",status:"Open",url:"https://j.example/A-1",progress:doing}]}});
        await t.tell("integration.changed",{});
        await boardTile.getByText("어디에 배포할까요?").waitFor({state:"detached"});
        await t.settle();
        assert.equal(await boardTile.getByText("어디에 배포할까요?").count(),0,"updated issue title not matching search must filter out asks notice");
        await boardTile.getByRole("searchbox",{name:"이슈 찾기"}).fill("");
        await t.settle();

        // #31: Hold older boardProgress, then newer boardIssues reports "done" -> resolving older boardProgress must NOT roll back to "doing"!
        await t.on("boardProgress",{held:true});
        await t.tell("board.changed",{});
        const staleProgress = await t.open("boardProgress");

        await t.on("boardIssues",{answer:{connection:"c",more:false,issues:[{key:"A-1",title:"감마 제목",status:"Open",url:"https://j.example/A-1",progress:{state:"done"}}]}});
        await t.tell("integration.changed",{});
        await boardTile.getByText("A-1 · 완료").waitFor({state:"attached"});

        await t.answer(staleProgress.number,{progress:{"A-1":{state:"doing"}}});
        await t.settle();
        assert.equal(await boardTile.getByText("A-1 · 완료").count(),1,"older boardProgress must not roll back newer boardIssues progress");
        assert.equal(await boardTile.getByText("진행 중").count(),0,"rolled-back doing group must not reappear");
    },
    async "Pass 22 boards: unrelated issue additions/reorders preserve focused asks textarea, and editBoard reveals restored custom query draft (Pass 22 #2, #3)"(t) {
        const doing = {state:"attention",why:"waiting",session:{project:"p",session:"s"}};
        const asked = {id:"n-p22",revision:1,kind:"question",state:"open",title:"질문",text:"어디에 배포할까요?",at:1,feature:"session",project:"p",session:"s",attention:true,answerable:true,reply:true,read:false,choices:[]};
        await tile(t,[asked],{issues:[{key:"A-1",title:"알파 이슈",status:"Open",url:"https://j.example/A-1",progress:doing},{key:"A-2",title:"베타 이슈",status:"Open",url:"https://j.example/A-2"}]});
        const boardTile = t.page.locator('.tile[data-part="widget:w"]');
        const replyTa = boardTile.locator(".inbox-list textarea");
        await replyTa.waitFor();
        await replyTa.focus();
        await replyTa.fill("작성 중");
        await replyTa.evaluate(el => { el.dataset.sameReplyP22 = "1"; });
        const inboxBefore = (await t.calls("inboxList")).length;

        // Boards #2: Adding A-3 and reordering [A-3, A-2, A-1] must NOT reset asks or drop textarea focus!
        await t.on("boardIssues",{answer:{connection:"c",more:false,issues:[
            {key:"A-3",title:"감마 이슈",status:"Open",url:"https://j.example/A-3"},
            {key:"A-2",title:"베타 이슈",status:"Open",url:"https://j.example/A-2"},
            {key:"A-1",title:"알파 이슈",status:"Open",url:"https://j.example/A-1",progress:doing},
        ]}});
        await t.tell("integration.changed",{});
        await boardTile.getByText("감마 이슈").waitFor();
        await t.settle();
        assert.equal((await t.calls("inboxList")).length,inboxBefore,"unrelated issue additions/reorders must not trigger inboxList refetch");
        assert.equal(await boardTile.locator('textarea[data-same-reply-p22="1"]').count(),1,"asks reply textarea DOM node must stay intact");
        assert.equal(await replyTa.evaluate(el => el === document.activeElement),true,"asks reply textarea must keep focus");

        // Boards #3: Open 목록 설정 (starts on mine), switch to own & edit query, close via Escape, reopen -> reveals custom query & saves it!
        await boardTile.getByRole("button",{name:"목록 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"목록 설정"}).click();
        const dlg1 = t.page.locator("dialog[open]");
        await dlg1.waitFor();
        await dlg1.getByRole("combobox",{name:"보여 줄 이슈"}).click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"직접 쓴 조건"}).click();
        await dlg1.locator("textarea").first().fill("project = P22CUSTOM");
        await t.page.keyboard.press("Escape");
        await dlg1.waitFor({state:"detached"});

        await boardTile.getByRole("button",{name:"목록 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"목록 설정"}).click();
        const dlg2 = t.page.locator("dialog[open]");
        await dlg2.waitFor();
        assert.equal(await dlg2.locator("textarea").first().isVisible(),true,"reopened board form must reveal restored custom query field");
        assert.equal(await dlg2.locator("textarea").first().inputValue(),"project = P22CUSTOM");
        await t.on("dashboardSave",{answer:{revision:2}});
        await dlg2.getByRole("button",{name:"저장",exact:true}).click();
        await dlg2.waitFor({state:"detached"});
        const savedWidget = (await t.calls("dashboardSave")).at(-1)?.params?.doc?.widgets?.find(w => w.id === "w");
        assert.equal(savedWidget?.settings?.query,"project = P22CUSTOM","saving reopened board form must persist restored custom query");
    },
    async "Pass 23 boards: unrelated issue gaining or losing a session preserves focused asks textarea without inboxList refetch or stuck flash (Pass 23 #1)"(t) {
        const doing1 = {state:"attention",why:"waiting",session:{project:"p",session:"s1"}};
        const doing2 = {state:"doing",session:{project:"p",session:"s2"}};
        const asked = {id:"n-p23",revision:1,kind:"question",state:"open",title:"질문",text:"진행할까요?",at:1,feature:"session",project:"p",session:"s1",attention:true,answerable:true,reply:true,read:false,choices:[]};
        const noNoticesDoc = {...doc,home:{order:[],hidden:["notices"]}};
        const firstIssues = [
            {key:"A-1",title:"알파 이슈",status:"Open",url:"https://j.example/A-1",progress:doing1},
            {key:"A-2",title:"베타 이슈",status:"Open",url:"https://j.example/A-2"},
        ];
        const answers = {
            dashboardList:{items:[{id:"one",revision:1,builtin:false,doc:noNoticesDoc}],selected:"one",standard:{...noNoticesDoc,id:"standard"}},
            appletList:{applets:[]},
            dashboardCatalog:{automations:[{id:"r",title:"개발",enabled:true}],projects:[{id:"p",name:"가게"}],widgets:[{id:"ccc.issues",title:"이슈",minimum:[4,2],settings:[],source:{query:"issues"},available:true}]},
            projectList:{projects:[{id:"p",name:"가게"}]},
            integrationState:{connections:[{id:"c",name:"Jira",kind:"jira-cloud",token:true,tracks:true}],watches:[]},
            boardIssues:{connection:"c",more:false,issues:firstIssues},
            boardProgress:{progress:{"A-1":doing1}},
            assistantRead:{agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries:[],more:false,work:{},rules:{}},
            inboxList:{notices:[asked]},dashboardQuery:{rows:[]},automationRuns:{runs:[]},taskList:{tasks:[]},automationList:{rules:[]},boardReviews:{services:[]},
        };
        for (const [action,answer] of Object.entries(answers)) await t.on(action,{answer});
        await t.panel("home",{});
        await t.settle();
        const boardTile = t.page.locator('.tile[data-part="widget:w"]');
        const replyTa = boardTile.locator(".inbox-list textarea");
        await replyTa.waitFor();
        await replyTa.focus();
        await replyTa.fill("계속 작성 중");
        await replyTa.evaluate(el => { el.dataset.sameReplyP23 = "1"; });
        const inboxBefore = (await t.calls("inboxList")).length;

        // A-2 gains a session s2 -> asks textarea must NOT detach, lose focus, or refetch inboxList!
        await t.on("boardIssues",{answer:{connection:"c",more:false,issues:[
            {key:"A-1",title:"알파 이슈",status:"Open",url:"https://j.example/A-1",progress:doing1},
            {key:"A-2",title:"베타 이슈",status:"Open",url:"https://j.example/A-2",progress:doing2},
        ]}});
        await t.on("boardProgress",{answer:{progress:{"A-1":doing1,"A-2":doing2}}});
        await t.tell("integration.changed",{});
        await boardTile.locator("h3.board-group",{hasText:"진행 중"}).waitFor();
        await t.settle();
        assert.equal((await t.calls("inboxList")).length,inboxBefore,"unrelated issue gaining a session must not refetch inboxList");
        assert.equal(await boardTile.locator('textarea[data-same-reply-p23="1"]').count(),1,"asks reply textarea must stay intact when another issue starts");
        assert.equal(await replyTa.evaluate(el => el === document.activeElement),true,"asks reply textarea must keep focus");
        assert.equal(await replyTa.inputValue(),"계속 작성 중");

        // A-2 loses its session -> asks textarea STILL stays intact and focused without refetching inboxList!
        await t.on("boardIssues",{answer:{connection:"c",more:false,issues:[
            {key:"A-1",title:"알파 이슈",status:"Open",url:"https://j.example/A-1",progress:doing1},
            {key:"A-2",title:"베타 이슈",status:"Open",url:"https://j.example/A-2"},
        ]}});
        await t.on("boardProgress",{answer:{progress:{"A-1":doing1}}});
        await t.tell("integration.changed",{});
        await boardTile.locator("h3.board-group",{hasText:"진행 중"}).waitFor({state:"detached"});
        await t.settle();
        assert.equal((await t.calls("inboxList")).length,inboxBefore,"unrelated issue losing a session must not refetch inboxList");
        assert.equal(await boardTile.locator('textarea[data-same-reply-p23="1"]').count(),1,"asks reply textarea must stay intact when another issue ends");
        assert.equal(await replyTa.evaluate(el => el === document.activeElement),true,"asks reply textarea must keep focus");
    },
    async "Pass 24 boards: focused setup action button does not freeze mountIssues redraw when connection recovers (Pass 24 #1)"(t) {
        const okOther = {id:"c-other",name:"Other Jira",kind:"jira-cloud",token:true,tracks:true};
        await begin(t,{issues:[],connections:[okOther,{id:"c",name:"Jira",kind:"jira-cloud",token:false,tracks:true}]});
        const setupBtn = t.page.locator('[data-key="setup-integrations"]');
        await setupBtn.waitFor();
        await setupBtn.focus();
        assert.equal(await setupBtn.evaluate(el => el === document.activeElement),true);

        // Connection recovers with valid token while setupBtn still has focus -> mountIssues must redraw immediately!
        await t.on("integrationState",{answer:{connections:[okOther,{id:"c",name:"Jira",kind:"jira-cloud",token:true,tracks:true}],watches:[]}});
        await t.on("boardIssues",{answer:{connection:"c",more:false,issues:[{key:"A-24",title:"복구된 이슈",status:"Open",url:"https://j.example/A-24"}]}});
        await t.tell("integration.changed",{});
        await t.page.getByText("복구된 이슈").waitFor();
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","focus must rest off BODY after setup button is replaced by issues");
    },
    async "Pass 25 boards: deduped fresh boardIssues refresh clears stale boardProgress state (Pass 25 #1)"(t) {
        const bare = [{key:"A-25",title:"새로고침 이슈",status:"Open",url:"https://j.example/A-25"}];
        await begin(t,{issues:bare});
        await t.page.getByRole("button",{name:"개발 시작"}).waitFor();

        // boardProgress marks A-25 as doing ("열기" button appears)
        await t.on("boardProgress",{answer:{progress:{"A-25":{state:"doing",run:"r-25"}}}});
        await t.tell("board.changed",{});
        await t.page.getByRole("button",{name:"열기",exact:true}).waitFor();

        // Fresh boardIssues returns identical JSON to initial bare response (deduped by reading.ts) -> must clear stale doing state back to 개발 시작!
        await t.tell("integration.changed",{});
        await t.page.getByRole("button",{name:"개발 시작"}).waitFor();
    },
};
