import { strict as assert } from "node:assert";

const text = {type:"string"};
const operations = [{id:"session.delegate",title:"AI에게 맡기기",effect:"write",input:{type:"object",properties:{prompt:{...text,title:"맡길 작업"},runtime:text,environment:text},required:["prompt"]},output:{type:"object",properties:{answer:{...text,title:"답변"}}}},
    {id:"delay",title:"기다리기",effect:"read",input:{type:"object",properties:{minutes:{type:"integer",title:"분"}}},output:{}},
    {id:"inbox.notify",title:"CCC 알림",effect:"write",input:{type:"object",properties:{text:{...text,title:"내용"}}},output:{}}];
const catalog = {operations,events:[],codeError:null,triggers:[{id:"schedule",title:"정한 시각",output:{}},{id:"manual",title:"직접",output:{}}]};
const definition = {trigger:{type:"manual",settings:{}},limit:3,steps:[{id:"wait",type:"delay",title:"잠깐 쉬기",input:{minutes:5}}]};
const rule = (more = {}) => ({id:"r",name:"아침 정리",enabled:true,active:1,revision:3,problems:[],unread:[],versions:[],reviewed:[],since:0,project:"p",definition,...more});
const line = (more = {}) => ({id:"r",name:"아침 정리",enabled:true,active:1,changed:false,open:0,failed:0,project:"p",...more});
const readings = {automationCatalog:catalog,pluginAutomations:{automations:[]},accountList:{accounts:[],profiles:[]},pageOptions:{defaultTool:"claude"},projectList:{projects:[]},
    integrationState:{connections:[],mapping:{solutions:[]}},environmentList:{effective:{environment:"local"}},automationChoices:{checkouts:[],repositories:[],profiles:[],accounts:[]},automationRuns:{runs:[]}};
async function begin(t,{rules = [line()],read = rule(),scope = {automation:"r"},projects = [{id:"p",name:"가게"},{id:"q",name:"창고"}],answers = {}} = {}) {
    const all = {...readings,automationList:{rules},automationRead:read,projectList:{projects},...answers};
    for (const [action,answer] of Object.entries(all)) await t.on(action,{answer});
    await t.panel("automation",scope);
    await t.settle();
}
const name = t => t.page.getByRole("textbox",{name:"자동화 이름"});
const changed = async t => { await t.tell("automation.rules"); await t.page.waitForTimeout(350); await t.settle(); };

