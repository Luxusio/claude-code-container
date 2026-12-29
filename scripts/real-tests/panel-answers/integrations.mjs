import { strict as assert } from "node:assert";

const connection = (more = {}) => ({id:"j",kind:"jira-cloud",name:"회사 Jira",baseUrl:"https://j.example",email:"a",token:true,tracks:true,...more});
const watch = (id,more = {}) => ({id,connection:"j",query:"project = " + id,everySeconds:300,enabled:false,autoStart:false,...more});
const solution = {id:"s",name:"가게",match:["1.*"],project:"p",repositories:[]};
const mapping = (more = {}) => ({solutionField:"fixVersions",cycleField:"주기",runtime:"claude",profile:"default",environment:"local",prompt:"",solutions:[solution],...more});
const record = (more = {}) => ({id:"r",connection:"j",key:"A-1",title:"첫 이슈",origin:"manual",state:"started",at:1,main:"running",session:"x",checkouts:[{repository:"g",checkout:"c",branch:"a-1"}],
    plan:{solution:"s",project:"p",repositories:[{repository:"g",mode:"fork",base:"main"}],runtime:"claude",profile:"default",environment:"local"},...more});
const state = (more = {}) => ({connections:[connection()],kinds:[],watches:[watch("one"),watch("two")],limit:3,mapping:mapping(),revision:1,records:[],...more});
async function begin(t,first = state()) {
    await t.on("integrationState",{answer:first});
    await t.on("projectList",{answer:{projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/w/a-1"}]}]}});
    await t.on("integrationIssues",{answer:{issues:[],complete:true}});
    await t.on("integrationRepositories",{answer:{fork:true,repositories:[{id:"g",name:"shop",checkouts:["c"]}]}});
    await t.panel("integrations",{});
    await t.settle();
    return {news:async next => { await t.on("integrationState",{answer:next}); await t.tell("integration.changed"); await t.settle(); },
        tab:name => t.page.getByRole("tab",{name}).click(), press:async name => { await t.page.getByRole("button",{name,exact:true}).click(); await t.settle(); }};
}
const query = t => t.page.getByRole("textbox",{name:"JQL"});

/** Presses a control by keyboard and tells whether the focus is still at work in the panel, and where. "": at something that is no control. */
const pressed = t => async (name,role = "button") => {
    const control = t.page.getByRole(role,{name,exact:true}).first();
    await control.focus();
    await t.page.keyboard.press(role === "switch" ? " " : "Enter");
    await t.settle();
    return t.page.evaluate(() => { const e = document.activeElement; return e === document.body ? "nowhere" : e.tabIndex < 0 ? "" : e.getAttribute("aria-label") || e.labels?.[0]?.innerText.trim() || e.innerText.trim(); });
};

export const parts = {
    async "a missing e-mail and a name that is taken are told at their fields"(t) {
        const {tab,press} = await begin(t);
        await tab("연결");
        await press("연결 추가");
        for (const [name,at] of [["계정 이메일","email"],["이름","name"]]) {
            await t.on("integrationConnectionSave",{failure:{code:"invalid",kind:"input",message:"고치세요.",details:{field:at}}});
            await press("저장");
            const field = t.page.getByRole("textbox",{name});
            assert.deepEqual([await field.getAttribute("aria-invalid"),await field.evaluate(e => e === document.activeElement)],["true",true],name);
        }
    },
    async "a condition that nobody edits here follows what another window makes of it"(t) {
        const {news,press} = await begin(t);
        await news(state({watches:[watch("one",{query:"새 조건"}),watch("two")]}));
        assert.equal(await query(t).inputValue(),"새 조건");
        await query(t).fill("쓰는 중");
        await news(state({watches:[watch("one",{query:"또 다른 조건"}),watch("two")]}));
        assert.equal(await query(t).inputValue(),"쓰는 중");
        await t.on("integrationWatchSave",{answer:watch("one",{query:"쓰는 중"})});
        await t.on("integrationState",{answer:state({watches:[watch("one",{query:"쓰는 중"}),watch("two")]})});
        const looks = (await t.calls("integrationIssues")).length;
        await press("조건 저장");
        assert.deepEqual([await query(t).inputValue(),(await t.calls("integrationIssues")).length],["쓰는 중",looks]);
        await news(state({watches:[watch("two")]}));
        assert.equal(await query(t).inputValue(),"project = two");
    },
    async "a mapping that another window changed says how to get at the change"(t) {
        const {news,tab,press} = await begin(t), field = t.page.getByRole("textbox",{name:"솔루션을 정하는 필드"});
        await tab("솔루션 매핑");
        await field.fill("labels");
        await news(state({mapping:mapping({solutionField:"milestone"}),revision:2}));
        await press("매핑 저장");
        await t.page.getByText(/‘되돌리기’를 눌러 바뀐 매핑을 불러온 뒤/).waitFor();
        assert.deepEqual([(await t.calls("integrationMappingSave")).length,await field.inputValue()],[0,"labels"]);
    },
    async "a merge request without a title or a target leads to the field that is empty"(t) {
        const {press} = await begin(t,state({records:[record()]}));
        await t.on("integrationMergeRequests",{answer:{repositories:[{checkout:"c",repository:"shop",source:"a-1",target:"main",connection:"h",kind:"github",requests:[]}]}});
        await press("병합 요청");
        await t.page.getByText("새로 만들기 (a-1)").click();
        for (const name of ["대상 브랜치","제목"]) {
            const field = t.page.getByRole("textbox",{name});
            await field.fill(" ");
            await press("PR 만들기");
            assert.deepEqual([await field.getAttribute("aria-invalid"),await field.evaluate(e => e === document.activeElement)],["true",true],name);
        }
    },
    async "the long name of a base stays inside a narrow list of issues"(t) {
        await t.page.setViewportSize({width:380,height:800});
        await begin(t,state({records:[record({state:"waiting",reason:"mapping",text:"고르세요",main:undefined,session:undefined,bases:{base:"develop",choices:["develop","origin/" + "아주긴브랜치".repeat(12)]}})]}));
        assert.deepEqual(await t.page.evaluate(() => { const box = document.querySelector(".ccc-integrations"), end = box.getBoundingClientRect().right;
            return [...box.querySelectorAll("button .ui-label")].filter(b => b.getBoundingClientRect().right > end + 1).map(b => b.innerText); }),[]);
    },
    async "the keyboard goes on where it was after every change of a condition and an issue"(t) {
        const waiting = record({state:"waiting",reason:"environment",text:"컨테이너",main:undefined,session:undefined}), first = state({records:[waiting]});
        await begin(t,first);
        const at = pressed(t);
        for (const name of ["새 이슈 감시","찾은 이슈 자동 시작","새 이슈 감시"]) assert.notEqual(await at(name,"switch"),"nowhere",name);
        await t.on("integrationIssueStart",{answer:waiting});
        assert.equal(await at("다시 확인"),"다시 확인");
        await t.on("integrationIssueCancel",{answer:{...waiting,state:"dismissed"}});
        await t.on("integrationState",{answer:{...first,records:[]}});
        assert.equal(await at("취소"),"");
    },
    async "the keyboard goes to what was added to a mapping, and to no other action after a removal"(t) {
        const {tab} = await begin(t), at = pressed(t);
        await tab("솔루션 매핑");
        await t.settle();
        for (const name of ["솔루션 추가","저장소 추가","기준 브랜치 추가","값 추가","되돌리기"]) assert.notEqual(await at(name),"nowhere",name);
        for (const name of ["저장소 추가","기준 브랜치 추가"]) await at(name);
        for (const name of ["삭제","저장소 삭제","솔루션 삭제"]) assert.equal(await at(name),"",name);
        await t.page.getByRole("button",{name:"삭제",exact:true}).last().press("Enter");
        assert.equal(await t.page.evaluate(() => document.activeElement.dataset.key),"samples");
    },
    async "the keyboard goes into the form of a connection and back to the line of the connection"(t) {
        const {tab} = await begin(t), at = pressed(t);
        await tab("연결");
        await t.settle();
        assert.notEqual(await at("연결 추가"),"nowhere");
        assert.equal(await at("취소"),"");
        assert.notEqual(await at("수정"),"nowhere");
        assert.equal(await at("취소"),"");
        await at("수정");
        await t.on("integrationConnectionSave",{answer:{id:"j",baseUrl:"https://j.example"}});
        assert.equal(await at("저장"),"");
        await t.on("integrationConnectionRemove",{answer:{}});
        await t.on("integrationState",{answer:state({connections:[]})});
        assert.equal(await at("연결 삭제"),"");
    },
    async "the issues of a new connection come also when its token is stored a moment later"(t) {
        const {news} = await begin(t,state({connections:[],watches:[]}));
        await news(state({connections:[connection({token:false})],watches:[]}));
        assert.equal((await t.calls("integrationIssues")).length,0);
        await news(state({watches:[]}));
        assert.equal((await t.calls("integrationIssues")).length,1);
        await t.page.getByText("조건에 맞는 이슈가 없습니다.").waitFor({state:"attached"});
    },
    async "what leads to another tab takes the keyboard along"(t) {
        const waiting = record({state:"waiting",reason:"mapping",text:"값이 없습니다.",main:undefined,session:undefined});
        const {tab,news} = await begin(t,state({records:[waiting]})), at = async () => { await t.settle(); return t.page.evaluate(() => document.activeElement.dataset.key ?? document.activeElement.innerText); };
        await t.page.getByRole("button",{name:"매핑 설정"}).press("Enter");
        assert.equal(await at(),"samples");
        await tab("이슈");
        await news(state({connections:[],watches:[]}));
        await t.page.getByRole("tabpanel").getByRole("button",{name:"연결 추가"}).first().press("Enter");
        assert.match(await at(),/^이슈 서비스와 원격 저장소는 선택 사항입니다/);
    },
    async "a press on an issue or a connection counts when the list is drawn anew in the middle of it"(t) {
        const waiting = record({state:"waiting",reason:"environment",text:"컨테이너",main:undefined,session:undefined}), first = state({records:[waiting]});
        const {tab} = await begin(t,first);
        await t.on("integrationIssueCancel",{answer:{...waiting,state:"dismissed"}});
        const news = next => async () => { await t.on("integrationState",{answer:next}); await t.tell("integration.changed"); };
        await t.slowly(t.page.getByRole("button",{name:"취소",exact:true}),news({...first,records:[{...waiting,text:"아직 컨테이너"}]}),"integrationState");
        assert.equal((await t.calls("integrationIssueCancel")).length,1);
        await t.page.getByText("아직 컨테이너").waitFor();
        await tab("연결");
        await t.slowly(t.page.getByRole("button",{name:"연결 확인"}),news({...first,connections:[connection({name:"새 이름"})]}),"integrationState");
        assert.equal((await t.calls("integrationConnectionTest")).length,1);
        await t.page.locator("b",{hasText:"새 이름"}).waitFor();
    },
    async "the long name of a connection stays inside a narrow panel of mappings"(t) {
        await t.page.setViewportSize({width:380,height:800});
        const {tab} = await begin(t,state({connections:[connection({name:"아주긴연결이름".repeat(12)}),connection({id:"h",kind:"github",name:"나"})]}));
        await tab("솔루션 매핑");
        await t.settle();
        assert.deepEqual(await t.page.evaluate(() => { const box = document.querySelector(".ccc-integrations"), end = box.getBoundingClientRect().right;
            return [...box.querySelectorAll("button, button .ui-label")].filter(b => b.getBoundingClientRect().right > end + 1).map(b => b.className); }),[]);
    },
    async "a merge request that is being written keeps the focus while other issues change"(t) {
        const {news,press} = await begin(t,state({records:[record()]}));
        await t.on("integrationMergeRequests",{answer:{repositories:[{checkout:"c",repository:"shop",source:"a-1",target:"main",connection:"h",kind:"github",requests:[]}]}});
        await press("병합 요청");
        await t.page.getByText("새로 만들기 (a-1)").click();
        const text = t.page.getByRole("textbox",{name:"설명"});
        await text.focus();
        await t.page.keyboard.type("앞");
        await news(state({records:[record(),record({id:"q",key:"A-2",at:2,checkouts:[]})]}));
        await t.page.getByText("A-2").waitFor();
        await t.page.keyboard.type("뒤");
        await news(state({records:[record({main:"ended"}),record({id:"q",key:"A-2",at:2,checkouts:[]})]}));
        await t.page.getByRole("button",{name:"새 세션 시작"}).waitFor();
        await t.page.keyboard.type("끝");
        assert.equal(await text.inputValue(),"앞뒤끝");
        assert.equal(await text.getAttribute("maxlength"),"20000");
    },
    async "undoing the changes of a mapping shows what the server has now, and that can be changed"(t) {
        const {news,tab,press} = await begin(t), field = t.page.getByRole("textbox",{name:"솔루션을 정하는 필드"});
        await tab("솔루션 매핑");
        await field.fill("labels");
        await news(state({mapping:mapping({solutionField:"milestone"}),revision:2}));
        assert.equal(await field.inputValue(),"labels");
        await press("되돌리기");
        assert.equal(await field.inputValue(),"milestone");
        await t.on("integrationMappingSave",{answer:{revision:3}});
        await field.fill("repository");
        await press("매핑 저장");
        assert.deepEqual((await t.calls("integrationMappingSave")).map(c => [c.params.revision,c.params.mapping.solutionField]),[[2,"repository"]]);
    },
    async "a repository gets folders of its own while nobody knows whether they can be made"(t) {
        const {tab,press} = await begin(t);
        await t.on("integrationRepositories",{failure:{}});
        await t.scope({});
        await t.on("projectList",{answer:{projects:[{id:"p",name:"새 이름",checkouts:[]}]}});
        await tab("솔루션 매핑");
        await t.page.getByRole("textbox",{name:"솔루션을 정하는 필드"}).fill("labels");
        await t.tell("project.changed");
        await t.settle();
        await press("저장소 추가");
        assert.match(await t.page.getByRole("combobox",{name:"작업 폴더"}).textContent(),/이슈마다 따로 만들기/);
    },
    async "a condition that is not watched can be saved, whatever its hidden interval was"(t) {
        const {press} = await begin(t);
        await t.on("integrationWatchSave",{answer:watch("one")});
        const on = t.page.getByRole("switch",{name:"새 이슈 감시"});
        await on.click();
        await t.page.getByRole("spinbutton",{name:"확인 간격 (분)"}).fill("0");
        await on.click();
        await press("조건 저장");
        assert.deepEqual((await t.calls("integrationWatchSave")).map(c => c.params.everySeconds),[300]);
    },
    async "what is changed while a condition is being saved stays, and is not taken for saved"(t) {
        const {press} = await begin(t);
        await t.on("integrationWatchSave",{held:true});
        await query(t).fill("첫 글");
        await press("조건 저장");
        await query(t).fill("둘째 글");
        await t.answer((await t.open("integrationWatchSave")).number,watch("one",{query:"첫 글"}));
        await t.settle();
        assert.deepEqual([await query(t).inputValue(),await t.dirty()],["둘째 글",true]);
    },
    async "another condition takes the place of an unsaved one only if the user agrees"(t) {
        await begin(t);
        const turn = async () => { await t.page.getByRole("combobox",{name:"조건"}).click(); await t.page.getByRole("option",{name:/project = two/}).click(); await t.settle(); };
        await query(t).fill("쓰던 글");
        await t.agrees(false);
        await turn();
        assert.equal(await query(t).inputValue(),"쓰던 글");
        assert.match(await t.page.getByRole("combobox",{name:"조건"}).textContent(),/project = one/);
        await t.agrees(true);
        await turn();
        assert.equal(await query(t).inputValue(),"project = two");
    },
    async "a connection that is being written is not replaced by another one without asking"(t) {
        const {tab} = await begin(t,state({connections:[connection(),connection({id:"k",name:"집 Jira"})]}));
        await tab("연결");
        const edit = t.page.getByRole("button",{name:"수정"}), name = t.page.getByRole("textbox",{name:"이름"});
        await edit.first().click();
        await name.fill("쓰던 이름");
        await t.agrees(false);
        await edit.last().click();
        await t.settle();
        assert.equal(await name.inputValue(),"쓰던 이름");
    },
    async "the base that is chosen for one repository leaves the others of its solution alone"(t) {
        const fork = repository => ({repository,mode:"fork",bases:[{branch:"develop"}]}), solutions = [{...solution,repositories:[fork("g"),fork("h")]}];
        const waiting = record({state:"waiting",reason:"mapping",text:"고르세요",session:undefined,main:undefined,checkouts:[],bases:{base:"develop",choices:["refs/heads/develop","origin/develop"],repository:"h"}});
        const {press} = await begin(t,state({mapping:mapping({solutions}),records:[waiting]}));
        await t.on("integrationMappingSave",{answer:{revision:2}});
        await press("origin/develop 사용");
        const [{params}] = await t.calls("integrationMappingSave");
        assert.deepEqual(params.mapping.solutions[0].repositories.map(r => r.bases[0].branch),["develop","origin/develop"]);
    },
    async "a secret that the settings of the plugin have is not missing in the connection"(t) {
        const kinds = [{kind:"kit/forge",title:"Forge",tracker:true,provider:false,settings:[{key:"token",title:"토큰",type:"secret"}]}], own = more => connection({kind:"kit/forge",saved:[],...more});
        const {tab,news} = await begin(t,state({kinds,connections:[own({common:["token"]}),own({id:"k",name:"다른 곳",common:[]})]}));
        await tab("연결");
        await t.page.getByText("플러그인 값 사용").waitFor();
        await t.page.getByText("토큰 없음").waitFor();
        await news(state({kinds:[{...kinds[0],settings:[{...kinds[0].settings[0],required:false}]}],connections:[own({common:[]})]}));
        await t.page.getByText("준비됨").waitFor();
    },
    async "why a connection could not be saved is not said in the form of another one"(t) {
        const {tab} = await begin(t,state({connections:[connection(),connection({id:"k",name:"다른 Jira"})]})), edit = name => t.page.locator(".ig-item",{hasText:name}).getByRole("button",{name:"수정"}).click();
        await tab("연결");
        await edit("회사 Jira");
        await t.on("integrationConnectionSave",{held:true});
        await t.page.getByRole("button",{name:"저장",exact:true}).click();
        await edit("다른 Jira");
        const name = t.page.getByRole("textbox",{name:"이름"});
        await name.focus();
        await t.fail((await t.open("integrationConnectionSave")).number,{code:"invalid",kind:"input",details:{field:"baseUrl"}});
        await t.settle();
        assert.ok(await name.evaluate(e => e === document.activeElement));
        assert.equal(await t.page.locator('.ig-card [aria-invalid="true"]').count(),0);
        assert.equal(await t.page.locator(".ig-card .ui-notice").count(),0);
    },
    async "what is typed in a mapping stays when the repositories come late, and they are drawn afterwards"(t) {
        const {tab} = await begin(t);
        await t.on("integrationRepositories",{held:true});
        await t.on("projectList",{answer:{projects:[{id:"p",name:"새 이름",checkouts:[]}]}});
        await tab("솔루션 매핑");
        await t.tell("project.changed");
        await t.settle();
        const values = t.page.getByRole("textbox",{name:/ 값$/}).first();
        await values.focus();
        await t.page.keyboard.press("End");
        await t.page.keyboard.type(", 2");
        await t.answer((await t.open("integrationRepositories")).number,{fork:false,repositories:[{id:"g",name:"shop",checkouts:["c"]}]});
        await t.settle();
        await t.page.keyboard.type(".*, ");
        assert.equal(await values.inputValue(),"1.*, 2.*, ");
        await values.evaluate(e => { e.dataset.old = ""; e.blur(); });
        await t.settle();
        assert.equal(await t.page.locator("[data-old]").count(),0,"drawn once the user has left");
    },
    async "a condition that is being saved is not saved a second time by a form that was drawn anew"(t) {
        const {press} = await begin(t);
        await t.on("integrationWatchSave",{held:true});
        await t.page.getByRole("combobox",{name:"조건"}).click();
        await t.page.getByRole("option",{name:"새 조건"}).click();
        await press("새 조건 저장");
        await t.page.getByText("새 이슈 감시").click();
        await t.settle();
        await press("새 조건 저장");
        assert.equal((await t.calls("integrationWatchSave")).length,1);
        await t.answer((await t.open("integrationWatchSave")).number,watch("new"));
        await t.settle();
        assert.equal(await t.page.locator('.ig-card [aria-busy="true"]').count(),0);
    },
};
