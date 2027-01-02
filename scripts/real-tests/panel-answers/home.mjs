import { strict as assert } from "node:assert";

const applet = {id:"app",name:"요약",icon:"spark",project:"p",runtime:"claude",work:{task:"요약해 줘"},inputs:[{name:"글",kind:"long"}],rule:"r-app",revision:1,enabled:true};
const doc = (id,more = {}) => ({schemaVersion:1,id,title:"홈 " + id,columns:12,widgets:[{id:"w",type:"ccc.app",rect:[0,0,6,3],settings:{applet:"app"}}],home:{order:[],hidden:[]},...more});
const home = (id,more = {}) => ({id,revision:1,builtin:false,doc:doc(id),...more});
const rule = {id:"r",name:"아침 정리",enabled:true,trigger:"schedule",active:1,changed:false,open:0,failed:0};
const catalog = projects => ({widgets:[],automations:[],projects});
async function begin(t,{homes = [home("one")],applets = [applet],widgets = [],held = false,answers:extra = {}} = {}) {
    const answers = {dashboardList:{items:homes,selected:homes[0]?.id ?? ""},appletList:{applets},dashboardCatalog:{...catalog([]),widgets},assistantRead:{agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries:[],more:false,work:{},rules:{}},
        projectList:{projects:[]},inboxList:{notices:[]},dashboardQuery:{rows:[]},automationRuns:{runs:[]},taskList:{tasks:[]},automationList:{rules:[rule]},boardReviews:{services:[]},...extra};
    for (const [action,answer] of Object.entries(answers)) await t.on(action,{answer});
    if (held) await t.on("dashboardCatalog",{held});
    // It is ready only when it has read everything.
    const opened = t.panel("home",{});
    if (!held) await opened;
    await t.settle();
}

/** A list of issues as a widget, and what it asks for. */
const list = {id:"w",type:"ccc.issues",rect:[0,0,6,5],automationId:"r",settings:{connection:"c",connectionName:"Jira",query:"project = A"}};
async function issues(t,found = []) {
    await t.on("integrationState",{answer:{connections:[{id:"c",name:"Jira",kind:"jira-cloud",token:true,tracks:true}],watches:[]}});
    await t.on("boardIssues",{answer:{connection:"c",more:false,issues:found}});
    await t.on("boardProgress",{answer:{progress:Object.fromEntries(found.flatMap(i => i.progress ? [[i.key,i.progress]] : []))}});
}
const issueCatalog = {...catalog([{id:"p",name:"가게"}]),automations:[{id:"r",title:"개발",enabled:true}],widgets:[{id:"ccc.issues",title:"이슈",minimum:[4,2],settings:[],source:{query:"issues"},available:true}]};
const lost = {id:"q",name:"창고"}, unread = [lost,{id:"l1"},{id:"l2"}];
/** The line names the project once, stays when the same comes again, and leads to it. */
async function names(t) {
    const line = t.page.locator(".unread");
    await line.waitFor();
    assert.equal(await line.innerText().then(text => text.replace(/\s+/g," ").trim()),"세션을 읽지 못한 프로젝트: 창고 프로젝트 없는 세션");
    const way = line.getByRole("button",{name:"창고"});
    await way.focus();
    await t.tell("session.changed",{});
    await t.settle();
    assert.equal(await way.evaluate(e => e === document.activeElement),true);
    await way.click();
    assert.deepEqual((await t.opened()).at(-1),["select",{project:"q"}]);
}

