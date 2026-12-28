import { strict as assert } from "node:assert";

const applet = {id:"app",name:"요약",icon:"spark",project:"p",runtime:"claude",work:{task:"요약해 줘"},inputs:[{name:"글",kind:"long"}],rule:"r-app",revision:1,enabled:true};
const doc = (id,more = {}) => ({schemaVersion:1,id,title:"홈 " + id,columns:12,widgets:[{id:"w",type:"ccc.app",rect:[0,0,6,3],settings:{applet:"app"}}],home:{order:[],hidden:[]},...more});
const home = (id,more = {}) => ({id,revision:1,builtin:false,doc:doc(id),...more});
const rule = {id:"r",name:"아침 정리",enabled:true,trigger:"schedule",active:1,changed:false,open:0,failed:0};
const catalog = projects => ({widgets:[],automations:[],projects});
async function begin(t,{homes = [home("one")],applets = [applet],held = false} = {}) {
    const answers = {dashboardList:{items:homes,selected:homes[0].id},appletList:{applets},dashboardCatalog:catalog([]),assistantRead:{agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries:[],more:false,work:{},rules:{}},
        projectList:{projects:[]},inboxList:{notices:[]},dashboardQuery:{rows:[]},automationRuns:{runs:[]},taskList:{tasks:[]},automationList:{rules:[rule]},boardReviews:{services:[]}};
    for (const [action,answer] of Object.entries(answers)) await t.on(action,{answer});
    if (held) await t.on("dashboardCatalog",{held});
    // It is ready only when it has read everything.
    const opened = t.panel("home",{});
    if (!held) await opened;
    await t.settle();
}

export const parts = {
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
    async "an app that is deleted leaves every home"(t) {
        await begin(t,{homes:[home("one"),home("two")]});
        await t.on("dashboardSave",{answer:{}});
        await t.on("appletRemove",{answer:{}});
        await t.page.getByRole("button",{name:"요약 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"앱 삭제"}).click();
        await t.settle();
        assert.deepEqual((await t.calls("dashboardSave")).map(c => [c.params.id,c.params.doc.widgets.length]),[["one",0],["two",0]]);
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
    async "the wish to arrange the page waits until the page is there"(t) {
        await begin(t,{held:true});
        await t.edit();
        // It is read once more when the homes are known.
        await t.on("dashboardCatalog",{answer:catalog([])});
        await t.answer((await t.open("dashboardCatalog")).number,catalog([]));
        await t.page.getByRole("button",{name:"완료",exact:true}).waitFor();
    },
};
