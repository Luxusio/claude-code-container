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
        await t.on("automationRename",{answer:rule({revision:5,enabled:false,name:"저녁 정리"})});
        await t.on("automationSave",{answer:rule({revision:6,enabled:false,name:"저녁 정리"})});
        await name(t).fill("저녁 정리");
        await changed(t);
        await t.page.getByText("꺼짐",{exact:true}).waitFor();
        assert.equal(await name(t).inputValue(),"저녁 정리");
        await t.page.getByRole("button",{name:"잠깐 쉬기 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"복제"}).click();
        await t.settle();
        assert.equal((await t.calls("automationRename"))[0].params.revision,4);
        assert.equal((await t.calls("automationSave"))[0].params.revision,5);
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
    async "what is wrong with the whole automation stands under its start while every block is closed"(t) {
        await begin(t,{read:rule({problems:[{text:"요일을 하나 이상 선택하세요."}]})});
        await t.page.getByText("요일을 하나 이상 선택하세요.").waitFor();
    },
    async "the keyboard keeps its place when a block goes away, a form changes and the rule is switched off"(t) {
        const days = {type:"schedule",settings:{zone:"UTC",time:"09:00",days:[1],missed:"once"}}, steps = [...definition.steps,{...definition.steps[0],id:"other",title:"또 쉬기"}];
        await begin(t,{read:rule({definition:{...definition,trigger:days,steps}})});
        await t.on("automationSave",{answer:"=>({...asked,id:'r',revision:4,enabled:true,active:1,problems:[],unread:[],definition:asked.draft})"});
        const {page} = t, at = () => page.evaluate(() => { const e = document.activeElement; return e === document.body ? "" : e.getAttribute("aria-label") ?? (e.labels?.[0] ?? e).textContent; });
        await page.getByRole("button",{name:"잠깐 쉬기 메뉴"}).click();
        await page.getByRole("menuitem",{name:"지우기"}).click();
        await t.settle();
        assert.equal(await at(),"무엇을","the next block is not in use now");
        await page.locator('[data-block="when"] .auto-face').click();
        await page.getByRole("combobox",{name:"주기"}).click();
        await page.getByRole("option",{name:"일정한 간격"}).click();
        assert.equal(await at(),"주기");
        await page.getByRole("spinbutton",{name:"간격(분)"}).fill("");
        assert.match(await page.locator('[data-block="when"] .auto-face').innerText(),/간격을 적으세요/);
        await page.getByRole("button",{name:"확인"}).click();
        await t.settle();
        await t.on("automationEnable",{answer:rule({revision:5,enabled:false})});
        await page.getByRole("switch",{name:"켜짐"}).press("Space");
        await page.getByText("꺼짐",{exact:true}).waitFor();
        await t.settle();
        assert.match(await at(),/^자동화 ‘.*’, 꺼짐$/,"Enter again does not turn it on");
        await page.getByRole("button",{name:"고급",exact:true}).press("Enter");
        await t.settle();
        assert.equal(await at(),"화면 편집");
    },
    async "the keyboard keeps its place in the dialog of a condition, and an old complaint goes with the change"(t) {
        await begin(t,{answers:{automationCatalog:{...catalog,triggers:[{id:"manual",title:"직접",output:{type:"object",properties:{word:{...text,title:"낱말"}}}}]}}});
        const {page} = t, dialog = page.getByRole("dialog"), focused = () => page.evaluate(() => document.activeElement.getAttribute("aria-label"));
        await page.locator('[data-block="when"] .auto-face').click();
        await page.getByRole("button",{name:"조건 추가"}).click();
        await dialog.getByRole("button",{name:"확인"}).click();
        await dialog.getByText("비교할 기준을 적으세요.").waitFor();
        await dialog.getByRole("combobox",{name:"어떠하면"}).click();
        await page.getByRole("option",{name:"값이 없으면"}).click();
        assert.equal(await focused(),"어떠하면");
        assert.equal(await dialog.getByText("비교할 기준을 적으세요.").count(),0);
    },
    async "a condition for the start offers the values of the start that was just chosen"(t) {
        const triggers = [{id:"manual",title:"직접",output:{}},{id:"mail/new",title:"새 편지",output:{type:"object",properties:{subject:{...text,title:"제목"}}}}];
        await begin(t,{answers:{automationCatalog:{...catalog,triggers}}});
        const {page} = t, dialog = page.getByRole("dialog"), ask = () => page.getByRole("button",{name:"조건 추가"}).click();
        await page.locator('[data-block="when"] .auto-face').click();
        await ask();
        await dialog.getByText("이렇게 시작할 때는 비교할 값이 없습니다.").waitFor();
        await dialog.getByRole("button",{name:"취소"}).click();
        await page.getByRole("combobox",{name:"시작 조건"}).click();
        await page.getByRole("option",{name:"새 편지"}).click();
        await ask();
        assert.match(await dialog.getByRole("combobox",{name:"무엇이"}).innerText(),/제목/);
    },
    async "another name is saved when the field is left, and nobody is asked about it on the way out"(t) {
        await begin(t);
        await t.on("automationRename",{held:true});
        await name(t).fill("저녁 정리");
        const back = t.page.getByRole("button",{name:"← 자동화 목록"});
        await back.click();
        const {number,params} = await t.open("automationRename");
        assert.deepEqual(params,{rule:"r",revision:3,name:"저녁 정리"});
        assert.equal(await back.getAttribute("aria-busy"),"true","the button says that it waits");
        await t.answer(number,rule({revision:4,name:"저녁 정리"}));
        await t.page.getByText("전체 실행 기록").waitFor();
        assert.deepEqual((await t.said()).filter(s => s.startsWith("?")),[]);
    },
    async "a rule that was deleted elsewhere says so, and another name is not sent to it any more"(t) {
        await begin(t);
        await t.on("automationRead",{failure:{code:"not-found"}});
        await t.on("automationList",{answer:{rules:[]}});
        await changed(t);
        await t.page.getByText("다른 곳에서 이 자동화를 삭제했습니다").waitFor();
        await name(t).fill("저녁 정리");
        await name(t).press("Tab");
        await t.settle();
        assert.equal((await t.calls("automationRename")).length,0);
        await t.page.getByRole("button",{name:"자동화 목록 보기"}).click();
        await t.page.getByText("아직 자동화가 없습니다.").first().waitFor();
    },
    async "the keyboard goes along into an automation and back to its line in the list"(t) {
        await begin(t,{scope:{}});
        const {page} = t, at = () => page.evaluate(() => document.activeElement.textContent);
        await page.getByRole("button",{name:/아침 정리/}).press("Enter");
        await page.locator("[data-block]").first().waitFor();
        await t.settle();
        assert.match(await at(),/← 자동화 목록/);
        assert.equal(await page.evaluate(() => document.activeElement.tagName),"HEADER");
        await page.keyboard.press("Tab");
        await page.keyboard.press("Enter");
        await page.getByText("전체 실행 기록").waitFor();
        assert.match(await at(),/아침 정리/);
    },
    async "leaving the name saves the name alone, not what is half done in a block, and nothing of a new automation"(t) {
        await begin(t);
        await t.on("automationRename",{answer:rule({revision:4,name:"저녁 정리"})});
        await t.page.getByRole("button",{name:/^잠깐 쉬기/}).first().click();
        await t.page.getByRole("spinbutton",{name:"분"}).fill("7");
        await name(t).fill("저녁 정리");
        await name(t).press("Tab");
        await t.settle();
        assert.deepEqual((await t.calls("automationRename")).map(c => c.params),[{rule:"r",revision:3,name:"저녁 정리"}]);
        assert.equal((await t.calls("automationSave")).length,0);
        assert.equal(await t.page.getByRole("spinbutton",{name:"분"}).inputValue(),"7");
        await t.on("automationSave",{answer:"=>({...asked,id:'r',revision:5,enabled:true,active:1,problems:[],unread:[],definition:asked.draft})"});
        await t.page.getByRole("button",{name:"확인",exact:true}).click();
        await t.settle();
        const [{params}] = await t.calls("automationSave");
        assert.deepEqual([params.revision,params.name,params.draft.steps[0].input.minutes],[4,"저녁 정리",7]);
    },
    async "a new automation is not made by leaving its name"(t) {
        await begin(t,{scope:{create:true}});
        await t.page.getByRole("button",{name:"빈 자동화로 직접 만들기"}).click();
        await name(t).fill("저녁 정리");
        await name(t).press("Tab");
        await t.settle();
        assert.deepEqual([...await t.calls("automationCreate"),...await t.calls("automationSave"),...await t.calls("automationRename")],[]);
    },
    async "a press counts also when the answer for the name comes while the button is down"(t) {
        await begin(t);
        const {page} = t, press = async (what,revision) => {
            await t.on("automationRename",{held:true});
            await name(t).fill("이름 " + revision);
            const {x,y,width,height} = await what.boundingBox();
            await page.mouse.move(x + width / 2,y + height / 2);
            await page.mouse.down();
            const {number} = await t.open("automationRename");
            await t.answer(number,rule({revision,name:"이름 " + revision,enabled:revision === 4}));
            await t.settle();
            await page.mouse.up();
            await t.settle();
        };
        await t.on("automationEnable",{answer:rule({revision:5,enabled:false})});
        await press(page.getByRole("switch",{name:"켜짐"}).locator("xpath=.."),4);
        assert.deepEqual((await t.calls("automationEnable")).map(c => c.params),[{rule:"r",enabled:false}]);
        await t.on("automationRead",{answer:rule({revision:6,name:"이름 6",enabled:false})});
        await t.on("automationActivate",{answer:rule({revision:7,name:"이름 6"})});
        await press(page.getByRole("button",{name:"켜기",exact:true}),6);
        assert.equal((await t.calls("automationActivate")).length,1);
        await press(page.getByRole("button",{name:"← 자동화 목록"}),8);
        await page.getByText("전체 실행 기록").waitFor();
    },
    async "a second Enter never does another thing: a question of the next step, the opposite, the next step or value"(t) {
        const wait = id => ({state:"waiting",attempts:[],input:{},wait:{id,reason:"approval",question:id + "?",fixed:true,choices:[{id:"yes",label:"승인"},{id:"no",label:"거절"}]}});
        const run = more => ({id:"x",rule:"r",name:"아침 정리",version:1,createdAt:1,event:{type:"manual",data:{}},status:"approval",
            steps:[{id:"a",type:"approve",title:"첫 질문",activity:wait("a1")},{id:"b",type:"approve",title:"다음 질문",activity:wait("b1")}],...more});
        const done = {state:"done",attempts:[],input:{}};
        await begin(t,{scope:{run:"x"},answers:{automationRun:run(),automationAnswer:{result:"ok"},automationPause:{}}});
        const {page} = t, at = () => page.evaluate(() => document.activeElement.textContent), twice = async button => { await button.press("Enter"); await t.settle(); await page.keyboard.press("Enter"); await t.settle(); };
        const next = run(); next.steps[0].activity = done;
        await page.getByRole("button",{name:"승인"}).first().waitFor();
        await t.on("automationRun",{answer:next});
        await twice(page.getByRole("button",{name:"승인"}).first());
        assert.deepEqual((await t.calls("automationAnswer")).map(c => c.params.wait),["a1"]);
        assert.equal(await at(),"첫 질문");
        await t.on("automationRun",{answer:{...next,status:"paused"}});
        await twice(page.getByRole("button",{name:"일시정지"}));
        assert.equal((await t.calls("automationResume")).length,0);
        assert.equal(await at(),"아침 정리");
    },
    async "a step or a value that is deleted takes no other along when Enter is pressed again"(t) {
        const one = id => ({id,type:"delay",input:{minutes:5}}), when = ["a","b","c"].map(to => ({value:"{{project}}",is:"equals",to}));
        await begin(t,{read:rule({definition:{...definition,steps:[one("first"),{...one("second"),when},one("third")]}})});
        const {page} = t;
        await page.getByRole("button",{name:"고급",exact:true}).click();
        const twice = async button => { await button.press("Enter"); await page.keyboard.press("Enter"); };
        await twice(page.getByRole("button",{name:"조건 1 삭제"}));
        assert.equal(await page.getByRole("textbox",{name:"기준 값"}).count(),2);
        await twice(page.getByRole("button",{name:"first 삭제"}));
        assert.equal(await page.locator("[data-step]").count(),2);
        assert.match(await page.evaluate(() => document.activeElement.tagName),/^H\d$/);
    },
    async "the keyboard stays on its line when the list of automations or of runs changes"(t) {
        const runOf = id => ({id,rule:"r",name:"아침 정리",status:"done",createdAt:1,event:{type:"manual"}});
        await begin(t,{scope:{},answers:{automationRuns:{runs:[runOf("one")]}}});
        const {page} = t, key = () => page.evaluate(() => document.activeElement.dataset.key);
        await page.locator(".auto-rule button").focus();
        await t.on("automationList",{answer:{rules:[line({id:"new",name:"새것"}),line({open:1})]}});
        await changed(t);
        assert.equal(await key(),"rule r");
        await page.locator(".auto-runs button").focus();
        await t.on("automationRuns",{answer:{runs:[runOf("two"),runOf("one")]}});
        await changed(t);
        assert.equal(await key(),"run one");
    },
    async "the way to the session of the agent keeps the keyboard and a press while the agent works on"(t) {
        await begin(t,{scope:{create:true},answers:{automationSetup:{session:"s"},automationSetupState:{state:"running"}}});
        const {page} = t, see = page.getByRole("button",{name:"세션 보기"});
        await page.getByRole("textbox",{name:"무엇을 자동으로 할까요?"}).fill("가게 프로젝트의 일을 매일 정리해 줘");
        await page.getByRole("button",{name:"만들기",exact:true}).press("Enter");
        await see.focus();
        await t.on("automationSetupState",{answer:{state:"running",waiting:true}});
        await t.tell("delegate.changed");
        await page.getByText("AI가 확인을 기다립니다.").waitFor();
        assert.equal(await page.evaluate(() => document.activeElement.textContent),"세션 보기");
        const {x,y,width,height} = await see.boundingBox();
        await page.mouse.move(x + width / 2,y + height / 2);
        await page.mouse.down();
        await t.on("automationSetupState",{answer:{state:"failed",reason:"중단"}});
        await t.tell("delegate.changed");
        await t.settle();
        await page.mouse.up();
        await t.settle();
        assert.deepEqual((await t.opened()).at(-1),["select",{project:"p",session:"s"}]);
        await page.getByText("자동화를 만들지 않았습니다").waitFor();
    },
    async "a run that is opened with Enter begins at its name, and its steps are called like the blocks"(t) {
        const summary = {id:"x",rule:"r",name:"아침 정리",version:1,createdAt:1,event:{type:"manual",data:{}},status:"done",endedAt:2};
        await begin(t,{scope:{},answers:{automationCatalog:{...catalog,operations:[...operations,{id:"approve",title:"승인 받기",effect:"read",input:{},output:{}}]},
            automationRuns:{runs:[summary]},automationRun:{...summary,steps:[{id:"a",type:"approve",activity:{state:"done",attempts:[],input:{}}}]}}});
        await t.page.locator(".auto-runs button").press("Enter");
        await t.page.getByRole("heading",{name:"나에게 물어보기"}).waitFor();
        assert.equal(await t.page.evaluate(() => document.activeElement.tagName + document.activeElement.textContent),"H3아침 정리");
    },
    async "clicking into a run reply field while automationRun refreshes keeps focus after redraw (L16)"(t) {
        const run = (n = 1) => ({id:"x",rule:"r",name:"아침 정리",version:n,createdAt:1,event:{type:"manual",data:{}},status:"answer",
            steps:[{id:"a",type:"approve",title:"질문 " + n,activity:{state:"waiting",attempts:[],input:{},wait:{id:"w1",reason:"answer",question:"무엇을 할까요?",fixed:false}}}]});
        await begin(t,{scope:{run:"x"},answers:{automationRun:run(1)}});
        const reply = t.page.getByRole("textbox",{name:"답변"});
        await reply.waitFor();
        // Focus outside body, trigger background refresh with held automationRun, then click into 답변 and type during fetch.
        await t.page.getByRole("button",{name:"← 목록"}).focus();
        await t.on("automationRun",{held:true});
        await t.tell("automation.run");
        const call = await t.open("automationRun");
        // Pass 14 automation #14: focused reply input defers background redraw mid-typing (same DOM node, value preserved) and flushes cleanly on focusout.
        await reply.click();
        await t.page.evaluate(() => { window.__replyNodeP14 = document.activeElement; });
        await t.page.keyboard.type("AD");
        await t.page.keyboard.press("ArrowLeft");
        await t.answer(call.number,run(2));
        await t.settle();
        assert.equal(await t.page.getByRole("heading",{name:"질문 2"}).count(),0,"focused reply input defers background run redraw");
        assert.equal(await t.page.evaluate(() => document.activeElement === window.__replyNodeP14),true,"reply input DOM node stays intact during typing");
        await t.page.keyboard.type("BC");
        assert.equal(await reply.inputValue(),"ABCD");
        await t.page.getByRole("button",{name:"← 목록"}).focus();
        await t.page.getByRole("heading",{name:"질문 2"}).waitFor();
        assert.equal(await t.page.getByRole("textbox",{name:"답변"}).inputValue(),"ABCD");
    },
    async "automation syncs history.state to the open rule or run without create/list flags and ignores same-run re-scope (R5 M13)"(t) {
        const run = {id:"x",rule:"r",name:"아침 정리",version:1,createdAt:1,event:{type:"manual",data:{}},status:"answer",
            steps:[{id:"a",type:"approve",title:"질문",activity:{state:"waiting",attempts:[],input:{},wait:{id:"w1",reason:"answer",question:"무엇을 할까요?",fixed:false}}}]};
        await begin(t,{scope:{create:true},answers:{automationRun:run}});
        await t.page.getByRole("button",{name:"빈 자동화로 직접 만들기"}).click();
        await t.settle();
        assert.equal(await t.page.evaluate(() => history.state),null,"unsaved new rule leaves history.state clean without create:true");
        // Calling setScope({}) (as browser Back now delivers) must keep the unsaved new rule open!
        await t.scope({});
        await t.settle();
        await name(t).waitFor();
        // Open list, then open rule r -> history.state records {scope:{automation:"r"}}; back to list clears it.
        await t.page.getByRole("button",{name:"← 자동화 목록"}).click();
        await t.page.getByRole("button",{name:/아침 정리/}).click();
        await t.page.locator("[data-block]").first().waitFor();
        await t.settle();
        assert.deepEqual(await t.page.evaluate(() => history.state),{scope:{automation:"r"}});
        // Failing to open another rule restores history.state back to rule r (R5 M13 Cold-Eyes #3).
        await t.on("automationRead",{failure:{code:"not-found"}});
        await t.scope({automation:"missing-rule"});
        await t.settle();
        assert.deepEqual(await t.page.evaluate(() => history.state),{scope:{automation:"r"}});
        await t.page.getByRole("button",{name:"← 자동화 목록"}).click();
        await t.settle();
        assert.equal(await t.page.evaluate(() => history.state),null);
        // Open run x, type in reply, re-scope to same run x -> reply must stay untouched!
        await t.scope({run:"x"});
        const reply = t.page.getByRole("textbox",{name:"답변"});
        await reply.waitFor();
        assert.deepEqual(await t.page.evaluate(() => history.state),{scope:{run:"x"}});
        await reply.fill("쓰던 답");
        await t.scope({run:"x"});
        await t.settle();
        assert.equal(await reply.inputValue(),"쓰던 답");
    },
    async "automation guards IME composition, environmentList failure, condition saves, double-share, setup calm navigation, and narrow layout (Batch 6)"(t) {
        // 1) IME keyCode 229 ignored in start.ts; environmentList failure in make() does NOT silently create a "local" rule.
        await begin(t,{rules:[],scope:{create:true},answers:{automationList:{rules:[]},environmentList:{failure:{code:"offline",kind:"outside",text:"끊김"}}}});
        const ask = t.page.getByRole("textbox",{name:"무엇을 자동으로 할까요?"});
        await ask.waitFor();
        await ask.fill("매일 아침 정리");
        await ask.evaluate(el => el.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",keyCode:229,bubbles:true,cancelable:true})));
        await t.settle();
        assert.equal((await t.calls("automationSetup")).length,0,"IME keyCode 229 Enter must not submit startView");
        await t.on("environmentList",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.on("automationCreate",{answer:rule()});
        await t.page.locator(".auto-start .ui-row-main").first().click();
        await t.settle();
        assert.equal((await t.calls("automationCreate")).length,0,"environmentList failure in make() must not fall back to local");
        await t.close();

        // 2) Setup made(s.rule) waits for pointer release on 세션 보기 before navigating.
        await begin(t,{rules:[],scope:{create:true},answers:{automationList:{rules:[]},automationSetup:{session:"s-setup"},automationSetupState:{state:"running"}}});
        await t.page.getByRole("textbox",{name:"무엇을 자동으로 할까요?"}).fill("가게 프로젝트 자동화");
        await t.page.getByRole("button",{name:"만들기",exact:true}).click();
        const seeBtn = t.page.getByRole("button",{name:"세션 보기"});
        await seeBtn.waitFor();
        await t.on("automationSetupState",{answer:{state:"completed",rule:"r"}});
        await seeBtn.hover();
        await t.page.mouse.down();
        await t.tell("automation.rules");
        await t.settle();
        assert.equal((await t.calls("automationRead")).length,0,"setup navigation must wait while pointer is held");
        await t.page.mouse.up();
        await t.page.locator("[data-block]").first().waitFor();
        await t.close();

        // 3) Background automation.run during IME composition defers redraw until compositionend.
        const run = (n = 1) => ({id:"x",rule:"r",name:"아침 정리",version:n,createdAt:1,event:{type:"manual",data:{}},status:"answer",
            steps:[{id:"a",type:"approve",title:"질문 " + n,activity:{state:"waiting",attempts:[],input:{},wait:{id:"w1",reason:"answer",question:"무엇을 할까요?",fixed:false}}}]});
        await begin(t,{scope:{run:"x"},answers:{automationRun:run(1)}});
        const reply = t.page.getByRole("textbox",{name:"답변"});
        await reply.waitFor();
        await t.page.getByRole("button",{name:"← 목록"}).focus();
        await t.on("automationRun",{held:true});
        await t.tell("automation.run");
        const runCall = await t.open("automationRun");
        await reply.click();
        await t.page.evaluate(() => document.querySelector(".auto-body").dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true})));
        await t.answer(runCall.number,run(2));
        await t.settle();
        assert.equal(await t.page.getByRole("heading",{name:"질문 2"}).count(),0,"compositionstart defers run redraw");
        await t.page.evaluate(() => document.querySelector(".auto-body").dispatchEvent(new CompositionEvent("compositionend",{bubbles:true})));
        await t.settle();
        assert.equal(await t.page.getByRole("heading",{name:"질문 2"}).count(),0,"reply input keeps deferring run redraw after compositionend while still focused");
        await t.page.getByRole("button",{name:"← 목록"}).focus();
        await t.page.getByRole("heading",{name:"질문 2"}).waitFor();
        await t.close();

        // 4) Trigger condition remove calls automationSave immediately; double-clicking 공유하기 while integrationState is in flight opens only 1 dialog; narrow 380px [data-alone] .auto-top paddingTop is 8px.
        const shareCatalog = {...catalog,triggers:[...catalog.triggers,{id:"issue.assigned",title:"이슈",settings:[{key:"connection",title:"연결",type:"connection"}],output:{}}]};
        const condRule = rule({definition:{trigger:{type:"issue.assigned",settings:{connection:"c1"}},limit:3,when:[{value:"{{event.type}}",is:"equals",to:"manual"}],steps:[{id:"wait",type:"delay",title:"잠깐 쉬기",input:{minutes:5}}]}});
        await begin(t,{read:condRule,answers:{automationCatalog:shareCatalog}});
        await t.on("automationSave",{answer:rule({revision:4})});
        await t.page.locator('[data-block="when"] .auto-face').click();
        await t.page.getByRole("button",{name:"조건 없애기"}).click();
        await t.settle();
        assert.equal((await t.calls("automationSave")).length,1,"trigger condition removal persists immediately");
        const beforeShare = (await t.calls("integrationState")).length;
        await t.on("integrationState",{held:true});
        await t.page.getByRole("button",{name:"자동화 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"공유하기"}).click();
        const connCall = await t.open("integrationState");
        const shareDlg = t.page.locator("dialog[open]");
        await shareDlg.waitFor();
        assert.equal(await shareDlg.count(),1,"share() opens modal immediately while integrationState loads");
        assert.equal(await shareDlg.getByRole("button",{name:"다음",exact:true}).getAttribute("aria-disabled"),"true","다음 stays blocked while share blanks are loading");
        await t.page.keyboard.press("Escape");
        await shareDlg.waitFor({state:"detached"});
        await t.settle();
        assert.equal((await t.calls("integrationState")).find(c => c.number === connCall.number)?.gone,true,"closing share modal via Escape must abort pending integrationState");
        // Closing via Escape immediately releases sharing lock so reopening works cleanly:
        await t.page.getByRole("button",{name:"자동화 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"공유하기"}).click();
        const connCall2 = await t.open("integrationState");
        assert.equal((await t.calls("integrationState")).length,beforeShare + 2);
        await t.answer(connCall2.number,{connections:[{id:"c1",name:"Jira"}]});
        await shareDlg.getByText("Jira").waitFor();
        assert.equal(await shareDlg.getByRole("button",{name:"다음",exact:true}).getAttribute("aria-disabled"),null,"다음 unlocks once share blanks finish loading");
        assert.equal(await shareDlg.count(),1);
        await t.page.keyboard.press("Escape");
        await shareDlg.waitFor({state:"detached"});
        await t.page.setViewportSize({width:380,height:600});
        await t.settle();
        const padTop = await t.page.locator(".auto-split[data-alone] .auto-top").evaluate(el => getComputedStyle(el).paddingTop);
        assert.equal(padTop,"8px","narrow [data-alone] .auto-top uses 8px top padding");
    },
    async "automation preserves open header menu across live updates, keeps conflict banner on failed overwrite, and aborts flow dialog on scope change (Step 4 C#11, C#12, C#13)"(t) {
        // C#11: open header menu ("자동화 메뉴") survives background automation.rules + automationRead and flushes once closed.
        await begin(t);
        await t.page.getByRole("button",{name:"자동화 메뉴"}).click();
        const menu = t.page.locator(".ui-menu:popover-open");
        await menu.waitFor();
        await t.on("automationRead",{answer:rule({revision:4,name:"새 이름으로 바뀜"})});
        await changed(t);
        assert.equal(await menu.count(),1,"open header menu must remain open across live automation.rules event");
        await t.page.keyboard.press("Escape");
        await menu.waitFor({state:"hidden"});
        await t.page.waitForFunction(() => document.querySelector('input[aria-label="자동화 이름"]')?.value === "새 이름으로 바뀜");

        // C#12: conflict overwrite ("내 내용으로 저장") keeps conflict banner and both buttons when automationSave fails!
        await name(t).fill("내 수정");
        await t.on("automationRead",{answer:rule({revision:5,name:"다른 곳 수정"})});
        await changed(t);
        await t.page.getByText("다른 곳에서 이 자동화를 바꿨습니다").waitFor();
        await t.on("automationSave",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.page.getByRole("button",{name:"내 내용으로 저장"}).click();
        await t.settle();
        assert.equal(await t.page.getByText("다른 곳에서 이 자동화를 바꿨습니다").count(),1,"conflict banner stays when overwrite save fails");
        assert.equal(await t.page.getByRole("button",{name:"저장된 내용으로 바꾸기"}).count(),1);
        assert.equal(await t.page.getByRole("button",{name:"내 내용으로 저장"}).count(),1);

        // Retry overwrite and succeed -> banner clears.
        await t.on("automationSave",{answer:rule({revision:6,name:"내 수정"})});
        await t.page.getByRole("button",{name:"내 내용으로 저장"}).click();
        await t.page.getByText("다른 곳에서 이 자동화를 바꿨습니다").waitFor({state:"detached"});

        // C#13: open flow condition dialog closes automatically when panel is hidden or scope switches!
        await t.page.locator('[data-block="when"] .auto-face').click();
        await t.page.getByRole("button",{name:"조건 추가"}).click();
        await t.page.locator("dialog[open]").waitFor();
        await t.visible(false);
        await t.page.locator("dialog[open]").waitFor({state:"detached"});
        await t.visible(true);
    },
    async "automation shows refresh errors in data-alone/narrow views with focus preservation on repeat failure, loads global profiles for all-projects, updates flow on trigger change, and keeps picked project on AI 없이 만들기 (Step 4 P2C-2..P2C-6)"(t) {
        // P2C-2: Refresh error after initial list load is visible in blocks (data-alone), startView (data-alone), and narrow 380px view, preserving focus on repeat failure and recovery.
        await begin(t,{answers:{automationCatalog:{...catalog,triggers:[...catalog.triggers,{id:"event",title:"CCC 이벤트",output:{}}]}}});
        await t.on("automationList",{failure:{code:"offline",kind:"outside",text:"연결 끊김"}});
        await changed(t);
        const unreadNotice = t.page.locator(".auto-unread .ui-notice");
        await unreadNotice.waitFor();
        assert.equal(await unreadNotice.isVisible(),true,"unread notice must be visible in data-alone blocks view");
        await t.page.setViewportSize({width:380,height:600});
        await t.settle();
        assert.equal(await unreadNotice.isVisible(),true,"unread notice must stay visible on narrow 380px view");
        // Repeat refresh failure while keyboard focus is on 다시 시도 must NOT drop focus to BODY!
        const retryBtn = unreadNotice.getByRole("button",{name:"다시 시도"});
        await retryBtn.focus();
        await retryBtn.click();
        await t.settle();
        assert.equal(await unreadNotice.isVisible(),true,"unread notice remains visible on repeat failure");
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","repeat refresh failure must not drop focus to BODY");
        // Also verify unread notice stays visible in startView (data-alone):
        await t.page.setViewportSize({width:1280,height:800});
        await t.scope({create:true});
        await t.page.locator(".auto-start textarea").waitFor();
        assert.equal(await unreadNotice.isVisible(),true,"unread notice must stay visible in data-alone startView");
        await t.on("automationList",{answer:{rules:[line()]}});
        await unreadNotice.getByRole("button",{name:"다시 시도"}).click();
        await unreadNotice.waitFor({state:"detached"});
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","clearing unread notice must not drop focus to BODY");

        // P2C-4 & P2C-5 & P2C-3: All-projects rule loads global profiles via automationChoices({}), preserves deleted profile in crew card, and trigger change updates crew & top bar immediately!
        const allProjRule = rule({
            id:"r-all",project:undefined,enabled:false,active:0,
            definition:{
                trigger:{type:"event",settings:{event:"session.ended"}},
                steps:[{id:"s1",type:"session.delegate",input:{runtime:"claude",environment:"docker",prompt:"확인"}}],
                profile:"gone-prof",limit:1,
            },
        });
        await t.on("automationRead",{answer:allProjRule});
        await t.on("automationChoices",{answer:{checkouts:[],repositories:[],profiles:[{id:"default",label:"default"},{id:"work",label:"work"}]}});
        await t.scope({automation:"r-all"});
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "automationChoices" && Object.keys(c.params).length === 0));
        const crewFace = t.page.locator('[data-block="crew"] .auto-face');
        await crewFace.waitFor();
        await crewFace.click();
        await t.page.locator('[data-block="crew"]').getByText("gone-prof").waitFor();
        await t.page.locator('[data-block="when"] .auto-face').click();
        const trigSelect = t.page.locator('[data-block="when"] .ui-select').first();
        await trigSelect.click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"정한 시각"}).click();
        await t.settle();
        assert.match(await crewFace.innerText(),/프로젝트를 고르세요/,"switching trigger to schedule must immediately mark missing project on crew card");
        assert.equal(await t.page.getByRole("button",{name:"켜기",exact:true}).getAttribute("aria-disabled"),"true","켜기 must block immediately without clicking 확인");

        // P2C-6: setupView disambiguation picks project "q" ("창고") -> failing automationSetup -> clicking "AI 없이 만들기" passes project "q" to automationCreate!
        await t.on("environmentList",{answer:{effective:{environment:"docker",profile:"default"}}});
        await t.on("automationSetup",{failure:{code:"engine-unavailable",kind:"outside",text:"Docker off"}});
        await t.on("automationCreate",{answer:rule({id:"r-made",project:"q"})});
        await t.scope({create:true});
        await t.page.locator(".auto-start textarea").waitFor();
        await t.page.locator(".auto-start textarea").fill("매일 아침 요약해 줘");
        await t.page.locator(".auto-start").getByRole("button",{name:"만들기",exact:true}).click();
        await t.page.getByText("어느 프로젝트의 일인가요?").waitFor();
        await t.page.locator(".auto-body .ui-select").first().click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"창고"}).click();
        await t.page.getByRole("button",{name:"계속",exact:true}).click();
        await t.page.getByRole("button",{name:"AI 없이 만들기"}).waitFor();
        await t.page.getByRole("button",{name:"AI 없이 만들기"}).click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "automationCreate"));
        const created = (await t.calls("automationCreate")).at(-1);
        assert.equal(created.params.project,"q","AI 없이 만들기 must carry the project picked in disambiguation");
    },
    async "narrow 380px initial load failure keeps retry notice visible above hidden sidebar without wiping run view (Step 4 P3C-1)"(t) {
        await t.page.setViewportSize({width:380,height:700});
        await t.on("automationCatalog",{failure:{code:"offline",kind:"outside",text:"offline"}});
        await t.on("automationList",{failure:{code:"offline",kind:"outside",text:"offline"}});
        await t.on("projectList",{failure:{code:"offline",kind:"outside",text:"offline"}});
        await t.on("automationRun",{answer:{id:"r1",rule:"r",ruleName:"아침 정리",status:"done",createdAt:1,endedAt:2,trigger:{type:"manual"},steps:[]}});
        await t.panel("automation",{run:"r1"});
        await t.settle();
        const unreadNotice = t.page.locator(".auto-unread .ui-notice");
        await unreadNotice.waitFor();
        const box = await unreadNotice.boundingBox();
        assert.ok(box && box.width > 0 && box.height > 0,"error notice must be visible in narrow main view");
        assert.equal(await unreadNotice.getByRole("button",{name:"다시 시도"}).isVisible(),true,"retry button must be visible at 380px");
        assert.equal(await t.page.locator(".auto-split").getAttribute("data-show"),"main");
        assert.equal(await t.page.locator(".auto-list .ui-loading").count(),0,"sidebar spinner must be cleared");
        assert.ok((await t.page.locator(".auto-body").innerText()).trim().length > 0,"active run view in body must not be wiped");
    },
    async "automation saves numeric enum as number, closes flow picker dialog on hide, and updates webhook section on trigger switch without toasting secret (Step 4 P4D-1, P4D-2, P4D-5)"(t) {
        // P4D-1: Numeric enum setting in visual editor saves as a real JS number, not a string.
        const enumOps = [...operations,
            {id:"plugin/extra",title:"플러그인 작업",effect:"read",input:{type:"object",properties:{}},output:{}},
            {id:"plugin/num",title:"숫자 선택",effect:"read",input:{type:"object",properties:{retries:{type:"integer",title:"재시도",enum:[1,3,5]}}},output:{}},
        ];
        const enumCatalog = {...catalog,operations:enumOps,triggers:[...catalog.triggers,{id:"webhook",title:"웹훅",output:{}}]};
        const enumRule = rule({
            definition:{trigger:{type:"manual",settings:{}},limit:3,steps:[{id:"n1",type:"plugin/num",title:"숫자 선택",input:{retries:1}}]},
            webhook:{url:"http://127.0.0.1:9/hook",ready:false},
        });
        await begin(t,{read:enumRule,answers:{automationCatalog:enumCatalog}});
        await t.on("automationSave",{answer:"=>({...asked,id:'r',revision:4,enabled:true,active:1,problems:[],unread:[],definition:asked.draft,webhook:{url:'http://127.0.0.1:9/hook',ready:false}})"});

        // P4D-2: Flow "다른 블록…" picker dialog closes automatically when panel is hidden.
        await t.page.getByRole("button",{name:"블록 추가"}).first().click();
        const othersItem = t.page.getByRole("menuitem",{name:/다른 블록/});
        await othersItem.waitFor();
        await othersItem.click();
        await t.page.locator("dialog[open]").waitFor();
        await t.visible(false);
        await t.page.locator("dialog[open]").waitFor({state:"detached"});
        await t.visible(true);

        // P4D-1: Numeric enum setting in visual editor saves as a real JS number, not a string.
        await t.page.getByRole("button",{name:"고급",exact:true}).click();
        await t.page.getByRole("combobox",{name:"재시도",exact:true}).click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"3",exact:true}).click();
        await t.page.getByRole("button",{name:"저장",exact:true}).click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "automationSave"));
        const savedVal = (await t.calls("automationSave")).at(-1).params.draft.steps[0].input.retries;
        assert.strictEqual(savedVal,3,"numeric enum must be saved as number 3, not string '3'");

        // P4D-5: Switching trigger to/from webhook updates webhook section immediately; in-flight secret still renders after switching away with 0 toasts.
        await t.page.getByRole("combobox",{name:"시작 조건"}).click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"웹훅"}).click();
        await t.page.getByRole("button",{name:"비밀 값 만들기"}).waitFor();
        await t.on("automationWebhook",{held:true});
        await t.page.getByRole("button",{name:"비밀 값 만들기"}).click();
        const secCall = await t.open("automationWebhook");
        await t.page.getByRole("combobox",{name:"시작 조건"}).click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"직접"}).click();
        await t.page.getByRole("button",{name:"비밀 값 만들기"}).waitFor({state:"detached"});
        await t.answer(secCall.number,{url:"http://127.0.0.1:9/hook",secret:"sec-p4d5"});
        await t.page.getByText("Authorization: Bearer sec-p4d5").waitFor();
        assert.equal((await t.said()).length,0,"secret must be displayed inline without leaking into a toast");
    },
    async "schedule clock typing '오후 1230' never flashes '13:23', and external webhook update refreshes head in place (Step 4 P5C-3 & P5C-6)"(t) {
        // P5C-3: Typing "오후 1230" keystroke-by-keystroke in schedule clock settles on 12:30 without corrupting to 13:23 on 3-digit "오후 123".
        const schedRule = rule({definition:{trigger:{type:"schedule",settings:{zone:"UTC",time:"09:00",days:[1],missed:"once"}},limit:3,steps:[{id:"wait",type:"delay",title:"잠깐 쉬기",input:{minutes:5}}]}});
        await begin(t,{read:schedRule});
        const face = t.page.locator('[data-block="when"] .auto-face');
        await face.click();
        const clockInput = t.page.getByLabel("시각");
        await clockInput.waitFor();
        await clockInput.click();
        await clockInput.fill("");
        await t.page.keyboard.type("오후 123");
        await t.settle();
        assert.equal(await clockInput.inputValue(),"오후 123","3-digit '오후 123' must stay raw while typing");
        const faceDuring = await face.innerText();
        assert.doesNotMatch(faceDuring,/13:23|오후 1:23/,"3-digit '오후 123' must never flash 13:23 in the schedule block");
        assert.match(faceDuring,/9:00/,"schedule block must keep previous 09:00 until 4th digit arrives");
        await t.page.keyboard.type("0");
        await t.settle();
        assert.match(await face.innerText(),/12:30/,"typing 4th digit '0' must immediately update schedule block to 12:30");
        await clockInput.blur();
        await t.settle();
        assert.match(await clockInput.inputValue(),/12:30/,"'오후 1230' must settle cleanly to 12:30, never 13:23");

        // P5C-6: External webhook update triggers drawHead() and refreshes webhook URL + secret notice in place.
        await t.close();
        const whCatalog = {...catalog,triggers:[...catalog.triggers,{id:"webhook",title:"웹훅",output:{}}]};
        const whRule = rule({definition:{trigger:{type:"webhook",settings:{}},limit:3,steps:[]},webhook:{url:"http://127.0.0.1:8888/hooks/automation/r",ready:false}});
        await begin(t,{read:whRule,answers:{automationCatalog:whCatalog}});
        await t.page.getByText("http://127.0.0.1:8888/hooks/automation/r").waitFor();
        await t.on("automationRead",{answer:{...whRule,revision:4,webhook:{url:"http://127.0.0.1:9999/hooks/automation/r",ready:true,before:"http://127.0.0.1:8888/hooks/automation/r"}}});
        await changed(t);
        await t.page.getByText("http://127.0.0.1:9999/hooks/automation/r").waitFor();
        await t.page.getByRole("button",{name:"비밀 값 다시 만들기"}).waitFor();
    },
    async "clearing delay block minutes omits bare 분 in block summary (Step 4 P6C automation #2)"(t) {
        const delayRule = rule({definition:{trigger:{type:"manual",settings:{}},limit:3,steps:[{id:"wait",type:"delay",title:"잠깐 쉬기",input:{minutes:5}}]}});
        await begin(t,{read:delayRule});
        const face = t.page.locator('[data-block="wait"] .auto-face');
        await face.getByText("5분").waitFor();
        await face.click();
        const mins = t.page.locator('[data-block="wait"] input[type="number"]');
        await mins.fill("");
        await t.page.locator('[data-block="wait"] .auto-open').getByRole("button",{name:"확인",exact:true}).click();
        await t.settle();
        const quietAfterClear = await face.locator(".ui-quiet").allTextContents();
        assert.deepEqual(quietAfterClear,[],"empty delay minutes must omit detail instead of rendering bare '분': " + JSON.stringify(quietAfterClear));

        await face.click();
        const more = t.page.locator('[data-block="wait"] details summary');
        if (await more.count()) await more.click();
        await t.page.locator('[data-block="wait"] input[type="number"]').fill("0");
        await t.page.locator('[data-block="wait"] .auto-open').getByRole("button",{name:"확인",exact:true}).click();
        await face.getByText("0분").waitFor();
    },
    async "manual all-projects rule enables 켜기 while blocking direct run, runs view shows read-only wrapped heading, and switching exists->equals sets default to (Step 4 P7C automation #1, #2 & #4)"(t) {
        // automation #1: manual all-projects rule with agent step enables 켜기 while blocking 한 번 실행해 보기.
        const longName = "VeryLongUnbrokenAutomationName_" + "X".repeat(90);
        const manualAll = rule({
            id:"r-man",name:longName,project:undefined,enabled:false,active:0,
            definition:{
                trigger:{type:"manual",settings:{}},limit:1,
                steps:[{id:"s1",type:"session.delegate",input:{runtime:"claude",environment:"local",prompt:"요약"}}],
            },
        });
        await begin(t,{rules:[line({id:"r-man",name:longName,project:undefined,enabled:false,active:0})],read:manualAll,scope:{automation:"r-man"}});
        const enableBtn = t.page.getByRole("button",{name:"켜기",exact:true});
        const tryBtn = t.page.getByRole("button",{name:"한 번 실행해 보기",exact:true});
        await enableBtn.waitFor();
        assert.equal(await enableBtn.getAttribute("aria-disabled"),null,"manual all-projects rule must allow 켜기");
        assert.equal(await tryBtn.getAttribute("aria-disabled"),"true","manual all-projects rule without project must block 한 번 실행해 보기");
        assert.match(await tryBtn.getAttribute("aria-description") ?? "",/프로젝트가 정해지지 않아/);

        // automation #2: switching to 실행 기록 renders read-only h2 + 모든 프로젝트 (no editable inputs) and wraps long unbroken name cleanly at 380px.
        await t.page.getByRole("button",{name:"고급",exact:true}).click();
        await t.page.getByRole("tab",{name:"실행 기록"}).click();
        await t.settle();
        const heading = t.page.locator(".auto-top h2");
        await heading.waitFor();
        assert.equal(await heading.innerText(),longName);
        assert.equal(await t.page.locator(".auto-top input").count(),0,"runs view header must be read-only without name input");
        assert.equal(await t.page.locator(".auto-top .ui-select").count(),0,"runs view header must be read-only without project select");
        await t.page.locator(".auto-top").getByText("모든 프로젝트").waitFor();
        await t.page.setViewportSize({width:380,height:700});
        await t.settle();
        const overflow = await t.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.equal(overflow,0,"long unbroken h2 in runs view must wrap without horizontal overflow");
        await t.page.setViewportSize({width:1280,height:800});

        // automation #4: in visual editor, switching condition comparison from exists -> equals initializes test.to = "" so immediate save passes cleanly.
        const condRule = rule({
            id:"r-cond",name:"조건 확인",project:"p",enabled:true,active:1,
            definition:{
                trigger:{type:"manual",settings:{}},limit:1,
                when:[{value:"{{event.type}}",is:"exists"}],
                steps:[{id:"wait",type:"delay",title:"잠깐 쉬기",input:{minutes:5}}],
            },
        });
        await t.on("automationRead",{answer:condRule});
        await t.on("automationSave",{answer:"=>({...asked,id:'r-cond',revision:4,enabled:true,active:1,problems:[],unread:[],definition:asked.draft})"});
        await t.scope({automation:"r-cond"});
        await t.page.getByRole("button",{name:"고급",exact:true}).click();
        const cmpSelect = t.page.getByRole("combobox",{name:"비교",exact:true});
        await cmpSelect.waitFor();
        await cmpSelect.click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"같음",exact:true}).click();
        await t.page.getByRole("button",{name:"저장",exact:true}).click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "automationSave"));
        const savedTest = (await t.calls("automationSave")).at(-1).params.draft.when[0];
        assert.deepEqual(savedTest,{value:"{{event.type}}",is:"equals",to:""},"switching exists -> equals must initialize test.to to empty string");
    },
    async "issue trigger requires project for project steps, empty condition blocks second condition, and step waits for switched project choices (Pass 9 automation #1, #2 & #3)"(t) {
        const issueCat = {
            ...catalog,
            triggers:[...catalog.triggers,{id:"issue.assigned",title:"이슈 배정",output:{type:"object",properties:{issue:{type:"object",title:"이슈",properties:{key:{type:"string",title:"키"}}}}}}],
            operations:[
                ...catalog.operations,
                {id:"issue.start",title:"이슈 시작",effect:"write",input:{type:"object",properties:{}},output:{}},
                {id:"git.summary",title:"변경 요약",effect:"read",project:true,input:{type:"object",required:["checkout"],properties:{checkout:{type:"string",title:"작업 사본","x-ccc-choices":"checkouts"}}},output:{}},
            ],
        };
        // automation #1: issue.assigned + session.delegate without project MUST block "켜기" and mark "프로젝트를 고르세요"!
        const issueDelegate = rule({
            id:"r-iss",name:"이슈 AI",project:undefined,enabled:false,active:0,
            definition:{trigger:{type:"issue.assigned",settings:{}},limit:1,steps:[{id:"s1",type:"session.delegate",input:{runtime:"claude",environment:"local",prompt:"분석"}}]},
        });
        await begin(t,{
            rules:[line({id:"r-iss",name:"이슈 AI",project:undefined,enabled:false,active:0})],
            read:issueDelegate,
            scope:{automation:"r-iss"},
            answers:{automationCatalog:issueCat},
        });
        const onBtn = t.page.getByRole("button",{name:"켜기",exact:true});
        await onBtn.waitFor();
        assert.equal(await onBtn.getAttribute("aria-disabled"),"true","issue.assigned + session.delegate without project must block 켜기");
        assert.match(await t.page.locator('[data-block="crew"] .auto-face').innerText(),/프로젝트를 고르세요/);

        // automation #2: adding a pending empty condition blocks "조건" in top-level "블록 추가" menu!
        await t.page.locator('[data-key="add-steps"]').click();
        await t.page.locator(".ui-menu:popover-open").getByRole("menuitem",{name:"조건"}).click();
        const condDlg = t.page.locator("dialog[open]");
        await condDlg.waitFor();
        await condDlg.getByLabel("어떤 경우에 할까요?").fill("고칠 수 있으면");
        await condDlg.getByRole("button",{name:"확인",exact:true}).click();
        await condDlg.waitFor({state:"detached"});
        await t.page.locator('[data-key="add-steps"]').click();
        const condItem = t.page.locator(".ui-menu:popover-open").getByRole("menuitem",{name:"조건"});
        await condItem.waitFor();
        assert.equal(await condItem.getAttribute("aria-disabled"),"true","second condition must be blocked while an empty condition is waiting");
        await t.page.keyboard.press("Escape");

        // automation #3: switching project p1 -> p2 while automationChoices is held defers opening step card until p2's checkouts arrive!
        await t.close();
        const choicesRule = rule({
            id:"r-ch",name:"사본 확인",project:"p1",enabled:false,active:0,
            definition:{trigger:{type:"manual",settings:{}},limit:1,steps:[{id:"g1",type:"git.summary",input:{}}]},
        });
        await begin(t,{
            rules:[line({id:"r-ch",name:"사본 확인",project:"p1",enabled:false,active:0})],
            read:choicesRule,
            scope:{automation:"r-ch"},
            answers:{
                automationCatalog:issueCat,
                projectList:{projects:[{id:"p1",name:"가게"},{id:"p2",name:"창고"}]},
                automationChoices:{checkouts:[{id:"c1",label:"p1-main"}],repositories:[],profiles:[],accounts:[]},
            },
        });
        await t.page.locator('[data-block="crew"] .auto-face').click();
        await t.on("automationChoices",{held:true});
        await t.page.locator('[data-block="crew"]').getByRole("combobox",{name:"프로젝트"}).click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"창고"}).click();
        const p2Choices = await t.open("automationChoices");
        await t.page.locator('[data-block="g1"] .auto-face').click();
        await t.settle();
        assert.equal(await t.page.locator('[data-block="g1"] .auto-open').count(),0,"step card must not open with stale p1 choices while p2 choices are loading");
        await t.answer(p2Choices.number,{checkouts:[{id:"c2",label:"p2-main"}],repositories:[],profiles:[],accounts:[]});
        await t.page.locator('[data-block="g1"] .auto-open').waitFor();
        await t.page.locator('[data-block="g1"] .auto-open').getByRole("combobox",{name:"작업 사본 *",exact:true}).click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"p2-main"}).waitFor();
        assert.equal(await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"p1-main"}).count(),0,"opened step must list only p2 choices");
    },
    async "Pass 10 automation: issue->manual strips issuePart and first AI block waits for switched project choices before saving environment (Pass 10 automation #1 & #4)"(t) {
        const issueCat = {
            ...catalog,
            triggers:[...catalog.triggers,{id:"issue.assigned",title:"이슈 배정",output:{type:"object",properties:{issue:{type:"object",title:"이슈",properties:{key:{type:"string",title:"키"},title:{type:"string",title:"제목"},url:{type:"string",title:"주소"}}}}}}],
        };
        const issuePart = "\n\n이슈 {{issue.key}}: {{issue.title}}\n{{issue.url}}";
        const r1 = rule({
            id:"r-strip",name:"이슈 정리",project:"p1",enabled:false,active:0,
            definition:{trigger:{type:"issue.assigned",settings:{}},limit:1,steps:[{id:"ai1",type:"session.delegate",input:{runtime:"claude",environment:"local",prompt:"수정해 줘" + issuePart}}]},
        });
        await begin(t,{
            rules:[line({id:"r-strip",name:"이슈 정리",project:"p1",enabled:false,active:0})],
            read:r1,
            scope:{automation:"r-strip"},
            answers:{
                automationCatalog:issueCat,
                projectList:{projects:[{id:"p1",name:"가게"},{id:"p2",name:"창고"}]},
                automationSave:{id:"r-strip",revision:2,enabled:false,active:0,problems:[],unread:[]},
            },
        });
        await t.page.locator('[data-block="when"] .auto-face').click();
        await t.page.locator('[data-block="when"]').getByRole("combobox",{name:"시작 조건"}).click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"직접",exact:true}).click();
        await t.page.locator('[data-block="when"] .auto-face').click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "automationSave"));
        const stripped = (await t.calls("automationSave")).at(-1).params.draft.steps[0].input.prompt;
        assert.equal(stripped,"수정해 줘","switching issue.assigned -> manual must strip default issuePart from AI step prompt");

        // automation #4: rule with delay only -> switch project p1 -> p2 while automationChoices + environmentList are held -> add first AI block -> must defer automationSave until p2's docker environment arrives!
        await t.close();
        const delayRule = rule({
            id:"r-env",name:"환경 대기",project:"p1",enabled:false,active:0,
            definition:{trigger:{type:"manual",settings:{}},limit:1,steps:[{id:"d1",type:"delay",input:{minutes:5}}]},
        });
        await begin(t,{
            rules:[line({id:"r-env",name:"환경 대기",project:"p1",enabled:false,active:0})],
            read:delayRule,
            scope:{automation:"r-env"},
            answers:{
                automationCatalog:issueCat,
                projectList:{projects:[{id:"p1",name:"가게"},{id:"p2",name:"창고"}]},
                environmentList:{effective:{environment:"local",profile:"default"}},
                automationChoices:{checkouts:[],repositories:[],profiles:[],accounts:[]},
                automationSave:{id:"r-env",revision:2,enabled:false,active:0,problems:[],unread:[]},
            },
        });
        await t.page.locator('[data-block="crew"] .auto-face').click();
        await t.on("automationChoices",{held:true});
        await t.on("environmentList",{answer:{effective:{environment:"docker",profile:"default"}}});
        await t.page.locator('[data-block="crew"]').getByRole("combobox",{name:"프로젝트"}).click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"창고"}).click();
        const p2Ch = await t.open("automationChoices");
        const savesBeforeAdd = (await t.calls("automationSave")).length;
        await t.page.locator('[data-key="add-steps"]').click();
        await t.page.locator(".ui-menu:popover-open").getByRole("menuitem",{name:"AI에게 맡기기"}).click();
        await t.settle();
        assert.equal((await t.calls("automationSave")).length,savesBeforeAdd,"adding first AI block while switched project choices are loading must defer saving provisional environment");
        await t.answer(p2Ch.number,{checkouts:[],repositories:[],profiles:[],accounts:[]});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "automationSave").length > n,savesBeforeAdd);
        const savedAi = (await t.calls("automationSave")).at(-1).params.draft.steps.find(s => s.type === "session.delegate");
        assert.equal(savedAi.input.environment,"docker","deferred save must persist switched project's authoritative docker environment");
    },
    async "Pass 11 automation: switching numeric condition away from one-of clears non-numeric list and rejects invalid or non-integer thresholds (Pass 11 automation #1)"(t) {
        const numCat = {
            ...catalog,
            triggers:[...catalog.triggers,{id:"score.ready",title:"점수 도착",output:{type:"object",properties:{score:{type:"integer",title:"점수"}}}}],
        };
        const numRule = rule({
            id:"r-num",name:"점수 조건",project:"p1",enabled:false,active:0,
            definition:{
                trigger:{type:"score.ready",settings:{}},limit:1,
                steps:[{id:"w1",type:"delay",input:{minutes:5},when:[{value:"{{score}}",is:"one-of",to:["1","2"]}]}],
            },
        });
        await begin(t,{
            rules:[line({id:"r-num",name:"점수 조건",project:"p1",enabled:false,active:0})],
            read:numRule,
            scope:{automation:"r-num"},
            answers:{
                automationCatalog:numCat,
                projectList:{projects:[{id:"p1",name:"가게"}]},
                automationSave:{id:"r-num",revision:4,enabled:false,active:0,problems:[],unread:[]},
            },
        });
        // Click grouped condition header to open condition dialog:
        await t.page.locator(".auto-group-of .auto-face").first().click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        // Switch operator from "다음 중 하나" (one-of) to "이보다 크면" (above):
        await dlg.getByRole("combobox",{name:"어떠하면"}).click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"이보다 크면"}).click();
        const valInput = dlg.getByLabel("기준");
        assert.equal(await valInput.inputValue(),"","switching integer one-of [1,2] to above must clear non-numeric value");
        // Clicking 확인 without typing must reject (never silently save "1, 2")!
        await dlg.getByRole("button",{name:"확인",exact:true}).click();
        await dlg.getByText("비교할 기준을 적으세요.").waitFor();
        // Typing decimal 1.5 on integer field must reject with integer message!
        await valInput.fill("1.5");
        await dlg.getByRole("button",{name:"확인",exact:true}).click();
        await dlg.getByText("비교할 기준을 정수로 적으세요.").waitFor();
        // Typing valid integer 5 closes dialog and saves numeric 5!
        await valInput.fill("5");
        await dlg.getByRole("button",{name:"확인",exact:true}).click();
        await dlg.waitFor({state:"detached"});
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "automationSave"));
        const saved = (await t.calls("automationSave")).at(-1).params;
        assert.deepEqual((saved.draft ?? saved.definition).steps[0].when,[{value:"{{score}}",is:"above",to:5}]);
    },
    async "Pass 12 automation: superseded loadChoices during project change unlocks edit view instead of leaving body.inert stuck (Pass 12 automation #1)"(t) {
        await begin(t,{
            rules:[line({id:"r-inert",name:"프로젝트 전환",project:"p",enabled:false,active:0})],
            read:rule({id:"r-inert",name:"프로젝트 전환",project:"p",enabled:false,active:0}),
            scope:{automation:"r-inert"},
        });
        await t.page.getByRole("button",{name:"고급",exact:true}).click();
        await t.page.locator(".auto-fields").first().waitFor();

        // Hold automationChoices & environmentList, switch project from 가게 (p) -> 창고 (q), then fire automation.rules (which triggers a superseding loadChoices turn)!
        await t.on("automationChoices",{held:true});
        await t.on("environmentList",{held:true});
        const projCombo = t.page.getByRole("combobox",{name:"프로젝트"});
        await projCombo.click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"창고"}).click();
        const c1 = await t.open("automationChoices",0);
        const e1 = await t.open("environmentList",0);
        assert.equal(await t.page.locator(".auto-body").evaluate(el => el.inert),true,"body is inert while loading choices for switched project");

        // Trigger background read() -> launches turn N+1 of loadChoices() superseding turn N:
        await t.tell("automation.rules",{});
        await t.page.waitForTimeout(350);
        const c2 = await t.open("automationChoices",1);
        const e2 = await t.open("environmentList",1);

        // Superseded turn N finishes first, then winning turn N+1 finishes -> body.inert MUST unlock cleanly to false!
        await t.answer(c1.number,{checkouts:[],repositories:[],profiles:[],accounts:[]});
        await t.answer(e1.number,{effective:{environment:"local"}});
        await t.settle();
        await t.answer(c2.number,{checkouts:[],repositories:[],profiles:[],accounts:[]});
        await t.answer(e2.number,{effective:{environment:"local"}});
        await t.page.waitForFunction(() => document.querySelector(".auto-body")?.inert === false);
        assert.equal(await t.page.locator(".auto-body").evaluate(el => el.inert),false,"winning loadChoices turn must unlock body.inert in edit view");
    },
    async "Pass 13 automation: non-tab views clear auto-body tabpanel role, account.changed reloads accounts, pending condition gets distinct key, AI phrase clears error on input, and prepare() opens modal immediately (Pass 13 automation #1-#5)"(t) {
        const preparedItem = {
            plugin:"plug",from:"플러그인",version:"1.0.0",id:"p-auto",title:"준비된 자동화",description:"설명",missing:[],
            blanks:[{id:"conn",title:"연결",type:"connection",at:[["trigger","settings","connection"]]}],
            automation:{trigger:{type:"manual",settings:{connection:"c1"}},steps:[]},
        };
        await begin(t,{
            rules:[line({id:"r-p13",name:"패스13",project:"p",enabled:false,active:0})],
            read:rule({id:"r-p13",name:"패스13",project:"p",enabled:false,active:0,definition:{trigger:{type:"manual",settings:{}},limit:1,steps:[{id:"ai1",type:"session.delegate",title:"확인",input:{runtime:"claude",environment:"local",prompt:"확인"}}]}}),
            scope:{automation:"r-p13"},
            answers:{
                pluginAutomations:{automations:[preparedItem]},
                accountList:{real:[],accounts:[],logins:[],profiles:[]},
            },
        });
        const body = t.page.locator(".auto-body");

        // #1: edit view sets role="tabpanel" + aria-labelledby; switching back to blocks -> create -> all-runs clears BOTH!
        await t.page.getByRole("button",{name:"고급",exact:true}).click();
        assert.equal(await body.getAttribute("role"),"tabpanel");
        assert.ok(await body.getAttribute("aria-labelledby"));
        await t.page.getByRole("tab",{name:"블록"}).click();
        assert.equal(await body.getAttribute("role"),null,"blocks view must clear role=tabpanel from .auto-body");
        assert.equal(await body.getAttribute("aria-labelledby"),null,"blocks view must clear aria-labelledby from .auto-body");

        // #2: account.changed while visible refreshes accountList!
        const acctBefore = (await t.calls("accountList")).length;
        await t.tell("account.changed",{});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "accountList").length > n,acctBefore);

        // #3 & #4: empty AI condition phrase error clears immediately on typing; adding pending condition focuses distinct [data-key=add-steps-waiting]!
        await t.page.locator('[data-key="add-steps"]').click();
        await t.page.locator(".ui-menu:popover-open").getByRole("menuitem",{name:"조건"}).click();
        const condDlg = t.page.locator("dialog[open]");
        await condDlg.waitFor();
        await condDlg.getByRole("button",{name:"확인",exact:true}).click();
        await condDlg.getByText("어떤 경우인지 적으세요.").waitFor();
        await condDlg.getByLabel("어떤 경우에 할까요?").fill("테스트 통과하면");
        assert.equal(await condDlg.getByText("어떤 경우인지 적으세요.").count(),0,"typing in AI condition phrase must immediately clear inline error");
        await condDlg.getByRole("button",{name:"확인",exact:true}).click();
        await condDlg.waitFor({state:"detached"});
        const waitingAdd = t.page.locator('[data-key="add-steps-waiting"]');
        await waitingAdd.waitFor();
        assert.equal(await t.page.locator('[data-key="add-steps"]').count(),1,"top-level add-steps stays distinct from pending add-steps-waiting");
        assert.equal(await waitingAdd.evaluate(el => el.closest(".auto-group-of") === document.activeElement),true,"adding pending condition must rest focus on the new pending condition group");

        // #1 (create / alone) + #5 (prepare() opens modal immediately while integrationState is held; Escape releases lock for immediate re-entry):
        await t.page.getByRole("button",{name:"고급",exact:true}).click();
        assert.equal(await body.getAttribute("role"),"tabpanel");
        await t.scope({create:true});
        await t.page.locator(".auto-start").waitFor();
        assert.equal(await body.getAttribute("role"),null,"create view (alone) must clear role=tabpanel");
        assert.equal(await body.getAttribute("aria-labelledby"),null,"create view (alone) must clear aria-labelledby");

        await t.on("integrationState",{held:true});
        await t.page.locator(".auto-prepared").getByRole("button",{name:/준비된 자동화/}).click();
        const prepCall1 = await t.open("integrationState");
        const prepDlg = t.page.locator("dialog[open]");
        await prepDlg.waitFor();
        assert.equal(await prepDlg.getByRole("button",{name:"만들기",exact:true}).getAttribute("aria-disabled"),"true","만들기 stays blocked while prepared choices load");
        await t.page.keyboard.press("Escape");
        await prepDlg.waitFor({state:"detached"});
        await t.settle();
        assert.equal((await t.calls("integrationState")).find(c => c.number === prepCall1.number)?.gone,true,"closing prepare modal via Escape must abort pending integrationState");
        await t.page.locator(".auto-prepared").getByRole("button",{name:/준비된 자동화/}).click();
        const prepCall2 = await t.open("integrationState");
        await t.answer(prepCall2.number,{connections:[{id:"c1",name:"Jira"}]});
        await prepDlg.getByRole("combobox",{name:"연결"}).waitFor();
        await t.page.keyboard.press("Escape");
        await prepDlg.waitFor({state:"detached"});
    },
    async "Pass 14 automation: background read loadChoices wakes flowView pendingOpen, and open prepare dialog updates accounts select when loadAccounts finishes (Pass 14 #11 & #12)"(t) {
        // #11: while background read() holds automationChoices, clicking a block sets pendingOpen and opens immediately when loadChoices finishes!
        const r = rule({definition:{trigger:{type:"manual",settings:{}},limit:3,steps:[{id:"s1",type:"delay",title:"잠깐 쉬기",input:{minutes:5}}]}});
        await begin(t,{read:r,answers:{automationCatalog:catalog,automationChoices:{checkouts:[],repositories:[],profiles:[],accounts:[]}}});
        await t.page.locator('[data-block="s1"] .auto-face').waitFor();
        await t.on("automationChoices",{held:true});
        await t.tell("automation.rules",{});
        const bgChoices = await t.open("automationChoices");
        await t.page.locator('[data-block="s1"] .auto-face').click();
        await t.settle();
        // Now resolve background automationChoices -> flowView MUST wake and open s1 editor!
        await t.answer(bgChoices.number,{checkouts:[],repositories:[],profiles:[],accounts:[]});
        await t.page.locator('[data-block="s1"] .auto-open').waitFor({timeout:4000});

        // #12: open prepare() dialog with an accounts blank while accountList is still held -> type in text blank -> accountList resolves -> accounts dropdown populates without losing typed text!
        await t.close();
        const prepAuto = {
            plugin:"plg",id:"p1",title:"계정 준비 자동화",from:"플러그인",version:"1.0.0",description:"설명",missing:[],
            blanks:[
                {id:"msg",title:"메모",type:"text",optional:true},
                {id:"acct",title:"계정",type:"accounts",optional:false},
            ],
            definition:{trigger:{type:"manual",settings:{}},limit:3,steps:[]},
        };
        const allPrepared = {...readings,automationList:{rules:[line()]},automationRead:rule(),projectList:{projects:[{id:"p",name:"가게"}]},automationCatalog:catalog,automationChoices:{checkouts:[],repositories:[],profiles:[],accounts:[]},pluginAutomations:{automations:[prepAuto]}};
        for (const [action,answer] of Object.entries(allPrepared)) {
            if (action === "accountList") await t.on(action,{held:true});
            else await t.on(action,{answer});
        }
        await t.panel("automation",{create:true});
        const acctCall = await t.open("accountList");
        await t.page.locator(".auto-prepared").getByRole("button",{name:/계정 준비 자동화/}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        const memo = dlg.getByLabel("메모 (선택)");
        await memo.waitFor();
        await memo.fill("입력 유지 확인");
        await t.answer(acctCall.number,{accounts:[{id:"a1",alias:"업무 계정",runtime:"claude"}],profiles:[{name:"work",accounts:["a1"]}]});
        await t.settle();
        assert.equal(await memo.inputValue(),"입력 유지 확인","updating accounts options in-place must preserve typed sibling text");
        await dlg.getByRole("combobox",{name:"계정"}).click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:/업무 계정/}).click();
        assert.equal(await dlg.getByRole("button",{name:"만들기",exact:true}).getAttribute("aria-disabled"),null,"selecting newly arrived account must unblock 만들기");
        await t.page.keyboard.press("Escape");
        await dlg.waitFor({state:"detached"});
    },
    async "Pass 15 automation: plugin picker keeps .ui-label, moved reread updates problems, blocks view reloads skills without stale overwrite, and turnTo confirms invalid code (Pass 15 automation #1-#4)"(t) {
        const skillCatalog = {
            ...catalog,
            operations:[
                ...catalog.operations,
                {id:"plug.send",title:"채널 알림",effect:"write",input:{properties:{channel:{type:"string",title:"채널","x-ccc-choices":"plug/channels"}}},output:{}},
            ],
            lists:[{id:"plug/channels",title:"채널",items:[{id:"c1",label:"#일반"}]}],
        };
        const r = rule({
            id:"r-p15",name:"패스15",project:"p",enabled:false,revision:1,active:0,problems:[],
            definition:{trigger:{type:"manual",settings:{}},limit:3,steps:[
                {id:"ai1",type:"session.delegate",input:{runtime:"claude",environment:"local",prompt:"실행",skill:{plugin:"plg",skill:"sk1"}}},
                {id:"ch1",type:"plug.send",input:{channel:"c1"}},
            ]},
        });
        await t.on("pluginSkills",{held:true});
        await begin(t,{
            rules:[line({id:"r-p15",name:"패스15",project:"p",enabled:false,active:0})],
            read:r,
            scope:{automation:"r-p15"},
            answers:{automationCatalog:skillCatalog,pluginChoices:{choices:[{value:"c1",label:"#일반"}],uses:[]}},
        });
        // #3: initial pluginSkills for project "p" is held -> switch crew project to "q" (resolves P2 skill) -> resolve slow "p" -> P2 skill stays rendered!
        await t.open("pluginSkills",0);
        const sP = (await t.calls("pluginSkills")).filter(c => c.open && c.params.project === "p").at(-1);
        assert.ok(sP,"expected open pluginSkills call for project p");
        await t.page.locator('[data-block="crew"] .auto-face').click();
        await t.page.locator('[data-block="crew"] .ui-select').first().click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"창고"}).click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "pluginSkills" && c.open && c.params?.project === "q"));
        const sQ = (await t.calls("pluginSkills")).filter(c => c.open && c.params.project === "q").at(-1);
        assert.ok(sQ,"expected open pluginSkills call for project q");
        await t.answer(sQ.number,{skills:[{plugin:"plg",skill:"sk1",command:"/plg:warehouse",description:"창고용"}]});
        await t.answer(sP.number,{skills:[{plugin:"plg",skill:"sk1",command:"/plg:shop",description:"가게용"}]});
        await t.page.locator('[data-block="ai1"]').getByText("창고용").waitFor();
        assert.equal(await t.page.locator('[data-block="ai1"]').getByText("가게용").count(),0,"late pluginSkills from previous project must not overwrite new project's skill");

        // #2: reread() returning same revision/definition with new problem ("moved") updates .auto-problems immediately!
        await t.on("automationRead",{answer:{...r,problems:[{text:"연동이 꺼져 있습니다."}]}});
        await t.tell("automation.rules",{});
        await t.page.locator(".auto-problems").getByText("연동이 꺼져 있습니다.").waitFor();

        // #1: visual editor plugin-list button keeps <span class="ui-label"> after names.read resolves!
        await t.page.getByRole("button",{name:"고급",exact:true}).click();
        const pickBtn = t.page.locator(".auto-pick").first();
        await pickBtn.waitFor();
        assert.equal(await pickBtn.locator(".ui-label").count(),1,".auto-pick must keep .ui-label child for busy spinner hiding");
        await pickBtn.locator(".ui-label").getByText("#일반").waitFor();

        // #4: switching to 전체 코드, typing invalid JSON, and clicking 블록 invokes turnTo confirm (signal abort on hide/scope covered in web-p15c unit test)!
        await t.page.getByRole("tab",{name:"전체 코드"}).click();
        const cm = t.page.locator(".cm-content");
        await cm.waitFor();
        await cm.click();
        await t.page.keyboard.press("Control+A");
        await t.page.keyboard.type("{bad json");
        await t.settle();
        await t.agrees(false);
        await t.page.getByRole("tab",{name:"블록"}).click();
        await t.settle();
        assert.ok((await t.said()).includes("? 저장하지 않은 변경"),"switching away from invalid code must prompt confirm via turnTo");
        assert.equal(await t.page.getByRole("tab",{name:"전체 코드"}).getAttribute("aria-selected"),"true","cancelling confirm keeps user on 전체 코드");
    },
    async "Pass 16 automation: removing deferred AI condition avoids bogus save and whole-step token strips 〔〕 brackets (Pass 16 automation #1 & #2)"(t) {
        const bracketCat = {
            ...catalog,
            operations:[
                ...catalog.operations,
                {id:"check.step",title:"검토",effect:"read",input:{type:"object",properties:{}},output:{type:"string",title:"검토 결과"}},
            ],
        };
        const r = rule({
            id:"r-p16",name:"패스16",project:"p",enabled:false,revision:1,active:0,problems:[],
            definition:{trigger:{type:"manual",settings:{}},limit:3,steps:[
                {id:"s1",type:"check.step",title:"〔검토〕",input:{}},
                {id:"ai1",type:"session.delegate",input:{runtime:"claude",environment:"local",prompt:"결과 확인"}},
            ]},
        });
        await begin(t,{
            rules:[line({id:"r-p16",name:"패스16",project:"p",enabled:false,active:0})],
            read:r,
            scope:{automation:"r-p16"},
            answers:{
                automationCatalog:bracketCat,
                automationSave:{id:"r-p16",revision:2,enabled:false,active:0,problems:[],unread:[]},
            },
        });

        // #1: add pending AI condition -> 0 automationSave calls; remove via 조건 지우기 -> STILL 0 automationSave calls!
        const savesBefore = (await t.calls("automationSave")).length;
        await t.page.locator('[data-key="add-steps"]').click();
        await t.page.locator(".ui-menu:popover-open").getByRole("menuitem",{name:"조건"}).click();
        const condDlg = t.page.locator("dialog[open]");
        await condDlg.waitFor();
        await condDlg.getByLabel("어떤 경우에 할까요?").fill("긴급하면");
        await condDlg.getByRole("button",{name:"확인",exact:true}).click();
        await condDlg.waitFor({state:"detached"});
        await t.page.locator('[data-key="add-steps-waiting"]').waitFor();
        assert.equal((await t.calls("automationSave")).length,savesBefore,"adding pending AI condition must defer saving judge step");
        await t.page.locator(".auto-group-of").getByRole("button",{name:"조건 지우기"}).click();
        await t.settle();
        assert.equal((await t.calls("automationSave")).length,savesBefore,"removing unused pending AI condition must send zero automationSave");

        // #2: open ai1 prompt, insert whole-step token for s1 ("〔검토〕") -> rendered token must strip 〔〕 cleanly!
        await t.page.locator('[data-block="ai1"] .auto-face').click();
        await t.page.locator('[data-block="ai1"] .auto-open').getByRole("button",{name:"값 넣기"}).click();
        const insertMenu = t.page.locator(".ui-menu:popover-open");
        await insertMenu.waitFor();
        const wholeItem = insertMenu.getByRole("menuitem",{name:/검토/}).first();
        await wholeItem.click();
        await t.settle();
        const promptVal = await t.page.locator('[data-block="ai1"] .auto-open textarea').first().inputValue();
        assert.match(promptVal,/〔검토〕/,"inserted whole-step token must use stripped title 〔검토〕: " + promptVal);
        assert.doesNotMatch(promptVal,/〔〔|〕〕/,"inserted whole-step token must not contain nested 〔〕 brackets: " + promptVal);
    },
    async "Pass 17 automation: hiding panel closes share/prepare dialogs, mapped issue create skips environmentList, auto-value pads only with auto-connect, and share clips surrogates (Pass 17 W3A)"(t) {
        const longEmojiName = "a".repeat(99) + "😀" + "tail";
        const catWithOut = {
            ...catalog,
            triggers:[
                {id:"schedule",title:"정한 시각",output:{type:"object",properties:{}}},
                {id:"manual",title:"직접",output:{type:"object",properties:{}}},
                {id:"issue.assigned",title:"이슈 배정",output:{type:"object",properties:{}}},
            ],
            operations:[
                ...catalog.operations,
                {id:"check.step",title:"검토",effect:"read",input:{type:"object",properties:{}},output:{type:"string",title:"검토 결과"}},
            ],
        };
        const r = rule({
            id:"r-p17",name:longEmojiName,project:"p",enabled:false,revision:1,active:0,problems:[],
            definition:{trigger:{type:"manual",settings:{}},limit:3,steps:[
                {id:"d1",type:"delay",input:{minutes:5}},
                {id:"s1",type:"check.step",input:{}},
                {id:"ai1",type:"session.delegate",input:{runtime:"claude",environment:"local",prompt:"실행"}},
            ]},
        });
        const prepAuto = {
            plugin:"plg",id:"p17",title:"준비 모달",from:"플러그인",version:"1.0.0",description:"설명",missing:[],
            blanks:[{id:"msg",title:"메모",type:"text",optional:true}],
            definition:{trigger:{type:"manual",settings:{}},limit:3,steps:[]},
        };
        await begin(t,{
            rules:[line({id:"r-p17",name:longEmojiName,project:"p",enabled:false,active:0})],
            read:r,
            scope:{automation:"r-p17"},
            projects:[{id:"p",name:"가게"}],
            answers:{
                automationCatalog:catWithOut,
                pluginAutomations:{automations:[prepAuto]},
                integrationState:{connections:[{id:"c1",name:"Jira",kind:"jira-cloud",token:true,tracks:true}],watches:[],mapping:{solutions:[{solution:"web",project:"p"}],fields:[],environment:"docker"}},
                automationCreate:{id:"r-p17-new",name:"검토",revision:1,enabled:false,active:0,problems:[],unread:[],versions:[],reviewed:[],since:0,definition:{trigger:{type:"issue.assigned",settings:{}},limit:1,steps:[]}},
            },
        });

        // 1) In 고급 (visualEditor): .auto-value label padding-right is 0px without .auto-connect and 96px with .auto-connect!
        await t.page.getByRole("button",{name:"고급",exact:true}).click();
        const withoutConnect = t.page.locator(".auto-value:not(:has(>.auto-connect)) > .ui-field > label").first();
        await withoutConnect.waitFor();
        assert.equal(await withoutConnect.evaluate(el => getComputedStyle(el).paddingRight),"0px","field without .auto-connect must not reserve 96px right padding");
        const withConnect = t.page.locator(".auto-value:has(>.auto-connect) > .ui-field > label").first();
        await withConnect.waitFor();
        assert.equal(await withConnect.evaluate(el => getComputedStyle(el).paddingRight),"96px","field with .auto-connect must reserve 96px right padding");

        // 2) share dialog clips surrogate-safely AND closes when panel hides (setVisible(false))!
        await t.page.locator(".auto-top").getByRole("button",{name:"자동화 메뉴"}).click();
        await t.page.locator(".ui-menu:popover-open").getByRole("menuitem",{name:"공유하기"}).click();
        const shareDlg = t.page.locator("dialog[open]");
        await shareDlg.waitFor();
        const shareTitle = await shareDlg.getByLabel("제목").inputValue();
        assert.ok(shareTitle.length <= 100);
        assert.equal(shareTitle.isWellFormed(),true,"share title input must not split UTF-16 surrogate pairs");
        await t.visible(false);
        await shareDlg.waitFor({state:"detached"});
        await t.visible(true);

        // 3) prepare dialog closes when panel hides (setVisible(false))!
        await t.scope({create:true});
        await t.page.locator(".auto-prepared").getByRole("button",{name:/준비 모달/}).click();
        const prepDlg = t.page.locator("dialog[open]");
        await prepDlg.waitFor();
        await t.visible(false);
        await prepDlg.waitFor({state:"detached"});
        await t.visible(true);

        // 4) make() for mapped issue.assigned rule (place=only()="p", ground.solutions=1, no named project) skips environmentList!
        const envBefore = (await t.calls("environmentList")).length;
        await t.on("environmentList",{failure:{code:"offline",kind:"outside",text:"environmentList must not be called for mapped issue rule"}});
        await t.page.locator(".auto-start").getByRole("button",{name:/새 Jira 이슈가 배정되면 개발 시작/}).click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "automationCreate"));
        assert.equal((await t.calls("environmentList")).length,envBefore,"mapped issue.assigned rule must skip environmentList");
    },
    async "Pass 18 automation: background pluginChoices prefetch in prepare() does not close open select popover or replace focused text input (Pass 18 #22)"(t) {
        const prepAuto = {
            plugin:"plg",id:"p18",title:"채널 준비 자동화",from:"플러그인",version:"1.0.0",description:"설명",missing:[],
            blanks:[
                {id:"msg",title:"메모",type:"text",optional:true},
                {id:"ch",title:"채널",type:"plg/channels",optional:true},
            ],
            definition:{trigger:{type:"manual",settings:{}},limit:3,steps:[]},
        };
        await begin(t,{
            rules:[line()],
            scope:{create:true},
            projects:[{id:"p",name:"가게"},{id:"q",name:"창고"}],
            answers:{
                pluginAutomations:{automations:[prepAuto]},
                automationChoices:{checkouts:[],repositories:[],profiles:[],accounts:[]},
            },
        });
        await t.on("pluginChoices",{held:true});
        await t.page.locator(".auto-prepared").getByRole("button",{name:/채널 준비 자동화/}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        const prefetch = await t.open("pluginChoices");
        const memo = dlg.getByLabel("메모 (선택)");
        await memo.waitFor();
        await memo.fill("조합 중");
        await memo.evaluate(el => { el.dataset.sameInput = "1"; });
        const projSel = dlg.getByRole("combobox",{name:"프로젝트"});
        await projSel.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();

        // Resolving background pluginChoices must NOT close open select popover or replace the text input DOM node!
        await t.answer(prefetch.number,{choices:[{value:"c1",label:"#일반"}],uses:[]});
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),1,"resolving background pluginChoices must keep open project select popover open");
        assert.equal(await dlg.locator('input[data-same-input="1"]').count(),1,"resolving background pluginChoices must not replace text input DOM node");
        assert.equal(await memo.inputValue(),"조합 중");
        await t.page.keyboard.press("Escape");
        await t.page.keyboard.press("Escape");
        await dlg.waitFor({state:"detached"});
    },
    async "Pass 20 automation: stale openWork loadChoices().then() does not tear down view switched before choices arrive (Pass 20 #10)"(t) {
        const runSummary = {id:"run-p20",rule:"r-p20",name:"패스20",event:{type:"manual"},status:"done",createdAt:1,endedAt:2,sessions:[]};
        await begin(t,{
            rules:[line({id:"r-p20",name:"패스20",project:"p",enabled:false,active:0})],
            read:rule({id:"r-p20",name:"패스20",project:"p",enabled:false,revision:1,active:0}),
            scope:{automation:"r-p20"},
            answers:{automationRuns:{runs:[runSummary]},automationRun:{...runSummary,steps:[]}},
        });
        // Enter runs view and open run-p20 so keepRun is truthy (main.inert stays false during reread -> openWork)!
        await t.page.getByRole("button",{name:"고급",exact:true}).click();
        await t.page.getByRole("tab",{name:"실행 기록"}).click();
        await t.page.locator('[data-key="run run-p20"]').click();
        await t.page.getByRole("button",{name:"← 목록"}).waitFor();
        await t.settle();

        // Hold reread()'s automationRead so read()'s own loadChoices() finishes first; then hold automationChoices before resolving automationRead so ONLY openWork()'s loadChoices() is held!
        await t.on("automationRead",{held:true});
        await t.tell("automation.rules",{});
        const rereadCall = await t.open("automationRead");
        await t.on("automationChoices",{held:true});
        await t.answer(rereadCall.number,rule({id:"r-p20",name:"패스20 갱신",project:"p",enabled:false,revision:2,active:0}));
        const heldChoices = await t.open("automationChoices");

        // While openWork's loadChoices() is pending, switch to 블록 tab (SAME work, newer turn) and mark body DOM!
        await t.page.getByRole("tab",{name:"블록"}).click();
        await t.settle();
        await t.page.locator(".auto-body").evaluate(el => {
            const m = document.createElement("span");
            m.dataset.keepP20 = "1";
            el.append(m);
        });
        // Resolving stale openWork loadChoices() must NOT tear down the mounted blocks view!
        await t.answer(heldChoices.number,{checkouts:[],repositories:[],profiles:[],accounts:[]});
        await t.settle();
        assert.equal(await t.page.locator('.auto-body [data-keep-p20="1"]').count(),1,"stale openWork loadChoices().then() must not tear down already-switched view");
    },
    async "Pass 21 automation: pendingOpen block does not steal focus from name input, and applied() persists activated rule even if list fails (Pass 21 #21, #22)"(t) {
        await begin(t,{read:rule({id:"r-p21",name:"패스21",enabled:false,active:0,revision:1}),rules:[line({id:"r-p21",name:"패스21",enabled:false,active:0})],scope:{automation:"r-p21"}});

        // #22: Move project to trigger choices load (held), click a block to set pendingOpen, then focus 자동화 이름 -> resolving choices must NOT steal focus from name input!
        await t.on("automationSave",{answer:rule({id:"r-p21",name:"패스21",project:"q",enabled:false,active:0,revision:2})});
        await t.on("automationRead",{answer:rule({id:"r-p21",name:"패스21",project:"q",enabled:false,active:0,revision:2})});
        await t.page.getByRole("button",{name:/^맡길 AI와 프로젝트/}).click();
        await t.on("automationChoices",{held:true});
        await t.page.getByRole("combobox",{name:"프로젝트"}).click();
        await t.page.getByRole("option",{name:"창고"}).click();
        const heldChoices = await t.open("automationChoices");

        await t.page.getByRole("button",{name:/^잠깐 쉬기/}).first().click();
        const nameInput = name(t);
        await nameInput.focus();
        assert.equal(await nameInput.evaluate(e => e === document.activeElement),true);

        await t.answer(heldChoices.number,{checkouts:[],repositories:[],profiles:[],accounts:[]});
        await t.settle();
        assert.equal(await nameInput.evaluate(e => e === document.activeElement),true,"flow.renew() pendingOpen must not steal focus from 자동화 이름");

        // #21: Apply rule where automationActivate succeeds (revision 3, enabled true) but follow-up automationList fails -> UI must still reflect enabled/active rev 3!
        await t.on("automationActivate",{held:true});
        await t.page.getByRole("button",{name:"켜기",exact:true}).click();
        const actCall = await t.open("automationActivate");
        await t.on("automationList",{failure:{code:"offline",kind:"outside",text:"목록 실패"}});
        await t.answer(actCall.number,rule({id:"r-p21",name:"패스21",project:"q",enabled:true,active:2,revision:3}));
        await t.settle();
        await t.page.getByRole("switch",{name:"켜짐"}).waitFor();
    },
    async "Pass 23 automation: stale w.startIn clears on project removal, error details open/closed state survives live run updates, and reply draft clears on automationAnswer success (Pass 23 #3-#5)"(t) {
        // Auto #3: needsProject rule selects project "p", then "p" disappears from projectList -> clicking 직접 시작 must block & not fire automationStart!
        const rStart = rule({id:"r-p23",name:"패스23",project:undefined,needsProject:true,enabled:true,active:1,revision:1});
        await begin(t,{
            rules:[line({id:"r-p23",name:"패스23",project:undefined,enabled:true,active:1})],
            read:rStart,
            scope:{automation:"r-p23"},
            projects:[{id:"p",name:"가게"},{id:"q",name:"창고"}],
        });
        await t.page.getByRole("button",{name:"고급",exact:true}).click();
        await t.page.getByRole("combobox",{name:"시작할 프로젝트"}).click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"가게"}).click();
        await t.on("projectList",{answer:{projects:[{id:"q",name:"창고"}]}});
        const projBefore = (await t.calls("projectList")).length;
        await t.tell("automation.rules",{});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "projectList").length > n,projBefore);
        await t.settle();
        await t.page.getByRole("button",{name:"직접 시작",exact:true}).click();
        await t.page.getByText("시작할 프로젝트를 선택하세요.").waitFor();
        assert.equal((await t.calls("automationStart")).length,0,"stale deleted project in w.startIn must not fire automationStart");

        // Auto #4 & #5: Error <details> keeps both expanded (given) & collapsed (foreign) states across live automation.run redraws, and reply draft clears on successful automationAnswer!
        const runInit = {
            id:"run-p23",rule:"r-p23",name:"패스23",version:1,event:{type:"manual",data:{}},status:"waiting",createdAt:1,sessions:[],
            steps:[
                {id:"s1",type:"delay",title:"오류1",activity:{state:"failed",group:0,attempts:[],input:{},requestId:"req1",error:{code:"offline",message:"",details:{info:"d1"}}}},
                {id:"s2",type:"delay",title:"오류2",activity:{state:"failed",group:0,attempts:[],input:{},requestId:"req2",error:{code:"code",message:"foreign boom",details:{info:"d2"}}}},
                {id:"s3",type:"delay",title:"질문",activity:{state:"waiting",group:0,attempts:[],input:{},requestId:"req3",wait:{id:"w1",reason:"answer",question:"답하세요"}}},
            ],
        };
        await t.on("automationRuns",{answer:{runs:[{id:"run-p23",rule:"r-p23",name:"패스23",event:{type:"manual"},status:"waiting",createdAt:1,sessions:[]}]}});
        await t.on("automationRun",{answer:runInit});
        await t.page.getByRole("tab",{name:"실행 기록"}).click();
        await t.page.locator('[data-key="run run-p23"]').click();
        const err1 = t.page.locator('details[data-key="error s1"]');
        const err2 = t.page.locator('details[data-key="error s2"]');
        await err1.waitFor();
        await err2.waitFor();
        assert.equal(await err1.evaluate(d => d.open),false);
        assert.equal(await err2.evaluate(d => d.open),true);
        await err1.locator("summary").click();
        await err2.locator("summary").click();
        assert.equal(await err1.evaluate(d => d.open),true);
        assert.equal(await err2.evaluate(d => d.open),false);

        // Live run update -> err1 stays open and err2 stays closed!
        await t.on("automationRun",{answer:{...runInit,message:"업데이트 1"}});
        await t.tell("automation.run",{run:"run-p23"});
        await t.page.getByText("업데이트 1").waitFor();
        assert.equal(await err1.evaluate(d => d.open),true,"expanded given-only error details must remain open across live updates");
        assert.equal(await err2.evaluate(d => d.open),false,"user-collapsed foreign error details must stay closed across live updates");

        // Auto #5: Type reply, submit -> automationAnswer succeeds -> draft cleared even if wait w1 still renders!
        const replyInput = t.page.locator('input[data-key="run-p23 w1"]');
        await replyInput.fill("이미 보낸 답변");
        await t.on("automationAnswer",{answer:{}});
        await t.on("automationRun",{answer:{...runInit,message:"업데이트 2"}});
        await t.page.getByRole("button",{name:"답변 보내기",exact:true}).click();
        await t.page.getByText("업데이트 2").waitFor();
        assert.equal(await replyInput.inputValue(),"","reply draft must clear after successful automationAnswer");
    },
    async "Pass 25 automation: blocks sees updated projects on refresh, trigger switch updates converted issue.start face, and delete clears dead DOM when list fails (Pass 25 #1-#3)"(t) {
        const issueCatalog = {
            ...catalog,
            triggers:[
                ...catalog.triggers,
                {id:"issue.assigned",title:"내게 새 이슈가 배정되면",output:{type:"object",properties:{issue:{type:"object",properties:{key:{type:"string"}}}}}},
            ],
            operations:[
                ...catalog.operations,
                {id:"issue.start",title:"이슈 시작",effect:"write",input:{type:"object",required:["issue"],properties:{issue:{...text,title:"이슈"},connection:{...text,title:"연결"}}},output:{}},
            ],
        };
        const issueDef = {
            trigger:{type:"issue.assigned",settings:{connection:"c1"}},limit:1,
            steps:[{id:"s1",type:"issue.start",input:{issue:"{{issue.key}}",connection:"c1"}}],
        };
        const rIssue = rule({id:"r-p25",name:"패스25",project:"p",definition:issueDef,enabled:false,active:undefined,revision:1});
        await begin(t,{
            rules:[line({id:"r-p25",name:"패스25",project:"p",trigger:"issue.assigned",enabled:false,active:undefined})],
            read:rIssue,
            scope:{automation:"r-p25"},
            projects:[{id:"p",name:"가게"}],
            answers:{automationCatalog:issueCatalog},
        });

        // Auto #1: Refresh adds project "본점" -> opening crew block shows "본점"!
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게"},{id:"q",name:"본점"}]}});
        const projBefore = (await t.calls("projectList")).length;
        await t.tell("plugin.changed",{});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "projectList").length > n,projBefore);
        await t.settle();
        await t.page.locator('[data-block="crew"] .auto-face').click();
        await t.page.getByRole("combobox",{name:"프로젝트"}).click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"본점"}).waitFor();
        await t.page.keyboard.press("Escape");

        // Auto #3: Open when block and switch trigger issue.assigned -> manual while keeping when open -> s1 face immediately updates!
        await t.page.locator('[data-block="when"] .auto-face').click();
        await t.page.locator('[data-block="when"]').getByRole("combobox").first().click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"직접"}).click();
        await t.settle();
        const s1Text = await t.page.locator('[data-block="s1"] .auto-face').innerText();
        assert.match(s1Text,/AI에게 맡기기/,"converted issue.start card face must immediately update to AI에게 맡기기");
        assert.match(s1Text,/채울 것:/,"converted issue.start card face must immediately show missing task warning");

        // Auto #2: Delete rule when follow-up automationList fails -> dead rule blocks cleared under 전체 실행 기록!
        await t.agrees(true);
        await t.on("automationDelete",{answer:{}});
        await t.on("automationList",{failure:{code:"offline",kind:"outside",text:"목록 실패"}});
        await t.on("automationRuns",{answer:{runs:[]}});
        await t.page.getByRole("button",{name:"자동화 메뉴"}).click();
        await t.page.locator(".ui-menu:popover-open").getByRole("menuitem",{name:"삭제"}).click();
        await t.page.locator("h2",{hasText:"전체 실행 기록"}).waitFor();
        await t.settle();
        assert.equal(await t.page.locator('[data-block="s1"]').count(),0,"deleted rule blocks must be cleared even when follow-up automationList fails");
    },
};
