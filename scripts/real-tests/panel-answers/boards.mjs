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
};
