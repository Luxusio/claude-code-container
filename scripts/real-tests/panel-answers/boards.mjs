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
};