export const parts = {
    async "the menus open at once while a block is open, and what was open is saved with the choice"(t) {
        await begin(t);
        await t.on("automationSave",{answer:rule({revision:4})});
        await t.page.getByRole("button",{name:/^잠깐 쉬기/}).first().click();
        await t.page.getByRole("spinbutton",{name:"분"}).fill("7");
        await t.page.getByRole("button",{name:"블록 추가"}).first().click();
        await t.page.getByRole("menuitem",{name:/AI에게 맡기기/}).click();
        await t.settle();
        const [{params}] = (await t.calls("automationSave")).slice(-1);
        assert.deepEqual(params.draft?.steps?.length ?? params.definition?.steps?.length,2,JSON.stringify(params));
        assert.equal((params.draft ?? params.definition).steps[0].input.minutes,7);
        await t.page.getByRole("button",{name:"잠깐 쉬기 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"복제"}).waitFor();
    },
    async "a project that is archived is not all projects, and all of them can be chosen instead"(t) {
        await begin(t,{read:rule({project:"gone"}),rules:[line({project:"gone"})]});
        await t.page.getByRole("button",{name:/^맡길 AI와 프로젝트: .*보관했거나 없는 프로젝트/}).click();
        const field = t.page.getByRole("combobox",{name:"프로젝트"});
        assert.match(await field.textContent(),/보관했거나 없는 프로젝트/);
        await field.click();
        await t.page.getByRole("option",{name:"모든 프로젝트"}).click();
        await t.page.getByRole("button",{name:/^맡길 AI와 프로젝트: .*모든 프로젝트/}).waitFor();
    },
    async "a rule that CCC stopped shows it, and can still be saved"(t) {
        await begin(t);
        await t.on("automationRead",{answer:rule({revision:4,enabled:false})});
        await t.on("automationSave",{answer:rule({revision:5,enabled:false,name:"저녁 정리"})});
        await name(t).fill("저녁 정리");
        await changed(t);
        await t.page.getByText("꺼짐",{exact:true}).waitFor();
        assert.equal(await name(t).inputValue(),"저녁 정리");
        await t.page.getByRole("button",{name:"잠깐 쉬기 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"복제"}).click();
        await t.settle();
        assert.equal((await t.calls("automationSave"))[0].params.revision,4);
    },
    async "a rule that somebody else changed is shown as it is now, or asked about if the user has changes"(t) {
        await begin(t);
        await t.on("automationRead",{answer:rule({revision:4,name:"남이 고침"})});
        await changed(t);
        assert.equal(await name(t).inputValue(),"남이 고침");
        await name(t).fill("내 이름");
        await t.on("automationRead",{answer:rule({revision:5,name:"또 고침"})});
        await changed(t);
        assert.equal(await name(t).inputValue(),"내 이름");
        await t.on("automationSave",{answer:rule({revision:6,name:"내 이름"})});
        await t.page.getByRole("button",{name:"내 내용으로 저장"}).click();
        await t.settle();
        const [{params}] = await t.calls("automationSave");
        assert.deepEqual([params.revision,params.name],[5,"내 이름"]);
        assert.equal(await t.page.getByText("다른 곳에서 이 자동화를 바꿨습니다").count(),0);
    },
    async "a block that changes while an earlier one is being saved is saved after it"(t) {
        await begin(t);
        await t.on("automationSave",{held:true});
        const copy = async () => { await t.page.getByRole("button",{name:"잠깐 쉬기 메뉴"}).first().click(); await t.page.getByRole("menuitem",{name:"복제"}).click(); };
        await copy();
        const first = await t.open("automationSave");
        await copy();
        assert.equal(await t.page.getByText(/앞선 요청이 끝난 뒤/).count(),0);
        await t.answer(first.number,rule({revision:4}));
        const second = await t.open("automationSave");
        assert.equal((second.params.draft ?? second.params.definition).steps.length,3);
        assert.equal(second.params.revision,4);
    },
    async "while an agent makes an automation, the list is one press away"(t) {
        await begin(t,{scope:{create:true},answers:{automationSetup:{session:"s"},automationSetupState:{state:"running"}}});
        await t.page.getByRole("textbox",{name:"무엇을 자동으로 할까요?"}).fill("가게 일을 매일 정리해 줘");
        await t.page.getByRole("button",{name:"만들기",exact:true}).click();
        await t.page.getByRole("button",{name:"← 자동화 목록"}).click();
        await t.page.getByRole("button",{name:/아침 정리/}).waitFor();
    },
    async "the same sentence is the same request when the answer was lost and the user went back to it"(t) {
        await begin(t,{scope:{create:true}});
        await t.on("automationSetup",{failure:{code:"unconfirmed",kind:"unsure"}});
        const press = async () => { await t.page.getByRole("button",{name:"만들기",exact:true}).click(); await t.settle(); }, field = t.page.getByRole("textbox",{name:"무엇을 자동으로 할까요?"});
        await field.fill("가게 프로젝트의 일을 매일 정리해 줘");
        await press();
        await t.page.getByRole("button",{name:"문장 고치기"}).click();
        await press();
        await t.page.getByRole("button",{name:"문장 고치기"}).click();
        await field.fill("가게 프로젝트의 일을 매주 정리해 줘");
        await press();
        const [first,again,other] = (await t.calls("automationSetup")).map(c => c.params.requestId);
        assert.ok(first);
        assert.equal(first,again);
        assert.notEqual(again,other);
    },
    async "what is written for a new automation stays when the first reading fails"(t) {
        for (const [action,answer] of Object.entries(readings)) await t.on(action,{answer});
        await t.on("automationList",{held:true});
        await t.panel("automation",{create:true});
        const field = t.page.getByRole("textbox",{name:"무엇을 자동으로 할까요?"});
        await field.fill("매일 정리");
        await t.fail((await t.open("automationList")).number,{});
        await t.settle();
        assert.equal(await field.inputValue(),"매일 정리");
        await t.page.getByText("지금은 할 수 없습니다").waitFor();
    },
    async "choosing the project of the blocks frees the button to turn it on"(t) {
        const work = {...definition,trigger:{type:"schedule",settings:{zone:"UTC",time:"09:00",days:[1],missed:"once"}},steps:[{id:"do",type:"session.delegate",input:{prompt:"정리",runtime:"claude",environment:"docker"}}]};
        await begin(t,{read:rule({project:undefined,enabled:false,definition:work}),rules:[line({project:undefined,enabled:false})]});
        const on = t.page.getByRole("button",{name:"켜기",exact:true});
        assert.equal(await on.getAttribute("aria-disabled"),"true");
        await t.on("automationChoices",{answer:{checkouts:[],repositories:[],accounts:[],profiles:[{id:"default",label:"기본"},{id:"work",label:"회사"}]}});
        await t.page.getByRole("button",{name:/^맡길 AI와 프로젝트/}).click();
        await t.page.getByRole("combobox",{name:"프로젝트"}).click();
        await t.page.getByRole("option",{name:"가게"}).click();
        await t.page.getByRole("combobox",{name:"계정(프로필)"}).waitFor();
        assert.notEqual(await on.getAttribute("aria-disabled"),"true");
    },
    async "a word that is also the name of another project starts nothing before the user has said which one"(t) {
        await begin(t,{scope:{create:true,project:"p"},projects:[{id:"p",name:"가게"},{id:"q",name:"테스트"}],answers:{automationSetup:{session:"s"},automationSetupState:{state:"running"}}});
        await t.page.getByRole("textbox",{name:"무엇을 자동으로 할까요?"}).fill("매일 9시에 테스트까지 돌려 줘");
        await t.page.getByRole("button",{name:"만들기",exact:true}).click();
        await t.page.getByText("어느 프로젝트의 일인가요?").waitFor();
        assert.equal((await t.calls("automationSetup")).length,0);
        await t.page.getByRole("button",{name:"계속",exact:true}).click();
        assert.equal((await t.calls("automationSetup"))[0].params.project,"p","the one that is open is offered first");
    },
    async "a list to compare with stays a list when one more word is written into it"(t) {
        const steps = [{...definition.steps[0],when:[{value:"{{project}}",is:"one-of",to:["bug","feature"]}]}];
        await begin(t,{read:rule({definition:{...definition,steps}})});
        await t.on("automationSave",{answer:"=>({...asked,id:'r',revision:4})"});
        await t.page.getByRole("button",{name:"고급",exact:true}).click();
        await t.page.getByRole("tab",{name:"화면 편집"}).click();
        const field = t.page.getByRole("textbox",{name:"기준 값"});
        assert.equal(await field.inputValue(),"bug, feature");
        await field.fill("bug, feature, task");
        await t.page.getByRole("button",{name:"저장",exact:true}).click();
        const {params} = await t.open("automationSave").catch(async () => (await t.calls("automationSave")).at(-1));
        assert.deepEqual((params.draft ?? params.definition ?? JSON.parse(params.source)).steps[0].when[0].to,["bug","feature","task"]);
    },
};