export const parts = {
    async "work that could not be read is not told as none, and the line leads to the project"(t) {
        await begin(t);
        assert.equal(await t.page.locator(".unread").isVisible(),false);
        await t.on("dashboardQuery",{answer:{rows:[],unread}});
        await t.tell("session.changed",{});
        await names(t);
        assert.equal(await t.page.getByText("읽은 프로젝트에는 진행 중인 일이 없습니다.").count(),1);
        await t.on("dashboardQuery",{answer:{rows:[]}});
        await t.tell("session.changed",{});
        await t.page.locator(".unread").waitFor({state:"hidden"});
    },
    async "a widget names the projects whose sessions it could not read"(t) {
        await begin(t,{homes:[home("one",{doc:doc("one",{widgets:[{id:"w",type:"ccc.recentSessions",rect:[0,0,6,4],settings:{}}]})})],
            widgets:[{id:"ccc.recentSessions",title:"최근 세션",minimum:[3,2],settings:[],source:{query:"recentSessions"},available:true}]});
        await t.on("dashboardQuery",{answer:{rows:[],unread}});
        await t.tell("session.changed",{});
        const line = t.page.locator(".unread:has(+ .dash-content)");
        await line.waitFor();
        await line.getByRole("button",{name:"창고"}).click();
        assert.deepEqual((await t.opened()).at(-1),["select",{project:"q"}]);
    },
    async "the relations name the projects whose sessions are missing in the drawing"(t) {
        await t.on("projectList",{answer:{projects:[]}});
        await t.on("dashboardQuery",{answer:{sessions:[],checkouts:[],edges:[],unread}});
        await t.panel("graph",{});
        await names(t);
        assert.equal(await t.page.getByText("읽은 프로젝트에는 아직 세션이 없습니다.").count(),1);
    },
    async "a switch of an automation goes back when it could not be changed"(t) {
        await begin(t);
        await t.on("automationEnable",{failure:{}});
        const box = t.page.getByRole("switch",{name:"아침 정리 켜기"});
        await box.click();
        await t.settle();
        assert.deepEqual([(await t.calls("automationEnable")).length,await box.isChecked()],[1,true]);
    },
    async "what is typed for an app stays when the projects change, and the page asks before it goes"(t) {
        await begin(t);
        const field = t.page.locator(".applet-inputs textarea");
        await field.fill("긴 글");
        await t.on("dashboardCatalog",{answer:catalog([{id:"q",name:"새 프로젝트"}])});
        await t.on("appletList",{answer:{applets:[{...applet,name:"요약 2",revision:2}]}});
        await t.tell("project.changed",{});
        await t.settle();
        await t.page.waitForTimeout(400);
        // Nothing is taken away from who is typing. The change comes when they have left the field.
        assert.deepEqual([await t.page.getByRole("heading",{name:"요약",exact:true}).count(),await field.evaluate(e => e === document.activeElement)],[1,true]);
        await t.page.getByRole("button",{name:"할 일 추가"}).focus();
        await t.page.getByRole("heading",{name:"요약 2"}).waitFor();
        assert.equal(await field.inputValue(),"긴 글");
        assert.equal(await t.dirty(),true);
    },
    async "an app that is off says so, and can be turned on where it stands"(t) {
        await begin(t,{applets:[{...applet,enabled:false}]});
        await t.on("automationEnable",{answer:{}});
        await t.page.getByRole("button",{name:"다시 켜기"}).click();
        await t.settle();
        assert.deepEqual((await t.calls("automationEnable")).map(c => c.params),[{rule:"r-app",enabled:true}]);
    },
    async "the settings of an app can be saved after the answer of an earlier attempt was lost"(t) {
        await begin(t);
        await t.on("appletSave",{failure:{code:"unconfirmed",kind:"unsure"}});
        await t.page.getByRole("button",{name:"요약 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"앱 설정"}).click();
        const save = async () => { await t.page.getByRole("button",{name:"저장",exact:true}).click(); await t.settle(); };
        await save();
        await t.on("appletList",{answer:{applets:[{...applet,revision:2}]}});
        await t.on("appletSave",{answer:{...applet,revision:3}});
        await save();
        assert.deepEqual((await t.calls("appletSave")).map(c => c.params.revision),[1,2]);
    },
    async "what somebody else changed in an app is not taken for an earlier attempt to save"(t) {
        await begin(t);
        await t.on("appletSave",{failure:{code:"unconfirmed",kind:"unsure"}});
        await t.page.getByRole("button",{name:"요약 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"앱 설정"}).click();
        const save = async () => { await t.page.getByRole("button",{name:"저장",exact:true}).click(); await t.settle(); };
        await save();
        await t.on("appletList",{answer:{applets:[{...applet,name:"다른 이름",revision:2}]}});
        await save();
        assert.deepEqual((await t.calls("appletSave")).map(c => c.params.revision),[1,1]);
    },
    async "an answer that did not reach the main agent can be sent again, and its note keeps the button"(t) {
        await begin(t);
        const entries = [{id:"q",at:1,kind:"question",text:"어느 쪽으로 할까요?",choices:["왼쪽","오른쪽"],answer:"왼쪽",reach:"unsure"},{id:"n",at:2,kind:"system",what:"failed"},{id:"m",at:3,kind:"answer",text:"그 사이의 말"}];
        await t.on("assistantRead",{answer:{agreed:true,status:{state:"idle",notice:"n"},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries,more:false,work:{},rules:{}}});
        await t.on("assistantAnswer",{answer:{}});
        await t.tell("assistant.changed");
        await t.page.waitForTimeout(300);
        await t.page.getByRole("button",{name:"메인 에이전트와 나눈 대화"}).click();
        await t.page.getByRole("button",{name:"다시 시도"}).waitFor();
        await t.page.getByRole("button",{name:"다시 보내기"}).click();
        await t.settle();
        assert.deepEqual((await t.calls("assistantAnswer")).map(c => c.params),[{question:"q",answer:"왼쪽"}]);
    },
    async "after an answer the focus stays in the conversation, and no question waits any more"(t) {
        await begin(t);
        const read = answer => ({agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:1,answers:0},entries:[{id:"q",at:1,kind:"question",text:"어느 쪽으로 할까요?",choices:["왼쪽","오른쪽"],...answer}],more:false,work:{},rules:{}});
        await t.on("assistantRead",{answer:read({})});
        await t.scope({});
        await t.visible(false);
        await t.visible(true);
        await t.tell("assistant.changed");
        await t.page.getByRole("button",{name:"메인 에이전트와 나눈 대화"}).click();
        const waits = t.page.getByText("기다리는 질문 1개");
        await waits.waitFor();
        await t.on("assistantAnswer",{answer:{}});
        await t.on("assistantRead",{answer:read({answer:"왼쪽",reach:"read"})});
        await t.page.getByRole("button",{name:"왼쪽"}).press("Enter");
        await t.page.getByText("내 결정: 왼쪽").waitFor();
        assert.deepEqual(await t.page.evaluate(() => document.activeElement.getAttribute("aria-label")),"메인 에이전트와 나눈 대화");
        assert.equal(await waits.count(),0);
    },
    async "what was found in the conversation stays where it is read, and a press on it counts, while the main agent works"(t) {
        const entries = Array.from({length:60},(_,i) => ({id:"e" + i,at:i + 1,kind:"answer",text:"말 " + i})), work = {id:"w",at:99,kind:"work",project:"p",session:"s",text:"고치기"};
        const read = (state,more) => ({agreed:true,status:{state},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries:[...entries,work],more:false,work:{s:more},rules:{}});
        await begin(t);
        await t.on("assistantSeen",{answer:null});
        const news = async (...given) => { await t.on("assistantRead",{answer:read(...given)}); await t.tell("assistant.changed"); await t.page.waitForTimeout(300); await t.settle(); };
        await news("idle",{state:"doing"});
        await t.page.getByRole("button",{name:"메인 에이전트와 나눈 대화"}).click();
        const row = t.page.locator('[data-kind="work"]').getByRole("button").first(), {x,y,width,height} = await row.boundingBox();
        await t.page.mouse.move(x + width / 2,y + height / 2);
        await t.page.mouse.down();
        await news("idle",{state:"done"});
        await t.page.mouse.up();
        assert.deepEqual((await t.opened()).at(-1),["select",{project:"p",session:"s"}]);
        await t.on("assistantSearch",{answer:{entries,more:false,work:{},rules:{}}});
        await t.page.getByRole("button",{name:"대화에서 찾기"}).click();
        await t.page.getByRole("searchbox",{name:"대화에서 찾기"}).fill("말");
        const log = t.page.getByRole("log");
        await log.locator(".talk-result").first().waitFor();
        assert.equal(await log.evaluate(e => e.scrollTop),0);
        await log.evaluate(e => { e.scrollTop = 200; });
        await news("thinking",{state:"done"});
        assert.equal(await log.evaluate(e => e.scrollTop),200);
    },
    async "a main agent that is not installed comes with the button that its words name"(t) {
        await begin(t);
        const entries = [{id:"n",at:2,kind:"system",what:"failed",code:"runtime-missing"}];
        await t.on("assistantRead",{answer:{agreed:true,status:{state:"idle",notice:"n"},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries,more:false,work:{},rules:{}}});
        await t.tell("assistant.changed");
        await t.page.getByRole("button",{name:"메인 에이전트와 나눈 대화"}).click();
        await t.page.getByText("아래 버튼으로 설치하거나").waitFor();
        await t.page.getByRole("button",{name:"Claude Code 설치"}).click();
        assert.deepEqual(await t.opened(),[["install",{tool:"claude"}]]);
    },
    async "the settings of a list are saved in the home that is open in the editor, not in the one of the page"(t) {
        const all = [home("one"),{...home("two"),doc:doc("two",{widgets:[list]})}];
        await begin(t,{homes:all});
        await issues(t);
        await t.on("dashboardList",{answer:{items:all,selected:"two",standard:doc("standard")}});
        await t.on("dashboardCatalog",{answer:issueCatalog});
        await t.on("dashboardSave",{answer:{revision:2}});
        await t.close();
        await t.panel("dashboard",{});
        await t.page.getByRole("button",{name:"목록 설정"}).click();
        await t.page.getByRole("button",{name:"저장",exact:true}).click();
        await t.page.locator("dialog").waitFor({state:"detached"});
        assert.deepEqual((await t.calls("dashboardSave")).map(c => [c.params.id,c.params.doc.widgets.length]),[["two",1]]);
    },
    async "what was typed for a list of one home does not come up for the one of another"(t) {
        const all = ["one","two"].map(id => ({...home(id),doc:doc(id,{widgets:[list]})}));
        const ask = async selected => {
            await t.on("dashboardList",{answer:{items:all,selected,standard:doc("standard")}});
            await t.close();
            await t.panel("dashboard",{});
            await t.page.getByRole("button",{name:"목록 설정"}).click();
            const typed = t.page.locator("dialog textarea:visible,dialog input:visible").first();
            await typed.waitFor();
            return typed;
        };
        const leave = async () => { await t.page.keyboard.press("Escape"); await t.page.locator("dialog").waitFor({state:"detached"}); };
        await begin(t,{homes:all});
        await issues(t);
        await t.on("dashboardCatalog",{answer:issueCatalog});
        const first = await ask("one"), kept = await first.inputValue();
        await first.fill("project = B");
        await leave();
        assert.equal(await (await ask("two")).inputValue(),kept);
        await leave();
        assert.equal(await (await ask("one")).inputValue(),"project = B");
    },
    async "the sentence for a new app is still there after a click beside the dialog"(t) {
        await begin(t);
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게"}]}});
        await t.on("pluginSkills",{answer:{skills:[]}});
        const words = t.page.locator("dialog textarea"), ask = async () => {
            await t.add("앱 만들기");
            await words.waitFor();
        };
        await ask();
        await words.fill("영수증을 정리해 줘");
        await t.page.keyboard.press("Escape");
        await t.page.locator("dialog").waitFor({state:"detached"});
        await ask();
        assert.equal(await words.inputValue(),"영수증을 정리해 줘");
        assert.equal(await t.page.getByRole("button",{name:"만들기",exact:true}).getAttribute("aria-disabled"),null);
    },
    async "a small list says that something waits for the user"(t) {
        const issue = (key,state) => ({key,title:"이슈 " + key,status:"열림",url:"",...(state ? {progress:{state,run:"x"}} : {})});
        await issues(t,[issue("A-1","attention"),issue("A-2"),issue("A-3")]);
        await begin(t,{homes:[home("one",{doc:doc("one",{widgets:[list],home:{order:[],hidden:[],sizes:{"widget:w":"small"}}})})],widgets:issueCatalog.widgets});
        const figure = t.page.locator('[data-part="widget:w"] .tile-figure');
        await figure.getByText("확인할 일").waitFor();
        assert.equal(await figure.locator("b").innerText(),"1");
        await issues(t,[issue("A-2"),issue("A-3")]);
        await t.tell("integration.changed");
        await figure.getByText("시작할 이슈").waitFor();
    },
    async "two quick additions make one home with both"(t) {
        await begin(t,{homes:[]});
        await t.on("dashboardSave",{held:true});
        await t.on("dashboardSelect",{answer:{}});
        await t.put("a");
        await t.put("b");
        const first = await t.open("dashboardSave"), second = await t.open("dashboardSave",1);
        await t.on("dashboardList",{answer:{items:[{id:first.params.id,revision:1,builtin:false,doc:first.params.doc}],selected:first.params.id}});
        await t.answer(first.number,{revision:1});
        await t.fail(second.number,{code:"changed"});
        const third = await t.open("dashboardSave");
        assert.deepEqual([third.params.id,third.params.base,third.params.doc.widgets.map(w => w.id)],[first.params.id,1,["a","b"]]);
    },
    async "what was meant for a home that is gone makes no new one"(t) {
        await begin(t);
        await t.on("dashboardList",{answer:{items:[home("two")],selected:"two"}});
        await t.put("a");
        await t.settle();
        assert.deepEqual(await t.calls("dashboardSave"),[]);
        assert.match((await t.failures()).join(),/그 사이 삭제되었습니다/);
    },
    async "a settings file of which nothing is taken is not said to be applied"(t) {
        const doc = {schemaVersion:1,id:"one",title:"내 홈",columns:12,widgets:[]}, same = {kind:"dashboard",id:"one",exists:true,used:false,revision:1,changes:[],problems:[],doc};
        await t.on("dashboardCatalog",{answer:{...catalog([]),panels:[]}});
        await t.on("dashboardList",{answer:{items:[{id:"one"}]}});
        await t.on("settingsApply",{answer:{written:0,chosen:[]}});
        await t.on("settingsReview",{answer:{general:{current:{defaultTool:"claude",inbox:{showRead:false,refreshSeconds:10},usage:{warningPercent:20}},incoming:{}},documents:[same]}});
        await t.panel("settings-file",{});
        const chooser = t.page.waitForEvent("filechooser");
        await t.page.getByRole("button",{name:"파일 가져오기"}).click();
        await (await chooser).setFiles({name:"ccc.json",mimeType:"application/json",buffer:Buffer.from("{}")});
        await t.page.getByRole("button",{name:"적용",exact:true}).click();
        await t.page.locator("dialog").waitFor({state:"detached"});
        assert.equal((await t.said()).at(-1),"가져온 내용이 없습니다.");
    },
    async "an app that is deleted leaves every home"(t) {
        await begin(t,{homes:[home("one"),home("two")]});
        await t.on("dashboardSave",{answer:{}});
        await t.on("appletRemove",{answer:{}});
        await t.on("appletList",{answer:{applets:[]}});
        await t.on("dashboardList",{answer:{items:["one","two"].map(id => home(id,{doc:doc(id,{widgets:[]})})),selected:"one"}});
        await t.page.getByRole("button",{name:"요약 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"앱 삭제"}).click();
        await t.settle();
        assert.deepEqual((await t.calls("dashboardSave")).map(c => [c.params.id,c.params.doc.widgets.length]),[["one",0],["two",0]]);
        assert.equal(await t.page.getByRole("button",{name:"요약 메뉴"}).count(),0);
        assert.equal(await t.page.evaluate(() => !!document.activeElement.closest(".tile")),true);
    },
    async "an arrangement that somebody else changed meanwhile can still be saved"(t) {
        await begin(t);
        await t.edit();
        await t.page.getByRole("button",{name:"요약 빼기"}).click();
        await t.on("dashboardSave",{failure:{code:"changed",details:{revision:7,doc:doc("one"),changes:[]}}});
        await t.page.getByRole("button",{name:"완료",exact:true}).click();
        await t.on("dashboardSave",{answer:{}});
        await t.page.getByRole("button",{name:"내 내용으로 저장"}).click();
        await t.page.getByRole("button",{name:"완료",exact:true}).waitFor({state:"detached"});
        assert.deepEqual((await t.calls("dashboardSave")).map(c => c.params.base),[1,7]);
    },
    async "a name of spaces is refused by the field itself, for a home and for something to do"(t) {
        await begin(t);
        const dialog = t.page.locator("dialog"), asked = [["새 홈",() => t.newHome(),"만들기","이름을 입력하세요."],["할 일",() => t.page.getByRole("button",{name:"할 일 추가"}).click(),"추가","할 일을 입력하세요."]];
        for (const [title,open,action,said] of asked) {
            await open();
            const field = dialog.locator("input").first();
            await field.fill("   ");
            await dialog.getByRole("button",{name:action,exact:true}).click();
            await dialog.getByText(said).waitFor();
            assert.equal(await field.evaluate(e => e === document.activeElement),true,title);
            await field.press("a");
            assert.equal(await dialog.getByText(said).count(),0);
            await t.page.keyboard.press("Escape");
            await dialog.waitFor({state:"detached"});
        }
        assert.deepEqual([...await t.calls("dashboardSave"),...await t.calls("taskAdd")],[]);
    },
    async "the focus stays with the tiles while they are arranged, and goes back to where that began"(t) {
        const widget = {id:"s",type:"ccc.recentSessions",rect:[0,0,6,4],settings:{}};
        await begin(t,{homes:[home("one",{doc:doc("one",{widgets:[widget]})})],widgets:[{id:"ccc.recentSessions",title:"최근 세션",minimum:[3,2],settings:[],source:{query:"recentSessions"},available:true}]});
        await t.page.getByRole("button",{name:"할 일 추가"}).focus();
        await t.edit();
        await t.page.getByRole("button",{name:"최근 세션 설정"}).click();
        await t.page.locator("dialog input").first().fill("내 세션");
        await t.page.getByRole("button",{name:"적용"}).click();
        await t.page.getByRole("button",{name:"내 세션 설정"}).waitFor();
        const label = () => t.page.evaluate(() => document.activeElement.ariaLabel);
        await t.settle();
        assert.equal(await label(),"내 세션 설정");
        // The dialog that is just closing has such a button as well.
        await t.page.getByRole("toolbar",{name:"홈 편집"}).getByRole("button",{name:"취소"}).click();
        await t.settle();
        assert.equal(await label(),"할 일 추가");
    },
    async "an app that was opened gives the focus back to the button that opened it"(t) {
        await begin(t);
        await t.page.getByRole("button",{name:"요약 펼치기"}).click();
        await t.page.locator(".tile[data-open]").waitFor();
        await t.page.keyboard.press("Escape");
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement.ariaLabel),"요약 펼치기");
    },
    async "the focus stays in an app that is made anew, and with the editor of the dashboards"(t) {
        await begin(t);
        const label = () => t.page.evaluate(() => document.activeElement.ariaLabel || document.activeElement.className);
        await t.page.getByRole("button",{name:"요약 메뉴"}).focus();
        await t.on("appletList",{answer:{applets:[{...applet,name:"정리",revision:2}]}});
        await t.tell("applet.changed",{});
        await t.page.getByRole("button",{name:"정리 메뉴"}).waitFor();
        await t.settle();
        assert.equal(await label(),"정리 메뉴");
        await t.on("dashboardList",{answer:{items:[home("one")],selected:"one",standard:doc("standard")}});
        await t.close();
        await t.panel("dashboard",{});
        for (const name of ["편집","편집 끝내기"]) {
            await t.page.getByRole("button",{name,exact:true}).click();
            await t.settle();
            assert.equal(await label(),"dash-root",name);
        }
    },
    async "without automations the focus stays with the parts while they are arranged"(t) {
        await t.page.evaluate(() => { document.documentElement.dataset.automation = "off"; });
        const widgets = [{id:"s",type:"ccc.recentSessions",rect:[0,0,6,4],settings:{}},{id:"a",type:"ccc.app",rect:[6,0,6,3],settings:{applet:"app"}}];
        const long = "띄어쓰기없이계속이어지는이름".repeat(6), session = {id:"s1",project:"p",projectName:"가게",title:long,runtime:"claude",state:"exited",completed:true,createdAt:1};
        await begin(t,{homes:[home("one",{doc:doc("one",{widgets})})],widgets:[{id:"ccc.recentSessions",title:"최근 세션",minimum:[3,2],settings:[],source:{query:"recentSessions"},available:true}]});
        await t.on("dashboardQuery",{answer:{rows:[session]}});
        await t.tell("session.changed",{});
        // An app works only with automations, and a long name ends inside of the page.
        await t.page.locator(".home-side .dash-widget .ui-row").waitFor();
        assert.equal(await t.page.locator(".home-side .dash-widget").count(),1);
        assert.ok(await t.page.locator(".home-side .dash-widget").evaluate(e => e.getBoundingClientRect().width <= e.closest(".home-side").getBoundingClientRect().width));
        await t.page.getByRole("button",{name:"할 일 추가"}).focus();
        await t.edit();
        await t.page.locator(".home-editing").waitFor();
        await t.page.locator('[data-hide="work"]').click();
        const active = () => t.page.evaluate(() => document.activeElement.dataset.hide ?? document.activeElement.dataset.key ?? document.activeElement.ariaLabel);
        await t.settle();
        // Never on the next button of the same kind, which a second Enter would press.
        assert.equal(await t.page.evaluate(() => document.activeElement.textContent),"홈 편집");
        await t.page.locator('.dash-edit [data-id="s"]').press("Enter");
        await t.page.locator("dialog input").first().fill("내 세션");
        await t.page.getByRole("button",{name:"적용"}).click();
        await t.page.locator('.dash-edit [data-id="s"]').getByText("내 세션").waitFor();
        await t.settle();
        assert.equal(await active(),"widget:s");
        await t.page.getByRole("toolbar",{name:"홈 편집"}).getByRole("button",{name:"취소"}).click();
        await t.settle();
        assert.equal(await active(),"할 일 추가");
    },
    async "who arranges a home is asked about the change of somebody else in words and not in code"(t) {
        await begin(t);
        await t.edit();
        await t.page.getByRole("button",{name:"요약 빼기"}).click();
        const finish = () => t.page.getByRole("button",{name:"완료",exact:true}).click(), dialog = t.page.locator("dialog");
        await t.on("dashboardSave",{failure:{code:"changed",details:{revision:7,doc:doc("one"),changes:[{path:"home.order",kind:"changed",before:["work"],after:["plan"]}]}}});
        await finish();
        await dialog.getByText("다른 화면에서 바꾼 배치는 없어집니다.").waitFor();
        assert.equal(await dialog.getByText("home.order").count(),0);
        await dialog.getByRole("button",{name:"계속 편집"}).click();
        await dialog.waitFor({state:"detached"});
        await t.on("dashboardSave",{failure:{code:"changed",details:{revision:0,changes:[]}}});
        await finish();
        await dialog.getByRole("heading",{name:"다른 화면에서 삭제했습니다"}).waitFor();
        await dialog.getByRole("button",{name:"내 변경 버리기"}).waitFor();
    },
    async "the focus goes along when an app shows its run instead of its inputs, also when it starts or ends"(t) {
        await begin(t);
        const run = {id:"run",createdAt:1,status:"running",sessions:[{project:"p",session:"s"}],subject:{key:"가".repeat(120)}};
        const inside = () => t.page.evaluate(() => { const e = document.activeElement; return e.closest(".applet-now") ? "run" : e.closest(".applet-form") ? "form" : e.tagName; });
        await t.on("appletRun",{failure:{}});
        await t.page.locator(".applet-inputs textarea").fill("글");
        await t.page.getByRole("button",{name:"실행",exact:true}).click();
        await t.settle();
        assert.equal(await inside(),"form");
        await t.on("appletRun",{answer:{run:"run"}});
        await t.on("automationRuns",{answer:{runs:[run]}});
        await t.on("automationRun",{answer:{...run,event:{},steps:[]}});
        await t.page.getByRole("button",{name:"실행",exact:true}).click();
        await t.page.getByRole("button",{name:"중지"}).waitFor();
        assert.equal(await inside(),"run");
        // A long word ends inside of the tile.
        assert.ok(await t.page.locator(".applet-going").evaluate(e => e.scrollWidth <= e.clientWidth));
        await t.page.getByRole("button",{name:"중지"}).focus();
        await t.on("automationRuns",{answer:{runs:[{...run,status:"done",endedAt:2}]}});
        await t.tell("automation.run",{});
        await t.page.getByRole("button",{name:"다시"}).waitFor();
        assert.equal(await inside(),"run");
    },
    async "an input of an app keeps its row when its kind changes, and the focus stays when one goes"(t) {
        await begin(t,{applets:[{...applet,inputs:["하나","둘","셋"].map(name => ({name,kind:"text"}))}]});
        await t.page.getByRole("button",{name:"요약 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"앱 설정"}).click();
        const rows = t.page.locator(".applet-edit"), away = t.page.getByRole("button",{name:"하나 빼기"});
        await rows.first().locator(".ui-select").click();
        await t.page.getByRole("option",{name:"고르기"}).or(t.page.getByRole("menuitemradio",{name:"고르기"})).click();
        const top = e => e.getBoundingClientRect().top;
        assert.ok(Math.abs(await away.evaluate(top) - await rows.first().locator(".ui-select").evaluate(top)) < 8);
        await t.page.getByRole("button",{name:"저장",exact:true}).click();
        await t.page.getByText("하나: 고를 수 있는 값을 하나 이상 적으세요.").waitFor();
        await away.click();
        assert.equal(await t.page.evaluate(() => document.activeElement.textContent),"입력칸");
    },
    async "an app that was not made keeps its sentence until another one is there"(t) {
        const making = {project:"p",session:"s",text:"영수증을 정리해 줘"};
        await t.on("appletSetupState",{answer:{state:"completed",answer:"앱이 될 수 없습니다."}});
        await begin(t,{homes:[home("one",{doc:doc("one",{widgets:[{id:"w",type:"ccc.app",rect:[0,0,6,3],settings:{making}}]})})]});
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게"}]}});
        await t.on("pluginSkills",{answer:{skills:[]}});
        await t.page.getByRole("button",{name:"다시 만들기"}).click();
        await t.page.locator("dialog textarea").waitFor();
        await t.page.locator("dialog").getByRole("button",{name:"취소"}).click();
        await t.page.locator("dialog").waitFor({state:"detached"});
        await t.settle();
        assert.deepEqual(await t.calls("dashboardSave"),[]);
    },
    async "the design of an app shows its inputs before it is added"(t) {
        const making = {project:"p",session:"s",text:"보고서"}, {rule:_rule,id:_id,revision:_revision,enabled:_enabled,...draft} = applet;
        await t.on("appletSetupState",{answer:{state:"completed",draft:{...draft,inputs:["대상","길이","메모"].map(name => ({name,kind:"long"}))}}});
        await begin(t,{homes:[home("one",{doc:doc("one",{widgets:[{id:"w",type:"ccc.app",rect:[0,0,6,3],settings:{making}}]})})]});
        const inputs = t.page.locator(".applet-making .applet-inputs");
        await inputs.waitFor();
        assert.ok(await inputs.evaluate(e => e.clientHeight >= e.scrollHeight && e.clientHeight > 100));
        // What an agent wrote for another one is read before the app is added.
        assert.ok(await t.page.locator(".applet-work p").evaluate(e => e.getBoundingClientRect().bottom <= e.closest(".tile").querySelector(".applet-making>.applet-foot").getBoundingClientRect().top));
        assert.ok(await t.page.getByRole("button",{name:"홈에 추가"}).evaluate(e => { const r = e.getBoundingClientRect(), tile = e.closest(".tile").getBoundingClientRect(); return r.bottom <= tile.bottom; }));
    },
    async "the keyboard is on no action after the thing in use is gone: a tile, a run, a thing to do"(t) {
        const task = (id,title) => ({id,title,project:"p",changed:1,steps:[],shown:{state:"todo"}}), run = {id:"run",createdAt:1,endedAt:2,status:"done",sessions:[]};
        await begin(t);
        const at = () => t.page.evaluate(() => { const e = document.activeElement; return e.dataset.part ?? e.className + "|" + e.textContent; });
        await t.on("automationRuns",{answer:{runs:[run]}});
        await t.on("automationRun",{answer:{...run,event:{},steps:[]}});
        await t.tell("automation.run",{});
        const again = t.page.getByRole("button",{name:"다시",exact:true});
        await again.waitFor();
        await again.press("Enter");
        assert.equal(await t.page.evaluate(() => document.activeElement.tagName),"TEXTAREA");
        await t.on("taskList",{answer:{tasks:[task("a","하나"),task("b","둘")]}});
        await t.tell("task.changed",{});
        const give = t.page.locator('[data-give="a"]');
        await give.focus();
        await t.on("taskList",{answer:{tasks:[task("a","하나 더"),task("b","둘")]}});
        await t.tell("task.changed",{});
        await t.page.getByText("하나 더").waitFor();
        assert.equal(await give.evaluate(e => e === document.activeElement),true);
        await t.on("taskList",{answer:{tasks:[task("b","둘")]}});
        await t.tell("task.changed",{});
        await t.page.getByText("하나 더").waitFor({state:"detached"});
        assert.equal(await at(),"|내 할 일");
        await t.page.getByRole("button",{name:"요약 메뉴"}).focus();
        await t.on("dashboardList",{answer:{items:[home("one",{revision:2,doc:doc("one",{widgets:[]})})],selected:"one"}});
        await t.tell("dashboard.changed",{});
        await t.page.getByRole("heading",{name:"요약"}).waitFor({state:"detached"});
        await t.settle();
        assert.ok(["notices","work","todo","plan","reviews","issues"].includes(await at()),await at());
    },
    async "when the design of an app is ready, the keyboard is not on a button that adds or drops it"(t) {
        const making = {project:"p",session:"s",text:"보고서"}, {rule:_rule,id:_id,revision:_revision,enabled:_enabled,...draft} = applet;
        await t.on("appletSetupState",{answer:{state:"running"}});
        await begin(t,{homes:[home("one",{doc:doc("one",{widgets:[{id:"w",type:"ccc.app",rect:[0,0,6,3],settings:{making}}]})})]});
        await t.page.getByRole("button",{name:"세션 보기"}).focus();
        await t.on("appletSetupState",{answer:{state:"completed",draft}});
        await t.tell("applet.changed",{});
        await t.page.getByRole("button",{name:"홈에 추가"}).waitFor();
        assert.equal(await t.page.evaluate(() => document.activeElement.textContent),"새 앱");
    },
    async "without automations the keyboard stays on the page when the last notice is confirmed"(t) {
        await t.page.evaluate(() => { document.documentElement.dataset.automation = "off"; });
        await begin(t);
        const notice = {id:"n",kind:"unknown",state:"open",title:"Claude 1 · 연결 유실",at:1,revision:1,read:false,answerable:false,attention:true,feature:"session"};
        await t.on("inboxList",{answer:{notices:[notice]}});
        await t.tell("inbox.changed",{});
        const sure = t.page.locator('[data-part="notices"]').getByRole("button",{name:"확인",exact:true});
        await sure.waitFor();
        await t.on("inboxRead",{answer:{}});
        await t.on("inboxList",{answer:{notices:[]}});
        await sure.press("Enter");
        await sure.waitFor({state:"hidden"});
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement.className),"home-side");
    },
    async "a list that is read again does not take the click of a press that has begun"(t) {
        const task = title => ({id:"a",title,project:"p",changed:1,steps:[],shown:{state:"todo"}});
        await begin(t);
        await t.on("taskList",{answer:{tasks:[task("하나")]}});
        await t.tell("task.changed",{});
        await t.page.getByRole("button",{name:"하나",exact:true}).hover();
        await t.page.mouse.down();
        await t.on("taskList",{answer:{tasks:[task("바뀐 이름")]}});
        await t.tell("task.changed",{});
        await t.settle();
        await t.page.waitForTimeout(400);
        await t.page.mouse.up();
        assert.deepEqual((await t.opened()).at(-1),["tasks",{task:"a"}]);
        await t.page.getByText("바뀐 이름").waitFor();
    },
    async "an app that runs elsewhere does not take its field away from who is typing"(t) {
        await begin(t);
        const field = t.page.locator(".applet-inputs textarea"), run = {id:"run",createdAt:1,status:"running",sessions:[]};
        await field.fill("글");
        await t.on("automationRuns",{answer:{runs:[run]}});
        await t.tell("automation.run",{});
        await t.settle();
        await t.page.waitForTimeout(400);
        assert.deepEqual([await field.isVisible(),await field.evaluate(e => e === document.activeElement)],[true,true]);
        await t.page.getByRole("button",{name:"할 일 추가"}).focus();
        await t.page.getByRole("button",{name:"중지"}).waitFor();
    },
    async "the wish to arrange the page waits until the page is there"(t) {
        await begin(t,{held:true});
        await t.edit();
        // It is read once more when the homes are known.
        await t.on("dashboardCatalog",{answer:catalog([])});
        await t.answer((await t.open("dashboardCatalog")).number,catalog([]));
        await t.page.getByRole("button",{name:"완료",exact:true}).waitFor();
    },
    async "focusing a switch does not stall late updates, and releasing Shift keeps a Space press alive"(t) {
        const scheduled = name => ({...rule,name});
        const task = title => ({id:"a",title,project:"p",changed:1,steps:[],shown:{state:"todo"}});
        await begin(t);
        const sw = t.page.locator('[data-part="plan"]').getByRole("switch").first();
        await sw.waitFor();
        await sw.focus();
        await t.on("automationList",{answer:{rules:[scheduled("바뀐 자동화")]}});
        await t.tell("automation.rules",{});
        await t.page.getByText("바뀐 자동화").waitFor({timeout:1500});
        assert.equal(await t.page.evaluate(() => document.activeElement?.getAttribute("role")),"switch");
        await t.on("taskList",{answer:{tasks:[task("하나")]}});
        await t.tell("task.changed",{});
        const rowBtn = t.page.getByRole("button",{name:"하나",exact:true});
        await rowBtn.focus();
        await t.page.keyboard.down("Space");
        await t.page.keyboard.down("Shift");
        await t.page.keyboard.up("Shift");
        await t.on("taskList",{answer:{tasks:[task("바뀐 이름")]}});
        await t.tell("task.changed",{});
        await t.settle();
        await t.page.waitForTimeout(300);
        assert.equal(await t.page.getByText("바뀐 이름").count(),0,"still held while Space is down after Shift keyup");
        await t.page.keyboard.up("Space");
        await t.settle();
        assert.deepEqual((await t.opened()).at(-1),["tasks",{task:"a"}]);
        await t.page.getByText("바뀐 이름").waitFor();
    },
    async "disabled plugin widget opens plugin settings, unpinned view offers project picker without current-project option, and plan shows draft count"(t) {
        const disabledWidget = {id:"off/w",title:"꺼진 타일",minimum:[3,2],settings:[],source:{view:"w"},plugin:"off",available:false};
        const viewWidget = {id:"acme/v",title:"플러그인 타일",minimum:[3,2],settings:[],source:{view:"v"},plugin:"acme",available:true};
        const d = doc("one",{widgets:[
            {id:"w-off",type:"off/w",rect:[0,0,6,3],settings:{}},
            {id:"w-view",type:"acme/v",rect:[6,0,6,3],settings:{}},
        ]});
        await t.on("automationList",{answer:{rules:[{id:"d1",name:"초안",enabled:false,changed:true,open:0,failed:0}]}});
        await begin(t,{homes:[home("one",{doc:d})],widgets:[disabledWidget,viewWidget]});
        await t.on("dashboardCatalog",{answer:{...catalog([{id:"p1",name:"가게"},{id:"p2",name:"창고"}]),widgets:[disabledWidget,viewWidget]}});
        await t.on("automationList",{answer:{rules:[{id:"d1",name:"초안",enabled:false,changed:true,open:0,failed:0}]}});
        await t.tell("dashboard.changed",{});
        await t.tell("automation.rules",{});
        await t.page.getByText("플러그인이 꺼져 있습니다. 설정에서 켜면 다시 표시됩니다.").waitFor();
        await t.page.getByRole("button",{name:"플러그인 설정"}).click();
        assert.deepEqual((await t.opened()).at(-1),["plugins",undefined]);
        await t.page.locator('[data-part="plan"]').getByText("적용하지 않은 자동화가 1개 있습니다. 모두 보기에서 확인하고 적용하세요.").waitFor();
        const pickBtn = t.page.getByRole("button",{name:"프로젝트 고르기"});
        await pickBtn.waitFor();
        await pickBtn.click();
        const selectBtn = t.page.locator("dialog[open] .ui-select").first();
        await selectBtn.click();
        const menu = t.page.locator('.ui-menu[role="listbox"]:popover-open');
        assert.equal(await menu.getByRole("option",{name:"현재 선택한 프로젝트"}).count(),0);
        await menu.getByRole("option",{name:"창고"}).click();
        await t.on("dashboardSave",{answer:{revision:2}});
        await t.page.locator("dialog[open]").getByRole("button",{name:"적용"}).click();
        await t.settle();
        const saved = (await t.calls("dashboardSave")).at(-1).params.doc.widgets.find(w => w.id === "w-view");
        assert.equal(saved.project,"p2");
    },
    async "editing an issue board keeps its disabled automation selected instead of replacing it with new:claude"(t) {
        await issues(t);
        const disabledRule = {id:"r-off",title:"꺼진 개발",enabled:false};
        const boardEntry = {...list,automationId:"r-off"};
        await t.on("dashboardCatalog",{answer:{...issueCatalog,automations:[disabledRule]}});
        await begin(t,{homes:[home("one",{doc:doc("one",{widgets:[boardEntry]})})],widgets:issueCatalog.widgets});
        await t.on("dashboardCatalog",{answer:{...issueCatalog,automations:[disabledRule]}});
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게"}]}});
        await t.tell("dashboard.changed",{});
        await t.settle();
        await t.page.locator('[data-part="widget:w"]').getByRole("button",{name:"목록 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"목록 설정"}).click();
        await t.page.locator("dialog[open]").waitFor();
        assert.match(await t.page.locator("dialog[open]").innerText(),/자동화: 꺼진 개발 \(꺼짐\)/);
        await t.on("dashboardSave",{answer:{revision:2}});
        await t.page.locator("dialog[open]").getByRole("button",{name:"저장"}).click();
        await t.settle();
        assert.equal((await t.calls("automationSave")).length,0,"does not create a duplicate automation");
        const saved = (await t.calls("dashboardSave")).at(-1).params.doc.widgets.find(w => w.id === "w");
        assert.equal(saved.automationId,"r-off");
    },
    async "home editing keeps saved arrangement on failed list refresh, preserves in-flight edits and setup edits, and cleans up interrupted drags (R3 M1-M3, 4-M6, 3-L5)"(t) {
        // R3 M1 + 4-M6 (including F3 builtin first save): dashboardSave answered, dashboardList fails offline -> saved arrangement stays, message says saved-not-listed, next edit sends base:1.
        const builtinHome = home("standard",{revision:0,builtin:true,doc:{schemaVersion:1,id:"standard",title:"기본 홈",columns:12,widgets:[],home:{order:[],hidden:[]}}});
        await begin(t,{homes:[builtinHome],applets:[]});
        await t.edit();
        await t.page.getByRole("button",{name:"할 일 빼기"}).click();
        await t.on("dashboardSave",{answer:{revision:1}});
        await t.on("dashboardSelect",{answer:{}});
        await t.on("dashboardList",{failure:{code:"offline",kind:"outside"}});
        await t.page.getByRole("button",{name:"완료",exact:true}).click();
        await t.page.getByRole("button",{name:"완료",exact:true}).waitFor({state:"detached"});
        await t.settle();
        assert.equal(await t.page.locator('[data-part="todo"]').count(),0,"saved arrangement stays visible when list refresh fails");
        assert.match((await t.failures()).at(-1),/저장했지만 목록을 새로 읽지 못했습니다/);
        assert.doesNotMatch((await t.failures()).at(-1),/요청을 보내지 못했습니다/);

        // R3 M2: editing a second tile while dashboardSave is in flight keeps the editor open and saves the second edit on top of the new revision.
        await t.edit();
        await t.page.getByRole("button",{name:"자동화 빼기"}).click();
        await t.on("dashboardSave",{held:true});
        await t.page.getByRole("button",{name:"완료",exact:true}).click();
        const save2 = await t.open("dashboardSave");
        assert.equal(save2.params.base,1,"second save uses revision from homes.kept, not stale base 0");
        await t.page.getByRole("button",{name:"진행 중 빼기"}).click();
        await t.on("dashboardList",{answer:{items:[{id:"standard",revision:2,builtin:false,doc:save2.params.doc}],selected:"standard"}});
        await t.answer(save2.number,{revision:2});
        await t.settle();
        assert.equal(await t.page.getByRole("button",{name:"완료",exact:true}).isVisible(),true,"editor stays open when draft changed during save");
        assert.match((await t.said()).at(-1),/저장하는 동안 바꾼 내용은 아직 저장하지 않았습니다/);
        await t.on("dashboardSave",{answer:{revision:3}});
        await t.on("dashboardList",{answer:{items:[{id:"standard",revision:3,builtin:false,doc:{...save2.params.doc,home:{...save2.params.doc.home,hidden:[...(save2.params.doc.home.hidden ?? []),"work"]}}}],selected:"standard"}});
        await t.page.getByRole("button",{name:"완료",exact:true}).click();
        await t.page.getByRole("button",{name:"완료",exact:true}).waitFor({state:"detached"});
        const save3 = (await t.calls("dashboardSave")).at(-1);
        assert.equal(save3.params.base,2);
        assert.equal(save3.params.doc.home.hidden.includes("work"),true);

        // R3 M3: removing a tile while dashboardCatalog loads for "홈 설정" is preserved when clicking "적용".
        await t.edit();
        await t.on("dashboardCatalog",{held:true});
        await t.page.getByRole("button",{name:"홈 설정"}).click();
        const catCall = await t.open("dashboardCatalog");
        await t.page.locator('[data-hide="notices"]').click();
        await t.answer(catCall.number,catalog([]));
        const dialog = t.page.locator("dialog[open]");
        await dialog.waitFor();
        await dialog.locator("input").first().fill("이름 바꿈");
        await dialog.getByRole("button",{name:"적용"}).click();
        await dialog.waitFor({state:"detached"});
        assert.equal(await t.page.locator('[data-part="notices"]').count(),0,"tile removal made while 홈 설정 loaded must survive 적용");

        // R3 L5: starting a second drag (second finger) cleans up tile-moving and translate on the first tile.
        const covers = t.page.locator(".tile-cover");
        const firstBox = await covers.nth(0).boundingBox(), secondBox = await covers.nth(1).boundingBox();
        const cdp = await t.page.context().newCDPSession(t.page);
        const p1 = {id:1,x:Math.round(firstBox.x + 15),y:Math.round(firstBox.y + 15)};
        const p2 = {id:2,x:Math.round(secondBox.x + 15),y:Math.round(secondBox.y + 15)};
        await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[p1]});
        await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{...p1,x:p1.x + 30,y:p1.y + 20}]});
        await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{...p1,x:p1.x + 30,y:p1.y + 20},p2]});
        await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{...p1,x:p1.x + 30,y:p1.y + 20},{...p2,x:p2.x + 25,y:p2.y + 15}]});
        await t.settle();
        assert.deepEqual(await t.page.evaluate(() => {
            const tiles = [...document.querySelectorAll(".tile")];
            return [tiles[0].classList.contains("tile-moving"),tiles[0].style.translate];
        }),[false,""],"second pointer cleans up first tile drag state");
        // Closing editor during an active drag cleans up tile-moving and translate on the dragged tile too.
        await t.page.getByRole("button",{name:"취소",exact:true}).click();
        await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
        await t.settle();
        assert.equal(await t.page.evaluate(() => [...document.querySelectorAll(".tile")].some(el => el.classList.contains("tile-moving") || el.style.translate !== "")),false);

        // R3 L4: without automations and without Element.prototype.moveBefore, dragging a part keeps its new position instead of jumping back via lostpointercapture!
        await t.close();
        await t.page.evaluate(() => {
            document.documentElement.dataset.automation = "off";
            delete Element.prototype.moveBefore;
        });
        await begin(t,{homes:[home("one",{doc:doc("one",{widgets:[]})})],applets:[]});
        await t.edit();
        await t.page.locator(".home-editing").waitFor();
        const handles = t.page.locator(".home-editing section:not([hidden]) .home-tools");
        const orderParts = () => t.page.evaluate(() => [...document.querySelectorAll(".home-editing section:not([hidden]) .home-tools b")].map(b => b.textContent));
        const beforeOrder = await orderParts();
        const dragIdx = beforeOrder.indexOf("확인 필요");
        const belowBox = await handles.nth(dragIdx + 1).boundingBox();
        const dragBox = await handles.nth(dragIdx).boundingBox();
        await t.page.mouse.move(dragBox.x + 12,dragBox.y + 12);
        await t.page.mouse.down();
        await t.page.mouse.move(dragBox.x + 12,belowBox.y + belowBox.height + 10,{steps:6});
        await t.page.mouse.up();
        await t.settle();
        const afterOrder = await orderParts();
        assert.ok(afterOrder.indexOf("확인 필요") > dragIdx,"drag without moveBefore keeps reordered part: " + JSON.stringify([beforeOrder,afterOrder]));
    },
    async "plugin widget project picker uses live catalog, reports deleted widget, and issue board survives project change and reports failures after leaving dashboard (R3 M4, M5, L6, L10)"(t) {
        const viewWidget = {id:"acme/v",title:"플러그인 타일",minimum:[3,2],settings:[],source:{view:"v"},plugin:"acme",available:true};
        const finishedIssue = {key:"A-1",title:"끝난 이슈",status:"완료",url:"",progress:{state:"done",run:"r1"}};
        const openIssue = {key:"A-2",title:"열린 이슈",status:"열림",url:""};
        await issues(t,[finishedIssue,openIssue]);
        const d = doc("one",{widgets:[{id:"w-view",type:"acme/v",rect:[0,0,6,3],settings:{}},list]});
        await begin(t,{homes:[home("one",{doc:d})],widgets:[viewWidget,...issueCatalog.widgets]});
        const initCat = (await t.calls("dashboardCatalog")).length;
        await t.on("dashboardCatalog",{answer:{...issueCatalog,projects:[{id:"p1",name:"가게"},{id:"p2",name:"창고"}],widgets:[viewWidget,...issueCatalog.widgets]}});
        await t.tell("dashboard.changed",{});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "dashboardCatalog" && !c.open).length > n,initCat);
        await t.settle();
        const pickBtn = t.page.getByRole("button",{name:"프로젝트 고르기"});
        await pickBtn.waitFor();
        await t.page.evaluate(() => { document.querySelector('[data-part="widget:w"]').dataset.marker = "kept"; });
        const issuesBefore = (await t.calls("boardIssues")).length;
        // Add a 3rd project via project.changed -> plugin widget picker MUST see it (R3 M4) AND issue board tile MUST NOT be torn down (R3 L10)!
        const catBefore = (await t.calls("dashboardCatalog")).length;
        await t.on("dashboardCatalog",{answer:{...issueCatalog,projects:[{id:"p1",name:"가게"},{id:"p2",name:"창고"},{id:"p3",name:"새것"}],widgets:[viewWidget,...issueCatalog.widgets]}});
        await t.tell("project.changed",{});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "dashboardCatalog" && !c.open).length > n,catBefore);
        await t.settle();
        assert.equal(await t.page.locator('[data-part="widget:w"]').getAttribute("data-marker"),"kept","project change must not tear down ccc.issues tile (R3 L10)");
        assert.equal((await t.calls("boardIssues")).length,issuesBefore,"issue tile did not remount");
        // R3 L10: open modal dialog also defers tile renewal when automation rules change, then renews once the dialog closes.
        await t.page.evaluate(() => { const d = document.createElement("dialog"); d.id = "r3l10-prompt"; document.body.append(d); d.showModal(); });
        const autoCat = (await t.calls("dashboardCatalog")).length;
        await t.on("dashboardCatalog",{answer:{...issueCatalog,automations:[{id:"r",title:"개발 2",enabled:false}],projects:[{id:"p1",name:"가게"},{id:"p2",name:"창고"},{id:"p3",name:"새것"}],widgets:[viewWidget,...issueCatalog.widgets]}});
        await t.tell("automation.rules",{});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "dashboardCatalog" && !c.open).length > n,autoCat);
        await t.settle();
        assert.equal(await t.page.locator('[data-part="widget:w"]').getAttribute("data-marker"),"kept","open dialog defers tile renewal");
        await t.page.evaluate(() => { const d = document.getElementById("r3l10-prompt"); d.close(); d.remove(); });
        await t.page.waitForFunction(() => document.querySelector('[data-part="widget:w"]')?.getAttribute("data-marker") === null);
        await t.settle();
        await pickBtn.click();
        const selectBtn = t.page.locator("dialog[open] .ui-select").first();
        await selectBtn.click();
        const menu = t.page.locator('.ui-menu[role="listbox"]:popover-open');
        await menu.getByRole("option",{name:"새것"}).click();
        // R3 L6: widget removed on server before user clicks "적용" -> refuses with not-found message instead of silently saving unchanged home!
        await t.on("dashboardList",{answer:{items:[home("one",{revision:2,doc:doc("one",{widgets:[list]})})],selected:"one"}});
        const savesBefore = (await t.calls("dashboardSave")).length;
        await t.page.locator("dialog[open]").getByRole("button",{name:"적용"}).click();
        await t.settle();
        assert.equal((await t.calls("dashboardSave")).length,savesBefore,"deleted widget must not trigger a silent dashboardSave");
        assert.match((await t.failures()).at(-1),/그 사이 삭제되었습니다/);

        // R3 M5: on "대시보드" page, boardStart failing after switching to another dashboard still reports the failure!
        const all = [home("one",{doc:doc("one",{widgets:[list]})}),home("two",{doc:doc("two",{widgets:[]})})];
        await t.on("dashboardList",{answer:{items:all,selected:"one",standard:doc("standard")}});
        await t.on("dashboardCatalog",{answer:{...issueCatalog,panels:[]}});
        await t.close();
        await t.panel("dashboard",{});
        await t.on("boardStart",{held:true});
        await t.page.getByRole("button",{name:"개발 시작"}).click();
        const startCall = await t.open("boardStart");
        // Leave this dashboard before boardStart answers.
        const dashPicker = t.page.getByRole("combobox",{name:"대시보드 선택"});
        await dashPicker.click();
        await t.page.locator('.ui-menu[role="listbox"]:popover-open').getByRole("option",{name:"홈 two"}).click();
        await t.settle();
        const failCountBefore = (await t.failures()).length;
        await t.fail(startCall.number,{code:"disabled",kind:"state",text:"꺼져 있는 자동화입니다."});
        await t.settle();
        assert.equal((await t.failures()).length,failCountBefore + 1,"boardStart failure must be reported even after leaving dashboard");
    },
    async "applet restores single-line input focus after failed run, updates live result while focused, and dashboard add-widget dropdown refreshes after closing (R3 L7, L8, L9)"(t) {
        const shortApp = {...applet,inputs:[{name:"제목",kind:"short"}]};
        await begin(t,{applets:[shortApp]});
        // R3 L7: failed appletRun restores focus to single-line input so typing continues in the field.
        const input = t.page.locator(".applet-inputs input").first();
        await input.fill("글");
        await t.on("appletRun",{failure:{code:"refused",kind:"state",text:"실패"}});
        await input.press("Enter");
        await t.settle();
        await t.page.keyboard.type("xyz");
        assert.equal(await input.inputValue(),"글xyz","single-line input regains focus after failed appletRun");
        await input.blur();

        // R3 L8: clicking into the applet result does not stall live updates when another window runs the applet.
        await t.on("automationRuns",{answer:{runs:[{id:"run1",createdAt:1,endedAt:2,status:"done",sessions:[]}]}});
        await t.on("automationRun",{answer:{id:"run1",createdAt:1,endedAt:2,status:"done",sessions:[],event:{},steps:[{activity:{output:{answer:"처음 결과"}}}]}});
        await t.tell("automation.run",{});
        const resultBox = t.page.locator(".applet-result");
        await resultBox.getByText("처음 결과").waitFor();
        await resultBox.focus();
        await t.on("automationRuns",{answer:{runs:[{id:"run2",createdAt:3,endedAt:4,status:"done",sessions:[]}]}});
        await t.on("automationRun",{answer:{id:"run2",createdAt:3,endedAt:4,status:"done",sessions:[],event:{},steps:[{activity:{output:{answer:"바뀐 결과"}}}]}});
        await t.tell("automation.run",{});
        await resultBox.getByText("바뀐 결과").waitFor({timeout:1500});

        // R3 L9: dashboard editor "위젯 추가" dropdown offers a widget that arrived while the dropdown was open.
        const baseCatalog = {widgets:[{id:"ccc.usage",title:"사용량",minimum:[3,2],settings:[],source:{query:"usage"},available:true}],automations:[],projects:[],panels:[]};
        const nextCatalog = {widgets:[...baseCatalog.widgets,{id:"acme/new",title:"새 플러그인 위젯",minimum:[3,2],settings:[],source:{view:"new"},available:true}],automations:[],projects:[],panels:[]};
        await t.on("dashboardList",{answer:{items:[home("one",{doc:doc("one",{widgets:[]})})],selected:"one",standard:doc("standard")}});
        await t.on("dashboardCatalog",{answer:baseCatalog});
        await t.close();
        await t.panel("dashboard",{});
        await t.page.getByRole("button",{name:"편집",exact:true}).click();
        const addBtn = t.page.getByRole("combobox",{name:"위젯 추가"});
        await addBtn.click();
        await t.page.locator('.ui-menu[role="listbox"]:popover-open').waitFor();
        const plugCat = (await t.calls("dashboardCatalog")).length;
        await t.on("dashboardCatalog",{answer:nextCatalog});
        await t.tell("plugin.changed",{});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "dashboardCatalog" && !c.open).length > n,plugCat);
        await t.settle();
        await t.page.keyboard.press("Escape");
        await t.page.locator('.ui-menu[role="listbox"]:popover-open').waitFor({state:"detached"});
        await t.settle();
        await addBtn.click();
        await t.page.locator('.ui-menu[role="listbox"]:popover-open').getByRole("option",{name:"새 플러그인 위젯"}).waitFor();
    },
    async "main agent lets a second message be sent with Enter while the first assistantSay is still in flight (R3 L3)"(t) {
        await begin(t);
        await t.on("assistantSay",{held:true});
        const field = t.page.getByLabel("메인 에이전트에게 부탁하기");
        await field.fill("첫째 부탁");
        await field.press("Enter");
        const first = await t.open("assistantSay",0);
        await field.fill("둘째 부탁");
        await field.press("Enter");
        const second = await t.open("assistantSay",1);
        assert.deepEqual([first.params.text,second.params.text],["첫째 부탁","둘째 부탁"]);
    },
    async "home automation keeps second in-flight switch busy when first switch finishes (R5 L15)"(t) {
        const r1 = {...rule,id:"r1",name:"아침 정리",enabled:true}, r2 = {...rule,id:"r2",name:"저녁 정리",enabled:true};
        await begin(t);
        await t.on("automationList",{answer:{rules:[r1,r2]}});
        await t.tell("automation.rules");
        const sw1 = t.page.getByRole("switch",{name:"아침 정리 켜기"});
        const sw2 = t.page.getByRole("switch",{name:"저녁 정리 켜기"});
        await sw2.waitFor();
        await t.on("automationEnable",{held:true});
        await sw1.click();
        const call1 = await t.open("automationEnable",0);
        await sw2.click();
        const call2 = await t.open("automationEnable",1);
        assert.equal(await sw2.getAttribute("aria-busy"),"true");
        assert.equal(await sw2.isChecked(),false);
        // Answer switch 1 while switch 2 is STILL in flight -> switch 2 MUST stay unchecked & aria-busy="true", never jumping back to checked!
        await t.on("automationList",{answer:{rules:[{...r1,enabled:false},r2]}});
        await t.answer(call1.number,{});
        await t.settle();
        assert.equal(await sw2.getAttribute("aria-busy"),"true","second switch stays busy until its own call finishes");
        assert.equal(await sw2.isChecked(),false,"second switch does not jump back to on");
        await sw2.click();
        await t.settle();
        assert.equal((await t.calls("automationEnable")).length,2,"clicking busy second switch sends no duplicate 3rd call");
        await t.on("automationList",{answer:{rules:[{...r1,enabled:false},{...r2,enabled:false}]}});
        await t.answer(call2.number,{});
        await t.settle();
        assert.equal(await sw2.getAttribute("aria-busy"),null);
        assert.equal(await sw2.isChecked(),false);
    },
    async "home brief keeps 다르게 reply box open across redraws and restores focus cleanly when confirming notices (Batch 5)"(t) {
        const q = (id,more = {}) => ({id,revision:1,kind:"question",state:"open",title:"질문 " + id,text:"내용 " + id,at:1,feature:"session",attention:true,answerable:true,reply:true,choices:[{id:"yes",label:"예"}],read:false,...more});
        const f = (id,more = {}) => ({id,revision:1,kind:"failed",state:"open",title:"알림 " + id,at:1,feature:"session",attention:true,answerable:false,read:false,...more});
        await t.page.evaluate(() => { document.documentElement.dataset.automation = "off"; });
        await begin(t);
        await t.on("inboxList",{answer:{notices:[q("q1")]}});
        await t.tell("inbox.changed",{});
        await t.page.waitForTimeout(300);
        await t.settle();
        await t.page.getByRole("button",{name:"다르게"}).click();
        const reply = t.page.getByLabel("질문 q1 답변");
        await reply.waitFor();
        // Add another notice above q1 (changes `first` so q1 rebuilds) while reply is empty -> 다르게 reply box MUST stay open!
        await reply.blur();
        await t.on("inboxList",{answer:{notices:[f("f1"),q("q1")]}});
        await t.tell("inbox.changed",{});
        await t.page.waitForTimeout(300);
        await t.settle();
        assert.equal(await reply.isVisible(),true,"expanded 다르게 reply box survives redraw before typing");

        // Confirming 1 of 2 notices keeps focus in inbox-list; confirming last moves focus out of body to home-side!
        await t.on("inboxList",{answer:{notices:[f("n1"),f("n2")]}});
        await t.tell("inbox.changed",{});
        await t.page.waitForTimeout(300);
        await t.settle();
        await t.on("inboxRead",{answer:null});
        await t.on("inboxList",{answer:{notices:[f("n2")]}});
        await t.page.locator('[data-id="n1"]').getByRole("button",{name:"확인",exact:true}).press("Enter");
        await t.page.locator('[data-id="n1"]').waitFor({state:"detached"});
        assert.equal(await t.page.evaluate(() => document.activeElement?.classList.contains("inbox-list")),true,"focus stays in inbox-list when notices remain");
        await t.on("inboxList",{answer:{notices:[]}});
        await t.page.locator('[data-id="n2"]').getByRole("button",{name:"확인",exact:true}).press("Enter");
        await t.page.locator('[data-id="n2"]').waitFor({state:"detached"});
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement?.className),"home-side","focus moves to home-side when last notice leaves");
    },
    async "dashboard code edits flush before leave and undo, and narrow home-edit keeps grip non-focusable and bar buttons inside viewport (Step 4 C#6, C#7, C#8)"(t) {
        // C#6: dashboard code-view debounce flush before leave() and undo (step(true)).
        const baseDoc = {schemaVersion:1,id:"one",title:"대시보드 1",columns:12,widgets:[],home:{order:[],hidden:[]}};
        const cat = {widgets:[{id:"ccc.usage",title:"사용량",minimum:[3,2],settings:[],source:{query:"usage"},available:true}],automations:[],projects:[],panels:[]};
        await t.on("dashboardList",{answer:{items:[{id:"one",revision:1,builtin:false,doc:baseDoc}],selected:"one",standard:baseDoc}});
        await t.on("dashboardCatalog",{answer:cat});
        await t.panel("dashboard",{});
        await t.page.getByRole("button",{name:"편집",exact:true}).click();
        await t.page.getByRole("button",{name:"코드",exact:true}).click();
        const codeArea = t.page.getByRole("textbox",{name:"대시보드 코드"});
        await codeArea.waitFor();
        const original = await codeArea.inputValue();

        // (a) Type an edit and immediately (<50ms) click 편집 끝내기 -> MUST prompt discard confirm instead of silently dropping!
        const edited1 = original.replace("대시보드 1","바꾼 이름 1");
        await t.agrees(false);
        const questionsBefore = await t.page.evaluate(() => globalThis.t.questions.length);
        await codeArea.fill(edited1);
        await t.page.getByRole("button",{name:"편집 끝내기"}).click();
        await t.settle();
        assert.equal(await t.page.evaluate(() => globalThis.t.questions.length),questionsBefore + 1,"leave() must flush pending debounced code edit and ask confirm");
        assert.equal(await codeArea.isVisible(),true,"declining confirm keeps code editor open");

        // (b) Let edit 1 settle (>300ms), then type edit 2 and immediately (<50ms) click 실행 취소 -> MUST undo ONLY edit 2 (back to edit 1, NOT original!).
        await t.page.waitForTimeout(320);
        const edited2 = edited1.replace("바꾼 이름 1","바꾼 이름 2");
        await codeArea.fill(edited2);
        await t.page.getByRole("button",{name:"실행 취소"}).click();
        await t.settle();
        assert.match(await codeArea.inputValue(),/바꾼 이름 1/,"immediate undo after debounced edit 2 must restore edit 1, not double-undo to original");

        // C#7 & C#8: automation="off" Home Edit at 380x500 -> .home-grip has zero focusable buttons/tabindex, and .home-bar buttons stay inside 380px even with .home-said text.
        await t.close();
        await t.page.setViewportSize({width:380,height:500});
        await t.page.evaluate(() => { document.documentElement.dataset.automation = "off"; });
        await begin(t,{homes:[home("one",{doc:doc("one",{widgets:[]})})],applets:[]});
        await t.edit();
        await t.page.locator(".home-editing").waitFor();
        const gripFocusables = await t.page.evaluate(() => document.querySelectorAll(".home-grip button, .home-grip [tabindex]").length);
        assert.equal(gripFocusables,0,".home-grip must not contain focusable buttons or tabindex");
        // Hide a part so .home-said populates with status text.
        await t.page.locator('.home-editing .home-tools button[data-hide]:not([aria-disabled="true"])').first().click();
        await t.settle();
        const barCheck = await t.page.evaluate(() => {
            const bar = document.querySelector(".home-bar");
            const out = [...bar.querySelectorAll("button")].filter(b => b.checkVisibility() && b.getBoundingClientRect().right > 380.5).map(b => b.textContent);
            return {overflow:bar.scrollWidth > bar.clientWidth + 1,out,said:document.querySelector(".home-said")?.textContent ?? ""};
        });
        assert.ok(barCheck.said.length > 0,"status text populated in .home-said");
        assert.equal(barCheck.overflow,false,".home-bar must not overflow horizontally at 380px");
        assert.deepEqual(barCheck.out,[],"all .home-bar buttons stay within 380px viewport");
    },
    async "assistant submit blocks with clear tooltip while assistantRead is loading or failed, then unblocks and sends on recovery (Step 4 A#14)"(t) {
        const answers = {dashboardList:{items:[home("one")],selected:"one"},appletList:{applets:[]},dashboardCatalog:catalog([]),
            projectList:{projects:[]},inboxList:{notices:[]},dashboardQuery:{rows:[]},automationRuns:{runs:[]},taskList:{tasks:[]},automationList:{rules:[]},boardReviews:{services:[]}};
        for (const [action,answer] of Object.entries(answers)) await t.on(action,{answer});
        await t.on("assistantRead",{held:true});
        void t.panel("home",{});
        const firstRead = await t.open("assistantRead");
        const field = t.page.getByLabel("메인 에이전트에게 부탁하기");
        const send = t.page.locator(".assistant .talk-send");
        await field.waitFor();
        await field.fill("안녕");
        assert.equal(await send.getAttribute("aria-disabled"),"true","submit must be disabled while assistantRead is in flight");
        await field.press("Enter");
        await t.page.locator(".ui-tip:popover-open").getByText(/대화 상태를 불러오는 중입니다/).waitFor();
        // Fail initial assistantRead -> tooltip updates to failure guidance!
        await t.fail(firstRead.number,{code:"offline",kind:"outside",text:"연결 끊김"});
        await t.settle();
        assert.equal(await send.getAttribute("aria-disabled"),"true","submit stays disabled after assistantRead failure");
        await field.press("Enter");
        await t.page.locator(".ui-tip:popover-open").getByText(/대화 상태를 불러오지 못했습니다/).waitFor();
        // Recover assistantRead -> submit unblocks and sends!
        await t.on("assistantRead",{answer:{agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries:[],more:false,work:{},rules:{}}});
        await t.on("assistantSay",{answer:{}});
        await t.tell("assistant.changed");
        await t.page.waitForFunction(() => document.querySelector(".assistant .talk-send")?.getAttribute("aria-disabled") === null);
        await field.press("Enter");
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "assistantSay"));
    },
    async "home edit delete uses savedBase after in-edit save and small usage tile highlights blocked accounts (Step 4 P2C-9 & P2C-10)"(t) {
        // P2C-10: small ccc.usage tile shows blocked count & warning caption instead of stale quota ring.
        const usageDoc = doc("one",{widgets:[{id:"w-use",type:"ccc.usage",rect:[0,0,3,2],settings:{}}],home:{order:[],hidden:[],sizes:{"widget:w-use":"small"}}});
        await begin(t,{
            homes:[home("one",{revision:1,doc:usageDoc})],
            applets:[],
            widgets:[{id:"ccc.usage",title:"사용량",minimum:[3,2],settings:[],source:{query:"usage"},available:true}],
            answers:{dashboardQuery:{rows:[{provider:"claude",profile:"업무",state:"login",blocked:{reason:"login"},windows:[{label:"5시간",remaining:80}]}]}},
        });
        const figure = t.page.locator('[data-part="widget:w-use"] .tile-figure');
        await figure.waitFor();
        const figText = await figure.innerText();
        assert.match(figText,/1/);
        assert.match(figText,/Claude · 로그인 필요/);
        assert.doesNotMatch(figText,/80%/,"blocked account must not show stale 80% ring in small tile");

        // P2C-9 (tiles edit / arrange.ts): save advances savedBase 1 -> 2 while concurrent edit keeps editor open; clicking 삭제 sends base: 2!
        await t.agrees(true);
        await t.on("dashboardSave",{held:true});
        await t.on("dashboardRemove",{answer:{}});
        await t.edit();
        await t.page.locator(".tiles-editing").waitFor();
        await t.page.locator('[data-hide="notices"]').click();
        await t.page.getByRole("button",{name:"완료",exact:true}).click();
        const save1 = await t.open("dashboardSave");
        // Make another edit while save1 is in flight so editor stays open with savedBase = 2!
        await t.page.locator('[data-hide="todo"]').click();
        await t.answer(save1.number,{revision:2});
        await t.settle();
        await t.page.getByRole("button",{name:"삭제",exact:true}).click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "dashboardRemove"));
        assert.equal((await t.calls("dashboardRemove")).at(-1).params.base,2,"arrange.ts delete must send updated savedBase revision");

        // P2C-9 (automation="off" / edit.ts): same in-edit save -> delete sends base: 2!
        await t.close();
        await t.page.evaluate(() => { document.documentElement.dataset.automation = "off"; });
        await begin(t,{homes:[home("two",{revision:1,doc:doc("two",{widgets:[]})})],applets:[]});
        await t.on("dashboardSave",{held:true});
        await t.on("dashboardRemove",{answer:{}});
        await t.edit();
        await t.page.locator(".home-editing").waitFor();
        await t.page.locator('.home-editing .home-tools button[data-hide]:not([aria-disabled="true"])').first().click();
        await t.page.getByRole("button",{name:"완료",exact:true}).click();
        const save2 = await t.open("dashboardSave");
        await t.page.locator('.home-editing .home-tools button[data-hide="todo"]').click();
        await t.answer(save2.number,{revision:2});
        await t.settle();
        const remBefore = (await t.calls("dashboardRemove")).length;
        await t.page.getByRole("button",{name:"삭제",exact:true}).click();
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "dashboardRemove").length > n,remBefore);
        assert.equal((await t.calls("dashboardRemove")).at(-1).params.base,2,"edit.ts delete must send updated savedBase revision");
    },
    async "collapsing expanded home tile rests focus on tile section when .tile-open is hidden (Step 4 P5C-2)"(t) {
        await t.page.evaluate(() => { delete document.documentElement.dataset.automation; });
        const noticesDoc = doc("one",{widgets:[],home:{order:["notices"],hidden:["work","todo","reviews","plan"],sizes:{notices:"small"}}});
        await begin(t,{homes:[home("one",{revision:1,doc:noticesDoc})],applets:[]});
        const tile = t.page.locator('.tile[data-part="notices"]');
        const openBtn = tile.locator(".tile-open");
        const closeBtn = tile.locator(".tile-close");
        await openBtn.waitFor();
        await openBtn.click();
        await closeBtn.waitFor();
        // Hide .tile-open via inline display:none to emulate a layout where .tile-open is not visible after collapsing:
        await openBtn.evaluate(el => { el.style.display = "none"; });
        await closeBtn.click();
        await t.settle();
        const focused = await t.page.evaluate(() => ({
            tag:document.activeElement?.tagName,
            part:document.activeElement?.dataset?.part,
            tabIndex:document.activeElement?.tabIndex,
        }));
        assert.notEqual(focused.tag,"BODY","collapsing tile when .tile-open is hidden must not drop focus to BODY");
        assert.equal(focused.part,"notices","focus must rest on the tile section itself");
        assert.equal(focused.tabIndex,-1);
    },
    async "editing one plugin widget setting via 프로젝트 고르기 preserves concurrent edits to other settings (R6 M2)"(t) {
        const viewWidget = {
            id:"acme/v",title:"플러그인 타일",minimum:[3,2],plugin:"acme",available:true,source:{view:"v"},
            settings:[
                {key:"first",title:"첫째 설정",type:"text"},
                {key:"second",title:"둘째 설정",type:"text"},
                {key:"withDef",title:"기본값 설정",type:"text",default:"기본"},
            ],
        };
        const initialDoc = doc("one",{widgets:[{id:"w-view",type:"acme/v",rect:[0,0,6,3],settings:{first:"old1",second:"old2"}}]});
        await begin(t,{
            homes:[home("one",{revision:1,doc:initialDoc})],
            applets:[],
            answers:{
                dashboardCatalog:{...catalog([{id:"p1",name:"가게"},{id:"p2",name:"창고"}]),widgets:[viewWidget]},
                dashboardSave:{revision:6},
            },
        });
        await t.page.getByRole("button",{name:"프로젝트 고르기"}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        await dlg.getByLabel("첫째 설정").fill("mine");
        // Meanwhile another window updates `second` to "theirs" on revision 5:
        const rev5Doc = doc("one",{widgets:[{id:"w-view",type:"acme/v",rect:[0,0,6,3],settings:{first:"old1",second:"theirs"}}]});
        await t.on("dashboardList",{answer:{items:[home("one",{revision:5,doc:rev5Doc})],selected:"one"}});
        const savesBefore1 = (await t.calls("dashboardSave")).length;
        await dlg.getByRole("button",{name:"적용",exact:true}).click();
        await dlg.waitFor({state:"detached"});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "dashboardSave").length > n,savesBefore1);
        const save1 = (await t.calls("dashboardSave")).at(-1);
        assert.equal(save1.params.base,5);
        const saved1 = save1.params.doc.widgets.find(w => w.id === "w-view");
        assert.deepEqual(saved1.settings,{first:"mine",second:"theirs"},"concurrent edit to second setting must not be overwritten");

        // Sub-case 2: clearing `first` (deletes key) and clearing `withDef` (sets empty string) while another window changes `second` to "theirs2" on rev 6:
        await t.on("dashboardList",{answer:{items:[home("one",{revision:6,doc:save1.params.doc})],selected:"one"}});
        await t.tell("dashboard.changed",{});
        await t.settle();
        await t.page.getByRole("button",{name:"프로젝트 고르기"}).click();
        await dlg.waitFor();
        await dlg.getByLabel("첫째 설정").fill("");
        await dlg.getByLabel("기본값 설정").fill("");
        const rev6Doc = doc("one",{widgets:[{id:"w-view",type:"acme/v",rect:[0,0,6,3],settings:{first:"mine",second:"theirs2"}}]});
        await t.on("dashboardList",{answer:{items:[home("one",{revision:6,doc:rev6Doc})],selected:"one"}});
        const savesBefore2 = (await t.calls("dashboardSave")).length;
        await dlg.getByRole("button",{name:"적용",exact:true}).click();
        await dlg.waitFor({state:"detached"});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "dashboardSave").length > n,savesBefore2);
        const save2 = (await t.calls("dashboardSave")).at(-1);
        assert.equal(save2.params.base,6);
        const saved2 = save2.params.doc.widgets.find(w => w.id === "w-view");
        assert.deepEqual(saved2.settings,{second:"theirs2",withDef:""},"cleared no-default setting is removed, cleared default text becomes empty string, concurrent edit preserved");
    },
    async "R6 L1, L2, L5, L7: partial offline applet remove, newHome stable ID retry, link focus applet refresh, and idempotent issue board creation"(t) {
        // L1: appletRemove + dashboardList succeed, dashboardSave fails offline -> failure states earlier step ran AND next request was not sent!
        await begin(t,{answers:{appletRemove:{}}});
        await t.on("dashboardSave",{failure:{code:"offline",kind:"outside"}});
        await t.agrees(true);
        await t.page.getByRole("button",{name:"요약 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"앱 삭제"}).click();
        await t.page.waitForFunction(() => globalThis.t.failures.length > 0);
        const l1Text = (await t.failures()).at(-1);
        assert.match(l1Text,/앞선 단계/,"must say earlier step already ran");
        assert.match(l1Text,/보내지 못했습니다/,"must say next request was not sent");

        // L2: newHome retains the same free ID across an unconfirmed dashboardSave retry (no duplicate home-copy-2).
        await t.close();
        const existingHome = home("one",{revision:1,doc:doc("one",{widgets:[]})});
        await begin(t,{homes:[existingHome],applets:[]});
        await t.on("dashboardSave",{held:true});
        await t.newHome();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        await dlg.getByLabel("이름").fill("둘째");
        await dlg.getByRole("button",{name:"만들기",exact:true}).click();
        const nh1 = await t.open("dashboardSave");
        const firstId = nh1.params.id;
        assert.equal(nh1.params.base,0);
        await t.on("dashboardList",{answer:{items:[existingHome,{id:firstId,revision:1,builtin:false,doc:nh1.params.doc}],selected:"one"}});
        await t.fail(nh1.number,{code:"unconfirmed",kind:"unsure"});
        await t.settle();
        await dlg.getByRole("button",{name:"만들기",exact:true}).click();
        const nh2 = await t.open("dashboardSave");
        assert.equal(nh2.params.id,firstId,"retry of newHome after lost answer must reuse the exact same ID");
        assert.equal(nh2.params.base,0);
        await t.answer(nh2.number,{revision:1});
        await dlg.waitFor({state:"detached"});

        // L5: Focusing a markdown link inside .applet-result must NOT stall late redraws when a newer run completes; focus moves cleanly to .applet-result.
        await t.close();
        const run1 = {id:"run-1",status:"done",createdAt:100,endedAt:200,sessions:[]};
        const run2 = {id:"run-2",status:"done",createdAt:300,endedAt:400,sessions:[]};
        await begin(t,{answers:{
            automationRuns:{runs:[run1]},
            automationRun:{...run1,event:{},steps:[{activity:{output:{answer:"첫 결과 [문서](https://example.com)"}}}]},
        }});
        const link = t.page.locator(".applet-result a");
        await link.waitFor();
        await link.focus();
        assert.equal(await link.evaluate(e => e === document.activeElement),true);
        await t.on("automationRuns",{answer:{runs:[run2,run1]}});
        await t.on("automationRun",{answer:{...run2,event:{},steps:[{activity:{output:{answer:"둘째 결과 완료"}}}]}});
        await t.tell("automation.run",{});
        await t.page.locator(".applet-result").getByText("둘째 결과 완료").waitFor();
        const focusedAfter = await t.page.evaluate(() => ({cls:document.activeElement?.className ?? "",key:document.activeElement?.dataset?.key}));
        assert.equal(focusedAfter.key,"result","focus must move cleanly to .applet-result after replacing focused link");

        // L7: Issue board creation after dashboardSave answered + post-save dashboardList failed offline must NOT add a duplicate issue list widget on retry.
        await t.close();
        let savedBoardDoc = null;
        await begin(t,{homes:[existingHome],applets:[],answers:{
            integrationState:{connections:[{id:"c",name:"Jira",kind:"jira-cloud",token:true,tracks:true}],watches:[]},
            dashboardCatalog:issueCatalog,
            projectList:{projects:[{id:"p",name:"가게"}]},
            environmentList:{effective:{environment:"local"}},
            repositoryList:{repositories:[]},
            automationCreate:{id:"r-new"},
            automationRead:{id:"r-new",revision:1,problems:[],unread:[]},
            automationActivate:{},
        }});
        await t.on("dashboardSave",{held:true});
        await t.page.getByRole("button",{name:"목록 만들기"}).click();
        await dlg.waitFor();
        await dlg.getByRole("button",{name:"만들기",exact:true}).click();
        const bSave1 = await t.open("dashboardSave");
        savedBoardDoc = bSave1.params.doc;
        assert.equal(savedBoardDoc.widgets.filter(w => w.type === "ccc.issues").length,1);
        await t.on("dashboardList",{failure:{code:"offline",kind:"outside"}});
        await t.answer(bSave1.number,{revision:2});
        await t.settle();
        // Server is back with the saved issue list on rev 2 -> clicking "만들기" again must update the same widget ID, NOT add a second one!
        await t.on("dashboardList",{answer:{items:[{id:"one",revision:2,builtin:false,doc:savedBoardDoc}],selected:"one"}});
        await dlg.getByRole("button",{name:"만들기",exact:true}).click();
        const bSave2 = await t.open("dashboardSave");
        const issueWidgets = bSave2.params.doc.widgets.filter(w => w.type === "ccc.issues");
        assert.equal(issueWidgets.length,1,"retrying issue board creation must not create a duplicate ccc.issues widget");
        assert.equal(issueWidgets[0].id,savedBoardDoc.widgets.find(w => w.type === "ccc.issues").id,"retry must reuse the same widget id");
        await t.answer(bSave2.number,{revision:2});
        await dlg.waitFor({state:"detached"});
    },
    async "R6 L4 and web/home/edit.ts coverage for R3 M1, M2, M3, L5"(t) {
        // Part 1 — L4 in arrange.ts (tiles editor): lost save answer + one more edit -> matching theirs.doc silently advances revision without conflict dialog; differing theirs.doc still asks!
        await t.page.evaluate(() => { delete document.documentElement.dataset.automation; });
        await begin(t,{homes:[home("one",{revision:1,doc:doc("one",{widgets:[]})})],applets:[]});
        await t.on("dashboardSave",{held:true});
        await t.edit();
        await t.page.locator(".tiles-editing").waitFor();
        await t.page.locator('[data-hide="notices"]').click();
        await t.page.getByRole("button",{name:"완료",exact:true}).click();
        const aSave1 = await t.open("dashboardSave");
        const firstDoc = aSave1.params.doc;
        await t.fail(aSave1.number,{code:"unconfirmed",kind:"unsure"});
        await t.settle();
        await t.page.locator('[data-hide="todo"]').click();
        await t.page.getByRole("button",{name:"완료",exact:true}).click();
        const aSave2 = await t.open("dashboardSave");
        assert.equal(aSave2.params.base,1);
        await t.fail(aSave2.number,{code:"changed",kind:"state",details:{revision:2,doc:firstDoc,changes:[]}});
        const aSave3 = await t.open("dashboardSave");
        assert.equal(aSave3.params.base,2,"matching own lost save must advance revision automatically without conflict dialog");
        assert.equal(await t.page.locator("dialog[open]").count(),0);
        await t.answer(aSave3.number,{revision:3});
        await t.page.locator(".tiles-editing").waitFor({state:"detached"});

        // Negative L4 check: genuine concurrent edit from another window (different theirs.doc) MUST still open conflict dialog!
        await t.close();
        await begin(t,{homes:[home("one",{revision:1,doc:doc("one",{widgets:[]})})],applets:[]});
        await t.on("dashboardSave",{held:true});
        await t.edit();
        await t.page.locator(".tiles-editing").waitFor();
        await t.page.locator('[data-hide="notices"]').click();
        await t.page.getByRole("button",{name:"완료",exact:true}).click();
        const cSave1 = await t.open("dashboardSave");
        await t.fail(cSave1.number,{code:"unconfirmed",kind:"unsure"});
        await t.settle();
        await t.page.locator('[data-hide="todo"]').click();
        await t.page.getByRole("button",{name:"완료",exact:true}).click();
        const cSave2 = await t.open("dashboardSave");
        const otherDoc = doc("one",{title:"다른 창이 고친 제목",widgets:[]});
        await t.fail(cSave2.number,{code:"changed",kind:"state",details:{revision:2,doc:otherDoc,changes:[]}});
        await t.page.locator("dialog[open]").getByText(/다른 화면에서 먼저 저장했습니다/).waitFor();
        await t.page.keyboard.press("Escape");
        await t.page.locator("dialog[open]").waitFor({state:"detached"});

        // Part 2 — web/home/edit.ts (automation="off") non-vacuous coverage for R3 M1, M2, M3, L5, and R6 L4:
        await t.close();
        await t.page.evaluate(() => { document.documentElement.dataset.automation = "off"; });
        const builtinHome = {id:"standard",revision:0,builtin:true,doc:{schemaVersion:1,id:"standard",title:"기본",columns:12,widgets:[],home:{order:[],hidden:[]}}};
        await begin(t,{homes:[builtinHome],applets:[]});
        // R3 M1 (homes.kept) + 4-M6 on builtin first save when post-save dashboardList fails offline:
        await t.on("dashboardSave",{answer:{revision:1}});
        await t.on("dashboardSelect",{answer:{}});
        await t.edit();
        await t.page.locator(".home-editing").waitFor();
        await t.page.locator('.home-editing .home-tools button[data-hide="todo"]').click();
        await t.on("dashboardList",{failure:{code:"offline",kind:"outside"}});
        const failCountBefore = (await t.failures()).length;
        await t.page.getByRole("button",{name:"완료",exact:true}).click();
        await t.page.locator(".home-editing").waitFor({state:"detached"});
        await t.settle();
        assert.equal(await t.page.locator('[data-part="todo"]').isVisible(),false,"edit.ts must keep saved arrangement via homes.kept when dashboardList fails");
        assert.match((await t.failures())[failCountBefore],/저장했지만 목록을 새로 읽지 못했습니다/,"must not say request was not sent after dashboardSave succeeded");
        // Reopening edit.ts uses base: 1 (not 0) from homes.kept!
        const savedDoc1 = (await t.calls("dashboardSave")).at(-1).params.doc;
        await t.on("dashboardList",{answer:{items:[{id:savedDoc1.id,revision:1,builtin:false,doc:savedDoc1}],selected:savedDoc1.id}});
        await t.on("dashboardSave",{held:true});
        await t.edit();
        await t.page.locator(".home-editing").waitFor();
        await t.page.locator('.home-editing .home-tools button[data-hide="work"]').click();
        await t.page.getByRole("button",{name:"완료",exact:true}).click();
        const eSave2 = await t.open("dashboardSave");
        assert.equal(eSave2.params.base,1,"reopened edit.ts must start from revision 1 kept by homes.kept");
        // R3 M2: make another edit (re-add todo via 추가) while eSave2 is in flight -> editor stays open and says so; second "완료" saves on base 2!
        await t.page.locator('.home-editing button[data-action="add"]').click();
        await t.page.locator(".ui-menu:popover-open").getByRole("menuitem",{name:"내 할 일"}).click();
        const docAfter2 = eSave2.params.doc;
        await t.on("dashboardList",{answer:{items:[{id:docAfter2.id,revision:2,builtin:false,doc:docAfter2}],selected:docAfter2.id}});
        await t.answer(eSave2.number,{revision:2});
        await t.settle();
        assert.equal(await t.page.locator(".home-editing").count(),1,"edit.ts must stay open after in-flight edit");
        assert.match((await t.said()).at(-1),/저장하는 동안 바꾼 내용은 아직 저장하지 않았습니다/);
        await t.page.getByRole("button",{name:"완료",exact:true}).click();
        const eSave3 = await t.open("dashboardSave");
        assert.equal(eSave3.params.base,2);
        assert.equal(eSave3.params.doc.home.hidden.includes("todo"),false,"in-flight todo restore must be included in follow-up save");
        assert.ok(eSave3.params.doc.home.hidden.includes("work"),"earlier work hide must remain in follow-up save");
        // R6 L4 in edit.ts: fail eSave3 unconfirmed -> hide notices -> matching theirs.doc advances rev 2 -> 3 silently!
        const lostEditDoc = eSave3.params.doc;
        await t.fail(eSave3.number,{code:"unconfirmed",kind:"unsure"});
        await t.settle();
        // R3 M3: edit (hide notices) while dashboardCatalog is held for "홈 설정" -> applying new title MUST preserve hidden notices!
        await t.on("dashboardCatalog",{held:true});
        await t.page.getByRole("button",{name:"홈 설정",exact:true}).click();
        const catCall = await t.open("dashboardCatalog");
        await t.page.locator('.home-editing .home-tools button[data-hide="notices"]').click();
        await t.answer(catCall.number,catalog([]));
        const setupDlg = t.page.locator("dialog[open]");
        await setupDlg.waitFor();
        await setupDlg.getByLabel("이름").fill("바꾼 홈 이름");
        await setupDlg.getByRole("button",{name:"적용",exact:true}).click();
        await setupDlg.waitFor({state:"detached"});
        await t.settle();
        assert.equal(await t.page.locator('[data-part="notices"]').isVisible(),false,"edit.ts must keep edit made while setup dialog loaded");
        await t.page.getByRole("button",{name:"완료",exact:true}).click();
        const eSave4 = await t.open("dashboardSave");
        assert.equal(eSave4.params.base,2);
        assert.equal(eSave4.params.doc.title,"바꾼 홈 이름");
        assert.ok(eSave4.params.doc.home.hidden.includes("notices"),"saved doc must retain notices hidden during setup load");
        // Trigger L4 recovery on eSave4: server already has lostEditDoc at revision 3 -> advances to base 3 with zero conflict dialog!
        await t.fail(eSave4.number,{code:"changed",kind:"state",details:{revision:3,doc:lostEditDoc,changes:[]}});
        const eSave5 = await t.open("dashboardSave");
        assert.equal(eSave5.params.base,3,"edit.ts must silently advance past own lost save");
        assert.equal(await t.page.locator("dialog[open]").count(),0);
        await t.on("dashboardList",{answer:{items:[{id:eSave5.params.doc.id,revision:4,builtin:false,doc:eSave5.params.doc}],selected:eSave5.params.doc.id}});
        await t.answer(eSave5.number,{revision:4});
        await t.page.locator(".home-editing").waitFor({state:"detached"});

        // R3 L5 in edit.ts: second finger cancels first drag cleanly, and cancel button during active drag cleans up home-moving & translate!
        await t.close();
        await begin(t,{homes:[home("one",{revision:1,doc:doc("one",{widgets:[]})})],applets:[]});
        await t.edit();
        await t.page.locator(".home-editing").waitFor();
        const cdp = await t.page.context().newCDPSession(t.page);
        const tools = t.page.locator(".home-editing .home-part:not([hidden]) .home-tools");
        const box1 = await tools.nth(1).boundingBox();
        const box2 = await tools.nth(2).boundingBox();
        const x1 = Math.round(box1.x + 20), y1 = Math.round(box1.y + box1.height / 2);
        const x2 = Math.round(box2.x + 20), y2 = Math.round(box2.y + box2.height / 2);
        await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x:x1,y:y1,id:1}]});
        await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x:x1,y:y1 + 20,id:1}]});
        await t.settle();
        assert.equal(await t.page.locator(".home-moving").count(),1);
        await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x:x1,y:y1 + 20,id:1},{x:x2,y:y2,id:2}]});
        await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x:x1,y:y1 + 20,id:1},{x:x2,y:y2 + 20,id:2}]});
        await t.settle();
        assert.equal(await t.page.locator(".home-moving").count(),1,"second finger must end first drag in edit.ts");
        await t.page.getByRole("button",{name:"취소",exact:true}).click();
        await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
        await t.page.locator(".home-editing").waitFor({state:"detached"});
        await t.settle();
        const leftover = await t.page.evaluate(() => ({
            moving:document.querySelectorAll(".home-moving").length,
            translated:[...document.querySelectorAll(".home-part")].filter(e => e.style.translate).length,
        }));
        assert.deepEqual(leftover,{moving:0,translated:0},"teardown during drag must clear home-moving and inline translate");
    },
    async "same-home dashboard.changed defers tile renew while typing or inside modal dialog, while home switch redraws immediately (Step 4 P6A home #1)"(t) {
        await t.page.evaluate(() => { delete document.documentElement.dataset.automation; });
        const home1 = home("one",{revision:1,doc:doc("one",{widgets:[{id:"w",type:"ccc.app",rect:[0,0,6,3],settings:{applet:"app"}}]})});
        const home2 = home("two",{revision:1,doc:doc("two",{widgets:[]})});
        await begin(t,{homes:[home1,home2],applets:[applet]});
        const tile = t.page.locator('.tile[data-part="widget:w"]');
        const field = tile.locator(".applet-inputs textarea");
        await field.waitFor();
        await field.focus();
        await field.fill("작성 중");
        await field.evaluate(el => { el.dataset.sameNode = "1"; });
        // Same-home dashboard.changed updates tile w's entry -> MUST defer tile renew while user is typing!
        const home1Updated = home("one",{revision:2,doc:doc("one",{widgets:[
            {id:"w",type:"ccc.app",title:"바뀐 요약",rect:[0,0,6,3],settings:{applet:"app"}},
        ]})});
        await t.on("dashboardList",{answer:{items:[home1Updated,home2],selected:"one"}});
        await t.tell("dashboard.changed",{});
        await t.page.waitForTimeout(350);
        await t.settle();
        assert.equal(await tile.locator('.applet-inputs textarea[data-same-node="1"]').count(),1,"same-home update must defer tile renew while typing");
        assert.equal(await field.inputValue(),"작성 중","typed input must survive same-home dashboard.changed");
        // Blur textarea -> deferred renew remounts tile w!
        await t.page.getByRole("button",{name:"할 일 추가"}).focus();
        await t.page.waitForFunction(() => !document.querySelector('.tile[data-part="widget:w"] textarea[data-same-node="1"]'));
        await tile.locator(".applet-inputs textarea").waitFor();

        // Now open modal dialog ("앱 설정") on the same home -> same-home update defers renew while modal dialog is open!
        await tile.locator(".applet-inputs textarea").evaluate(el => { el.dataset.beforeDlg = "1"; });
        await t.page.getByRole("button",{name:"요약 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"앱 설정"}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        const home1Third = home("one",{revision:3,doc:doc("one",{widgets:[
            {id:"w",type:"ccc.app",title:"셋째 요약",rect:[0,0,6,3],settings:{applet:"app"}},
        ]})});
        await t.on("dashboardList",{answer:{items:[home1Third,home2],selected:"one"}});
        await t.tell("dashboard.changed",{});
        await t.page.waitForTimeout(350);
        await t.settle();
        assert.equal(await tile.locator('.applet-inputs textarea[data-before-dlg="1"]').count(),1,"same-home update must defer tile renew while modal dialog is open");
        await t.page.keyboard.press("Escape");
        await dlg.waitFor({state:"detached"});
        await t.page.waitForFunction(() => !document.querySelector('.tile[data-part="widget:w"] textarea[data-before-dlg="1"]'));
        await tile.locator(".applet-inputs textarea").waitFor();

        // Switching to home2 redraws immediately even if focus is in textarea!
        await tile.locator(".applet-inputs textarea").focus();
        await t.on("dashboardList",{answer:{items:[home1Third,home2],selected:"two"}});
        await t.tell("dashboard.changed",{});
        await tile.waitFor({state:"detached"});
    },
    async "home delete closes editor on follow-up list failure, applet delete confirm aborts on dispose, and disabled applet with past run shows notice (Step 4 P7B home #2, #3, #4)"(t) {
        // #2a (arrange.ts): dashboardRemove succeeds, follow-up dashboardList fails -> closes editor, removes home locally, surfaces list-refresh notice!
        await t.page.evaluate(() => { delete document.documentElement.dataset.automation; });
        const home1 = home("one",{revision:1,doc:doc("one",{title:"첫째 홈",widgets:[]})});
        const home2 = home("two",{revision:1,doc:doc("two",{title:"둘째 홈",widgets:[]})});
        await begin(t,{homes:[home1,home2],applets:[]});
        await t.edit();
        await t.page.locator(".tiles-editing").waitFor();
        await t.agrees(true);
        await t.on("dashboardRemove",{answer:{}});
        await t.on("dashboardList",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.page.locator('[data-action="remove"]').click();
        await t.page.locator(".tiles-editing").waitFor({state:"detached"});
        assert.ok((await t.failures()).some(f => f.includes("삭제했지만 목록을 새로 읽지 못했습니다")),"arrange delete must report list refresh failure after closing editor");

        // #2b (edit.ts): same behavior in no-automation mode!
        await t.close();
        await t.page.evaluate(() => { document.documentElement.dataset.automation = "off"; });
        await begin(t,{homes:[home1,home2],applets:[]});
        await t.edit();
        await t.page.locator(".home-editing").waitFor();
        await t.agrees(true);
        await t.on("dashboardRemove",{answer:{}});
        await t.on("dashboardList",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.page.locator('[data-action="remove"]').click();
        await t.page.locator(".home-editing").waitFor({state:"detached"});
        assert.ok((await t.failures()).some(f => f.includes("삭제했지만 목록을 새로 읽지 못했습니다")),"edit.ts delete must report list refresh failure after closing editor");

        // #4: Disabled applet WITH a past finished run still shows "꺼져 있는 앱입니다" notice and "다시 켜기" button in default tile view!
        await t.close();
        await t.page.evaluate(() => { delete document.documentElement.dataset.automation; });
        const homeApp = home("one",{revision:1,doc:doc("one",{widgets:[{id:"w",type:"ccc.app",rect:[0,0,6,3],settings:{applet:"app"}}]})});
        const disabledApp = {...applet,enabled:false};
        await begin(t,{homes:[homeApp],applets:[disabledApp],answers:{
            automationRuns:{runs:[{id:"r1",status:"done",createdAt:1,endedAt:2,sessions:[]}]},
            automationRun:{id:"r1",status:"done",createdAt:1,endedAt:2,sessions:[],steps:[{id:"work",activity:{output:{answer:"지난 결과 본문"}}}]},
            automationEnable:{},
        }});
        const tile = t.page.locator('.tile[data-part="widget:w"]');
        await tile.locator('.applet[data-view="now"]').waitFor();
        await tile.getByText("지난 결과 본문").waitFor();
        assert.equal(await tile.getByText("꺼져 있는 앱입니다").isVisible(),true,"disabled notice must remain visible in data-view=now");
        const onBtn = tile.getByRole("button",{name:"다시 켜기"});
        assert.equal(await onBtn.isVisible(),true,"다시 켜기 button must remain visible in data-view=now");
        await onBtn.click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "automationEnable" && c.params.enabled === true));
    },
    async "Pass 9 home: makeApplet lock, arrange same-doc lost-save recovery, large applet split-view updates, stale run guard, modal abort on dispose, and narrow edit.ts (Pass 9 home #1-#9)"(t) {
        // #1: makeApplet locks Cancel & dialog closedby="none" during in-flight appletSetup:
        await t.page.evaluate(() => { delete document.documentElement.dataset.automation; });
        const homeApp = home("one",{revision:1,doc:doc("one",{widgets:[{id:"w",type:"ccc.app",rect:[0,0,6,3],settings:{applet:"app"}}],home:{order:["widget:w"],hidden:[],sizes:{"widget:w":"large"}}})});
        await begin(t,{homes:[homeApp],applets:[applet],answers:{
            projectList:{projects:[{id:"p",name:"가게"}]},
            automationSkills:{skills:[{plugin:"plug",skill:"sk",title:"스킬 1",description:"설명"}]},
            automationRuns:{runs:[{id:"R0",status:"done",createdAt:100,endedAt:200,sessions:[]}]},
            automationRun:{id:"R0",status:"done",createdAt:100,endedAt:200,sessions:[],steps:[{id:"work",activity:{output:{answer:"옛날 결과 R0"}}}]},
        }});

        // #6: On large applet tile, typing in .applet-form must NOT freeze live .applet-now updates from automation.run!
        const tile = t.page.locator('.tile[data-part="widget:w"]');
        const field = tile.locator(".applet-inputs textarea");
        await tile.getByText("옛날 결과 R0").waitFor();
        await field.focus();
        await field.fill("작성 중 질문");
        await t.on("automationRuns",{answer:{runs:[{id:"R0b",status:"done",createdAt:250,endedAt:260,sessions:[]},{id:"R0",status:"done",createdAt:100,endedAt:200,sessions:[]}]}});
        await t.on("automationRun",{answer:{id:"R0b",status:"done",createdAt:250,endedAt:260,sessions:[],steps:[{id:"work",activity:{output:{answer:"실시간 업데이트 R0b"}}}]}});
        await t.tell("automation.run",{});
        await tile.getByText("실시간 업데이트 R0b").waitFor();
        assert.equal(await field.inputValue(),"작성 중 질문","typing in large tile .applet-form stays intact while .applet-now updates");
        assert.equal(await field.evaluate(el => el === document.activeElement),true,"focus stays in .applet-form textarea");

        // #7: appletRun returning R1 followed by stale [R0b, R0] automationRuns keeps "시작하는 중" instead of flashing old R0b!
        await t.on("appletRun",{answer:{run:"R1"}});
        await t.on("automationRuns",{answer:{runs:[{id:"R0b",status:"done",createdAt:250,endedAt:260,sessions:[]}]}});
        await tile.getByRole("button",{name:"실행",exact:true}).click();
        await tile.getByText("시작하는 중").waitFor();
        assert.equal(await tile.getByText("실시간 업데이트 R0b").count(),0,"stale automationRuns after appletRun must not flash old finished run");
        await t.on("automationRuns",{answer:{runs:[{id:"R1",status:"done",createdAt:300,endedAt:350,sessions:[]},{id:"R0b",status:"done",createdAt:250,endedAt:260,sessions:[]}]}});
        await t.on("automationRun",{answer:{id:"R1",status:"done",createdAt:300,endedAt:350,sessions:[],steps:[{id:"work",activity:{output:{answer:"새 실행 R1 결과"}}}]}});
        await t.tell("automation.run",{});
        await tile.getByText("새 실행 R1 결과").waitFor();

        // #1: makeApplet locks Cancel & skills while appletSetup is in flight:
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게"}]}});
        await t.on("pluginSkills",{answer:{skills:[]}});
        await t.on("appletSetup",{held:true});
        await t.on("dashboardSave",{answer:{revision:2}});
        await t.add("앱 만들기");
        const makeDlg = t.page.locator("dialog[open]");
        await makeDlg.waitFor();
        await makeDlg.locator("textarea").fill("매일 요약 앱");
        await makeDlg.getByRole("button",{name:"만들기",exact:true}).click();
        const setupCall = await t.open("appletSetup");
        assert.equal(await makeDlg.getAttribute("closedby"),"none","makeApplet dialog must set closedby=none during submit");
        assert.equal(await makeDlg.getByRole("button",{name:"취소",exact:true}).getAttribute("aria-disabled"),"true","Cancel must be disabled during appletSetup");
        await t.answer(setupCall.number,{session:"s-make"});
        await makeDlg.waitFor({state:"detached"});

        // #3: arrange.ts lost dashboardSave (unconfirmed) followed by retry with NO new edits matches theirs.doc and sends ZERO redundant dashboardSave!
        await t.on("dashboardSave",{held:true});
        await t.edit();
        await t.page.locator(".tiles-editing").waitFor();
        await t.page.locator('[data-hide="notices"]').click();
        await t.page.getByRole("button",{name:"완료",exact:true}).click();
        const s1 = await t.open("dashboardSave");
        const lostDoc = s1.params.doc;
        await t.fail(s1.number,{code:"unconfirmed",kind:"unsure"});
        await t.settle();
        await t.on("dashboardList",{answer:{items:[home("one",{revision:2,doc:lostDoc})],selected:"one"}});
        await t.page.getByRole("button",{name:"완료",exact:true}).click();
        const s2 = await t.open("dashboardSave");
        const saveCountBeforeMatch = (await t.calls("dashboardSave")).length;
        await t.fail(s2.number,{code:"changed",kind:"state",details:{revision:2,doc:lostDoc,changes:[]}});
        await t.page.locator(".tiles-editing").waitFor({state:"detached"});
        assert.equal((await t.calls("dashboardSave")).length,saveCountBeforeMatch,"matched same-doc recovery must exit cleanly without sending a redundant dashboardSave");

        // #8: closing home panel closes open "할 일 추가" dialog cleanly:
        await t.page.getByRole("button",{name:"할 일 추가"}).click();
        await t.page.locator("dialog[open]").waitFor();
        await t.close();
        assert.equal(await t.page.locator("dialog[open]").count(),0,"disposing home panel must close open todo dialog");

        // #9: automation="off" edit.ts below 700px sets .dash-narrow and hides .dash-handle!
        await t.page.setViewportSize({width:600,height:700});
        await t.page.evaluate(() => { document.documentElement.dataset.automation = "off"; });
        const widgetDoc = doc("one",{widgets:[{id:"wu",type:"ccc.usage",rect:[0,0,6,2],settings:{}}]});
        await begin(t,{homes:[home("one",{revision:1,doc:widgetDoc})],applets:[],widgets:[{id:"ccc.usage",title:"사용량",minimum:[3,2],settings:[],source:{query:"usage"},available:true}]});
        await t.edit();
        await t.page.locator(".home-editing").waitFor();
        await t.page.waitForFunction(() => document.querySelector(".home-grid")?.classList.contains("dash-narrow"));
        const handleHidden = await t.page.locator(".dash-handle").first().evaluate(el => getComputedStyle(el).display === "none");
        assert.equal(handleHidden,true,".dash-narrow below 700px must hide .dash-handle in edit.ts");
        await t.page.setViewportSize({width:1280,height:800});
    },
    async "Pass 10 home & assistant: tiles immediate applet reopen, todo double-click lock, dashboard lost-save recovery, and assistant hidden loadOlder abort (Pass 10 home #2,#3,#6 & assistant #3)"(t) {
        // 1) assistant #3: hiding home panel while assistantRead(before) is in flight aborts it, clears aria-busy, and emits 0 failure toasts!
        await t.page.evaluate(() => { delete document.documentElement.dataset.automation; });
        const homeApp = home("one",{revision:1,doc:doc("one",{widgets:[{id:"w",type:"ccc.app",rect:[0,0,6,3],settings:{applet:"app"}}]})});
        await begin(t,{homes:[homeApp],applets:[applet],answers:{
            assistantRead:{agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries:[{id:"e1",kind:"answer",at:1,text:"현재 대화"}],more:true,work:{},rules:{}},
            taskList:{held:true},
            projectList:{projects:[{id:"p",name:"가게"}]},
            appletSave:{id:"app",rule:"r",revision:2,enabled:true},
        }});
        await t.page.locator(".tiles-talk").getByRole("button",{name:"이전 대화 보기"}).or(t.page.getByRole("button",{name:"대화 보기"})).first().click().catch(() => undefined);
        if (await t.page.getByRole("button",{name:"이전 대화 보기"}).count() === 0) {
            await t.page.getByRole("button",{name:/대화|펼치기/}).first().click();
        }
        await t.page.getByRole("button",{name:"이전 대화 보기"}).waitFor();
        await t.on("assistantRead",{held:true});
        const failsBeforeOlder = (await t.failures()).length;
        await t.page.getByRole("button",{name:"이전 대화 보기"}).click();
        const olderCall = await t.open("assistantRead");
        assert.equal(await t.page.getByRole("button",{name:"이전 대화 보기"}).getAttribute("aria-busy"),"true");
        await t.visible(false);
        await t.settle();
        assert.equal((await t.calls("assistantRead")).find(c => c.number === olderCall.number)?.gone,true,"hiding panel must abort in-flight loadOlder request");
        assert.equal((await t.failures()).length,failsBeforeOlder,"aborted loadOlder on hide must not emit failure toast");
        await t.visible(true);
        assert.equal(await t.page.getByRole("button",{name:"이전 대화 보기"}).getAttribute("aria-busy"),null,"older button busy state must clear after hide abort");
        // Return from expanded assistant back to tiles board for todo & applet tests:
        await t.page.getByRole("button",{name:"돌아가기"}).click();

        // 2) home #6: double-clicking 할 일 추가 while projectList is held fires only 1 projectList and opens 1 dialog!
        await t.on("projectList",{held:true});
        const addTodoBtn = t.page.getByRole("button",{name:"할 일 추가"});
        const projCallsBefore = (await t.calls("projectList")).length;
        await addTodoBtn.dblclick();
        const projCall = await t.open("projectList");
        assert.equal(await addTodoBtn.getAttribute("aria-busy"),"true","할 일 추가 must show aria-busy while loading projects");
        assert.equal((await t.calls("projectList")).length,projCallsBefore + 1,"double-clicking 할 일 추가 must not fire duplicate projectList");
        await t.answer(projCall.number,{projects:[{id:"p",name:"가게"}]});
        await t.page.locator("dialog[open]").waitFor();
        assert.equal(await t.page.locator("dialog[open]").count(),1,"only one todo dialog may open");
        await t.page.keyboard.press("Escape");
        await t.page.locator("dialog[open]").waitFor({state:"detached"});

        // 3) home #3: saving applet settings in tiles.ts updates local `current` so immediate reopen (without applet.changed) shows new name & saves with revision 2!
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게"}]}});
        const menuBtn = t.page.getByRole("button",{name:"요약 메뉴"});
        await menuBtn.click();
        await t.page.getByRole("menuitem",{name:"앱 설정"}).click();
        const editDlg = t.page.locator("dialog[open]");
        await editDlg.waitFor();
        await editDlg.getByLabel("이름",{exact:true}).fill("새 이름 요약");
        await editDlg.getByRole("button",{name:"저장",exact:true}).click();
        await editDlg.waitFor({state:"detached"});
        const save1 = (await t.calls("appletSave")).at(-1);
        assert.equal(save1.params.revision,1);
        assert.equal(save1.params.draft.name,"새 이름 요약");
        // Immediately reopen BEFORE any applet.changed arrives:
        await t.on("appletSave",{answer:{id:"app",rule:"r",revision:3,enabled:true}});
        await menuBtn.click();
        await t.page.getByRole("menuitem",{name:"앱 설정"}).click();
        await editDlg.waitFor();
        assert.equal(await editDlg.getByLabel("이름",{exact:true}).inputValue(),"새 이름 요약","immediate reopen must reflect saved applet name without waiting for applet.changed");
        await editDlg.getByLabel("이름",{exact:true}).fill("둘째 이름 요약");
        await editDlg.getByRole("button",{name:"저장",exact:true}).click();
        await editDlg.waitFor({state:"detached"});
        const save2 = (await t.calls("appletSave")).at(-1);
        assert.equal(save2.params.revision,2,"second immediate save must send incremented revision 2");

        // 4) home #2: dashboard/panel.ts code-view lost-answer save (unconfirmed) recovers via pendingSent + sameDocument without false conflict dialog!
        await t.close();
        const baseDoc = {schemaVersion:1,id:"one",title:"대시보드 1",columns:12,widgets:[],home:{order:[],hidden:[]}};
        const editedDoc = {schemaVersion:1,id:"one",title:"복구된 대시보드",columns:12,widgets:[],home:{order:[],hidden:[]}};
        const cat = {widgets:[{id:"ccc.usage",title:"사용량",minimum:[3,2],settings:[],source:{query:"usage"},available:true}],automations:[],projects:[],panels:[]};
        await t.on("dashboardList",{answer:{items:[{id:"one",revision:1,builtin:false,doc:baseDoc}],selected:"one",standard:baseDoc}});
        await t.on("dashboardCatalog",{answer:cat});
        await t.on("dashboardCheck",{answer:{problems:[]}});
        await t.on("dashboardSelect",{answer:{}});
        await t.panel("dashboard",{});
        await t.page.getByRole("button",{name:"코드",exact:true}).click();
        const codeArea = t.page.getByRole("textbox",{name:"대시보드 코드"});
        await codeArea.waitFor();
        await codeArea.fill(JSON.stringify(editedDoc,null,2));
        await t.page.waitForFunction(() => document.querySelector("button.main")?.getAttribute("aria-disabled") === null);

        await t.on("dashboardSave",{failure:{code:"unconfirmed",kind:"unsure",text:"응답 유실"}});
        await t.page.getByRole("button",{name:"변경 검토"}).click();
        const revDlg = t.page.locator("dialog[open]");
        await revDlg.waitFor();
        await revDlg.getByRole("button",{name:"저장",exact:true}).click();
        await revDlg.waitFor({state:"detached"});
        await t.settle();

        // Retry save -> server returns changed with exact editedDoc -> must recover cleanly with 0 conflict dialog and call dashboardSelect!
        await t.on("dashboardList",{answer:{items:[{id:"one",revision:2,builtin:false,doc:editedDoc}],selected:"one",standard:baseDoc}});
        await t.on("dashboardSave",{failure:{code:"changed",kind:"state",details:{revision:2,doc:editedDoc,changes:[]}}});
        await t.page.getByRole("button",{name:"변경 검토"}).click();
        await revDlg.waitFor();
        await revDlg.getByRole("button",{name:"저장",exact:true}).click();
        await revDlg.waitFor({state:"detached"});
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "dashboardSelect" && c.params.id === "one"));
        assert.equal(await t.page.locator("dialog[open]").count(),0,"matched pendingSent document must not open conflict dialog");
    },
    async "Pass 11 home: answering last question in applet tile restores focus to applet tile instead of dropping to BODY (Pass 11 home #1)"(t) {
        const runningRun = {id:"run-q",createdAt:10,status:"running",sessions:[{project:"p",session:"s-app"}]};
        const askNotice = {id:"n-app",revision:1,kind:"question",state:"open",title:"질문",text:"진행할까요?",at:10,feature:"session",session:"s-app",attention:true,answerable:true,reply:false,choices:[{id:"yes",label:"예"}],read:false};
        await begin(t,{
            applets:[applet],
            answers:{
                automationRuns:{runs:[runningRun]},
                inboxList:{notices:[askNotice]},
                inboxAnswer:{},
            },
        });
        const askBtn = t.page.locator(".applet-asks").getByRole("button",{name:"예",exact:true});
        await askBtn.waitFor();
        await askBtn.focus();
        await t.on("inboxList",{answer:{notices:[]}});
        await t.page.keyboard.press("Enter");
        await t.page.locator(".applet-asks").waitFor({state:"hidden"});
        await t.settle();
        const active = await t.page.evaluate(() => ({tag:document.activeElement?.tagName,cls:document.activeElement?.className,inApplet:!!document.activeElement?.closest(".applet")}));
        assert.notEqual(active.tag,"BODY","answering last question inside applet tile must not drop focus to document.body");
        assert.equal(active.inApplet,true,"focus must stay inside the applet tile");
    },
    async "Pass 12 home+dashboard: blocked tile main button avoids var(--main) bg and dashboard blocks 편집 끝내기 during dashboardSave (Pass 12 home #1 & #2)"(t) {
        // home #1: disabled applet renders .tile .ui-button.main[aria-disabled=true] with var(--hover) background (NOT var(--main))!
        await begin(t,{applets:[{...applet,enabled:false}]});
        const runBtn = t.page.locator(".tile .ui-button.main[aria-disabled=true]").first();
        await runBtn.waitFor();
        const colors = await runBtn.evaluate(el => {
            const probe = (v) => { const d = document.createElement("div"); d.style.backgroundColor = `var(${v})`; document.body.append(d); const c = getComputedStyle(d).backgroundColor; d.remove(); return c; };
            return {bg:getComputedStyle(el).backgroundColor,main:probe("--main"),hover:probe("--hover")};
        });
        assert.notEqual(colors.bg,colors.main,"blocked .tile .ui-button.main must not use var(--main) background");
        assert.equal(colors.bg,colors.hover,"blocked .tile .ui-button.main must use var(--hover) background");

        // home #1 hover check: enabled .tile .ui-button.main still shows var(--main-hover) on hover (not overridden by tiles.css specificity)!
        await t.close();
        await begin(t,{applets:[{...applet,enabled:true}]});
        const enabledBtn = t.page.locator(".tile .ui-button.main:not([aria-disabled=true])").first();
        await enabledBtn.waitFor();
        await enabledBtn.hover();
        await t.page.waitForFunction(() => {
            const el = document.querySelector(".tile .ui-button.main:not([aria-disabled=true])");
            if (!el) return false;
            const d = document.createElement("div");
            d.style.backgroundColor = "var(--main-hover)";
            document.body.append(d);
            const expected = getComputedStyle(d).backgroundColor;
            d.remove();
            return getComputedStyle(el).backgroundColor === expected;
        });
        const hoverColors = await enabledBtn.evaluate(el => {
            const probe = (v) => { const d = document.createElement("div"); d.style.backgroundColor = `var(${v})`; document.body.append(d); const c = getComputedStyle(d).backgroundColor; d.remove(); return c; };
            return {bg:getComputedStyle(el).backgroundColor,main:probe("--main"),mainHover:probe("--main-hover")};
        });
        assert.equal(hoverColors.bg,hoverColors.mainHover,"enabled .tile .ui-button.main must preserve var(--main-hover) on hover");

        // home #2: dashboard editor blocks "편집 끝내기" and keeps dirty() === true while dashboardSave is in flight!
        await t.close();
        const baseDoc = {schemaVersion:1,id:"one",title:"대시보드 1",columns:12,widgets:[],home:{order:[],hidden:[]}};
        const editedDoc = {schemaVersion:1,id:"one",title:"바꾼 대시보드",columns:12,widgets:[],home:{order:[],hidden:[]}};
        const cat = {widgets:[{id:"ccc.usage",title:"사용량",minimum:[3,2],settings:[],source:{query:"usage"},available:true}],automations:[],projects:[],panels:[]};
        await t.on("dashboardList",{answer:{items:[{id:"one",revision:1,builtin:false,doc:baseDoc}],selected:"one",standard:baseDoc}});
        await t.on("dashboardCatalog",{answer:cat});
        await t.on("dashboardCheck",{answer:{problems:[]}});
        await t.on("dashboardSave",{held:true});
        await t.on("dashboardSelect",{answer:{}});
        await t.panel("dashboard",{});
        await t.page.getByRole("button",{name:"코드",exact:true}).click();
        const codeArea = t.page.getByRole("textbox",{name:"대시보드 코드"});
        await codeArea.waitFor();
        await codeArea.fill(JSON.stringify(editedDoc,null,2));
        await t.page.waitForFunction(() => document.querySelector("button.main")?.getAttribute("aria-disabled") === null);
        await t.page.getByRole("button",{name:"변경 검토"}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        await dlg.getByRole("button",{name:"저장",exact:true}).click();
        const saveCall = await t.open("dashboardSave");
        await dlg.waitFor({state:"detached"});
        const leaveBtn = t.page.getByRole("button",{name:"편집 끝내기"});
        assert.equal(await leaveBtn.getAttribute("aria-disabled"),"true","편집 끝내기 must be blocked while dashboardSave is in flight");
        await t.agrees(true);
        await leaveBtn.click({force:true});
        await t.settle();
        assert.equal(await codeArea.isVisible(),true,"clicking blocked 편집 끝내기 during save must keep editor open");
        assert.equal(await t.dirty(),true,"dirty() stays true while saving");
        await t.on("dashboardList",{answer:{items:[{id:"one",revision:2,builtin:false,doc:editedDoc}],selected:"one",standard:baseDoc}});
        await t.answer(saveCall.number,{revision:2});
        await t.page.getByRole("button",{name:"편집",exact:true}).waitFor();
    },
    async "Pass 13 home: newHome changed-same-doc recovery, builtin edit dashboardSelect retry, and panel close aborts editApplet/editBoard (Pass 13 home #1-#4)"(t) {
        // #1: newHome retry hitting `changed` with identical doc recovers via kept() without creating a duplicate home!
        await t.page.evaluate(() => { delete document.documentElement.dataset.automation; });
        const existingHome = home("one",{revision:1,doc:doc("one",{widgets:[]})});
        await begin(t,{homes:[existingHome],applets:[]});
        await t.on("dashboardSave",{held:true});
        await t.newHome();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        await dlg.getByLabel("이름").fill("복구 홈");
        await dlg.getByRole("button",{name:"만들기",exact:true}).click();
        const nh1 = await t.open("dashboardSave");
        await t.fail(nh1.number,{code:"unconfirmed",kind:"unsure"});
        await t.settle();
        const savesBeforeRetry = (await t.calls("dashboardSave")).length;
        await t.on("dashboardList",{answer:{items:[existingHome,{id:nh1.params.id,revision:1,builtin:false,doc:nh1.params.doc}],selected:"one"}});
        await dlg.getByRole("button",{name:"만들기",exact:true}).click();
        const nh2 = await t.open("dashboardSave");
        await t.fail(nh2.number,{code:"changed",kind:"state",details:{revision:1,doc:nh2.params.doc,changes:[]}});
        await dlg.waitFor({state:"detached"});
        assert.equal((await t.calls("dashboardSave")).length,savesBeforeRetry + 1,"matching changed error must recover cleanly without creating a second home");

        // #2a (arrange.ts): builtin home save succeeds, dashboardSelect fails -> stays in edit mode -> retry sends ONLY dashboardSelect (0 extra dashboardSave)!
        await t.close();
        const builtinHome = {id:"standard",revision:0,builtin:true,doc:{schemaVersion:1,id:"standard",title:"기본",columns:12,widgets:[],home:{order:[],hidden:[]}}};
        await begin(t,{homes:[builtinHome],applets:[]});
        await t.on("dashboardSave",{answer:{revision:1}});
        await t.on("dashboardSelect",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.edit();
        await t.page.locator(".tiles-editing").waitFor();
        await t.page.locator('[data-hide="notices"]').click();
        await t.page.getByRole("button",{name:"완료",exact:true}).click();
        await t.settle();
        assert.equal(await t.page.locator(".tiles-editing").count(),1,"arrange.ts must stay in edit mode when dashboardSelect fails on builtin home");
        const savesAfterFirst = (await t.calls("dashboardSave")).length;
        const savedDoc = (await t.calls("dashboardSave")).at(-1).params.doc;
        await t.on("dashboardSelect",{answer:{}});
        await t.on("dashboardList",{answer:{items:[{id:savedDoc.id,revision:1,builtin:false,doc:savedDoc}],selected:savedDoc.id}});
        await t.page.getByRole("button",{name:"완료",exact:true}).click();
        await t.page.locator(".tiles-editing").waitFor({state:"detached"});
        assert.equal((await t.calls("dashboardSave")).length,savesAfterFirst,"select-only retry must not send a redundant dashboardSave");
        assert.equal((await t.calls("dashboardSelect")).length,2,"second 완료 must retry dashboardSelect");

        // #2b (edit.ts): builtin home lost save recovers via changed-same-doc AND still sends dashboardSelect before exiting!
        await t.close();
        await t.page.evaluate(() => { document.documentElement.dataset.automation = "off"; });
        await begin(t,{homes:[builtinHome],applets:[]});
        await t.on("dashboardSave",{held:true});
        await t.on("dashboardSelect",{answer:{}});
        await t.edit();
        await t.page.locator(".home-editing").waitFor();
        await t.page.locator('.home-editing .home-tools button[data-hide="todo"]').click();
        await t.page.getByRole("button",{name:"완료",exact:true}).click();
        const es1 = await t.open("dashboardSave");
        const lostBuiltinDoc = es1.params.doc;
        await t.fail(es1.number,{code:"unconfirmed",kind:"unsure"});
        await t.settle();
        await t.on("dashboardList",{answer:{items:[{id:lostBuiltinDoc.id,revision:1,builtin:false,doc:lostBuiltinDoc}],selected:lostBuiltinDoc.id}});
        await t.page.getByRole("button",{name:"완료",exact:true}).click();
        const es2 = await t.open("dashboardSave");
        await t.fail(es2.number,{code:"changed",kind:"state",details:{revision:1,doc:lostBuiltinDoc,changes:[]}});
        await t.page.locator(".home-editing").waitFor({state:"detached"});
        assert.equal((await t.calls("dashboardSelect")).some(c => c.params.id === lostBuiltinDoc.id),true,"builtin edit.ts matched recovery must still call dashboardSelect");

        // #3 & #4: leaving Home closes open editApplet and editBoard dialogs cleanly!
        await t.close();
        await t.page.evaluate(() => { delete document.documentElement.dataset.automation; });
        const appAndBoardDoc = doc("one",{widgets:[
            {id:"wa",type:"ccc.app",rect:[0,0,6,3],settings:{applet:"app"}},
            {id:"wb",type:"ccc.issues",rect:[6,0,6,3],settings:{title:"버그",connection:"c",query:"project = P"}},
        ]});
        await begin(t,{homes:[home("one",{revision:1,doc:appAndBoardDoc})],applets:[applet],answers:{
            projectList:{projects:[{id:"p",name:"가게"}]},
            integrationState:{connections:[{id:"c",name:"Jira",kind:"jira-cloud",token:true,tracks:true}],watches:[]},
            dashboardCatalog:issueCatalog,
        }});
        await t.page.getByRole("button",{name:"요약 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"앱 설정"}).click();
        await t.page.locator("dialog[open]").waitFor();
        await t.close();
        assert.equal(await t.page.locator("dialog[open]").count(),0,"disposing Home must close open editApplet dialog");

        await begin(t,{homes:[home("one",{revision:1,doc:appAndBoardDoc})],applets:[applet],answers:{
            projectList:{projects:[{id:"p",name:"가게"}]},
            integrationState:{connections:[{id:"c",name:"Jira",kind:"jira-cloud",token:true,tracks:true}],watches:[]},
            dashboardCatalog:issueCatalog,
        }});
        await t.page.getByRole("button",{name:"목록 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"목록 설정"}).click();
        await t.page.locator("dialog[open]").waitFor();
        await t.close();
        assert.equal(await t.page.locator("dialog[open]").count(),0,"disposing Home must close open editBoard dialog");
    },
    async "Pass 14 home, applet & dashboard: applet rename updates aria-labels & 320px pair fits; badInput number setting blocks submit; multi-home applet delete cleans remaining homes (Pass 14 #3, #4, #5, #9)"(t) {
        // #5 & #9: editApplet input rename updates sibling aria-labels (종류/고를 값/빼기), and 320px viewport keeps AI select "Claude" unclipped!
        await t.page.setViewportSize({width:320,height:700});
        const appWithInput = {...applet,inputs:[{name:"글",kind:"choice",choices:["a","b"]}]};
        await begin(t,{homes:[home("one")],applets:[appWithInput],answers:{projectList:{projects:[{id:"p",name:"가게"}]}}});
        await t.page.getByRole("button",{name:"요약 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"앱 설정"}).click();
        const appDlg = t.page.locator("dialog[open]");
        await appDlg.waitFor();
        await appDlg.getByLabel("입력칸 이름").fill("브랜치");
        assert.equal(await appDlg.getByRole("combobox",{name:"브랜치 종류"}).count(),1,"renaming input must update kind select aria-label");
        assert.equal(await appDlg.getByRole("textbox",{name:"브랜치 고를 값"}).count(),1,"renaming input must update choices input aria-label");
        assert.equal(await appDlg.getByRole("button",{name:"브랜치 빼기"}).count(),1,"renaming input must update remove button aria-label");
        const claudeClipped = await appDlg.locator(".applet-pair .ui-select .ui-label",{hasText:"Claude"}).evaluate(el => el.scrollWidth > el.clientWidth + 1);
        assert.equal(claudeClipped,false,"320px .applet-pair must not clip 'Claude' select label");
        await t.page.keyboard.press("Escape");
        await appDlg.waitFor({state:"detached"});
        await t.page.setViewportSize({width:1280,height:800});

        // #3: deleting an applet across 3 homes where home 1 throws not-found and home 2 throws offline STILL cleans home 3 and surfaces partial-cleanup notice!
        await t.close();
        await begin(t,{homes:[home("h1"),home("h2"),home("h3")],applets:[applet]});
        await t.on("appletRemove",{answer:{}});
        await t.on("dashboardSave",{held:true});
        const failsBefore = (await t.failures()).length;
        await t.agrees(true);
        await t.page.getByRole("button",{name:"요약 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"앱 삭제"}).click();
        const savedHomes = [];
        for (let i = 0; i < 3; i++) {
            const call = await t.open("dashboardSave");
            savedHomes.push(call.params.id);
            if (call.params.id === "h1") await t.fail(call.number,{code:"not-found",kind:"state"});
            else if (call.params.id === "h2") await t.fail(call.number,{code:"offline",kind:"outside",text:"끊김"});
            else await t.answer(call.number,{revision:2});
        }
        await t.page.waitForFunction(n => globalThis.t.failures.length > n,failsBefore);
        await t.settle();
        assert.ok(savedHomes.includes("h3"),"applet delete must continue cleaning h3 after h1 not-found and h2 failure: " + JSON.stringify(savedHomes));
        assert.match((await t.failures())[failsBefore] ?? "",/앞선 단계/,"must report partial cleanup after earlier appletRemove succeeded");

        // #4: widget-form plugin number setting blocks invalid numeric input ("1e") with inline error instead of silently reverting to undefined!
        await t.close();
        const numWidget = {id:"plg.num",title:"숫자 위젯",minimum:[3,2],settings:[{key:"threshold",title:"기준치",type:"number",default:10}],source:{view:{plugin:"plg",view:"v"}},available:true};
        const numDoc = doc("one",{widgets:[{id:"w-num",type:"plg.num",rect:[0,0,6,3],settings:{threshold:10}}]});
        await begin(t,{homes:[home("one",{doc:numDoc})],applets:[],widgets:[numWidget],answers:{
            projectList:{projects:[{id:"p",name:"가게"}]},
            pluginOpen:{html:"<p>ok</p>",tool:{name:"t"},result:{},state:[],reading:[],revision:"r1",title:"숫자",address:"about:blank"},
        }});
        await t.edit();
        await t.page.locator('.tile-cover button[aria-label*="설정"]').first().click();
        const wDlg = t.page.locator("dialog[open]");
        await wDlg.waitFor();
        const numInput = wDlg.getByLabel("기준치");
        await numInput.click();
        await numInput.selectText();
        await t.page.keyboard.type("1e");
        await wDlg.getByRole("button",{name:"적용",exact:true}).click();
        await wDlg.getByText("유효한 숫자를 입력하세요.").waitFor();
        assert.equal(await wDlg.count(),1,"invalid plugin number setting must block form submit");
        await numInput.fill("25");
        assert.equal(await wDlg.getByText("유효한 숫자를 입력하세요.").count(),0,"typing valid number must clear inline error");
        await wDlg.getByRole("button",{name:"적용",exact:true}).click();
        await wDlg.waitFor({state:"detached"});
    },
    async "Pass 15 home: narrow edit toolbar wraps without overflow, modified arrows ignore tile reorder, and forced-colors styles tiles/ring (Pass 15 home #1-#3)"(t) {
        const custom = home("one",{builtin:false,doc:doc("one",{widgets:[{id:"w1",type:"ccc.app",rect:[0,0,6,3],settings:{applet:"app"}},{id:"w2",type:"ccc.app",rect:[6,0,6,3],settings:{applet:"app"}}],home:{order:["widget:w1","widget:w2"],hidden:[],sizes:{"widget:w1":"small","widget:w2":"small"}}})});
        await t.page.setViewportSize({width:320,height:700});
        await begin(t,{homes:[custom],applets:[applet],answers:{projectList:{projects:[{id:"p",name:"가게"}]}}});
        await t.edit();
        const bar = t.page.locator(".tiles-bar");
        await bar.waitFor();
        const narrowCheck = await bar.evaluate(el => {
            const br = el.getBoundingClientRect();
            const btns = [...el.querySelectorAll("button")].map(b => {
                const r = b.getBoundingClientRect();
                return {text:b.textContent?.trim(),left:r.left,right:r.right};
            });
            return {overflow:el.scrollWidth > el.clientWidth + 1,barLeft:br.left,barRight:br.right,btns};
        });
        assert.equal(narrowCheck.overflow,false,"320px .tiles-bar must wrap without horizontal overflow");
        for (const b of narrowCheck.btns) {
            assert.ok(b.left >= narrowCheck.barLeft - 1 && b.right <= narrowCheck.barRight + 1,`320px toolbar button must fit inside .tiles-bar: ${JSON.stringify(b)} vs [${narrowCheck.barLeft},${narrowCheck.barRight}]`);
        }

        // #1: modified arrows (Alt+ArrowRight, Ctrl+ArrowRight) do NOT reorder tiles; plain ArrowRight DOES reorder!
        await t.page.setViewportSize({width:1280,height:800});
        const orderOf = () => t.page.locator(".tiles-board > .tile").evaluateAll(els => els.map(e => e.getAttribute("data-part")));
        const beforeOrder = await orderOf();
        const firstCover = t.page.locator(".tiles-board > .tile .tile-cover").first();
        await firstCover.focus();
        await t.page.keyboard.press("Alt+ArrowRight");
        await t.page.keyboard.press("Control+ArrowRight");
        assert.deepEqual(await orderOf(),beforeOrder,"Alt/Ctrl+ArrowRight must not reorder tiles");
        await t.page.keyboard.press("ArrowRight");
        assert.notDeepEqual(await orderOf(),beforeOrder,"plain ArrowRight must reorder focused tile");

        // #3 (verified in web/ui/contrast.css): forced-colors renders visible borders/forced-color-adjust on tile, tiles-bar, and tile-sizes!
        await t.page.emulateMedia({forcedColors:"active"});
        try {
            const fc = await t.page.evaluate(() => {
                const tile = document.querySelector(".tile");
                const sizeIcon = document.querySelector(".tile-sizes i");
                const activeSize = document.querySelector(".tile-sizes > button[aria-pressed=true]");
                return {
                    tileBorder:tile ? getComputedStyle(tile).borderTopWidth : "",
                    sizeIconAdjust:sizeIcon ? getComputedStyle(sizeIcon).forcedColorAdjust : "",
                    activeSizeAdjust:activeSize ? getComputedStyle(activeSize).forcedColorAdjust : "",
                };
            });
            assert.equal(fc.tileBorder,"1px","forced-colors .tile must have 1px border from contrast.css");
            assert.equal(fc.sizeIconAdjust,"none","forced-colors .tile-sizes i must set forced-color-adjust:none");
            assert.equal(fc.activeSizeAdjust,"none","forced-colors active .tile-sizes button must set forced-color-adjust:none");
        } finally {
            await t.page.emulateMedia({forcedColors:"none"});
        }
    },
    async "Pass 16 home/assistant: offer enforces 500-char wish limit and cancelled IME preserves default offer text without concatenation (Pass 16 assistant #1 & #2)"(t) {
        const offerEntry = {kind:"offer",id:"off-1",at:1,text:"아침마다 정리해 줘",before:[{at:1,text:"정리해 줘"},{at:2,text:"또 정리해 줘"}]};
        await begin(t,{
            answers:{
                assistantRead:{agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries:[offerEntry],more:false,work:{},rules:{}},
                assistantOffer:{},
            },
        });
        await t.page.locator(".tiles-talk .talk-open").click();
        const offerCard = t.page.locator('.assistant [data-offer="off-1"]');
        await offerCard.waitFor();
        await offerCard.getByRole("button",{name:"고치기"}).click();
        const cardTa = offerCard.locator("textarea");
        await cardTa.waitFor();
        assert.equal(await cardTa.inputValue(),"아침마다 정리해 줘");

        // #2: cancel Korean IME composition (empty compositionend) -> must NOT duplicate or concatenate default text!
        await cardTa.focus();
        await cardTa.evaluate(el => {
            el.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true,data:""}));
            el.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true,data:""}));
        });
        await t.settle();
        assert.equal(await cardTa.inputValue(),"아침마다 정리해 줘","cancelled IME on default offer text must keep default text cleanly");

        // #1: offer textarea enforces maxlength=500 AND unsendable blocks >500-char value (0 assistantOffer), trimming to 500 unblocks and submits assistantOffer!
        const submitBtn = offerCard.getByRole("button",{name:"자동화로 만들기"});
        assert.equal(await cardTa.getAttribute("maxlength"),"500","offer textarea must set maxlength=500");
        await cardTa.evaluate(el => { el.value = "가".repeat(501); el.dispatchEvent(new Event("input",{bubbles:true})); });
        assert.equal(await submitBtn.getAttribute("aria-disabled"),"true","offer textarea >500 chars must block submit");
        await submitBtn.click({force:true});
        await t.settle();
        assert.equal((await t.calls("assistantOffer")).length,0,"over-limit offer must not submit assistantOffer");
        await cardTa.fill("가".repeat(500));
        assert.equal(await submitBtn.getAttribute("aria-disabled"),null,"500-char offer must unblock submit");
        await submitBtn.click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "assistantOffer"));
        assert.equal((await t.calls("assistantOffer")).length,1,"valid 500-char offer submits assistantOffer");
    },
    async "Pass 17 dashboard: code textarea fills height, non-object JSON has no ID error, dirty() flushes code UI, read-only scheme omits aria-description, importHere captures kind, and settings-file deduplicates clicks (Pass 17 dashboard #5-#10)"(t) {
        const dashOne = home("one");
        const dashOneCopy = home("one-copy");
        const layoutDoc = {schemaVersion:1,id:"lay1",title:"기본 배치",root:{tabs:["session"]}};
        const layoutItem = {id:"lay1",revision:1,builtin:false,doc:layoutDoc};
        await t.page.setViewportSize({width:1280,height:900});
        await t.on("dashboardCatalog",{answer:{widgets:[],automations:[],projects:[],panels:[]}});
        await t.on("dashboardList",{answer:"=>asked.kind === 'layout' ? " + JSON.stringify({items:[layoutItem],selected:"lay1",standard:layoutDoc}) + " : " + JSON.stringify({items:[dashOne,dashOneCopy],selected:"one",standard:dashOne.doc})});
        await t.panel("dashboard",{});
        await t.settle();

        // #5, #9, #10: desktop code textarea fills full height (> 50vh=450px, minHeight="" inline, maxHeight="none"), non-object JSON `[]` emits no ID error, and dirty() flushes problem list immediately!
        await t.page.getByRole("button",{name:"코드",exact:true}).click();
        const codeTa = t.page.locator(".dash-code>textarea");
        await codeTa.waitFor();
        const taMetrics = await codeTa.evaluate(el => ({inlineMin:el.style.minHeight,maxH:getComputedStyle(el).maxHeight,h:el.getBoundingClientRect().height}));
        assert.equal(taMetrics.inlineMin,"","code textarea must not keep inline 72px minHeight");
        assert.equal(taMetrics.maxH,"none","code textarea must clear 50vh max-height cap");
        assert.ok(taMetrics.h > 460,"desktop code textarea must fill available panel height beyond 50vh: " + JSON.stringify(taMetrics));

        await codeTa.fill("[]");
        // Immediately invoke dirty() BEFORE 250ms debounce fires!
        assert.equal(await t.dirty(),true);
        const codeSide = await t.page.locator(".dash-code>div").innerText();
        assert.match(codeSide,/중괄호로 시작하는 설정이어야 합니다\./,"dirty() must immediately render code view errors");
        assert.doesNotMatch(codeSide,/ID는 여기서 바꿀 수 없습니다/,"non-object JSON must not report spurious ID mismatch");
        await t.agrees(true);
        await t.page.getByRole("button",{name:"편집 끝내기"}).click();
        await t.settle();

        // #8: read-only layout chips omit editing aria-description; editable chips include it!
        await t.page.getByRole("button",{name:"화면 배치",exact:true}).click();
        const chip = t.page.locator(".dash-chip").first();
        await chip.waitFor();
        assert.equal(await chip.getAttribute("aria-description"),null,"read-only layout chip must not advertise editing shortcuts");
        await t.page.getByRole("button",{name:"편집",exact:true}).click();
        await t.settle();
        assert.match(await chip.getAttribute("aria-description") ?? "",/화살표/,"editable layout chip must carry keyboard shortcut description");
        await t.page.getByRole("button",{name:"편집 끝내기"}).click();
        await t.settle();

        // #6: importHere started on dashboard captures kind even if user switches to layout mid-fetch!
        await t.page.getByRole("button",{name:"대시보드",exact:true}).click();
        await t.settle();
        await t.on("dashboardList",{held:true});
        await t.page.getByRole("button",{name:"더보기"}).click();
        await t.page.getByRole("menuitem",{name:"가져오기"}).click();
        const otherList = await t.open("dashboardList");
        assert.equal(otherList.params.kind,"layout");
        // Switch tab to 화면 배치 while importHere's layout list fetch is in flight!
        await t.page.getByRole("button",{name:"화면 배치",exact:true}).click();
        const reviewDoc = {schemaVersion:1,id:"one",title:"가져온 홈",columns:12,widgets:[]};
        await t.on("settingsReview",{answer:{general:{current:{defaultTool:"claude",inbox:{showRead:false,refreshSeconds:10},usage:{warningPercent:20}},incoming:{}},documents:[{kind:"dashboard",id:"one",exists:true,used:false,revision:1,changes:[{path:"title",kind:"changed",before:"홈 one",after:"가져온 홈"}],problems:[],doc:reviewDoc}]}});
        await t.on("settingsApply",{answer:{written:1,chosen:[]}});
        const chooser = t.page.waitForEvent("filechooser");
        await t.answer(otherList.number,{items:[layoutItem],selected:"lay1",standard:layoutDoc});
        await (await chooser).setFiles({name:"ccc.json",mimeType:"application/json",buffer:Buffer.from("{}")});
        const applyBtn = t.page.getByRole("button",{name:"적용",exact:true});
        await applyBtn.waitFor();
        await applyBtn.click();
        await t.page.locator("dialog").waitFor({state:"detached"});
        const appliedDoc = (await t.calls("settingsApply")).at(-1).params.documents[0].doc;
        assert.equal(appliedDoc.id,"one-copy-2","copying dashboard 'one' when 'one-copy' already exists must yield 'one-copy-2' using captured dashboard IDs even after switching to layout mid-fetch");

        // #7: settings-file import button sets aria-busy and deduplicates double clicks!
        await t.close();
        await t.on("dashboardCatalog",{held:true});
        await t.panel("settings-file",{});
        const beforeCat = (await t.calls("dashboardCatalog")).length;
        const impBtn = t.page.getByRole("button",{name:"파일 가져오기"});
        await impBtn.click();
        await impBtn.click({force:true});
        const catCall = await t.open("dashboardCatalog");
        assert.equal(await impBtn.getAttribute("aria-busy"),"true","settings-file import button must show aria-busy while fetching");
        assert.equal((await t.calls("dashboardCatalog")).length,beforeCat + 1,"settings-file import button must deduplicate concurrent clicks");
        await t.fail(catCall.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.settle();
    },
    async "Pass 17 home, assistant & applet: search aborts/retries on hide/aside, narrow tiles-said stays SR-only, applet focus recovers, and aborted makeApplet closes on failure (Pass 17 W3A)"(t) {
        await t.page.evaluate(() => { delete document.documentElement.dataset.automation; });
        const emojiWork = "w".repeat(79) + "😀" + "tail";
        const homeApp = home("one",{revision:1,doc:doc("one",{widgets:[{id:"w",type:"ccc.app",rect:[0,0,6,3],settings:{applet:"app"}}]})});
        await begin(t,{homes:[homeApp],applets:[applet],answers:{
            assistantRead:{agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},
                entries:[{id:"e-w1",kind:"work",what:"started",at:1,project:"p",session:"s-surr",text:emojiWork}],more:false,work:{"s-surr":{state:"doing",since:1}},rules:{}},
            projectList:{projects:[{id:"p",name:"가게"}]},
            pluginSkills:{skills:[]},
            automationRuns:{runs:[{id:"R1",status:"done",createdAt:100,endedAt:200,sessions:[]},{id:"R2",status:"done",createdAt:50,endedAt:90,sessions:[]}]},
            automationRun:{id:"R1",status:"done",createdAt:100,endedAt:200,sessions:[],steps:[{id:"work",activity:{output:{answer:"결과 R1"}}}]},
        }});

        // tiles.css <=560px: .tiles-said stays visually hidden (1px sr-only), NOT display:none!
        await t.page.setViewportSize({width:480,height:700});
        await t.edit();
        await t.page.locator(".tiles-editing").waitFor();
        const saidStyle = await t.page.locator(".tiles-said").evaluate(el => {
            const cs = getComputedStyle(el);
            return {display:cs.display,width:cs.width};
        });
        assert.notEqual(saidStyle.display,"none","narrow <=560px .tiles-said must remain available to screen readers (not display:none)");
        assert.equal(saidStyle.width,"1px","narrow <=560px .tiles-said must use 1px sr-only clipping");
        await t.page.getByRole("button",{name:"취소",exact:true}).click();
        await t.page.locator(".tiles-editing").waitFor({state:"detached"});
        await t.page.setViewportSize({width:1280,height:800});

        // applet widget.ts: expanded past-run button retains focus recovery when past list hides/empties (not BODY)!
        const tile = t.page.locator('.tile[data-part="widget:w"]');
        await tile.locator('[data-key="expand"]').click();
        const pastBtn = tile.locator(".applet-past button").first();
        await pastBtn.waitFor({state:"visible"});
        await pastBtn.focus();
        await t.on("automationRuns",{answer:{runs:[]}});
        await t.tell("automation.run",{});
        await pastBtn.waitFor({state:"detached"});
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","removing focused past-run item must recover focus off BODY");
        await tile.locator(".tile-close").click();

        // assistant: open conversation -> surrogate-safe work title, search aborts on hide & aside and retries on return!
        await t.page.getByRole("button",{name:"메인 에이전트와 나눈 대화"}).click();
        const logText = await t.page.locator(".assistant .talk-log").innerText();
        assert.ok(logText.includes("w".repeat(79)),"assistant work entry title must render clipped prefix: " + logText);
        assert.equal(logText.isWellFormed(),true,"assistant work entry title clipping must preserve UTF-16 surrogate pairs");
        await t.on("assistantSearch",{held:true});
        await t.page.getByRole("button",{name:"대화에서 찾기"}).click();
        const searchBox = t.page.getByRole("searchbox",{name:"대화에서 찾기"});
        const nextLiveSearch = async () => {
            await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "assistantSearch" && c.open && !c.gone));
            return (await t.calls("assistantSearch")).find(c => c.open && !c.gone);
        };
        await searchBox.fill("검토");
        const s1 = await nextLiveSearch();
        await t.visible(false);
        await t.settle();
        assert.equal((await t.calls("assistantSearch")).find(c => c.number === s1.number)?.gone,true,"hiding panel must abort in-flight assistantSearch");
        await t.visible(true);
        const s2 = await nextLiveSearch();
        assert.notEqual(s2.number,s1.number,"returning visible must start a fresh assistantSearch");
        await t.answer(s2.number,{entries:[{id:"sr1",kind:"answer",at:2,text:"검토 결과 찾음"}],more:false,work:{},rules:{}});
        await t.page.locator(".assistant .talk-log").getByText("검토 결과 찾음").waitFor();

        // setAside(true) while search pending also aborts and retries when returning!
        await searchBox.fill("다시찾기");
        const s3 = await nextLiveSearch();
        await t.page.getByRole("button",{name:"돌아가기"}).click();
        await t.settle();
        assert.equal((await t.calls("assistantSearch")).find(c => c.number === s3.number)?.gone,true,"leaving assistant via setAside must abort in-flight assistantSearch");
        await t.page.getByRole("button",{name:"메인 에이전트와 나눈 대화"}).click();
        const s4 = await nextLiveSearch();
        assert.notEqual(s4.number,s3.number,"returning from aside must start a fresh assistantSearch");
        await t.answer(s4.number,{entries:[{id:"sr2",kind:"answer",at:3,text:"다시찾기 결과"}],more:false,work:{},rules:{}});
        await t.page.locator(".assistant .talk-log").getByText("다시찾기 결과").waitFor();
        await t.page.getByRole("button",{name:"돌아가기"}).click();

        // make.ts: signal aborted while appletSetup is held -> failing appletSetup closes stuck closedby=none dialog and reports error!
        await t.on("appletSetup",{held:true});
        await t.add("앱 만들기");
        const makeDlg = t.page.locator("dialog[open]");
        await makeDlg.waitFor();
        await makeDlg.locator("textarea").fill("매일 요약");
        await makeDlg.getByRole("button",{name:"만들기",exact:true}).click();
        const setupCall = await t.open("appletSetup");
        assert.equal(await makeDlg.getAttribute("closedby"),"none");
        const failsBefore = (await t.failures()).length;
        await t.close();
        await t.fail(setupCall.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.settle();
        assert.equal(await t.page.locator("dialog[open]").count(),0,"aborted makeApplet must close dialog when in-flight appletSetup fails");
        assert.ok((await t.failures()).length > failsBefore,"aborted makeApplet failure must still report via app.failed");
    },
    async "Pass 18 dashboard: second pointer drag cleans up first widget drag, and boolean setting links description via aria-describedby (Pass 18 dashboard #12 & #13)"(t) {
        const dashDoc = {
            schemaVersion:1,id:"d-p18",title:"대시보드 P18",columns:12,
            widgets:[
                {id:"w1",type:"plug.flag",rect:[0,0,6,2],settings:{}},
                {id:"w2",type:"plug.flag",rect:[6,0,6,2],settings:{}},
            ],
            home:{order:["widget:w1","widget:w2"],hidden:[]},
        };
        const cat = {
            widgets:[{
                id:"plug.flag",title:"플래그 위젯",minimum:[3,2],available:true,
                source:{query:"usage"},
                settings:[
                    {key:"auto",type:"boolean",title:"자동 실행",description:"변경 시 자동으로 실행합니다."},
                ],
            }],
            automations:[],projects:[],panels:[],
        };
        await t.on("dashboardList",{answer:{items:[{id:"d-p18",revision:1,builtin:false,doc:dashDoc}],selected:"d-p18",standard:dashDoc}});
        await t.on("dashboardCatalog",{answer:cat});
        await t.on("dashboardCheck",{answer:{problems:[]}});
        await t.on("usageRead",{answer:{accounts:[]}});
        await t.panel("dashboard",{});
        await t.page.getByRole("button",{name:"편집",exact:true}).click();
        await t.page.locator(".dash-edit").waitFor();

        // #12: pointer 1 drags w1 -> pointer 2 presses w2 -> w1 loses .dash-moving and restores initial gridArea!
        const dragResult = await t.page.evaluate(() => {
            const w1 = document.querySelector('.dash-widget[data-id="w1"]');
            const w2 = document.querySelector('.dash-widget[data-id="w2"]');
            const h1 = w1.querySelector("header");
            const h2 = w2.querySelector("header");
            const origArea = w1.style.gridArea;
            const r1 = h1.getBoundingClientRect();
            const r2 = h2.getBoundingClientRect();
            h1.setPointerCapture = () => undefined;
            h2.setPointerCapture = () => undefined;
            h1.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,cancelable:true,button:0,pointerId:1,clientX:r1.left + 10,clientY:r1.top + 10}));
            h1.dispatchEvent(new PointerEvent("pointermove",{bubbles:true,pointerId:1,clientX:r1.left + 260,clientY:r1.top + 220}));
            const duringFirst = {moving:w1.classList.contains("dash-moving"),moved:w1.style.gridArea !== origArea};
            h2.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,cancelable:true,button:0,pointerId:2,clientX:r2.left + 10,clientY:r2.top + 10}));
            const afterSecond = {w1Moving:w1.classList.contains("dash-moving"),w1Restored:w1.style.gridArea === origArea,w2Moving:w2.classList.contains("dash-moving")};
            window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}));
            return {duringFirst,afterSecond,w2AfterEsc:w2.classList.contains("dash-moving")};
        });
        assert.deepEqual(dragResult.duringFirst,{moving:true,moved:true},"first drag must apply .dash-moving and preview new gridArea");
        assert.deepEqual(dragResult.afterSecond,{w1Moving:false,w1Restored:true,w2Moving:true},"second drag must remove .dash-moving and restore w1 gridArea");
        assert.equal(dragResult.w2AfterEsc,false,"Escape must clean up second drag");

        // #13: askWidget links boolean setting description via aria-describedby!
        await t.page.locator('[data-key="settings:w1"]').click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        const descInfo = await dlg.evaluate(box => {
            const sw = box.querySelector('input[type="checkbox"][role="switch"]');
            const id = sw?.getAttribute("aria-describedby") ?? "";
            return {id,text:id ? document.getElementById(id)?.textContent ?? "" : ""};
        });
        assert.ok(descInfo.id.length > 0,"boolean widget setting switch must set aria-describedby when description is present");
        assert.equal(descInfo.text,"변경 시 자동으로 실행합니다.");
        await t.page.keyboard.press("Escape");
        await dlg.waitFor({state:"detached"});
    },
    async "Pass 18 home/assistant/applet: data-aside shows assistant read error, 돌아가기 restores focus to composer, and makeApplet clears sendingNow tip on fail (Pass 18 #14, #15 & #17)"(t) {
        await t.page.evaluate(() => { delete document.documentElement.dataset.automation; });
        const homeApp = home("one",{revision:1,doc:doc("one",{widgets:[{id:"w",type:"ccc.app",rect:[0,0,6,3],settings:{applet:"app"}}]})});
        await begin(t,{homes:[homeApp],applets:[applet],answers:{
            projectList:{projects:[{id:"p",name:"가게"}]},
            pluginSkills:{skills:[]},
            assistantRead:{agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries:[{id:"e1",kind:"answer",at:1,text:"초기 대화"}],more:false,work:{},rules:{}},
        }});

        // #14: open assistant conversation -> click 돌아가기 -> focus moves to composer textarea (NOT BODY)!
        await t.page.getByRole("button",{name:"메인 에이전트와 나눈 대화"}).click();
        const backBtn = t.page.getByRole("button",{name:"돌아가기"});
        await backBtn.waitFor();
        await backBtn.focus();
        await backBtn.click();
        await backBtn.waitFor({state:"hidden"});
        assert.equal(await t.page.evaluate(() => document.activeElement?.tagName === "TEXTAREA" && !!document.activeElement.closest(".assistant .talk-write")),true,"돌아가기 must move focus into assistant composer instead of dropping to BODY");

        // #17: makeApplet pressing Escape during held appletSetup shows sendingNow tip, and rejecting appletSetup hides it immediately!
        await t.on("appletSetup",{held:true});
        await t.add("앱 만들기");
        const makeDlg = t.page.locator("dialog[open]");
        await makeDlg.waitFor();
        await makeDlg.locator("textarea").fill("매일 요약");
        await makeDlg.getByRole("button",{name:"만들기",exact:true}).click();
        const setupCall = await t.open("appletSetup");
        await t.page.keyboard.press("Escape");
        await t.page.locator(".ui-tip:popover-open").getByText("처리가 끝날 때까지 닫을 수 없습니다.").waitFor();
        await t.fail(setupCall.number,{code:"offline",kind:"outside",text:"끊김"});
        await makeDlg.locator(".ui-notice").waitFor();
        assert.equal(await t.page.locator(".ui-tip:popover-open").count(),0,"setSubmitting(false) after failed appletSetup must clear pinned sendingNow tip");
        await t.page.keyboard.press("Escape");
        await makeDlg.waitFor({state:"detached"});

        // #15: in Home data-aside mode, failed initial assistantRead keeps .talk-problem .ui-notice and 다시 읽기 visible!
        await t.close();
        await t.on("assistantRead",{failure:{code:"offline",kind:"outside",text:"연결 끊김"}});
        await t.on("dashboardList",{answer:{items:[homeApp],selected:"one",standard:homeApp.doc}});
        await t.on("dashboardCatalog",{answer:{automations:[],projects:[{id:"p",name:"가게"}],widgets:[{id:"ccc.app",title:"앱",minimum:[4,2],settings:[],source:{applet:true},available:true}],panels:[]}});
        await t.on("appletList",{answer:{applets:[applet]}});
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게"}]}});
        await t.on("inboxList",{answer:{notices:[]}});
        await t.on("taskList",{answer:{tasks:[]}});
        await t.on("automationList",{answer:{rules:[]}});
        await t.on("automationRuns",{answer:{runs:[]}});
        await t.on("boardReviews",{answer:{services:[]}});
        await t.panel("home",{});
        const retryBtn = t.page.locator(".tiles .assistant[data-aside] .talk-problem").getByRole("button",{name:"다시 시도"});
        await retryBtn.waitFor({state:"visible"});
        assert.equal(await retryBtn.isVisible(),true,"failed assistantRead in data-aside mode must keep 다시 시도 visible");
        await t.on("assistantRead",{answer:{agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries:[],more:false,work:{},rules:{}}});
        await retryBtn.click();
        await t.page.locator(".tiles .assistant[data-aside] .talk-problem .ui-notice").waitFor({state:"detached"});
    },
    async "Pass 19 assistant, applet & dashboard: resend clears unsure in search/offline, makeApplet locks form safely, and dashboard guards concurrent review + scheme drag + narrow header CSS (Pass 19 #9, #12, #15-#17)"(t) {
        // #9: assistant resend of unsure user/question/offer in search view clears stale warning even if assistantRead fails offline!
        await t.page.evaluate(() => { delete document.documentElement.dataset.automation; });
        const unsureEntries = [
            {id:"u1",kind:"user",at:1,text:"다시 보낼 부탁",reach:"unsure"},
            {id:"q1",kind:"question",at:2,text:"확인할까요?",choices:[],answer:"예",reach:"unsure"},
            {id:"o1",kind:"offer",at:3,text:"제안",before:[],answer:"yes",reach:"unsure"},
        ];
        await begin(t,{answers:{
            projectList:{projects:[{id:"p1",name:"가게"},{id:"p2",name:"창고"}]},
            pluginSkills:{skills:[]},
            assistantRead:{agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries:unsureEntries,more:false,work:{},rules:{}},
            assistantSearch:{entries:unsureEntries,more:false,work:{},rules:{}},
            assistantSay:{},
            assistantAnswer:{},
            assistantOffer:{},
        }});
        await t.page.getByRole("button",{name:"메인 에이전트와 나눈 대화"}).click();
        const findToggle = t.page.getByRole("button",{name:"대화에서 찾기"});
        await findToggle.click();
        const findBox = t.page.getByRole("searchbox",{name:"대화에서 찾기"});
        await findBox.fill("다시");
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "assistantSearch"));
        await t.page.getByText("전달됐는지 확인하지 못했습니다.").first().waitFor();
        await t.on("assistantRead",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        while (await t.page.locator(".assistant").getByRole("button",{name:"다시 보내기"}).count() > 0) {
            await t.page.locator(".assistant").getByRole("button",{name:"다시 보내기"}).first().click();
            await t.settle();
        }
        assert.equal(await t.page.locator(".assistant").getByText("전달됐는지 확인하지 못했습니다.").count(),0,"confirmed resend must clear stale unsure warning in search results even when assistantRead fails");
        await findToggle.click();
        await t.settle();
        assert.equal(await t.page.locator(".assistant").getByText("전달됐는지 확인하지 못했습니다.").count(),0,"confirmed resend must also clear stale unsure warning in main known log");

        // #12: makeApplet locks words (readOnly), project select (disabled), examples (inert), and skills (inert) during submit without dropping focus to BODY!
        await t.on("appletSetup",{held:true});
        await t.add("앱 만들기");
        const makeDlg = t.page.locator("dialog[open]");
        await makeDlg.waitFor();
        const words = makeDlg.locator("textarea");
        await words.fill("초기 부탁");
        await words.focus();
        await makeDlg.getByRole("button",{name:"만들기",exact:true}).click();
        const setupCall = await t.open("appletSetup");
        const lockState = await makeDlg.evaluate(box => ({
            readOnly:box.querySelector("textarea").readOnly,
            selectDisabled:box.querySelector(".ui-select").disabled,
            samplesInert:box.querySelector(".applet-examples").inert,
            listInert:box.querySelector(".applet-skills").inert,
            activeTag:document.activeElement?.tagName,
        }));
        assert.deepEqual(
            {readOnly:lockState.readOnly,selectDisabled:lockState.selectDisabled,samplesInert:lockState.samplesInert,listInert:lockState.listInert},
            {readOnly:true,selectDisabled:true,samplesInert:true,listInert:true},
            "makeApplet must lock textarea, project select, examples, and skills during submit",
        );
        assert.notEqual(lockState.activeTag,"BODY","locking makeApplet controls on submit must keep focus off BODY");
        await t.fail(setupCall.number,{code:"offline",kind:"outside",text:"끊김"});
        await makeDlg.locator(".ui-notice").waitFor();
        await t.page.keyboard.press("Escape");
        await makeDlg.waitFor({state:"detached"});
        await t.close();

        // #15, #16 & #17: dashboard narrow header CSS, concurrent review() via retry toast, and layout scheme multi-pointer/Escape drag cleanup!
        const dashDoc = {
            schemaVersion:1,id:"d-p19",title:"대시보드 P19",columns:12,
            widgets:[{id:"w1",type:"ccc.usage",rect:[0,0,6,2],settings:{}}],
            home:{order:["widget:w1"],hidden:[]},
        };
        const layoutDoc = {
            schemaVersion:1,id:"l-p19",title:"배치 P19",
            root:{split:"row",children:[{tabs:["session"]},{tabs:["files"]}]},
        };
        const cat = {
            widgets:[{id:"ccc.usage",title:"사용량",minimum:[3,2],available:true,source:{query:"usage"},settings:[]}],
            automations:[],projects:[],panels:[],
        };
        await t.on("dashboardList",{answer:"=>asked.kind==='layout'?{items:[{id:'l-p19',revision:1,builtin:false,doc:" + JSON.stringify(layoutDoc) + "}],selected:'l-p19',standard:" + JSON.stringify(layoutDoc) + "}:{items:[{id:'d-p19',revision:1,builtin:false,doc:" + JSON.stringify(dashDoc) + "}],selected:'d-p19',standard:" + JSON.stringify(dashDoc) + "}"});
        await t.on("dashboardCatalog",{answer:cat});
        await t.on("usageRead",{answer:{accounts:[]}});
        await t.page.setViewportSize({width:500,height:700});
        await t.panel("dashboard",{});
        await t.page.getByRole("button",{name:"편집",exact:true}).click();
        await t.page.locator(".dash-narrow .dash-edit .dash-widget>header").waitFor();

        // #17: narrow edit widget header resets cursor, touch-action, and user-select!
        const hdrStyle = await t.page.locator(".dash-narrow .dash-edit .dash-widget>header").evaluate(el => {
            const cs = getComputedStyle(el);
            return {cursor:cs.cursor,touchAction:cs.touchAction,userSelect:cs.userSelect};
        });
        assert.deepEqual(hdrStyle,{cursor:"default",touchAction:"auto",userSelect:"auto"},"narrow dashboard edit header must not advertise drag grab/touch-action:none");

        // #15: hold dashboardCheck -> trigger review() again bypassing button aria-busy -> reviewing guard blocks overlapping dashboardCheck & stacked dialog!
        await t.page.getByLabel("이름",{exact:true}).fill("고친 대시보드");
        await t.on("dashboardCheck",{held:true});
        const reviewBtn = t.page.getByRole("button",{name:"변경 검토"});
        await reviewBtn.click();
        const checkCall = await t.open("dashboardCheck");
        await reviewBtn.evaluate(b => { b.removeAttribute("aria-busy"); b.click(); });
        await t.settle();
        assert.equal((await t.calls("dashboardCheck")).filter(c => c.open).length,1,"concurrent review() calls must not issue overlapping dashboardCheck");
        await t.answer(checkCall.number,{problems:[]});
        await t.page.locator("dialog[open]").waitFor();
        assert.equal(await t.page.locator("dialog[open]").count(),1,"must open only a single 변경 검토 dialog");
        await t.page.keyboard.press("Escape");
        await t.page.locator("dialog[open]").waitFor({state:"detached"});
        await t.agrees(true);
        await t.page.getByRole("button",{name:"편집 끝내기"}).click();

        // #16: layout scheme multi-pointer drag cleans up first drop target and Escape prevents default + clears drop target!
        await t.page.setViewportSize({width:1280,height:800});
        await t.page.getByRole("button",{name:"화면 배치",exact:true}).click();
        await t.page.getByRole("button",{name:"편집",exact:true}).click();
        await t.page.locator(".dash-scheme .dash-chip").first().waitFor();
        const schemeDrag = await t.page.evaluate(() => {
            const chips = [...document.querySelectorAll(".dash-scheme .dash-chip")];
            const groups = [...document.querySelectorAll(".dash-scheme .dash-group")];
            const r0 = groups[0].getBoundingClientRect();
            const r1 = groups[1].getBoundingClientRect();
            const cap = new Set();
            for (const c of chips) {
                c.setPointerCapture = id => cap.add(id);
                c.releasePointerCapture = id => cap.delete(id);
                c.hasPointerCapture = id => cap.has(id);
            }
            chips[0].dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,cancelable:true,button:0,pointerId:1,clientX:r0.left + 10,clientY:r0.top + 10}));
            chips[0].dispatchEvent(new PointerEvent("pointermove",{bubbles:true,pointerId:1,clientX:r1.left + r1.width / 2,clientY:r1.top + r1.height / 2}));
            const hadDrop1 = groups.some(g => g.dataset.drop !== undefined);
            chips[1].dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,cancelable:true,button:0,pointerId:2,clientX:r1.left + 10,clientY:r1.top + 10}));
            const cap1AfterSecond = cap.has(1);
            chips[1].dispatchEvent(new PointerEvent("pointermove",{bubbles:true,pointerId:2,clientX:r0.left + r0.width / 2,clientY:r0.top + r0.height / 2}));
            const esc = new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true});
            window.dispatchEvent(esc);
            return {hadDrop1,cap1AfterSecond,escPrevented:esc.defaultPrevented,cap2AfterEsc:cap.has(2),dropAfterEsc:groups.some(g => g.dataset.drop !== undefined)};
        });
        assert.deepEqual(schemeDrag,{hadDrop1:true,cap1AfterSecond:false,escPrevented:true,cap2AfterEsc:false,dropAfterEsc:false},"scheme drag must cancel first pointer on second drag and Escape must preventDefault + release capture + clear drop highlight");
    },
    async "Pass 20 assistant, applet & dashboard: unsure retry stays across poll, large applet recovers focus on form->now, layout defers scheme disposal mid-drag, disabled chip resets CSS, and live widget removal keeps focus off BODY (Pass 20 #11, #12, #15, #22-#25)"(t) {
        // #11, #12 & #15: Home with large applet tile + assistant unsure retry + stale search reconciliation!
        await t.page.evaluate(() => { delete document.documentElement.dataset.automation; });
        // #15: Start medium so "다시" is visible -> click "다시" (data-view="form", .applet-last visible) -> switch tile to large -> focus .applet-last -> running run arrives switching form->now hiding .applet-last while .applet-form stays visible -> focus moves to .applet-now (NOT BODY)!
        const medDoc = doc("one",{
            widgets:[{id:"wa",type:"ccc.app",rect:[0,0,6,3],settings:{applet:"app"}}],
            home:{order:["widget:wa"],hidden:[],sizes:{"widget:wa":"medium"}},
        });
        await begin(t,{
            homes:[home("one",{revision:1,doc:medDoc})],
            applets:[applet],
            answers:{
                automationRuns:{runs:[{id:"r1",createdAt:10,endedAt:20,status:"done",sessions:[]}]},
                automationRun:{id:"r1",createdAt:10,endedAt:20,status:"done",sessions:[],event:{},steps:[{activity:{output:{answer:"끝남"}}}]},
                assistantRead:{agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries:[{id:"u1",kind:"user",at:1,text:"다시 시도할 말",reach:"unsure"}],more:false,work:{},rules:{}},
            },
        });
        await t.on("assistantSay",{failure:{code:"runtime-missing",kind:"state",text:"Claude 없음"}});

        const tile = t.page.locator('.tile[data-part="widget:wa"]');
        await tile.getByRole("button",{name:"다시",exact:true}).click();
        await tile.evaluate(el => { el.dataset.size = "large"; });
        const lastBtn = tile.locator(".applet-last");
        await lastBtn.waitFor({state:"visible"});
        await lastBtn.focus();
        await t.on("automationRuns",{answer:{runs:[{id:"r2",createdAt:30,status:"running",sessions:[]}]}});
        await t.tell("automation.run",{});
        await lastBtn.waitFor({state:"hidden"});
        const focusAfterSwitch = await t.page.evaluate(() => ({tag:document.activeElement?.tagName,inNow:!!document.activeElement?.closest(".applet-now")}));
        assert.notEqual(focusAfterSwitch.tag,"BODY","hiding focused .applet-last on large tile form->now must not drop focus to BODY");
        assert.equal(focusAfterSwitch.inNow,true,"focus must land inside .applet-now");

        // #11 & #12: Assistant retry fails on unsure user entry -> poll keeps failure notice; then server marks read while search is held -> stale search keeps read!
        await t.page.getByRole("button",{name:"메인 에이전트와 나눈 대화"}).click();
        await t.page.locator(".assistant").getByRole("button",{name:"다시 보내기"}).click();
        await t.page.locator(".assistant").getByText(/보내지 못했습니다/).waitFor();
        await t.tell("assistant.changed",{});
        await t.settle();
        assert.equal(await t.page.locator(".assistant").getByText(/보내지 못했습니다/).count(),1,"poll must not erase retry failure reason on unsure user message");

        await t.on("assistantSearch",{held:true});
        await t.page.getByRole("button",{name:"대화에서 찾기"}).click();
        await t.page.getByRole("searchbox",{name:"대화에서 찾기"}).fill("다시");
        const staleSearch = await t.open("assistantSearch");
        await t.on("assistantRead",{answer:{agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries:[{id:"u1",kind:"user",at:1,text:"다시 시도할 말",reach:"read"}],more:false,work:{},rules:{}}});
        await t.tell("assistant.changed",{});
        await t.settle();
        await t.answer(staleSearch.number,{entries:[{id:"u1",kind:"user",at:1,text:"다시 시도할 말",reach:"unsure"}],work:{},rules:{},more:false});
        await t.settle();
        assert.equal(await t.page.locator(".assistant").getByText(/전달됐는지 확인하지 못했습니다/).count(),0,"stale search response must not regress read entry back to unsure");

        // #22, #24 & #25: Dashboard panel layout scheme deferral mid-drag, disabled chip CSS, and live widget removal focus recovery!
        await t.close();
        const dLive = {
            schemaVersion:1,id:"d-p20",title:"대시보드 P20",columns:12,
            widgets:[
                {id:"w1",type:"ccc.usage",rect:[0,0,6,2],settings:{}},
                {id:"w2",type:"ccc.usage",rect:[6,0,6,2],settings:{}},
            ],
            home:{order:["widget:w1","widget:w2"],hidden:[]},
        };
        const layoutDoc = {schemaVersion:1,id:"l-p20",title:"배치 P20",root:{tabs:["session"]}};
        const cat = (panels) => ({widgets:[{id:"ccc.usage",title:"사용량",minimum:[3,2],available:true,source:{query:"usage"},settings:[]}],automations:[],projects:[],panels});
        await t.on("dashboardList",{answer:"=>asked.kind==='layout'?{items:[{id:'l-p20',revision:1,builtin:false,doc:" + JSON.stringify(layoutDoc) + "}],selected:'l-p20',standard:" + JSON.stringify(layoutDoc) + "}:{items:[{id:'d-p20',revision:1,builtin:false,doc:" + JSON.stringify(dLive) + "}],selected:'d-p20',standard:" + JSON.stringify(dLive) + "}"});
        await t.on("dashboardCatalog",{answer:cat([{id:"session",title:"세션 초기"}])});
        await t.on("usageRead",{answer:{accounts:[]}});
        await t.panel("dashboard",{});

        // #24: Focus inside live widget w1 -> remove w1 via dashboard.changed -> focus stays off BODY!
        await t.page.locator('.dash-widget[data-id="w1"]').waitFor();
        await t.page.evaluate(() => {
            const w1 = document.querySelector('.dash-widget[data-id="w1"]');
            const btn = document.createElement("button");
            btn.textContent = "임시";
            w1.append(btn);
            btn.focus();
        });
        const dOne = {...dLive,widgets:[dLive.widgets[1]]};
        await t.on("dashboardList",{answer:"=>asked.kind==='layout'?{items:[{id:'l-p20',revision:1,builtin:false,doc:" + JSON.stringify(layoutDoc) + "}],selected:'l-p20',standard:" + JSON.stringify(layoutDoc) + "}:{items:[{id:'d-p20',revision:2,builtin:false,doc:" + JSON.stringify(dOne) + "}],selected:'d-p20',standard:" + JSON.stringify(dOne) + "}"});
        await t.tell("dashboard.changed",{});
        await t.page.locator('.dash-widget[data-id="w1"]').waitFor({state:"detached"});
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","removing focused widget in live dashboard grid must keep focus off BODY");

        // #25: View-mode layout chip is disabled -> computed touch-action:auto and user-select:auto!
        await t.page.getByRole("button",{name:"화면 배치",exact:true}).click();
        const disabledChip = t.page.locator(".dash-chip:disabled").first();
        await disabledChip.waitFor();
        const chipCss = await disabledChip.evaluate(el => {
            const cs = getComputedStyle(el);
            return {touchAction:cs.touchAction,userSelect:cs.userSelect,cursor:cs.cursor};
        });
        assert.deepEqual(chipCss,{touchAction:"auto",userSelect:"auto",cursor:"default"},".dash-chip:disabled must reset touch-action and user-select");

        // #22: Edit layout -> hold pointerdown on chip -> plugin.changed updates catalog.panels -> scheme stays alive mid-press, rebuilds after mouse.up()!
        await t.page.getByRole("button",{name:"편집",exact:true}).click();
        const editChip = t.page.locator(".dash-scheme .dash-chip").first();
        await editChip.waitFor();
        await editChip.evaluate(el => { el.closest(".dash-scheme").dataset.sameScheme = "1"; });
        const box = await editChip.boundingBox();
        await t.page.mouse.move(box.x + box.width / 2,box.y + box.height / 2);
        await t.page.mouse.down();
        await t.on("dashboardCatalog",{answer:cat([{id:"session",title:"세션 갱신"}])});
        await t.tell("plugin.changed",{});
        await t.settle();
        assert.equal(await t.page.locator('.dash-scheme[data-same-scheme="1"]').count(),1,"catalog.panels update must defer scheme disposal while pointer is pressed");
        await t.page.mouse.up();
        await t.page.locator(".dash-scheme").getByText("세션 갱신").waitFor();
    },
    async "Pass 21 home/assistant/applet/dashboard: open focuses .talk-write composer over log textarea, editApplet labels optional checkbox, and review blocks mid-check code edits (Pass 21 #30, #35, #36)"(t) {
        // #35: Assistant has an open question textarea inside .talk-log -> opening conversation from Home must focus .talk-write textarea!
        await begin(t,{answers:{
            assistantRead:{agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:1,answers:0},
                entries:[{id:"q-p21",at:1,kind:"question",text:"어디서 일할까요?"}],more:false,work:{},rules:{}},
        }});
        await t.page.locator(".talk-open").click();
        await t.settle();
        const focusedInWrite = await t.page.evaluate(() => !!document.activeElement?.closest(".talk-write") && document.activeElement?.tagName === "TEXTAREA");
        assert.equal(focusedInWrite,true,"opening main assistant on Home must focus .talk-write textarea, not a question textarea inside .talk-log");
        await t.page.getByRole("button",{name:"돌아가기"}).click();
        await t.settle();

        // #30: Open applet edit dialog -> optional checkbox has accessible label synced with input name!
        await t.page.getByRole("button",{name:"요약 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"앱 설정"}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        const optBox = dlg.locator('input[type="checkbox"]').first();
        assert.equal(await optBox.getAttribute("aria-label"),"글 비워 둘 수 있음");
        await dlg.getByLabel("입력칸 이름").first().fill("문서");
        assert.equal(await optBox.getAttribute("aria-label"),"문서 비워 둘 수 있음");
        await dlg.getByRole("button",{name:"취소"}).click();
        await t.settle();

        // #36: Dashboard code review -> editing code while dashboardCheck is in flight must reject stale review without opening dialog!
        const dDoc = {schemaVersion:1,id:"d-p21",title:"대시 P21",columns:12,widgets:[]};
        await t.on("dashboardList",{answer:{items:[{id:"d-p21",revision:1,builtin:false,doc:dDoc}],selected:"d-p21",standard:dDoc}});
        await t.on("dashboardCatalog",{answer:{widgets:[],automations:[],projects:[],panels:[]}});
        await t.on("dashboardCheck",{held:true});
        await t.panel("dashboard",{});
        await t.settle();
        await t.page.getByRole("button",{name:"코드",exact:true}).click();
        const codeTa = t.page.getByLabel("대시보드 코드");
        await codeTa.fill(JSON.stringify({...dDoc,title:"수정 1"},null,2));
        await t.page.getByRole("button",{name:"변경 검토",exact:true}).click();
        const checkCall = await t.open("dashboardCheck");
        await codeTa.fill(JSON.stringify({...dDoc,title:"수정 2"},null,2));
        await t.answer(checkCall.number,{problems:[]});
        await t.settle();
        assert.equal(await t.page.locator("dialog[open]").count(),0,"mid-check code edit must abort review dialog");
        assert.equal((await t.calls("dashboardSave")).length,0,"mid-check code edit must not trigger dashboardSave");
    },
    async "Pass 22 applet & dashboard: header strong truncates, missing startingRun shows 다시 escape, pluginSkills retries, conflict mine sends V1, and external graph node is non-interactive (Pass 22)"(t) {
        // Applet #1, #2, #3 on Home
        await begin(t,{answers:{
            projectList:{projects:[{id:"p",name:"가게"}]},
            pluginSkills:{failure:{code:"offline",kind:"outside",text:"스킬 목록 실패"}},
            appletRun:{run:"run-missing-p22"},
            automationRuns:{runs:[]},
        }});
        // Applet #2: Submit applet on medium tile where startingRun is absent from automationRuns -> shows "시작하는 중" AND escape button "다시"!
        const appTile = t.page.locator('.tile[data-part="widget:w"]');
        await appTile.locator("textarea,input").first().fill("내용");
        await appTile.getByRole("button",{name:"실행"}).click();
        await appTile.getByText("시작하는 중").waitFor();
        const againBtn = appTile.locator('.applet-foot [data-key="again"]');
        await againBtn.waitFor({state:"visible"});
        await againBtn.click();
        await appTile.locator('.applet[data-view="form"]').waitFor();

        // Applet #1: Long 60-char name in editApplet preview dialog truncates inside 24px header!
        await appTile.getByRole("button",{name:"요약 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"앱 설정"}).click();
        const editDlg = t.page.locator("dialog[open]");
        await editDlg.waitFor();
        await editDlg.getByLabel("이름",{exact:true}).fill("가".repeat(60));
        const picInfo = await editDlg.locator(".applet-picture").evaluate(pic => {
            pic.style.width = "240px";
            const hdr = pic.querySelector("header");
            const strong = hdr.querySelector("strong");
            const cs = getComputedStyle(strong);
            return {h:hdr.getBoundingClientRect().height,overflow:cs.overflow,ellipsis:cs.textOverflow,nowrap:cs.whiteSpace,clipped:strong.scrollWidth > strong.clientWidth};
        });
        assert.ok(picInfo.h <= 26,"applet-picture header must stay 24px tall, got " + picInfo.h);
        assert.equal(picInfo.overflow,"hidden");
        assert.equal(picInfo.ellipsis,"ellipsis");
        assert.equal(picInfo.nowrap,"nowrap");
        assert.equal(picInfo.clipped,true);
        await editDlg.getByRole("button",{name:"취소"}).click();
        await editDlg.waitFor({state:"detached"});

        // Applet #3: makeApplet pluginSkills failure shows 다시 시도 and retries into callable skills!
        await t.on("pluginSkills",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.add("앱 만들기");
        const makeDlg = t.page.locator("dialog[open]");
        await makeDlg.waitFor();
        const skillsRetry = makeDlg.locator(".applet-skills").getByRole("button",{name:"다시 시도"});
        await skillsRetry.waitFor();
        await t.on("pluginSkills",{answer:{skills:[{plugin:"kit",skill:"sum",command:"/sum",description:"재시도 스킬",callable:true}]}});
        await skillsRetry.click();
        await makeDlg.locator(".applet-skills").getByText("재시도 스킬").waitFor();
        await makeDlg.getByRole("button",{name:"취소"}).click();
        await makeDlg.waitFor({state:"detached"});

        // Dash #1 & #4: External graph node is non-interactive; conflict "내 내용으로 저장" sends reviewed V1, not mid-save V2!
        await t.close();
        const gDoc = {schemaVersion:1,id:"d-p22",title:"원본",columns:12,widgets:[{id:"wg",type:"ccc.graph",rect:[0,0,6,4]}]};
        await t.on("dashboardList",{answer:{items:[{id:"d-p22",revision:1,builtin:false,doc:gDoc}],selected:"d-p22",standard:gDoc}});
        await t.on("dashboardCatalog",{answer:{widgets:[{id:"ccc.graph",title:"관계",minimum:[4,3],settings:[],source:{query:"graph"},available:true}],automations:[],projects:[{id:"p1",name:"가게"}],panels:[]}});
        await t.on("dashboardQuery",{answer:{sessions:[
            {id:"s-loc",project:"p1",title:"내 세션",runtime:"claude",state:"running",completed:false,external:false},
            {id:"s-ext",project:"p1",title:"외부 세션",runtime:"claude",state:"running",completed:false,external:true},
        ],checkouts:[],edges:[]}});
        await t.on("dashboardCheck",{answer:{problems:[]}});
        await t.on("dashboardSave",{held:true});
        await t.on("dashboardSelect",{answer:{}});
        await t.panel("dashboard",{});
        await t.page.locator('.node[data-id="s-loc"]').waitFor();
        const nodeAttrs = await t.page.evaluate(() => {
            const loc = document.querySelector('.node[data-id="s-loc"]');
            const ext = document.querySelector('.node[data-id="s-ext"]');
            return {
                locRole:loc?.getAttribute("role"),locTab:loc?.getAttribute("tabindex"),locPressed:loc?.getAttribute("aria-pressed"),
                extRole:ext?.getAttribute("role"),extTab:ext?.getAttribute("tabindex"),extPressed:ext?.getAttribute("aria-pressed"),
                extCursor:ext ? getComputedStyle(ext).cursor : "",
            };
        });
        assert.deepEqual(nodeAttrs,{locRole:"button",locTab:"0",locPressed:null,extRole:null,extTab:null,extPressed:null,extCursor:"default"});

        // Dash #1: Edit title to V1 -> review & confirm save (held) -> edit to V2 -> reject changed -> click "내 내용으로 저장" -> must send V1!
        await t.page.getByRole("button",{name:"코드",exact:true}).click();
        const codeTa = t.page.getByLabel("대시보드 코드");
        await codeTa.fill(JSON.stringify({...gDoc,title:"V1"},null,2));
        await t.page.getByRole("button",{name:"변경 검토",exact:true}).click();
        const revDlg = t.page.locator("dialog[open]");
        await revDlg.waitFor();
        await revDlg.getByRole("button",{name:"저장",exact:true}).click();
        const save1 = await t.open("dashboardSave");
        assert.equal(save1.params.doc.title,"V1");
        await codeTa.fill(JSON.stringify({...gDoc,title:"V2"},null,2));
        await t.fail(save1.number,{code:"changed",kind:"state",details:{revision:2,doc:{...gDoc,title:"다른 사람"},changes:[]}});
        const confDlg = t.page.locator("dialog[open]");
        await confDlg.waitFor();
        await confDlg.getByRole("button",{name:"내 내용으로 저장"}).click();
        const save2 = await t.open("dashboardSave");
        assert.equal(save2.params.doc.title,"V1","conflict mine retry must send reviewed V1, not unreviewed mid-save V2");
        await t.answer(save2.number,{revision:3});
        await t.settle();
        assert.ok((await codeTa.inputValue()).includes('"V2"'),"mid-save V2 edit must remain in code editor");
    },
    async "Pass 23 home/applet/dashboard: 320px applet examples wrap, automation-off hide assistant resets talking & fixed tools hide grip, actionButton keeps requestId across rebuild, and pluginView setScope keeps focus off BODY (Pass 23)"(t) {
        // Applet #4: At 320px viewport, .applet-examples buttons wrap inside .ui-dialog without clipping!
        const origSize = t.page.viewportSize();
        try {
            await t.page.setViewportSize({width:320,height:700});
            await begin(t,{answers:{projectList:{projects:[{id:"p",name:"가게"}]},pluginSkills:{skills:[]}}});
            await t.add("앱 만들기");
            const makeDlg = t.page.locator("dialog[open]");
            await makeDlg.waitFor();
            const wrapInfo = await makeDlg.evaluate(dlg => {
                const dr = dlg.getBoundingClientRect();
                const btns = [...dlg.querySelectorAll(".applet-examples>.ui-button")];
                return btns.map(b => {
                    const r = b.getBoundingClientRect(), cs = getComputedStyle(b);
                    return {ws:cs.whiteSpace,overflow:b.scrollWidth > b.clientWidth + 1,rightOver:r.right > dr.right + 1};
                });
            });
            assert.ok(wrapInfo.length >= 3);
            for (const b of wrapInfo) {
                assert.equal(b.ws,"normal","example button must allow wrapping");
                assert.equal(b.overflow,false,"example button text must not overflow horizontally at 320px");
                assert.equal(b.rightOver,false,"example button must stay inside dialog bounds at 320px");
            }
            await makeDlg.getByRole("button",{name:"취소"}).click();
            await makeDlg.waitFor({state:"detached"});
            if (origSize) await t.page.setViewportSize(origSize);

            // Home #1, #2 & #4: automation="off" Home with main="work" -> talking + hide assistant resets talking & keeps focus off BODY; edit mode sets data-fixed hiding grip with cursor:default & touch-action:auto!
            await t.close();
            await t.page.evaluate(() => { document.documentElement.dataset.automation = "off"; });
            const workDoc = doc("h-off",{widgets:[],home:{main:"work",order:["todo","notices"],hidden:[]}});
            await begin(t,{homes:[home("h-off",{revision:1,doc:workDoc})],applets:[]});
            await t.page.locator(".talk-open").click();
            await t.settle();
            assert.equal(await t.page.locator('[data-part="work"]').evaluate(el => el.hidden),true,"work part should hide while talking");
            await t.page.locator('[data-part="assistant"] textarea').first().focus();
            await t.on("dashboardList",{answer:{items:[home("h-off",{revision:2,doc:{...workDoc,home:{main:"work",order:["todo","notices"],hidden:["assistant"]}}})],selected:"h-off"}});
            await t.tell("dashboard.changed",{});
            await t.page.waitForFunction(() => {
                const w = document.querySelector('[data-part="work"]');
                const a = document.querySelector('[data-part="assistant"]');
                return w && !w.hidden && a && a.hidden;
            });
            assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","hiding assistant while talking must recover focus off BODY");

            // Home #4: Enter edit mode on automation-off home -> fixed parts have data-fixed, display:none grip, cursor:default, touch-action:auto!
            await t.edit();
            await t.page.locator(".home-editing").waitFor();
            const fixedInfo = await t.page.evaluate(() => {
                const workTools = document.querySelector('[data-part="work"] .home-tools');
                const todoTools = document.querySelector('[data-part="todo"] .home-tools');
                const wcs = getComputedStyle(workTools);
                const wgrip = getComputedStyle(workTools.querySelector(".home-grip"));
                const tcs = getComputedStyle(todoTools);
                return {
                    workFixed:workTools.hasAttribute("data-fixed"),
                    workCursor:wcs.cursor,
                    workTouch:wcs.touchAction,
                    workGripDisplay:wgrip.display,
                    todoFixed:todoTools.hasAttribute("data-fixed"),
                    todoCursor:tcs.cursor,
                };
            });
            assert.equal(fixedInfo.workFixed,true,"center work part must have data-fixed");
            assert.equal(fixedInfo.workCursor,"default");
            assert.equal(fixedInfo.workTouch,"auto");
            assert.equal(fixedInfo.workGripDisplay,"none");
            assert.equal(fixedInfo.todoFixed,false,"movable todo part must not have data-fixed");
            assert.equal(fixedInfo.todoCursor,"grab");
            await t.page.getByRole("button",{name:"취소",exact:true}).click();
            await t.settle();

            // Dash #1 & #2: actionButton preserves uncertain status + requestId across widget rebuild; pluginView setScope keeps focus off BODY!
            await t.close();
            await t.page.evaluate(() => { delete document.documentElement.dataset.automation; });
            const actDoc = {schemaVersion:1,id:"d-p23",title:"대시 P23",columns:12,widgets:[
                {id:"wa",type:"ccc.action",rect:[0,0,4,2],automationId:"a1"},
                {id:"wp",type:"plug.view",rect:[4,0,4,3],settings:{}},
            ]};
            const makeCat = title => ({
                widgets:[
                    {id:"ccc.action",title:"실행",minimum:[3,2],settings:[],source:{automation:true},available:true},
                    {id:"plug.view",title:"뷰",plugin:"notes",minimum:[3,2],settings:[],source:{view:"main"},available:true},
                ],
                automations:[{id:"a1",title,enabled:true}],
                projects:[{id:"p1",name:"가게"},{id:"p2",name:"창고"}],
                panels:[],
            });
            await t.on("dashboardList",{answer:{items:[{id:"d-p23",revision:1,builtin:false,doc:actDoc}],selected:"d-p23",standard:actDoc}});
            await t.on("dashboardCatalog",{answer:makeCat("빌드 v1")});
            await t.on("dashboardStart",{failure:{code:"unconfirmed",kind:"unsure",text:"확인 안 됨"}});
            await t.on("pluginList",{answer:{plugins:[]}});
            await t.panel("dashboard",{});
            await t.page.getByRole("button",{name:"빌드 v1",exact:true}).click();
            await t.page.getByText("다시 누르면 같은 실행을 요청합니다.").waitFor();
            const firstReqId = (await t.calls("dashboardStart"))[0].params.requestId;

            // Rename automation via automation.rules -> actionButton rebuilds -> keeps uncertain text and reuses exact requestId!
            await t.on("dashboardCatalog",{answer:makeCat("빌드 v2")});
            await t.tell("automation.rules",{});
            const rebuiltBtn = t.page.getByRole("button",{name:"빌드 v2",exact:true});
            await rebuiltBtn.waitFor();
            assert.equal(await t.page.getByText("다시 누르면 같은 실행을 요청합니다.").count(),1,"rebuilt actionButton must keep uncertain-status text");
            await t.on("dashboardStart",{answer:{run:"r-ok"}});
            await rebuiltBtn.click();
            await t.page.waitForFunction(() => globalThis.t.calls.filter(c => c.action === "dashboardStart").length >= 2);
            const secondReqId = (await t.calls("dashboardStart"))[1].params.requestId;
            assert.equal(secondReqId,firstReqId,"rebuilt actionButton retry must send identical requestId");

            // Dash #2: pluginView on Home (with configure -> "프로젝트 고르기") setScope flip from focused hint to root must NOT drop focus to BODY!
            await t.close();
            await begin(t,{
                homes:[home("h-pv",{doc:doc("h-pv",{widgets:[{id:"wp",type:"plug.view",rect:[0,0,6,3],settings:{}}]})})],
                applets:[],
                answers:{dashboardCatalog:makeCat("빌드 v2"),pluginList:{plugins:[]}},
            });
            const pickProjBtn = t.page.getByRole("button",{name:"프로젝트 고르기"});
            await pickProjBtn.waitFor();
            await pickProjBtn.focus();
            await t.scope({project:"p1"});
            await t.settle();
            assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","pluginView setScope hiding focused hint must keep focus off BODY");
        } finally {
            if (origSize) await t.page.setViewportSize(origSize);
            await t.page.evaluate(() => { delete document.documentElement.dataset.automation; });
        }
    },
    async "Pass 24 assistant & dashboard: search 200-char limit, bare-URL delimiter exclusion + IPv6, scrolled-up retry keeps scrollTop, and leaving edit suppresses stale dashboardCheck toast (Pass 24)"(t) {
        const longEntries = [
            {id:"u-old",kind:"user",at:1,text:"옛 질문",reach:"unsure"},
            ...Array.from({length:25},(_,i) => ({id:"a-" + i,kind:"answer",at:i + 2,text:`답변 ${i + 1}\n\n`.repeat(3) + (i === 24 ? "[참고: https://example.com/docs] {https://example.com/b} http://[::1]:8080/ok" : "본문")})),
        ];
        await begin(t,{
            homes:[home("h-p24",{doc:doc("h-p24",{widgets:[]})})],
            applets:[],
            answers:{assistantRead:{agreed:true,status:{state:"idle"},working:0,seen:"a-24",missed:{done:0,attention:0,questions:0,answers:0},entries:longEntries,more:false,work:{},rules:{}}},
        });
        await t.page.locator(".talk-open").click();
        await t.settle();

        // Asst #3: Bare-URL links exclude closing ] and } while preserving IPv6 [::1]!
        const hrefs = await t.page.locator(".talk-log a").evaluateAll(els => els.map(a => a.getAttribute("href")));
        assert.deepEqual(hrefs,["https://example.com/docs","https://example.com/b","http://[::1]:8080/ok"]);

        // Asst #1: Search input enforces maxlength=200!
        await t.page.getByRole("button",{name:"대화에서 찾기"}).click();
        const searchIn = t.page.locator(".talk-search input");
        assert.equal(await searchIn.getAttribute("maxlength"),"200");
        await t.page.getByRole("button",{name:"대화에서 찾기"}).click();

        // Asst #2: Scroll up to older unsure message and retry -> scrollTop stays near top (not jumped to bottom)!
        const log = t.page.locator(".talk-log");
        await log.evaluate(el => { el.scrollTop = 0; });
        await t.on("assistantSay",{held:true});
        await t.page.getByRole("button",{name:"다시 보내기"}).first().click();
        await t.settle();
        const scrollInfo = await log.evaluate(el => ({top:el.scrollTop,max:el.scrollHeight - el.clientHeight}));
        assert.ok(scrollInfo.max > 100,"conversation log should be scrollable");
        assert.ok(scrollInfo.top < scrollInfo.max / 2,`retrying older unsure message must not snap scrollTop to bottom: ${JSON.stringify(scrollInfo)}`);

        // Dash #2: Leaving dashboard edit mode while dashboardCheck is in flight suppresses stale failure toast!
        await t.close();
        const dDoc = {schemaVersion:1,id:"d-p24",title:"대시 P24",columns:12,widgets:[]};
        await t.on("dashboardList",{answer:{items:[{id:"d-p24",revision:1,builtin:false,doc:dDoc}],selected:"d-p24",standard:dDoc}});
        await t.on("dashboardCatalog",{answer:{widgets:[],automations:[],projects:[],panels:[]}});
        await t.on("dashboardCheck",{held:true});
        await t.panel("dashboard",{});
        await t.page.getByRole("button",{name:"편집",exact:true}).click();
        await t.page.getByRole("textbox",{name:"이름"}).fill("대시 P24 수정");
        await t.page.getByRole("button",{name:"변경 검토",exact:true}).click();
        const chk = await t.open("dashboardCheck");
        const failsBefore = (await t.failures()).length;
        await t.agrees(true);
        await t.page.getByRole("button",{name:"편집 끝내기",exact:true}).click();
        await t.page.getByRole("button",{name:"편집",exact:true}).waitFor();
        await t.fail(chk.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.settle();
        assert.equal((await t.failures()).length,failsBefore,"leaving edit mode must suppress stale dashboardCheck failure toast");
    },
    async "Pass 25 applet & dashboard: appletRun trims 8000-char padded value and leaving dashboard edit aborts check so next edit review works immediately (Pass 25)"(t) {
        // Applet #1: 8000-char value with surrounding spaces submits trimmed value and clears draft!
        await begin(t,{homes:[home("one")],applets:[applet]});
        await t.on("appletRun",{answer:{run:"r-trim"}});
        const ta = t.page.locator(".applet-form textarea").first();
        await ta.waitFor();
        await ta.fill("  " + "가".repeat(8000) + "  ");
        await t.page.locator(".applet-form button[type=submit]").first().click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "appletRun"));
        const sentVal = (await t.calls("appletRun"))[0].params.values["글"];
        assert.equal(sentVal,"가".repeat(8000),"appletRun must send trimmed value");

        // Dash #1: Leave edit while dashboardCheck #1 is held -> re-enter edit -> click 변경 검토 -> #2 fires immediately and opens review dialog!
        await t.close();
        const dDoc = {schemaVersion:1,id:"d-p25",title:"대시 P25",columns:12,widgets:[]};
        await t.on("dashboardList",{answer:{items:[{id:"d-p25",revision:1,builtin:false,doc:dDoc}],selected:"d-p25",standard:dDoc}});
        await t.on("dashboardCatalog",{answer:{widgets:[],automations:[],projects:[],panels:[]}});
        await t.on("dashboardCheck",{held:true});
        await t.panel("dashboard",{});
        await t.page.getByRole("button",{name:"편집",exact:true}).click();
        await t.page.getByRole("textbox",{name:"이름"}).fill("수정 1");
        await t.page.getByRole("button",{name:"변경 검토",exact:true}).click();
        const chk1 = await t.open("dashboardCheck");
        await t.agrees(true);
        await t.page.getByRole("button",{name:"편집 끝내기",exact:true}).click();
        await t.page.getByRole("button",{name:"편집",exact:true}).waitFor();

        await t.on("dashboardCheck",{answer:{problems:[]}});
        await t.page.getByRole("button",{name:"편집",exact:true}).click();
        await t.page.getByRole("textbox",{name:"이름"}).fill("수정 2");
        await t.page.getByRole("button",{name:"변경 검토",exact:true}).click();
        await t.page.locator("dialog[open]",{hasText:"변경 검토"}).waitFor();
        await t.fail(chk1.number,{code:"offline",kind:"outside",text:"끊김"});
    },
};
