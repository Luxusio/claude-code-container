import { strict as assert } from "node:assert";

const list = {id:"w",type:"ccc.issues",rect:[0,0,6,5],automationId:"r",settings:{connection:"c",connectionName:"Jira",query:"project = A"}};
const doc = {schemaVersion:1,id:"one",title:"홈",columns:12,widgets:[list],home:{order:[],hidden:[]}};
/** The editor of a home with one list of issues in it. */
async function begin(t,{issues = [],projects = [{id:"p",name:"가게"}],connections = [{id:"c",name:"Jira",kind:"jira-cloud",token:true,tracks:true}]} = {}) {
    const answers = {dashboardList:{items:[{id:"one",revision:1,builtin:false,doc}],selected:"one",standard:{...doc,id:"standard"}},appletList:{applets:[]},
        dashboardCatalog:{automations:[{id:"r",title:"개발",enabled:true}],projects:projects.map(({id,name}) => ({id,name})),widgets:[{id:"ccc.issues",title:"이슈",minimum:[4,2],settings:[],source:{query:"issues"},available:true}]},
        projectList:{projects},integrationState:{connections,watches:[]},boardIssues:{connection:"c",more:false,issues},
        boardProgress:{progress:Object.fromEntries(issues.flatMap(i => i.progress ? [[i.key,i.progress]] : []))}};
    for (const [action,answer] of Object.entries(answers)) await t.on(action,{answer});
    await t.panel("dashboard",{});
    await t.settle();
}

export const parts = {
    async "the folder of a session without a project is no choice for the work on an issue"(t) {
        await begin(t,{projects:[{id:"p",name:"가게"},{id:"l",name:"20261228-1",loose:true},{id:"q",name:"창고"}]});
        await t.page.getByRole("button",{name:"목록 설정"}).click();
        await t.page.getByRole("combobox",{name:/개발 시작/}).click();
        await t.page.getByRole("option",{name:"Claude로 개발 시작"}).click();
        await t.page.getByRole("combobox",{name:"프로젝트"}).click();
        assert.deepEqual(await t.page.getByRole("option").allInnerTexts(),["가게","창고"]);
    },
    async "a form without words for the agent shows the field that is missing them"(t) {
        await begin(t);
        await t.page.getByRole("button",{name:"목록 설정"}).click();
        await t.page.getByRole("combobox",{name:/개발 시작/}).click();
        await t.page.getByRole("option",{name:"Claude로 개발 시작"}).click();
        const more = t.page.getByText("에이전트에게 보낼 말",{exact:true}), words = t.page.getByRole("textbox",{name:"첫 메시지"});
        await more.click();
        await words.fill("");
        await more.click();
        await t.page.getByRole("button",{name:"저장",exact:true}).click();
        await t.page.getByText("에이전트에게 보낼 말을 입력하세요.").waitFor();
        assert.ok(await words.evaluate(e => e === document.activeElement));
    },
    async "an issue whose work begins or stops keeps the focus"(t) {
        const issue = n => ({key:"A-" + n,title:"이슈 " + n,status:"To Do",url:"https://j.example/A-" + n});
        await begin(t,{issues:[issue(1),issue(2)]});
        const at = () => t.page.evaluate(() => document.activeElement.closest(".ui-row")?.querySelector("[data-issue]").dataset.issue);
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
        assert.equal(await at(),"A-2");
    },
    async "a connection without its token is not told as one that does not exist"(t) {
        const other = {id:"d",name:"다른",kind:"github",token:true,tracks:true};
        await begin(t,{connections:[{id:"c",name:"Jira",kind:"jira-cloud",token:false,tracks:true},other]});
        await t.page.getByText("‘Jira’ 연결에 저장한 토큰이 없습니다.").waitFor();
        await t.on("integrationState",{answer:{connections:[other],watches:[]}});
        await t.tell("integration.changed");
        await t.page.getByText("‘Jira’ 연결이 이 컴퓨터에 없습니다.").waitFor();
    },
};
