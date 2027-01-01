import { strict as assert } from "node:assert";

const session = (id,project,title,more = {}) => ({id,project,source:"ccc",title,state:"running",origin:"user",mode:"pty",refs:{runtime:"claude",cwdRef:project + "-c"},...more});
const project = (id,name,path,more = {}) => ({id,name,archived:false,checkouts:[{id:id + "-c",path,state:"ready",...more}]});
async function left(t,projects,sessions) {
    await t.on("projectList",{answer:{projects}});
    await t.page.evaluate(all => globalThis.t.on("sessionList",{answer:({project}) => ({sessions:all.filter(s => s.project === project)})}),sessions);
    await t.on("conversationFolders",{answer:{folders:[],failed:[]}});
    await t.sidebar();
    await t.settle();
}
const find = (t,text) => t.page.getByRole("searchbox",{name:"검색"}).fill(text);

export const parts = {
    async "a name that the disk keeps in single letters is found, also before its last syllable is complete"(t) {
        await left(t,[project("a","결제 서버".normalize("NFD"),"/w/a"),project("b","창고","/w/b")],[session("s","b","주문 정리".normalize("NFD"))]);
        const names = () => t.page.locator(".tree .project .clip, .tree .session .name").allTextContents();
        await find(t,"결제 섭");
        assert.deepEqual((await names()).map(n => n.normalize("NFC")),["결제 서버"]);
        await find(t,"주문");
        assert.deepEqual((await names()).map(n => n.normalize("NFC")),["창고","주문 정리"]);
    },
    async "a conversation that was taken up again is found once, where it goes on"(t) {
        await left(t,[project("a","가게","/w/a")],[session("old","a","주문 정리",{state:"exited",exitCode:0,resumable:true,goesOnIn:"new"}),session("new","a","주문 정리"),
            session("gone","a","주문 취소",{state:"exited",exitCode:0,goesOnIn:"new"})]);
        await find(t,"주문 정리");
        await t.page.locator(".tree .session").first().waitFor();
        assert.equal(await t.page.locator(".tree .session").count(),1);
        assert.equal(await t.page.getByText(/^지난 세션/).count(),0);
        // Under its earlier name only the earlier one can be found.
        await find(t,"주문 취소");
        await t.page.getByText(/^지난 세션 1개/).waitFor();
    },
    async "a session without a project is a result too"(t) {
        await left(t,[project("a","가게","/w/a"),{...project("l","빈 폴더","/w/l"),loose:true}],[session("s","l","영수증 읽기")]);
        await find(t,"영수증");
        await t.page.getByText("영수증 읽기").waitFor();
        assert.equal(await t.page.getByText("찾는 프로젝트나 세션이 없습니다.").count(),0);
        await find(t,"없는 말");
        await t.page.getByText("찾는 프로젝트나 세션이 없습니다.").waitFor();
    },
    async "a settings file tells every setting that it would change"(t) {
        const current = {defaultTool:"claude",inbox:{showRead:false,refreshSeconds:10},usage:{warningPercent:20}};
        await t.on("dashboardCatalog",{answer:{widgets:[],automations:[],projects:[],panels:[]}});
        await t.on("dashboardList",{answer:{items:[]}});
        await t.on("settingsApply",{answer:{written:0,chosen:[]}});
        await t.panel("settings-file",{});
        async function choose(incoming) {
            await t.on("settingsReview",{answer:{general:{current,incoming},documents:[]}});
            const chooser = t.page.waitForEvent("filechooser");
            await t.page.getByRole("button",{name:"파일 가져오기"}).click();
            await (await chooser).setFiles({name:"ccc.json",mimeType:"application/json",buffer:Buffer.from("{}")});
            await t.page.locator("dialog").waitFor();
            return t.page.locator("dialog .dash-list li").allInnerTexts();
        }
        const incoming = {sessions:{nameFromPrompt:true,restore:false,commit:false}};
        assert.deepEqual(await choose(incoming),["세션 복원: 켬 → 끔","에이전트 자동 커밋: 켬 → 끔"]);
        await t.page.getByRole("button",{name:"적용",exact:true}).click();
        await t.page.locator("dialog").waitFor({state:"detached"});
        assert.deepEqual((await t.calls("settingsApply"))[0].params.general,{change:incoming,expected:current});
        // What is usual anyway is no change, and only what is told is sent.
        assert.deepEqual(await choose({sessions:{nameFromPrompt:true,restore:true},usage:{warningPercent:20}}),[]);
        await t.page.getByRole("button",{name:"적용",exact:true}).click();
        await t.page.locator("dialog").waitFor({state:"detached"});
        assert.equal("general" in (await t.calls("settingsApply"))[1].params,false);
    },
    async "only an arrangement that has to be chosen first is said to wait"(t) {
        const current = {defaultTool:"claude",inbox:{showRead:false,refreshSeconds:10},usage:{warningPercent:20}};
        const one = (id,exists) => ({kind:"layout",id,exists,used:false,revision:0,changes:exists ? [{kind:"changed",path:"root",before:1,after:2}] : [],problems:[],doc:{schemaVersion:1,id,title:id,root:{tabs:["session"]}}});
        await t.on("dashboardCatalog",{answer:{widgets:[],automations:[],projects:[],panels:[]}});
        await t.on("dashboardList",{answer:{items:[{id:"default"}]}});
        await t.on("settingsApply",{answer:{written:1,chosen:[]}});
        await t.panel("settings-file",{});
        for (const [document,waits] of [[one("default",true),false],[one("mine",false),true]]) {
            await t.on("settingsReview",{answer:{general:{current,incoming:{}},documents:[document]}});
            const chooser = t.page.waitForEvent("filechooser");
            await t.page.getByRole("button",{name:"파일 가져오기"}).click();
            await (await chooser).setFiles({name:"ccc.json",mimeType:"application/json",buffer:Buffer.from("{}")});
            await t.page.getByRole("button",{name:"적용",exact:true}).click();
            await t.page.locator("dialog").waitFor({state:"detached"});
            assert.equal((await t.said()).at(-1).includes("고르세요"),waits,document.id);
        }
    },
    async "going back to the address of an earlier server shows what it names"(t) {
        await left(t,[project("a","가게","/w/a"),project("b","창고","/w/b")],[session("s","a","주문 정리"),session("r","b","재고")]);
        // As the connection does: every server has a path of its own.
        await t.page.evaluate(() => window.addEventListener("popstate",() => history.replaceState(null,"","/new" + location.hash)));
        await t.go({project:"a",session:"s"});
        await t.go({project:"b",session:"r"});
        await t.page.evaluate(() => history.replaceState(null,"","/new" + location.hash));
        await t.page.evaluate(() => { history.back(); });
        await t.settle();
        assert.match(await t.page.evaluate(() => location.hash),/a\/s$/);
        assert.equal(await t.page.locator(".tree [aria-current]").getAttribute("data-key").then(key => ["p:a","s:s"].includes(key)),true);
    },
    async "a session in another working tree marks the project it belongs to"(t) {
        await left(t,[project("a","가게","/w/shop"),project("b","shop--pay","/w/shop--pay",{origin:"/w/shop"})],[session("s","b","결제")]);
        const marked = () => t.page.locator(".tree [aria-current] .clip").allTextContents();
        await t.go({project:"b"});
        assert.deepEqual(await marked(),["가게"]);
        await t.go({project:"b",session:"s"});
        assert.deepEqual(await marked(),["가게"]);
    },
    async "a tab that is closed while its group has the whole area is saved as closed"(t) {
        const saved = {id:"standard",revision:1,builtin:false,doc:{schemaVersion:1,id:"standard",title:"배치",root:{split:"row",sizes:[.5,.5],children:[{tabs:["session"]},{tabs:["one","two","three"],active:"two"}]}}};
        await t.on("dashboardList",{answer:{items:[saved],selected:"standard"}});
        await t.on("dashboardSave",{answer:{...saved,revision:2}});
        await t.dock(["one","two","three"]);
        await t.settle();
        await t.page.locator(".dv-groupview",{has:t.page.locator('[data-tab="two"]')}).getByRole("button",{name:"크게 보기"}).click();
        await t.page.getByRole("button",{name:"two 닫기"}).click();
        await t.page.getByRole("button",{name:"원래 크기로"}).click();
        const {params} = await t.page.waitForFunction(() => globalThis.t.calls.find(c => c.action === "dashboardSave")).then(h => h.evaluate(c => ({params:c.params})));
        assert.deepEqual(params.doc.root.children.map(c => c.tabs),[["session"],["one","three"]]);
    },
    async "every Ctrl+Z takes back one step of a screen layout, and none of them changes its name"(t) {
        const saved = {id:"own",revision:1,builtin:false,doc:{schemaVersion:1,id:"own",title:"배치",root:{split:"row",sizes:[.5,.5],children:[{tabs:["session"]},{tabs:["files","git"]}]}}};
        await t.on("dashboardList",{answer:{items:[saved],selected:"own",standard:saved.doc}});
        await t.on("dashboardCatalog",{answer:{widgets:[],automations:[],projects:[],panels:[]}});
        await t.panel("dashboard",{});
        await t.page.getByRole("button",{name:"화면 배치",exact:true}).click();
        await t.page.getByRole("button",{name:"편집",exact:true}).click();
        const name = t.page.getByLabel("이름",{exact:true}), groups = () => t.page.locator(".dash-group").evaluateAll(all => all.map(g => [...g.querySelectorAll(".dash-chip")].map(c => c.dataset.panel).join()));
        await name.click();
        await t.page.keyboard.press("End");
        await t.page.keyboard.type("가나");
        await t.page.locator('.dash-chip[data-panel="git"]').focus();
        await t.page.keyboard.press("ArrowLeft");
        await t.page.keyboard.press("ArrowRight");
        await t.page.keyboard.press("Delete");
        assert.deepEqual(await groups(),["session","files"]);
        const seen = [];
        for (let i = 0; i < 3; i++) { await t.page.keyboard.press("Control+z"); seen.push([await groups(),await name.inputValue()]); }
        assert.deepEqual(seen,[[["session","files,git"],"배치가나"],[["session,git","files"],"배치가나"],[["session","files,git"],"배치가나"]]);
    },
    async "a folder that was connected keeps the focus, and Enter does not go on to the next one"(t) {
        await t.on("projectList",{answer:{projects:[]}});
        const talk = id => ({id,at:Date.now(),title:id,runtime:"claude",environment:"local",profile:"default"});
        await t.on("conversationFolders",{answer:{folders:[{path:"/w/one",talks:[talk("x")]},{path:"/w/two",talks:[talk("y")]}],unplaced:0,incomplete:false}});
        const made = project("a","one","/w/one");
        await t.on("projectOpen",{answer:made});
        await t.on("sessionList",{answer:{sessions:[]}});
        await t.sidebar();
        await t.settle();
        await t.page.locator('[data-key="f:/w/one"]').focus();
        await t.on("projectList",{answer:{projects:[made]}});
        await t.page.keyboard.press("Enter");
        await t.page.locator('[data-key="p:a"]').waitFor();
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement.dataset.key),"p:a");
        await t.page.keyboard.press("Enter");
        await t.settle();
        assert.deepEqual((await t.calls("projectOpen")).map(c => c.params.path),["/w/one"]);
    },
    async "a typed path that is no folder is told where it was typed, without a way to another place"(t) {
        await t.state({projects:[project("a","가게","/w/a")]});
        await t.on("folderBrowse",{answer:{path:"/home/kim",parent:"/home",entries:[{name:"가게",repository:false}]}});
        await t.on("conversationFolders",{answer:{folders:[],unplaced:0,incomplete:false}});
        await t.relink("a");
        const path = t.page.getByLabel("폴더의 전체 경로"), trouble = t.page.locator("dialog .folders .ui-notice");
        await t.page.getByRole("button",{name:"가게",exact:true}).waitFor();
        for (const [code,text] of [["folder-missing",/이 경로에 폴더가 없습니다/],["folder-invalid",/이 경로는 폴더가 아닙니다/]]) {
            await t.on("folderBrowse",{failure:{code}});
            await path.fill("/home/kim/" + code);
            await trouble.filter({hasText:text}).waitFor();
            assert.equal(await trouble.getByRole("button").count(),0);
        }
    },
    async "the button that names a long folder shows all of it"(t) {
        const long = "a".repeat(120);
        await t.page.setViewportSize({width:380,height:600});
        await t.state({projects:[project("a","가게","/w/a")]});
        await t.on("folderBrowse",{answer:{path:"/home/kim",entries:[]}});
        await t.on("conversationFolders",{answer:{folders:[],unplaced:0,incomplete:false}});
        await t.relink("a");
        await t.page.getByLabel("폴더의 전체 경로").fill("/home/kim/" + long);
        const button = t.page.getByRole("button",{name:long + " 연결"}), [own,around] = [await button.boundingBox(),await t.page.locator("dialog").boundingBox()];
        assert.ok(own.x >= around.x && own.x + own.width <= around.x + around.width);
        assert.equal(await button.evaluate(e => e.scrollWidth > e.clientWidth),false);
    },
    async "the list of the tabs without room closes with a tab that is closed in it, and with Escape"(t) {
        const ids = Array.from({length:14},(_,i) => "panel number " + i), title = id => t.page.locator(".dv-tabs-overflow-container").getByText(id,{exact:true});
        const saved = {id:"standard",revision:1,builtin:false,doc:{schemaVersion:1,id:"standard",title:"배치",root:{split:"row",sizes:[.4,.6],children:[{tabs:["session"]},{tabs:ids,active:ids[13]}]}}};
        await t.on("dashboardList",{answer:{items:[saved],selected:"standard"}});
        await t.on("dashboardSave",{answer:{...saved,revision:2}});
        await t.dock(ids);
        await t.settle();
        const list = t.page.locator(".dv-tabs-overflow-container"), more = t.page.locator(".dv-tabs-overflow-dropdown-default");
        await more.click();
        await title(ids[2]).waitFor();
        await list.getByRole("button",{name:ids[2] + " 닫기"}).click();
        await list.waitFor({state:"detached"});
        await more.click();
        await title(ids[1]).waitFor();
        assert.equal(await title(ids[2]).count(),0);
        assert.notEqual(await list.evaluate(e => getComputedStyle(e).boxShadow),"none");
        await t.page.keyboard.press("Escape");
        await list.waitFor({state:"detached"});
        // The tab in front is still the same.
        assert.equal(await t.page.locator(".dv-active-tab [data-tab]").last().getAttribute("data-tab"),ids[13]);
    },
    async "closing a tab leaves the keyboard where it was, or gives it to the panel that is in front then"(t) {
        const saved = {id:"standard",revision:1,builtin:false,doc:{schemaVersion:1,id:"standard",title:"배치",root:{split:"row",sizes:[.5,.5],children:[{tabs:["session"]},{tabs:["one","two","three"],active:"two"}]}}};
        await t.on("dashboardList",{answer:{items:[saved],selected:"standard"}});
        await t.on("dashboardSave",{answer:{...saved,revision:2}});
        await t.dock(["one","two","three"]);
        await t.settle();
        const at = () => t.page.evaluate(() => document.activeElement.closest("[data-panel]")?.dataset.panel ?? document.activeElement.tagName);
        await t.page.locator('[data-tab="one"]').click();
        await t.page.locator('[data-panel="one"]').evaluate(panel => { panel.append(document.createElement("input")); });
        await t.page.locator('[data-panel="one"] input').focus();
        await t.page.getByRole("button",{name:"three 닫기"}).click();
        assert.equal(await t.page.evaluate(() => document.activeElement.tagName),"INPUT");
        await t.page.getByRole("button",{name:"one 닫기"}).focus();
        await t.page.keyboard.press("Enter");
        await t.page.locator('[data-tab="one"]').waitFor({state:"detached"});
        assert.notEqual(await at(),"BODY");
    },
    async "without a project in the list it is not said to be the first one if others are archived"(t) {
        await left(t,[{...project("a","가게","/w/a"),archived:true}],[]);
        await t.page.locator(".tree .empty").filter({hasText:"보관한 프로젝트는"}).waitFor();
        await find(t,"가게");
        await t.page.locator('.tree [data-key="p:a"]').waitFor();
    },
    async "what is wrong with a project stands in one line beside a long name"(t) {
        await left(t,[project("a","이름이 아주 길어서 자리가 모자라는 프로젝트","/w/a",{state:"missing"})],[]);
        await t.page.evaluate(() => { document.querySelector("aside").style.width = "250px"; });
        const word = t.page.locator(".project .warn");
        assert.equal(await word.evaluate(e => { const range = document.createRange(); range.selectNodeContents(e); return range.getClientRects().length; }),1);
    },
    async "a setting whose saving nobody confirmed is not said to be lost"(t) {
        await t.on("pageOptions",{answer:{profiles:[],defaultTool:"claude",missing:[],refreshSeconds:10}});
        await t.on("pageSettings",{answer:{version:1,defaultTool:"claude",inbox:{showRead:false,refreshSeconds:10},usage:{warningPercent:20}}});
        await t.settings();
        const names = t.page.getByLabel("첫 입력으로 세션 이름 붙이기"), said = () => t.page.locator(".general .saved").innerText();
        await t.on("pageSettingsApply",{failure:{code:"unconfirmed",kind:"unsure"}});
        await names.click();
        await t.page.getByText("처리됐는지 확인하지 못했습니다").waitFor();
        assert.equal((await said()).trim(),"");
        await t.on("pageSettingsApply",{failure:{code:"disk",kind:"outside"}});
        await names.click();
        await t.page.getByText("디스크에 저장하지 못했습니다",{exact:false}).first().waitFor();
        assert.match(await said(),/저장하지 못했습니다/);
    },
    async "the list of commands returns the keyboard to where a menu was opened"(t) {
        await t.row();
        await t.page.keyboard.press("Shift+F10");
        await t.page.getByRole("menuitem",{name:"이름 바꾸기"}).waitFor();
        await t.settle();
        await t.leaveMenu();
        assert.equal(await t.page.evaluate(() => document.activeElement.textContent),"줄");
    },
    async "that the browser refuses notices is said as a failure, so that there is time to read what helps"(t) {
        await left(t,[project("a","가게","/w/a")],[session("s","a","주문",{activity:{state:"idle",since:1}})]);
        await t.page.evaluate(() => { Notification.requestPermission = async () => "denied"; });
        await t.bell();
        await t.page.getByRole("button",{name:"브라우저 알림 켜기"}).click();
        assert.match((await t.said())[0],/^error: 브라우저가 알림을 막고/);
    },
    async "a panel over the whole area has it again after the window was narrow, unless the user went to another one"(t) {
        const saved = {id:"standard",revision:1,builtin:false,doc:{schemaVersion:1,id:"standard",title:"배치",root:{split:"row",sizes:[.5,.5],children:[{tabs:["session"]},{tabs:["one","two"],active:"two"}]}}};
        await t.on("dashboardList",{answer:{items:[saved],selected:"standard"}});
        await t.on("dashboardSave",{answer:{...saved,revision:2}});
        await t.dock(["one","two"]);
        await t.settle();
        const width = async size => { await t.page.setViewportSize({width:size,height:700}); await t.settle(); await t.settle(); }, small = t.page.getByRole("button",{name:"원래 크기로"});
        await t.page.locator(".dv-groupview",{has:t.page.locator('[data-tab="two"]')}).getByRole("button",{name:"크게 보기"}).click();
        await width(380);
        await width(1200);
        await small.waitFor();
        assert.equal(await t.page.locator('[data-panel="session"]').isVisible(),false);
        await width(380);
        await t.page.locator('[data-tab="session"]').click();
        await width(1200);
        assert.equal(await small.count(),0);
        assert.equal(await t.page.locator('[data-panel="session"]').isVisible(),true);
        assert.deepEqual(await t.calls("dashboardSave"),[]);
    },
    async "the keyboard goes to the other panels when the only one that covered them is closed with the mouse"(t) {
        const saved = {id:"standard",revision:1,builtin:false,doc:{schemaVersion:1,id:"standard",title:"배치",root:{split:"row",sizes:[.5,.5],children:[{tabs:["session"]},{tabs:["one"]}]}}};
        await t.on("dashboardList",{answer:{items:[saved],selected:"standard"}});
        await t.on("dashboardSave",{answer:{...saved,revision:2}});
        await t.dock(["one"]);
        await t.settle();
        await t.page.locator(".dv-groupview",{has:t.page.locator('[data-tab="one"]')}).getByRole("button",{name:"크게 보기"}).click();
        await t.page.getByRole("button",{name:"one 닫기"}).click();
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement.dataset.panel),"session");
        const {params} = await t.page.waitForFunction(() => globalThis.t.calls.find(c => c.action === "dashboardSave")).then(h => h.evaluate(c => ({params:c.params})));
        assert.deepEqual(params.doc.root.tabs,["session"]);
    },
    async "the question before a tab closes names what would be lost"(t) {
        const saved = {id:"standard",revision:1,builtin:false,doc:{schemaVersion:1,id:"standard",title:"배치",root:{split:"row",sizes:[.5,.5],children:[{tabs:["session"]},{tabs:["one"]}]}}};
        await t.on("dashboardList",{answer:{items:[saved],selected:"standard"}});
        await t.dock(["one"],{one:["src/a.ts (가게--결제)"]});
        await t.settle();
        await t.agrees(false);
        await t.page.getByRole("button",{name:"one 닫기"}).click();
        await t.page.waitForFunction(() => globalThis.t.questions.length);
        assert.match(await t.page.evaluate(() => globalThis.t.questions[0]),/잃습니다\.\nsrc\/a\.ts \(가게--결제\)$/);
    },
    async "a search does not say that there is nothing while conversations are still read"(t) {
        await t.on("projectList",{answer:{projects:[project("a","가게","/w/a")]}});
        await t.on("sessionList",{answer:{sessions:[]}});
        await t.on("conversationFolders",{held:true});
        await t.sidebar();
        await t.page.locator('.tree [data-key="p:a"]').waitFor();
        await find(t,"영수증");
        await t.page.getByText("목록을 읽고 있습니다",{exact:false}).waitFor();
        await t.answer((await t.open("conversationFolders")).number,{folders:[],failed:[]});
        await t.page.getByText("찾는 프로젝트나 세션이 없습니다.").waitFor();
    },
    async "Enter does nothing to the next session when the one in use has left the list"(t) {
        await left(t,[{...project("l","빈 폴더","/w/l"),loose:true}],[session("s","l","첫 일"),session("r","l","둘째 일")]);
        await t.page.locator('[data-key="s:s"]').focus();
        await t.on("sessionList",{answer:{sessions:[session("r","l","둘째 일")]}});
        await t.tell("session.ended",{project:"l"});
        await t.page.locator('[data-key="s:s"]').waitFor({state:"detached"});
        assert.equal(await t.page.evaluate(() => document.activeElement.className),"tree");
    },
    async "the keyboard stays with the general settings when they can be read after all"(t) {
        await t.on("pageSettings",{failure:{code:"disk",kind:"outside"}});
        await t.settings();
        const at = () => t.page.evaluate(() => document.activeElement.textContent);
        await t.page.getByRole("button",{name:"다시 읽기"}).focus();
        await t.on("pageSettings",{answer:{version:1,defaultTool:"claude",inbox:{showRead:false,refreshSeconds:10},usage:{warningPercent:20}}});
        await t.page.keyboard.press("Enter");
        await t.page.getByLabel("첫 입력으로 세션 이름 붙이기").waitFor();
        assert.equal(await at(),"일반");
    },
    async "the keyboard stays in the panel when what could not be read is there after all"(t) {
        await t.on("projectList",{answer:{projects:[]}});
        await t.on("taskList",{failure:{code:"changed"}});
        await t.panel("tasks",{});
        await t.page.getByRole("button",{name:"다시 읽기"}).focus();
        await t.on("taskList",{answer:{tasks:[]}});
        await t.page.keyboard.press("Enter");
        await t.page.getByText("작업이 없습니다.",{exact:false}).waitFor();
        assert.equal(await t.page.evaluate(() => document.activeElement.textContent),"작업");
    },
    async "toolbar more menu closes silently on navigation and ignores stale target actions"(t) {
        await t.toolbar(["세션 닫기"]);
        const more = t.page.getByRole("button",{name:"더보기"}), menu = t.page.locator("#more");
        await more.click();
        await menu.waitFor();
        await t.page.waitForFunction(() => document.activeElement?.closest("#more"));
        await t.page.evaluate(() => { globalThis.t.dismiss(); });
        await menu.waitFor({state:"hidden"});
        // Silent dismiss must NOT return focus back to the opener button.
        assert.equal(await t.page.evaluate(() => document.activeElement === document.querySelector('[data-action="more"]')),false);
        // Re-open, switch target behind the open menu, then click the stale item -> must be ignored.
        await more.click();
        await menu.waitFor();
        await t.page.evaluate(() => { globalThis.t.setTarget("p2\0s2"); });
        await menu.getByRole("button",{name:"세션 닫기"}).click();
        assert.deepEqual(await t.page.evaluate(() => globalThis.t.toolbarRan),[]);
    },
    async "sidebar Escape clears non-empty search first before bubbling"(t) {
        await left(t,[project("a","가게","/w/a"),project("b","창고","/w/b")],[]);
        await t.page.evaluate(() => {
            window.bubbledEscape = 0;
            document.addEventListener("keydown",e => { if (e.key === "Escape") window.bubbledEscape++; });
        });
        const box = t.page.getByRole("searchbox",{name:"검색"});
        await box.fill("가게");
        await box.focus();
        await t.page.keyboard.press("Escape");
        assert.equal(await box.inputValue(),"");
        assert.equal(await t.page.evaluate(() => window.bubbledEscape),0,"first Escape clears search without bubbling");
        await t.page.keyboard.press("Escape");
        assert.equal(await t.page.evaluate(() => window.bubbledEscape),1,"second Escape bubbles when search is empty");
    },
    async "dock honors enlarge(false) while narrow and calls enlarged(true) when widening back"(t) {
        const saved = {id:"standard",revision:1,builtin:false,doc:{schemaVersion:1,id:"standard",title:"배치",root:{split:"row",sizes:[.5,.5],children:[{tabs:["session"]},{tabs:["one","two"],active:"two"}]}}};
        await t.on("dashboardList",{answer:{items:[saved],selected:"standard"}});
        await t.on("dashboardSave",{answer:{...saved,revision:2}});
        await t.dock(["one","two"]);
        await t.settle();
        const width = async size => { await t.page.setViewportSize({width:size,height:700}); await t.settle(); await t.settle(); }, small = t.page.getByRole("button",{name:"원래 크기로"});
        await t.page.locator(".dv-groupview",{has:t.page.locator('[data-tab="two"]')}).getByRole("button",{name:"크게 보기"}).click();
        await width(380);
        await width(1200);
        await small.waitFor();
        assert.deepEqual((await t.page.evaluate(() => globalThis.t.dockEnlarged)).at(-1),["two",true]);
        // Narrow again, ask enlarge(false) while narrow, then widen -> must NOT re-maximize.
        await width(380);
        await t.page.evaluate(() => { globalThis.t.dockApps.two.enlarge(false); });
        await width(1200);
        assert.equal(await small.count(),0);
    },
    async "settings forwards a changed scope to the visible environments section immediately (M16)"(t) {
        const projects = [project("a","알파","/w/a"),project("b","베타","/w/b")];
        await t.on("projectList",{answer:{projects}});
        await t.on("sessionList",{answer:{sessions:[]}});
        await t.on("environmentList",{answer:{environments:[{id:"docker",title:"Docker",source:"ccc",prepares:true},{id:"local",title:"local",source:"ccc",prepares:false}],profiles:["default"],standard:{environment:"docker"},project:null,effective:{environment:"docker",profile:"default"}}});
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.on("environmentState",{answer:{container:{state:"stopped",id:"c",kept:false},sessions:[],mise:null,newSocket:false,operation:null}});
        await t.settings();
        await t.go({page:"environments"});
        await t.scope({project:"a"});
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "environmentState" && c.params.project === "a"));
        // Same-hash scope update (like browser Back to another project's environments entry) updates immediately while visible!
        await t.scope({project:"b"});
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "environmentState" && c.params.project === "b"),{timeout:2500});
    },
    async "opening an already-open dock panel without a scope preserves its explicit checkout scope (R2 M1)"(t) {
        const saved = {id:"standard",revision:1,builtin:false,doc:{schemaVersion:1,id:"standard",title:"배치",root:{split:"row",sizes:[.5,.5],children:[{tabs:["session"]},{tabs:["one","two"],active:"two"}]}}};
        await t.on("dashboardList",{answer:{items:[saved],selected:"standard"}});
        await t.on("dashboardSave",{answer:{...saved,revision:2}});
        await t.dock(["one","two"]);
        await t.settle();
        // Open panel "two" with explicit second-checkout scope.
        await t.dockOpen("two",{project:"p",checkout:"c2"});
        await t.settle();
        assert.deepEqual(await t.page.evaluate(() => globalThis.t.dockScopes.two),{project:"p",checkout:"c2"});
        // Re-opening "two" without a scope (like 더보기 > 에디터) must preserve checkout c2.
        await t.dockOpen("two");
        await t.settle();
        assert.deepEqual(await t.page.evaluate(() => globalThis.t.dockScopes.two),{project:"p",checkout:"c2"});
        // Closing "two" and opening it fresh without a scope reverts to the dock default scope (c1).
        await t.page.locator('[data-tab="two"]').getByRole("button",{name:"two 닫기"}).click();
        await t.settle();
        await t.dockOpen("two");
        await t.settle();
        assert.deepEqual(await t.page.evaluate(() => globalThis.t.dockScopes.two),{project:"p",checkout:"c1"});
    },
    async "dock awaits beforeClose() before closing a covered tab and remembers per-session checkout scopes (R5 M10 & M11)"(t) {
        const saved = {id:"standard",revision:1,builtin:false,doc:{schemaVersion:1,id:"standard",title:"배치",root:{split:"row",sizes:[.5,.5],children:[{tabs:["session"]},{tabs:["one","two"],active:"two"}]}}};
        await t.on("dashboardList",{answer:{items:[saved],selected:"standard"}});
        await t.on("dashboardSave",{answer:{...saved,revision:2}});
        await t.dock(["one","two"]);
        await t.settle();
        // Activate "one" briefly so its host mounts, then cover it with "two".
        await t.page.locator('[data-tab="one"]').click();
        await t.page.locator('[data-tab="two"]').click();
        await t.settle();
        // M10 + R5 L12: beforeClose() discovers a deleted file asynchronously and flips dirty() -> true before close() asks with panel's custom closeQuestion!
        await t.page.evaluate(() => {
            globalThis.t.dockBeforeClose.one = async () => {
                await new Promise(done => setTimeout(done,20));
                globalThis.t.dockUnsaved.one = ["c1.txt"];
            };
            globalThis.t.dockCloseQuestion.one = () => ({title:"에디터에만 남아 있는 내용이 있습니다",text:"이 탭을 닫으면 디스크에 없는 이전 내용을 잃습니다.\nc1.txt",action:"내용을 버리고 닫기"});
        });
        await t.agrees(false);
        await t.page.getByRole("button",{name:"one 닫기"}).click();
        await t.page.waitForFunction(() => globalThis.t.questions.length > 0);
        assert.match(await t.page.evaluate(() => globalThis.t.questions[0]),/디스크에 없는 이전 내용을 잃습니다\.\nc1\.txt/);
        assert.equal((await t.said()).at(-1),"? 에디터에만 남아 있는 내용이 있습니다");
        assert.equal(await t.page.locator('[data-tab="one"]').count(),1,"declining confirm keeps covered tab open");

        // M11: checkout scope set on session s1 survives leaving to project page / session s2 and returning to s1!
        await t.dockShow({project:"p",checkout:"c1",session:"s1"},false);
        await t.dockOpen("two",{project:"p",checkout:"c2"});
        await t.settle();
        assert.deepEqual(await t.page.evaluate(() => globalThis.t.dockScopes.two),{project:"p",checkout:"c2"});
        // Leave to project view, then switch to session s2 (must see default checkout c1, not s1's c2).
        await t.dockShow({project:"p",checkout:"c1"},false);
        await t.dockShow({project:"p",checkout:"c1",session:"s2"},false);
        await t.settle();
        assert.equal(await t.page.evaluate(() => globalThis.t.dockScopes.two.checkout),"c1");
        // Return to session s1 -> restores explicit checkout c2!
        await t.dockShow({project:"p",checkout:"c1",session:"s1"},false);
        await t.settle();
        assert.deepEqual(await t.page.evaluate(() => globalThis.t.dockScopes.two),{project:"p",checkout:"c2"});
    },
    async "sidebar Space+Tab releases pressed state, mouse press stays held across focusout, and settings reloads on settings.changed only when idle (Batch 10B)"(t) {
        // 1) Sidebar Space followed by Tab (focusout) releases pressed so subsequent project.changed redraws.
        await left(t,[project("a","가게","/w/a"),project("b","창고","/w/b")],[]);
        const firstBtn = t.page.locator('.tree [data-key="p:a"]');
        const secondBtn = t.page.locator('.tree [data-key="p:b"]');
        await firstBtn.focus();
        await t.page.keyboard.down(" ");
        await t.page.keyboard.press("Tab");
        await t.page.keyboard.up(" ");
        await t.on("projectList",{answer:{projects:[project("a","가게-수정","/w/a"),project("b","창고","/w/b")]}});
        await t.tell("project.changed",{});
        await t.page.locator(".tree",{hasText:"가게-수정"}).waitFor({timeout:4000});

        // 2) Mouse pointerdown on row B while row A is focused triggers focusout, which must NOT release the active mouse press mid-click!
        await firstBtn.focus();
        const sb = await secondBtn.boundingBox();
        await t.page.mouse.move(sb.x + sb.width / 2,sb.y + sb.height / 2);
        await t.page.mouse.down();
        await t.page.waitForTimeout(40);
        await t.on("projectList",{answer:{projects:[project("a","가게-수정","/w/a"),project("b","창고-바뀜","/w/b")]}});
        await t.tell("project.changed",{});
        await t.settle();
        assert.match(await secondBtn.textContent(),/^창고$/,"focusout during mouse press must not release held sidebar press");
        await t.page.mouse.up();
        await t.page.locator(".tree",{hasText:"창고-바뀜"}).waitFor({timeout:4000});

        // 3) Settings panel reloads automatically when settings.changed arrives while visible and idle,
        //    and ignores settings.changed while a save() is still in flight (so error status is not clobbered).
        await t.on("pageOptions",{answer:{profiles:[],defaultTool:"claude",missing:[],refreshSeconds:10}});
        await t.on("pageSettings",{answer:{version:1,defaultTool:"claude",inbox:{showRead:false,refreshSeconds:10},usage:{warningPercent:20}}});
        await t.settings();
        const toolSelect = t.page.getByRole("combobox",{name:"새 세션에서 쓸 도구"});
        assert.match(await toolSelect.textContent(),/Claude/);
        await t.on("pageSettings",{answer:{version:1,defaultTool:"codex",inbox:{showRead:false,refreshSeconds:10},usage:{warningPercent:20}}});
        await t.tell("settings.changed",{});
        await toolSelect.filter({hasText:"Codex"}).waitFor({timeout:4000});

        await t.on("pageSettingsApply",{held:true});
        await toolSelect.click();
        await t.page.getByRole("option",{name:"Claude"}).click();
        const applying = await t.open("pageSettingsApply");
        const readsBefore = (await t.calls("pageSettings")).length;
        // Event arrives while pageSettingsApply is still in flight: must NOT trigger a redundant pageSettings read!
        await t.tell("settings.changed",{});
        await t.settle();
        assert.equal((await t.calls("pageSettings")).length,readsBefore,"in-flight save must not be interrupted by settings.changed");
        await t.answer(applying.number,{version:1,defaultTool:"claude",inbox:{showRead:false,refreshSeconds:10},usage:{warningPercent:20}});
        await t.settle();
        assert.match(await toolSelect.textContent(),/Claude/);
    },
    async "a failing server setting save preserves a concurrent theme change message and undo button (Step 4 B#4)"(t) {
        await t.on("pageOptions",{answer:{profiles:[],defaultTool:"claude",missing:[],refreshSeconds:10}});
        await t.on("pageSettings",{answer:{version:1,defaultTool:"claude",names:true,inbox:{showRead:false,refreshSeconds:10},usage:{warningPercent:20}}});
        await t.on("pageSettingsApply",{held:true});
        await t.settings();
        await t.page.getByLabel("첫 입력으로 세션 이름 붙이기").click();
        const applying = await t.open("pageSettingsApply");
        const themeSelect = t.page.getByRole("combobox",{name:"화면 테마"});
        await themeSelect.click();
        await t.page.getByRole("option",{name:"밝게"}).click();
        const saved = t.page.locator(".general .saved");
        await saved.getByText(/화면 테마/).waitFor();
        const undo = saved.getByRole("button",{name:"되돌리기"});
        assert.equal(await undo.isVisible(),true);
        await t.fail(applying.number,{code:"disk",kind:"outside",text:"디스크 오류"});
        await t.page.locator(".general .ui-notice").waitFor();
        // Theme status and undo button MUST survive the server save failure.
        assert.match(await saved.textContent(),/화면 테마/);
        assert.equal(await undo.isVisible(),true);
        await undo.click();
        await t.settle();
        assert.notEqual(await themeSelect.textContent(),"밝게");
    },
    async "contextMenu (rowMenu) inside a scrollable container closes when that container scrolls (Step 4 P2B-10)"(t) {
        await t.row();
        await t.page.evaluate(() => {
            const panel = document.getElementById("panel");
            const rowWrap = panel.firstElementChild;
            const scroller = document.createElement("div");
            scroller.id = "p2b10-scroller";
            scroller.style.cssText = "height:120px;overflow:auto";
            const tall = document.createElement("div");
            tall.style.height = "600px";
            tall.append(rowWrap);
            scroller.append(tall);
            panel.append(scroller);
        });
        await t.page.getByRole("button",{name:"줄"}).click({button:"right"});
        const menuEl = t.page.locator(".ui-menu:popover-open");
        await menuEl.waitFor();
        await t.page.evaluate(() => { document.getElementById("p2b10-scroller").scrollTop = 100; });
        await menuEl.waitFor({state:"hidden"});
    },
    async "forced-colors preserves contrast on git rows/diff remarks and talk mentions/drop target (Step 4 P2B-14 & P2B-15)"(t) {
        await t.page.emulateMedia({forcedColors:"active"});
        // P2B-14: Mount real Git panel and verify selected row, nested controls, focus-visible outline, and diff chosen/said gutter contrast.
        const project = "p", fileRow = {id:"stageda.txt",seen:"1",path:"a.txt",code:"M",layer:"staged"};
        await t.state({projects:[{id:project,name:"p",checkouts:[{id:"one"}]}]});
        await t.on("gitStatus",{answer:{repository:"one",common:"one",branch:"main",detached:false,head:"1".repeat(40),index:"i",changes:[fileRow],conflicts:0,truncated:false,refs:"r",stamp:"s1"}});
        await t.on("gitRepositories",{answer:{repositories:[{checkout:"one",name:"one",path:"/one",common:"one",sessions:0}]}});
        await t.on("gitReferences",{answer:{branches:[{name:"main",ref:"refs/heads/main",sha:"1".repeat(40),current:true}],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:[],truncated:false}});
        await t.on("pluginContributed",{answer:{contributions:{}}});
        await t.on("gitGraph",{answer:{graph:"g",total:0,capped:true,from:0,rows:[]}});
        await t.on("gitPointList",{answer:{points:[]}});
        await t.on("gitDiff",{answer:{lines:["@@ -1 +1 @@","-one","+two"],binary:false,truncated:false,patch:"x",partial:false}});
        await t.on("gitPreview",{answer:{ids:{},warnings:[],facts:{files:[fileRow]}}});
        await t.page.evaluate(() => { localStorage.setItem("ccc-git-full","1"); });
        await t.panel("git",{project,checkout:"one"});
        const full = t.page.getByRole("button",{name:"Git 전체 보기",exact:true});
        if (await full.isVisible()) await full.click();
        await t.settle();
        await t.page.getByRole("option",{name:/a\.txt/}).click();
        await t.page.locator(".git-code .gutter").first().waitFor();
        await t.settle();
        // Enter keyboard modality (Tab) then focus the exact .git-list owning the selected row so :focus-visible matches!
        await t.page.keyboard.press("Tab");
        await t.page.evaluate(() => {
            const rows = [...document.querySelectorAll(".git-list .git-row")];
            const row = rows.find(r => r.getAttribute("aria-selected") === "true" && r.querySelector(".ref, button"))
                ?? rows.find(r => r.getAttribute("aria-selected") === "true")
                ?? rows[0];
            row?.closest(".git-list")?.focus();
        });
        await t.settle();
        const gitStyles = await t.page.evaluate(() => {
            const canvasBg = getComputedStyle(document.body).backgroundColor;
            const canvasText = getComputedStyle(document.body).color;
            // Inspect real selected row in .git-list (preferably one with .ref or button) and real .git-code lines.
            const rows = [...document.querySelectorAll(".git-list .git-row")];
            const row = rows.find(r => r.getAttribute("aria-selected") === "true" && r.querySelector(".ref, button"))
                ?? rows.find(r => r.getAttribute("aria-selected") === "true")
                ?? rows[0];
            if (row) {
                row.setAttribute("aria-selected","true");
                row.classList.add("current");
            }
            const ref = row?.querySelector(".ref, button");
            const code = document.querySelector(".git-code");
            const gutter = code?.querySelector(".gutter");
            const line = gutter?.parentElement;
            let chosenOutline = "none", chosenGutterBg = "", saidBorder = "";
            if (line && gutter) {
                line.classList.add("chosen");
                chosenOutline = getComputedStyle(line).outlineStyle;
                chosenGutterBg = getComputedStyle(gutter).backgroundColor;
                line.classList.remove("chosen");
                line.classList.add("said");
                saidBorder = getComputedStyle(gutter).borderLeftWidth;
            }
            return {
                canvasBg,canvasText,
                hasRow:!!row,
                rowBg:row ? getComputedStyle(row).backgroundColor : "",
                rowColor:row ? getComputedStyle(row).color : "",
                rowOutline:row ? getComputedStyle(row).outlineStyle : "none",
                hasRef:!!ref,
                refBg:ref ? getComputedStyle(ref).backgroundColor : "",
                hasLine:!!(line && gutter),
                chosenOutline,chosenGutterBg,saidBorder,
            };
        });
        assert.equal(gitStyles.hasRow,true,"git row must render");
        assert.notEqual(gitStyles.rowBg,gitStyles.canvasBg,".git-row[aria-selected=true] must use Highlight background");
        assert.notEqual(gitStyles.rowColor,gitStyles.canvasText,".git-row[aria-selected=true] must use HighlightText color");
        assert.notEqual(gitStyles.rowOutline,"none",".git-list:focus-visible .git-row.current[aria-selected=true] must show HighlightText outline");
        if (gitStyles.hasRef) assert.equal(gitStyles.refBg,gitStyles.canvasBg,"nested button/.ref inside selected git-row must reset to Canvas");
        assert.equal(gitStyles.hasLine,true,"git diff line and gutter must render");
        assert.notEqual(gitStyles.chosenOutline,"none",".git-code .chosen must have visible outline in forced-colors");
        assert.notEqual(gitStyles.chosenGutterBg,gitStyles.canvasBg,".git-code .chosen .gutter must contrast against Canvas");
        assert.equal(gitStyles.saidBorder,"3px",".git-code .said .gutter must keep 3px Highlight left border");

        // P2B-15: Mount real Talk view and verify .talk-names border, [aria-selected=true] Highlight/HighlightText, and [data-drop] .talk-write outline.
        await t.close();
        const sess = {id:"s1",project,source:"ccc",title:"s1",state:"running",activity:{state:"idle"},createdAt:1,refs:{runtime:"claude",cwdRef:"one"}};
        await t.state({projects:[{id:project,name:"p",checkouts:[{id:"one"}]}],sessions:[sess]});
        await t.on("talkRead",{held:true});
        await t.on("talkFind",{answer:{files:["src/app.ts","src/index.ts"]}});
        await t.talk();
        await t.talkOf(project,"s1");
        await t.answer((await t.open("talkRead")).number,{state:"s1",entries:[],listens:true,busy:false,said:[],entered:[]});
        await t.settle();
        const talkField = t.page.getByLabel("세션에 할 말");
        await talkField.fill("@src");
        await t.page.locator(".talk-names [aria-selected=true]").waitFor();
        const talkStyles = await t.page.evaluate(() => {
            const canvasBg = getComputedStyle(document.body).backgroundColor;
            const canvasText = getComputedStyle(document.body).color;
            const names = document.querySelector(".talk-names");
            const selected = names?.querySelector("[aria-selected=true]");
            const talkRoot = document.querySelector(".session-talk");
            const write = talkRoot?.querySelector(".talk-write");
            talkRoot?.setAttribute("data-drop","");
            const dropOutline = write ? getComputedStyle(write).outlineStyle : "none";
            return {
                canvasBg,canvasText,
                namesBorder:names ? getComputedStyle(names).borderTopStyle : "none",
                selectedBg:selected ? getComputedStyle(selected).backgroundColor : "",
                selectedColor:selected ? getComputedStyle(selected).color : "",
                dropOutline,
            };
        });
        assert.notEqual(talkStyles.namesBorder,"none",".talk-names must have visible border in forced-colors");
        assert.notEqual(talkStyles.selectedBg,talkStyles.canvasBg,".talk-names [aria-selected=true] must use Highlight background");
        assert.notEqual(talkStyles.selectedColor,talkStyles.canvasText,".talk-names [aria-selected=true] must use HighlightText color");
        assert.notEqual(talkStyles.dropOutline,"none",".session-talk[data-drop] .talk-write must have visible outline in forced-colors");
        await t.page.emulateMedia({forcedColors:"none"});
    },
    async "settings undo inside closed advanced details focuses summary and sidebar search keeps projectList failure text (Step 4 P4A-2 & P4A-3)"(t) {
        // P4A-2: Undoing an advanced setting while its <details> is closed focuses the <summary>, not the hidden input.
        await t.on("pageOptions",{answer:{profiles:[],defaultTool:"claude",missing:[],refreshSeconds:10}});
        await t.on("pageSettings",{answer:{version:1,defaultTool:"claude",inbox:{showRead:false,refreshSeconds:10},usage:{warningPercent:20}}});
        await t.on("pageSettingsApply",{answer:{version:1,defaultTool:"claude",inbox:{showRead:true,refreshSeconds:10},usage:{warningPercent:20}}});
        await t.settings();
        const advSummary = t.page.locator(".general details summary").first();
        await advSummary.click();
        await t.page.getByLabel("확인한 알림도 목록에 표시").click();
        const undo = t.page.locator(".general .saved").getByRole("button",{name:"되돌리기"});
        await undo.waitFor();
        await advSummary.click();
        await t.on("pageSettingsApply",{answer:{version:1,defaultTool:"claude",inbox:{showRead:false,refreshSeconds:10},usage:{warningPercent:20}}});
        await undo.click();
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement?.tagName),"SUMMARY","undoing a closed advanced setting must focus enclosing details summary");

        // P4A-3: Searching in sidebar while projectList failed shows project-list failure text, not empty search text.
        await t.close();
        await t.on("projectList",{failure:{code:"offline",kind:"outside",text:"연결 끊김"}});
        await t.on("conversationFolders",{answer:{folders:[],failed:[]}});
        await t.sidebar();
        await t.settle();
        await find(t,"가게");
        await t.page.getByText("프로젝트 목록을 읽지 못했습니다. 자동으로 다시 읽습니다.").waitFor();
        assert.equal(await t.page.getByText("찾는 프로젝트나 세션이 없습니다.").count(),0);
    },
    async "settings preserves newer theme undo across in-flight server save and restores focus when controls become inert (Step 4 P5A-4 & P5A-5)"(t) {
        const base = {version:1,defaultTool:"claude",inbox:{showRead:false,refreshSeconds:10},usage:{warningPercent:20},sessions:{nameFromPrompt:true,restore:true,commit:true,terminal:true}};
        await t.on("pageOptions",{answer:{profiles:[],defaultTool:"claude",missing:[],refreshSeconds:10}});
        await t.on("pageSettings",{answer:base});
        await t.on("pageSettingsApply",{held:true});
        await t.settings();
        const namesBox = t.page.getByLabel("첫 입력으로 세션 이름 붙이기");
        await namesBox.waitFor();
        await namesBox.click();
        const saveCall = await t.open("pageSettingsApply");

        // Change theme while server save is in flight -> resolving server save must NOT overwrite theme undo!
        await t.page.getByRole("combobox",{name:"화면 테마"}).click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"어둡게"}).click();
        await t.page.locator(".general .saved").getByText(/화면 테마/).waitFor();
        await t.answer(saveCall.number,{...base,sessions:{...base.sessions,nameFromPrompt:false}});
        await t.settle();
        assert.match(await t.page.locator(".general .saved").innerText(),/화면 테마/,"in-flight server save must not clobber newer theme undo");

        // Focus control inside .controls -> settings.changed returns stored.problem -> controls.inert=true and focus lands on heading (NOT BODY)!
        await namesBox.focus();
        await t.on("pageSettings",{answer:{...base,problem:"설정 파일이 손상되었습니다."}});
        await t.tell("settings.changed");
        await t.page.getByText("설정 파일이 손상되었습니다.").waitFor();
        await t.settle();
        const afterInert = await t.page.evaluate(() => ({tag:document.activeElement?.tagName,text:document.activeElement?.textContent}));
        assert.notEqual(afterInert.tag,"BODY","marking focused controls inert must not drop focus to BODY");
        assert.equal(afterInert.tag,"H2","focus must land on section heading when controls become inert");
    },
    async "Pass 16 app: saving when config became broken skips pageSettingsApply, syncs inert/banner/focus, and avoids duplicate notice (Pass 16 app #1)"(t) {
        const base = {version:1,defaultTool:"claude",inbox:{showRead:false,refreshSeconds:10},usage:{warningPercent:20},sessions:{nameFromPrompt:true}};
        await t.on("pageOptions",{answer:{profiles:[],defaultTool:"claude",missing:[],refreshSeconds:10}});
        await t.on("pageSettings",{answer:base});
        await t.on("pageSettingsApply",{answer:base});
        await t.settings();
        const namesBox = t.page.getByLabel("첫 입력으로 세션 이름 붙이기");
        await namesBox.waitFor();
        await namesBox.focus();
        // Config breaks on disk right before user clicks toggle -> changeSetting rejects with not-readable without calling pageSettingsApply!
        await t.on("pageSettings",{answer:{...base,problem:"설정 파일이 손상되었습니다."}});
        await namesBox.click();
        await t.page.getByText("설정 파일이 손상되었습니다.").waitFor();
        await t.settle();
        assert.equal((await t.calls("pageSettingsApply")).length,0,"broken config must never call pageSettingsApply");
        const state = await t.page.evaluate(() => ({
            inert:[...document.querySelectorAll(".general .controls")].some(el => el.inert),
            tag:document.activeElement?.tagName,
            notices:document.querySelectorAll(".general .ui-notice").length,
        }));
        assert.equal(state.inert,true,"controls must become inert when save discovers broken config");
        assert.equal(state.tag,"H2","focus must move from newly inert checkbox to section heading H2");
        assert.equal(state.notices,0,"duplicate error notice must be suppressed when problem banner is already shown");
    },
};
