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
    async "integrations guards dirty auto-search, reconnect search retry, limit on Tab, elsewhere connection scope, connections edge cases, and mapping preview race (Batch 5)"(t) {
        // 1) No auto-search on dirty query when token arrives!
        const {news,tab,press} = await begin(t,state({connections:[connection({token:false})],watches:[]}));
        await tab("이슈");
        const initialQuery = await query(t).inputValue();
        await query(t).fill("project = DIRTY");
        const beforeCalls = (await t.calls("integrationIssues")).length;
        await news(state({connections:[connection({token:true})],watches:[]}));
        assert.equal((await t.calls("integrationIssues")).length,beforeCalls,"dirty query skips auto-search when token arrives");

        // 2) Limit input preserved across drawTopLater when Tab moves focus to 적용, AND edits typed while saving survive reload!
        const limitInput = t.page.getByRole("spinbutton",{name:"동시에 개발할 이슈 수"});
        await limitInput.fill("5");
        await news(state({connections:[connection({token:true})],watches:[],limit:3}));
        await t.on("integrationLimitSave",{held:true});
        await limitInput.press("Tab");
        await t.page.keyboard.press("Enter");
        const limReq = await t.open("integrationLimitSave");
        assert.equal(limReq.params.limit,5);
        await limitInput.fill("7");
        await t.on("integrationState",{answer:state({connections:[connection({token:true})],watches:[],limit:5})});
        await t.answer(limReq.number,{});
        await t.settle();
        assert.equal(await limitInput.inputValue(),"7","limit edit typed while saving must not be wiped by reload");

        // 2b) Reconnect (gap) retries failed search even after a transient integrationState error, but skips retry when query is dirty!
        await query(t).fill(initialQuery);
        await query(t).evaluate(e => e.blur());
        await news(state({connections:[connection({token:true})],watches:[watch("one")]}));
        await t.on("integrationIssues",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.page.getByRole("combobox",{name:"조건"}).click();
        await t.page.getByRole("option",{name:/project = one/}).click();
        await t.settle();
        const afterFailCalls = (await t.calls("integrationIssues")).length;
        // First gap fails integrationState transiently -> reconnected flag must survive!
        await t.on("integrationState",{failure:{code:"offline",kind:"outside",text:"일시 오류"}});
        await t.tell("integration.changed",{},true);
        await t.settle();
        // Next load succeeds -> auto-retries integrationIssues!
        await t.on("integrationState",{answer:state({connections:[connection({token:true})],watches:[watch("one")]})});
        await t.on("integrationIssues",{answer:{issues:[{key:"R-1",title:"복구됨",status:"open",fields:{},decision:{state:"ready",explanation:[]}}],complete:true}});
        await t.tell("integration.changed",{});
        await t.page.getByText("복구됨").waitFor();
        assert.equal((await t.calls("integrationIssues")).length,afterFailCalls + 1,"reconnect retries failed search after transient state error");
        // Dirty query must NOT auto-retry on gap reconnect even after a failed search!
        await t.on("integrationIssues",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await press("조회");
        await query(t).fill("project = DIRTY_GAP");
        const beforeDirtyGap = (await t.calls("integrationIssues")).length;
        await t.on("integrationIssues",{answer:{issues:[],complete:true}});
        await t.tell("integration.changed",{},true);
        await t.settle();
        assert.equal((await t.calls("integrationIssues")).length,beforeDirtyGap,"dirty query must not auto-retry search on reconnect");
        await news(state({connections:[connection({token:true})],watches:[]}));

        // 3) start() elsewhere does not mutate another connection's matching issue key!
        await t.on("integrationIssues",{answer:{issues:[{key:"#1",title:"A #1",status:"open",fields:{},decision:{state:"ready",explanation:[]}}],complete:true}});
        await press("조회");
        await t.page.getByText("이슈 1개").waitFor();
        await news(state({
            connections:[connection({id:"j",name:"Conn A"}),connection({id:"k",name:"Conn B"})],
            records:[record({id:"rB",connection:"k",key:"#1",title:"B #1",state:"failed",main:undefined,session:undefined,checkouts:[]})],
            watches:[watch("one")],
        }));
        await t.on("integrationIssueStart",{answer:record({id:"rB",connection:"k",key:"#1",elsewhere:{session:{project:"p",session:"sb"}}})});
        await t.page.locator(".ig-item",{hasText:"B #1"}).getByRole("button",{name:"다시 시작"}).click();
        await t.settle();
        assert.equal(await t.page.locator(".ig-item",{hasText:"A #1"}).getByText("홈에서 시작한 작업이 진행 중입니다.").count(),0,"Conn B elsewhere must not mutate Conn A #1");

        // 4) Connections: missing plugin kind/saved renders 플러그인 꺼짐 without crash; edit disables service selector; partial save reloads orphan; non-finite number rejected!
        await news(state({
            kinds:[{kind:"kit/num",title:"NumPlugin",tracker:true,provider:false,settings:[{key:"port",title:"포트",type:"number"}]}],
            connections:[connection({id:"j"}),connection({id:"off",kind:"kit/gone",name:"꺼진 플러그인",token:true,saved:undefined})],
            watches:[],
        }));
        await tab("연결");
        await t.page.locator(".ig-item",{hasText:"꺼진 플러그인"}).getByText("플러그인 꺼짐").waitFor();
        await t.page.locator(".ig-item",{hasText:"회사 Jira"}).getByRole("button",{name:"수정"}).click();
        assert.equal(await t.page.getByRole("combobox",{name:"서비스"}).isDisabled(),true,"service selector disabled while editing");
        await press("취소");
        await press("연결 추가");
        await t.page.getByRole("combobox",{name:"서비스"}).click();
        await t.page.getByRole("option",{name:/NumPlugin/}).click();
        await t.page.getByLabel("포트").fill("1e999");
        await press("저장");
        await t.page.getByText("유효한 숫자를 입력하세요.").waitFor();
        assert.equal((await t.calls("integrationConnectionSave")).length,0);
        // Partial save (connection created, tokenSet fails) still reloads state so orphan appears!
        await press("취소");
        await press("연결 추가");
        await t.page.getByLabel("주소").fill("https://new.example");
        await t.page.getByLabel("계정 이메일").fill("a@b.c");
        await t.page.getByLabel("토큰").fill("tok");
        await t.on("integrationConnectionSave",{answer:{id:"new-1",baseUrl:"https://new.example"}});
        await t.on("integrationTokenSet",{failure:{code:"invalid",kind:"input",message:"틀림",details:{field:"baseUrl"}}});
        await t.on("integrationState",{answer:state({connections:[connection({id:"j"}),connection({id:"new-1",name:"Jira",baseUrl:"https://new.example",token:false})],watches:[]})});
        await press("저장");
        await t.page.locator(".ig-item",{hasText:"https://new.example"}).waitFor();

        // Deferred pendingCheck: when list is held during save+reload, integrationConnectionTest runs once list redraws after release!
        await t.on("integrationConnectionSave",{answer:{id:"def-1",baseUrl:"https://def.example"}});
        await t.on("integrationTokenSet",{answer:{}});
        await t.on("integrationConnectionTest",{answer:{account:"tester"}});
        await t.on("integrationState",{answer:state({connections:[connection({id:"j"}),connection({id:"def-1",name:"Deferred",baseUrl:"https://def.example",token:true})],watches:[]})});
        await press("취소");
        await press("연결 추가");
        await t.page.getByLabel("이름").fill("Deferred");
        await t.page.getByLabel("주소").fill("https://def.example");
        await t.page.getByLabel("계정 이메일").fill("d@b.c");
        await t.page.getByLabel("토큰").fill("tok2");
        await t.on("integrationTokenSet",{held:true});
        await press("저장");
        const tokCall = await t.open("integrationTokenSet");
        const heldBtn = t.page.locator(".ig-item",{hasText:"회사 Jira"}).getByRole("button",{name:"수정"});
        const box = await heldBtn.boundingBox();
        await t.page.mouse.move(box.x + box.width / 2,box.y + box.height / 2);
        await t.page.mouse.down();
        await t.answer(tokCall.number,{});
        await t.settle();
        assert.equal((await t.calls("integrationConnectionTest")).filter(c => c.params.id === "def-1").length,0,"test waits while list redraw is deferred");
        await t.page.mouse.up();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "integrationConnectionTest" && c.params.id === "def-1"));

        // 5) Mapping: out-of-order preview (slow real-issue preview vs fast sample preview) drops stale response, and stale "실제 이슈로 확인" when watches become [] while dirty shows inline notice without crash!
        await news(state({watches:[watch("one")]}));
        await tab("솔루션 매핑");
        await t.on("integrationPreview",{held:true});
        await t.page.getByLabel("솔루션 필드 값").fill("2.0");
        await press("실제 이슈로 확인");
        const firstPrev = await t.open("integrationPreview");
        await press("미리보기");
        const secondPrev = await t.open("integrationPreview",1);
        await t.answer(secondPrev.number,{samples:[{solution:["2.0"],cycle:[],decision:{state:"waiting",explanation:["최신 결과"]}}],issues:[]});
        await t.page.getByText("최신 결과").waitFor();
        await t.answer(firstPrev.number,{samples:[],issues:[{key:"A-1",title:"오래된 결과",decision:{state:"waiting",explanation:["오래된 결과"]}}]});
        await t.settle();
        assert.equal(await t.page.getByText("최신 결과").count(),1);
        assert.equal(await t.page.getByText("오래된 결과").count(),0,"stale out-of-order preview must not overwrite newer result");

        const solField = t.page.getByRole("textbox",{name:"솔루션을 정하는 필드"});
        await solField.fill("labels");
        await news(state({watches:[]}));
        const beforeStale = (await t.calls("integrationPreview")).length;
        await press("실제 이슈로 확인");
        await t.page.getByText("이슈 탭에서 조건을 먼저 저장하세요.").waitFor();
        assert.equal((await t.calls("integrationPreview")).length,beforeStale,"empty watches blocks stale 실제 이슈로 확인 without crashing");
    },
    async "per-connection non-Git field overrides stay non-circular and superseded search or preview failures stay silent (Step 4 C#1 & C#3)"(t) {
        // C#1: Adding per-connection overrides for two non-Git (Jira) connections must not create a circular reference or leak Mapping fields.
        const c1 = connection({id:"j1",kind:"jira-cloud",name:"회사 Jira"});
        const c2 = connection({id:"j2",kind:"jira-server",name:"사내 Jira"});
        const {tab,press} = await begin(t,state({connections:[c1,c2],watches:[watch("one",{connection:"j1"}),watch("two",{connection:"j1",query:"project = two"})]}));
        await tab("솔루션 매핑");
        await press("회사 Jira 따로 정하기");
        await press("사내 Jira 따로 정하기");
        assert.equal(await t.dirty(),true,"dirty() serializes draft without circular-reference error");
        await t.on("integrationMappingSave",{answer:{revision:2}});
        await press("매핑 저장");
        const saveCall = (await t.calls("integrationMappingSave")).at(-1);
        assert.deepEqual(saveCall.params.mapping.fields.map(f => Object.keys(f).sort()),[
            ["connection","cycleField","solutionField"],
            ["connection","cycleField","solutionField"],
        ]);

        // C#3 (preview): failing superseded integrationPreview must NOT fire a global failure toast.
        const failuresBeforePreview = (await t.failures()).length;
        await t.on("integrationPreview",{held:true});
        await t.page.getByLabel("솔루션 필드 값").fill("3.0");
        await press("실제 이슈로 확인");
        const prev1 = await t.open("integrationPreview",0);
        await press("미리보기");
        const prev2 = await t.open("integrationPreview",1);
        await t.answer(prev2.number,{samples:[{solution:["3.0"],cycle:[],decision:{state:"waiting",explanation:["최신 미리보기"]}}],issues:[]});
        await t.page.getByText("최신 미리보기").waitFor();
        await t.fail(prev1.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.settle();
        assert.equal((await t.failures()).length,failuresBeforePreview,"superseded preview failure must not show global toast");

        // C#3 (issues search): failing superseded integrationIssues must NOT fire a global failure toast or overwrite newer results.
        await tab("이슈");
        const failuresBeforeSearch = (await t.failures()).length;
        await t.on("integrationIssues",{held:true});
        await press("조회");
        const search1 = await t.open("integrationIssues",0);
        await t.page.getByRole("combobox",{name:"조건"}).click();
        await t.page.getByRole("option",{name:/project = two/}).click();
        const search2 = await t.open("integrationIssues",1);
        await t.answer(search2.number,{issues:[{key:"S-2",title:"최신 검색",status:"open",fields:{},decision:{state:"ready",explanation:[]}}],complete:true});
        await t.page.getByText("최신 검색").waitFor();
        await t.fail(search1.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.settle();
        assert.equal((await t.failures()).length,failuresBeforeSearch,"superseded search failure must not show global toast");
        assert.equal(await t.page.getByText("최신 검색").count(),1);
    },
    async "integrations skips auto-search for non-tracker connections, quiets closed MR errors, marks sessionless elsewhere, adopts mid-flight busy lock, locks partial save service, and preserves mapping error notice on deferred redraw (Step 4 P4D-9..P4D-14)"(t) {
        // P4D-9: Token arriving on a non-tracking (tracks:false) connection must NOT trigger integrationIssues.
        const gh = more => connection({id:"gh",kind:"github",name:"GitHub",tracks:false,...more});
        const {news,tab,press} = await begin(t,state({connections:[gh({token:false})],watches:[]}));
        const beforeTrack = (await t.calls("integrationIssues")).length;
        await news(state({connections:[gh({token:true})],watches:[]}));
        assert.equal((await t.calls("integrationIssues")).length,beforeTrack,"tracks:false connection must never auto-search issues");

        // P4D-10: Closing merge request drawer before integrationMergeRequests rejects keeps rejection quiet.
        await news(state({connections:[connection()],watches:[watch("one")],records:[record()]}));
        await t.on("integrationMergeRequests",{held:true});
        const failuresBeforeMr = (await t.failures()).length;
        await press("병합 요청");
        const mrCall = await t.open("integrationMergeRequests");
        await press("병합 요청");
        await t.fail(mrCall.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.settle();
        assert.equal((await t.failures()).length,failuresBeforeMr,"closed merge request lookup error must stay quiet");

        // P4D-11: elsewhere answer without a session still updates the shown issue row.
        await t.on("integrationIssues",{answer:{issues:[{key:"A-9",title:"세션 없는 외부 작업",status:"open",fields:{},decision:{state:"ready",explanation:[]}}],complete:true}});
        await press("조회");
        await t.page.getByText("세션 없는 외부 작업").waitFor();
        await t.on("integrationIssueStart",{answer:record({key:"A-9",elsewhere:{}})});
        await t.page.locator(".ig-item",{hasText:"세션 없는 외부 작업"}).getByRole("button",{name:"시작",exact:true}).click();
        await t.page.locator(".ig-item",{hasText:"세션 없는 외부 작업"}).getByText("홈에서 시작한 작업이 진행 중입니다.").waitFor();

        // P4D-12: Mid-flight record arrival during integrationIssueStart adopts the busy lock onto the new record id.
        await t.on("integrationIssues",{answer:{issues:[{key:"M-12",title:"중간 기록 도착",status:"open",fields:{},decision:{state:"ready",explanation:[]}}],complete:true}});
        await press("조회");
        await t.page.getByText("중간 기록 도착").waitFor();
        await t.on("integrationIssueStart",{held:true});
        await t.page.locator(".ig-item",{hasText:"중간 기록 도착"}).getByRole("button",{name:"시작",exact:true}).click();
        const startCall = await t.open("integrationIssueStart");
        await news(state({connections:[connection()],watches:[watch("one")],records:[record({id:"rec-m12",key:"M-12",title:"중간 기록 도착",state:"waiting",reason:"limit",text:"대기 중"})]}));
        const adoptedBtn = t.page.locator(".ig-item",{hasText:"중간 기록 도착"}).getByRole("button",{name:"다시 확인"});
        await adoptedBtn.waitFor();
        assert.equal(await adoptedBtn.getAttribute("aria-busy"),"true","mid-flight record adoption must keep busy lock on adopted row");
        await t.fail(startCall.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.settle();
        assert.equal(await adoptedBtn.getAttribute("aria-busy"),null,"adopted busy lock clears once start settles");
        assert.equal(await t.page.locator(".ig-item",{hasText:"중간 기록 도착"}).locator(".ig-problem .ui-notice").count(),1,"adopted row must render inline failure notice");

        // P4D-13: Partial save (connection saved, tokenSet held then fails) adopts created connection id and locks service selector.
        await tab("연결");
        await press("연결 추가");
        await t.page.getByLabel("이름").fill("부분저장");
        await t.page.getByLabel("주소").fill("https://partial.example");
        await t.page.getByLabel("계정 이메일").fill("p@b.c");
        await t.page.getByLabel("토큰").fill("tok-p");
        await t.on("integrationConnectionSave",{answer:{id:"partial-1",baseUrl:"https://partial.example"}});
        await t.on("integrationTokenSet",{held:true});
        await press("저장");
        const tok = await t.open("integrationTokenSet");
        await news(state({connections:[connection(),connection({id:"partial-1",name:"부분저장",baseUrl:"https://partial.example",token:false})],watches:[watch("one")]}));
        await t.fail(tok.number,{code:"invalid",kind:"input",message:"토큰 오류",details:{field:"token"}});
        await t.settle();
        assert.equal(await t.page.getByRole("combobox",{name:"서비스"}).isDisabled(),true,"partial save must lock service selector after adopting created connection id");
        await press("취소");

        // P4D-14: Deferred integrationRepositories redraw after blur must NOT wipe preview/save error notice (previewProblem) on mapping tab!
        await t.on("integrationRepositories",{held:true});
        await t.on("projectList",{answer:{projects:[{id:"p",name:"바뀐 가게",checkouts:[]}]}});
        await tab("솔루션 매핑");
        await t.tell("project.changed");
        await t.settle();
        const sampleVal = t.page.getByLabel("솔루션 필드 값");
        await sampleVal.fill("5.0");
        await t.on("integrationPreview",{failure:{code:"offline",kind:"outside",text:"미리보기 실패"}});
        await press("미리보기");
        const previewErr = t.page.locator('[data-key="mapping"] .ig-problem .ui-notice');
        await previewErr.waitFor();
        // Focus sampleVal and tag it so we prove make() defers until blur and genuinely redraws afterward:
        await sampleVal.focus();
        await sampleVal.evaluate(e => { e.dataset.old = "1"; });
        await t.answer((await t.open("integrationRepositories")).number,{fork:false,repositories:[{id:"g",name:"shop",checkouts:["c"]}]});
        await t.settle();
        assert.equal(await t.page.locator('[data-key="mapping"] [data-old]').count(),1,"redraw stays deferred while sampleVal has focus");
        await sampleVal.blur();
        await t.settle();
        assert.equal(await t.page.locator('[data-key="mapping"] [data-old]').count(),0,"deferred repository redraw ran on blur");
        assert.equal(await previewErr.count(),1,"deferred repository redraw must preserve previewProblem error notice");
    },
    async "integrations MR create and 상태 확인 restore keyboard focus to .ig-card instead of dropping to BODY (Step 4 P5C-10)"(t) {
        await begin(t,state({connections:[connection()],watches:[watch("one")],records:[record()]}));
        await t.on("integrationMergeRequests",{answer:{repositories:[{checkout:"c",kind:"github",connection:"c1",repository:"org/repo",source:"feat",target:"main",requests:[]}]}});
        await t.on("integrationMergeCreate",{answer:{id:"42",url:"https://github.com/org/repo/pull/42",state:"open",source:"feat",target:"main"}});
        await t.page.getByRole("button",{name:"병합 요청"}).click();
        const summary = t.page.locator(".ig-card details summary",{hasText:"새로 만들기"});
        await summary.waitFor();
        await summary.click();
        const createBtn = t.page.getByRole("button",{name:"PR 만들기"});
        await createBtn.focus();
        await t.page.keyboard.press("Enter");
        await t.page.getByText("PR #42").waitFor();
        const afterCreate = await t.page.evaluate(() => ({tag:document.activeElement?.tagName,cls:document.activeElement?.className}));
        assert.notEqual(afterCreate.tag,"BODY","MR create must not drop focus to BODY when details form is removed");
        assert.match(afterCreate.cls ?? "",/ig-card/);

        // Now test look() ("상태 확인") after unconfirmed create error replacing .ig-card -> focus lands on new .ig-card!
        await t.page.getByRole("button",{name:"병합 요청"}).click();
        await t.on("integrationMergeCreate",{failure:{code:"unconfirmed",kind:"unsure",text:"확인 불가"}});
        await t.page.getByRole("button",{name:"병합 요청"}).click();
        await summary.waitFor();
        await summary.click();
        await createBtn.click();
        const checkBtn = t.page.locator(".ig-card").getByRole("button",{name:"상태 확인"});
        await checkBtn.waitFor();
        await t.on("integrationMergeRequests",{answer:{repositories:[{checkout:"c",kind:"github",connection:"c1",repository:"org/repo",source:"feat",target:"main",requests:[{id:"43",url:"https://github.com/org/repo/pull/43",state:"open",source:"feat",target:"main"}]}]}});
        await checkBtn.focus();
        await t.page.keyboard.press("Enter");
        await t.page.getByText("PR #43").waitFor();
        const afterLook = await t.page.evaluate(() => ({tag:document.activeElement?.tagName,cls:document.activeElement?.className}));
        assert.notEqual(afterLook.tag,"BODY","MR 상태 확인 replacing .ig-card must not drop focus to BODY");
        assert.match(afterLook.cls ?? "",/ig-card/);
    },
    async "number inputs in issues limit and plugin connection settings preserve Chromium badInput across background updates and block save (Step 4 P6C plugins #1 & #2)"(t) {
        const numKind1 = {kind:"kit/num",title:"NumPlugin",settings:[{key:"port",title:"포트",type:"number"}]};
        const numKind2 = {kind:"kit/num",title:"NumPlugin",settings:[{key:"port",title:"포트",type:"number"},{key:"extra",title:"메모",type:"text"}]};
        const pluginConn = connection({id:"pconn",kind:"kit/num",name:"플러그인 연결",baseUrl:"",token:true,tracks:false,settings:{port:8080}});
        const {news,tab} = await begin(t,state({connections:[connection(),pluginConn],kinds:[numKind1],watches:[watch("one")]}));

        // plugins #1: typing "1e" in issues limit input survives background update + Tab and blocks Apply!
        const limitInput = t.page.getByLabel("동시에 개발할 이슈 수");
        await limitInput.click();
        await limitInput.fill("");
        await t.page.keyboard.type("1e");
        assert.equal(await limitInput.evaluate(e => e.validity.badInput),true);
        await limitInput.evaluate(e => { e.dataset.sameLimit = "1"; });
        await news(state({connections:[connection(),pluginConn],kinds:[numKind1],watches:[watch("one")],records:[record({id:"r-bg",state:"waiting",reason:"limit"})]}));
        const applyBtn = t.page.getByRole("button",{name:"적용",exact:true});
        await applyBtn.focus();
        await t.settle();
        assert.equal(await t.page.locator('input[data-same-limit="1"]').count(),1,"limit input DOM node must be preserved");
        assert.equal(await limitInput.evaluate(e => e.validity.badInput),true,"Chromium badInput must survive update and blur");
        await applyBtn.click();
        await t.page.getByText("1에서 50 사이로 입력하세요.").waitFor();
        assert.equal((await t.calls("integrationLimitSave")).length,0,"badInput must block integrationLimitSave");

        // plugins #2: typing "1e" in plugin number setting survives kinds update + Tab and blocks Save!
        await tab("연결");
        await t.page.locator(".ig-item",{hasText:"플러그인 연결"}).getByRole("button",{name:"수정"}).click();
        const portInput = t.page.getByLabel("포트");
        await portInput.click();
        await portInput.fill("");
        await t.page.keyboard.type("1e");
        assert.equal(await portInput.evaluate(e => e.validity.badInput),true);
        await portInput.evaluate(e => { e.dataset.samePort = "1"; });
        await news(state({connections:[connection(),pluginConn],kinds:[numKind2],watches:[watch("one")]}));
        const saveBtn = t.page.getByRole("button",{name:"저장",exact:true});
        await saveBtn.focus();
        await t.settle();
        assert.equal(await t.page.locator('input[data-same-port="1"]').count(),1,"plugin number input DOM node must be preserved while badInput");
        assert.equal(await portInput.evaluate(e => e.validity.badInput),true,"Chromium badInput must survive kinds update and blur");
        await saveBtn.click();
        await t.page.getByText("유효한 숫자를 입력하세요.").waitFor();
        assert.equal((await t.calls("integrationConnectionSave")).length,0,"badInput must block integrationConnectionSave");
    },
    async "plugin connection login failure shows 비밀값 다시 입력 focusing missing secret, and narrow container stacks ig-limit vertically (Step 4 P7C plugins #1 & #2)"(t) {
        const secretKind = {kind:"kit/sec",title:"SecretPlugin",settings:[
            {key:"apiKey",title:"API 키",type:"secret"},
            {key:"webhookSecret",title:"웹훅 비밀값",type:"secret"},
        ]};
        const pluginConn = connection({id:"psec",kind:"kit/sec",name:"비밀 플러그인",baseUrl:"",token:true,tracks:false,settings:{},saved:["apiKey"]});
        const {tab} = await begin(t,state({connections:[connection(),pluginConn],kinds:[secretKind],watches:[watch("one")]}));

        // plugins #2: constraining .ccc-integrations container to 280px stacks .ig-limit vertically (flex-direction: column).
        await t.page.evaluate(() => {
            const ig = document.querySelector(".ccc-integrations");
            if (ig) ig.style.width = "280px";
        });
        await t.settle();
        const limitDir = await t.page.locator(".ig-limit").evaluate(el => getComputedStyle(el).flexDirection);
        assert.equal(limitDir,"column",".ig-limit must switch to flex-direction: column at container <= 300px");
        await t.page.evaluate(() => {
            const ig = document.querySelector(".ccc-integrations");
            if (ig) ig.style.width = "";
        });

        // plugins #1: testing plugin connection with login error renders "비밀값 다시 입력" and focuses the first missing secret input (웹훅 비밀값).
        await tab("연결");
        await t.on("integrationConnectionTest",{failure:{code:"login",kind:"state",message:"인증 실패"}});
        await t.page.locator(".ig-item",{hasText:"비밀 플러그인"}).getByRole("button",{name:"연결 확인"}).click();
        const renewBtn = t.page.getByRole("button",{name:"비밀값 다시 입력"});
        await renewBtn.waitFor();
        assert.equal(await t.page.getByRole("button",{name:"토큰 다시 입력"}).count(),0,"plugin connection login failure must say 비밀값 다시 입력, not 토큰 다시 입력");
        await renewBtn.click();
        const missingSecret = t.page.getByLabel("웹훅 비밀값");
        await missingSecret.waitFor();
        assert.equal(await missingSecret.evaluate(el => el === document.activeElement),true,"비밀값 다시 입력 must focus the first unsaved secret input");
    },
    async "issues preserves badInput interval across redraws and does not hijack selection if user switches tab during reload (Step 4 P8C plugins/integrations #1 & #2)"(t) {
        const issue = {key:"BUG-42",title:"이슈 테스트",status:"open",fields:{},decision:{state:"ready",explanation:[]}};
        const {tab,press} = await begin(t,state({connections:[connection(),connection({id:"c2",name:"두 번째 Jira"})],watches:[watch("one",{enabled:true})]}));
        await t.on("integrationIssues",{answer:{issues:[issue],complete:true}});
        await press("조회");
        await t.page.getByText("BUG-42").waitFor();

        // #2: Typing malformed "1e" into 확인 간격 (분) survives drawForm() redraw (switching connection) and blocks save!
        const everyInput = t.page.getByLabel("확인 간격 (분)");
        await everyInput.click();
        await everyInput.fill("");
        await t.page.keyboard.type("1e");
        assert.equal(await everyInput.evaluate(e => e.validity.badInput),true);
        await everyInput.evaluate(e => { e.dataset.sameEvery = "1"; });
        await t.page.getByRole("combobox",{name:"연결"}).click();
        await t.page.getByRole("option",{name:"두 번째 Jira"}).click();
        await t.settle();
        assert.equal(await t.page.locator('input[data-same-every="1"]').count(),1,"확인 간격 input DOM node must survive drawForm() while badInput");
        assert.equal(await everyInput.evaluate(e => e.validity.badInput),true,"badInput must survive drawForm() redraw");
        await press("조건 저장");
        await t.page.getByText("0.5분에서 1440분 사이로 입력하세요.").waitFor();
        assert.equal((await t.calls("integrationWatchSave")).length,0,"badInput interval must block integrationWatchSave");

        // #1: Start BUG-42 -> switch to 연결 tab while post-start reload is in flight -> must show toast instead of calling app.select!
        await t.on("integrationIssueStart",{answer:record({key:"BUG-42",state:"started",plan:{project:"p"},session:"s-42"})});
        await t.on("integrationState",{held:true});
        await t.page.locator(".ig-item",{hasText:"BUG-42"}).getByRole("button",{name:"시작"}).click();
        const reloadCall = await t.open("integrationState");
        await tab("연결");
        const selectedBefore = (await t.opened()).filter(o => o[0] === "select").length;
        await t.answer(reloadCall.number,state({connections:[connection(),connection({id:"c2",name:"두 번째 Jira"})],watches:[watch("one",{enabled:true})]}));
        await t.settle();
        assert.equal((await t.opened()).filter(o => o[0] === "select").length,selectedBefore,"switching tab during post-start reload must not hijack navigation via app.select");
        assert.ok((await t.said()).some(s => s.includes("BUG-42 이슈: 세션을 시작했습니다.")),"switched-away start completion must announce via toast");
    },
    async "choice setting error clears on change, mapping revert/sample clear stale preview, and watch delete updates immediately before slow reload (Pass 9 integrations #3, #4 & #5)"(t) {
        const choiceKind = {kind:"kit/choice",title:"ChoicePlugin",tracker:true,provider:false,settings:[{key:"mode",title:"모드",type:"choice",choices:["a","b"]}]};
        const {tab,press} = await begin(t,state({
            kinds:[choiceKind],
            connections:[connection()],
            watches:[watch("one",{query:"project = ONE"}),watch("two",{query:"project = TWO"})],
        }));

        // integrations #5: deleting active watch with held reload immediately switches form to remaining watch and clears stale list!
        await t.on("integrationIssues",{answer:{issues:[{key:"ONE-1",title:"첫째 조건 이슈",status:"open",fields:{},decision:{state:"ready",explanation:[]}}],complete:true}});
        await press("조회");
        await t.page.getByText("ONE-1").waitFor();
        await t.agrees(true);
        await t.on("integrationWatchRemove",{answer:{}});
        await t.on("integrationState",{held:true});
        await t.on("integrationIssues",{answer:{issues:[{key:"TWO-1",title:"둘째 조건 이슈",status:"open",fields:{},decision:{state:"ready",explanation:[]}}],complete:true}});
        await press("조건 삭제");
        const reloadAfterDel = await t.open("integrationState");
        await t.page.getByText("TWO-1").waitFor();
        assert.equal(await t.page.getByText("ONE-1").count(),0,"stale issues from deleted watch must clear immediately");
        assert.equal(await t.page.getByText("연결된 이슈 서비스가 없습니다.").count(),0,"must not flash no-connection empty state");
        await t.answer(reloadAfterDel.number,state({kinds:[choiceKind],connections:[connection()],watches:[watch("two",{query:"project = TWO"})]}));
        await t.settle();

        // integrations #3: server field error on plugin choice setting clears when selecting another choice!
        await tab("연결");
        await press("연결 추가");
        await t.page.getByRole("combobox",{name:"서비스"}).click();
        await t.page.getByRole("option",{name:/ChoicePlugin/}).click();
        await t.on("integrationConnectionSave",{failure:{code:"invalid",kind:"input",text:"모드 오류",details:{field:"settings.mode"}}});
        await press("저장");
        await t.page.getByText("모드 오류").waitFor();
        await t.page.getByRole("combobox",{name:"모드"}).click();
        await t.page.getByRole("option",{name:"b",exact:true}).click();
        await t.settle();
        assert.equal(await t.page.getByText("모드 오류").count(),0,"changing choice select must clear inline server field error");
        await press("취소");

        // integrations #4: mapping "되돌리기" clears stale preview result, and "매핑 설정" (sample) clears result and drops in-flight preview!
        await tab("솔루션 매핑");
        await t.on("integrationPreview",{answer:{samples:[{solution:["9.0"],cycle:[],decision:{state:"waiting",explanation:["보여줄 미리보기"]}}],issues:[]}});
        await t.page.getByLabel("솔루션 필드 값").fill("9.0");
        await press("미리보기");
        await t.page.getByText("보여줄 미리보기").waitFor();
        await t.page.getByRole("textbox",{name:"솔루션을 정하는 필드"}).fill("customfield");
        await press("되돌리기");
        await t.settle();
        assert.equal(await t.page.getByText("보여줄 미리보기").count(),0,"takeOver (되돌리기) must clear stale preview result");

        // Hold slow preview, then click "매핑 설정" from an issue in 이슈 tab -> preview clears and late answer is dropped!
        await t.on("integrationPreview",{held:true});
        await press("미리보기");
        const slowPrev = await t.open("integrationPreview");
        await tab("이슈");
        await t.on("integrationIssues",{answer:{issues:[{key:"MAP-1",title:"매핑할 이슈",status:"open",fields:{solution:["7.0"]},decision:{state:"waiting",explanation:["매핑 필요"]}}],complete:true}});
        await press("조회");
        await t.page.locator(".ig-item",{hasText:"MAP-1"}).getByRole("button",{name:"매핑 설정"}).click();
        await t.answer(slowPrev.number,{samples:[{solution:["9.0"],cycle:[],decision:{state:"waiting",explanation:["늦게 온 낡은 미리보기"]}}],issues:[]});
        await t.settle();
        assert.equal(await t.page.getByText("늦게 온 낡은 미리보기").count(),0,"sample() must bump previewTurn and drop late preview response");
    },
    async "Pass 10 integrations: switching condition dropdown to watch on tokenless connection skips integrationIssues (Pass 10 integrations #1)"(t) {
        await t.on("integrationIssues",{answer:{issues:[],complete:true}});
        await begin(t,state({
            connections:[
                connection({id:"c-ok",name:"Jira OK",token:true}),
                connection({id:"c-no",name:"Jira NoTok",token:false}),
            ],
            watches:[
                watch("w-ok",{connection:"c-ok",query:"project = OK"}),
                watch("w-no",{connection:"c-no",query:"project = NO"}),
            ],
        }));
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "integrationIssues"));
        const callsBefore = (await t.calls("integrationIssues")).length;
        await t.page.getByRole("combobox",{name:"조건"}).click();
        await t.page.getByRole("option",{name:/Jira NoTok/}).click();
        await t.settle();
        assert.equal((await t.calls("integrationIssues")).length,callsBefore,"switching to a watch on a token:false connection must not call integrationIssues");
    },
    async "Pass 11 integrations: long connection name in .ig-base and long branch name in .ig-item stay within bounds without crushing inputs or title (Pass 11 plugins #1 & #2)"(t) {
        const longConnName = "아주긴연결이름".repeat(25);
        const longBranch = "origin/" + "아주긴브랜치이름".repeat(20);
        const longState = state({
            connections:[connection({id:"j",name:longConnName})],
            mapping:mapping({fields:[{connection:"j",solutionField:"fixVersions",cycleField:"labels"}]}),
            records:[record({
                state:"waiting",reason:"mapping",text:"고르세요",main:undefined,session:undefined,
                bases:{base:"develop",choices:["develop",longBranch]},
            })],
        });
        await t.page.setViewportSize({width:640,height:800});
        const {tab} = await begin(t,longState);

        // plugins #2: above 480px, long branch button in .ig-item > .ui-actions must NOT overflow .ccc-integrations or crush .ig-title!
        const itemMetrics = await t.page.evaluate(() => {
            const box = document.querySelector(".ccc-integrations");
            const title = box.querySelector(".ig-item .ig-title");
            const actions = box.querySelector(".ig-item .ui-actions");
            const br = box.getBoundingClientRect();
            const out = [...actions.querySelectorAll("button")].filter(b => b.getBoundingClientRect().right > br.right + 1).length;
            return {overflow:box.scrollWidth > box.clientWidth + 1,titleW:title.getBoundingClientRect().width,out};
        });
        assert.equal(itemMetrics.overflow,false,".ig-item with long branch name must not overflow above 480px");
        assert.equal(itemMetrics.out,0,"all .ig-item action buttons stay inside container");
        assert.ok(itemMetrics.titleW >= 150,`title must not be crushed above 480px, got ${itemMetrics.titleW}`);

        // plugins #1: in 솔루션 매핑, long connection name in .ig-base must NOT overflow or crush inputs at BOTH 640px and 380px!
        await tab("솔루션 매핑");
        await t.page.locator(".ig-base").first().waitFor();
        for (const width of [640,380]) {
            await t.page.setViewportSize({width,height:800});
            await t.settle();
            const baseMetrics = await t.page.evaluate(() => {
                const box = document.querySelector(".ccc-integrations");
                const row = [...box.querySelectorAll(".ig-base")].find(r => r.querySelector("button")?.textContent?.includes("만의 필드 삭제"));
                const br = box.getBoundingClientRect();
                const inputs = [...row.querySelectorAll("input")].map(i => i.getBoundingClientRect().width);
                const btn = row.querySelector("button").getBoundingClientRect();
                return {overflow:box.scrollWidth > box.clientWidth + 1,inputs,btnRight:btn.right,boxRight:br.right};
            });
            assert.equal(baseMetrics.overflow,false,`.ig-base must not overflow at ${width}px`);
            assert.ok(baseMetrics.btnRight <= baseMetrics.boxRight + 1,`.ig-base button must stay within ${width}px container`);
            assert.ok(baseMetrics.inputs.every(w => w >= 100),`.ig-base inputs must not be crushed at ${width}px: ${JSON.stringify(baseMetrics.inputs)}`);
        }
    },
    async "Pass 13 integrations: retry after initial load failure restores focus into active tab view, and mapping custom-run details stays open across redraws and resets on revert (Pass 13 plugins #2 & #3)"(t) {
        // #2: initial integrationState failure -> focus "다시 시도" and click -> succeeds hiding status -> focus lands inside visible tab view (NOT BODY)!
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게",checkouts:[]}]}});
        await t.on("integrationState",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.panel("integrations",{});
        const retryBtn = t.page.locator(".ccc-integrations .ui-notice").getByRole("button",{name:"다시 시도"});
        await retryBtn.waitFor();
        await retryBtn.focus();
        await t.on("integrationState",{answer:state({mapping:mapping({solutions:[{id:"sol1",name:"결제",match:["pay"],project:"p",repositories:[]}]})})});
        await retryBtn.click();
        await retryBtn.waitFor({state:"detached"});
        const focusedTag = await t.page.evaluate(() => document.activeElement?.tagName);
        assert.notEqual(focusedTag,"BODY","recovering from initial integrationState failure must not drop focus to BODY");

        // #3: in 솔루션 매핑 tab, opening "이 솔루션만 다르게 실행" details survives redraws (솔루션 추가) and resets closed on 되돌리기!
        await t.page.getByRole("tab",{name:"솔루션 매핑"}).click();
        const detailsEl = t.page.locator("details",{hasText:"이 솔루션만 다르게 실행"}).first();
        await detailsEl.waitFor();
        assert.equal(await detailsEl.evaluate(el => el.open),false);
        await detailsEl.locator("summary").click();
        assert.equal(await detailsEl.evaluate(el => el.open),true);
        await t.page.getByRole("button",{name:"솔루션 추가"}).click();
        await t.settle();
        assert.equal(await t.page.locator("details",{hasText:"이 솔루션만 다르게 실행"}).first().evaluate(el => el.open),true,"opening custom-run details must persist across redraws");
        await t.page.getByRole("button",{name:"되돌리기"}).click();
        await t.settle();
        assert.equal(await t.page.locator("details",{hasText:"이 솔루션만 다르게 실행"}).first().evaluate(el => el.open),false,"되돌리기 (takeOver) must reset custom-run details back to closed");
    },
    async "Pass 14 integrations: retrying inline errors preserves focus off BODY while in flight, on repeated failure, and on recovery (Pass 14 integrations #17)"(t) {
        // 1) Initial load repeated failure keeps focus on "다시 시도":
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게",checkouts:[]}]}});
        await t.on("integrationState",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.panel("integrations",{});
        const initRetry = t.page.locator(".ccc-integrations .ui-notice").getByRole("button",{name:"다시 시도"});
        await initRetry.waitFor();
        await initRetry.focus();
        await initRetry.click();
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement?.textContent?.trim()),"다시 시도","repeated initial load failure must restore focus to retry button");

        // 2) Connection test inline error retry: in-flight rests on .ig-item, repeated failure returns to "다시 시도", success stays off BODY!
        await t.on("integrationState",{answer:state({connections:[{id:"c1",kind:"jira-cloud",name:"Jira",baseUrl:"https://a.atlassian.net",token:true,tracks:true,settings:{}}]})});
        await initRetry.click();
        await t.page.getByRole("tab",{name:"연결"}).click();
        await t.on("integrationConnectionTest",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.page.getByRole("button",{name:"연결 확인"}).click();
        const connRetry = t.page.locator(".ig-item .ui-notice").getByRole("button",{name:"다시 시도"});
        await connRetry.waitFor();
        await t.on("integrationConnectionTest",{held:true});
        await connRetry.focus();
        await connRetry.click();
        const testCall = await t.open("integrationConnectionTest");
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","in-flight inline retry must rest focus on container, not BODY");
        await t.fail(testCall.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement?.textContent?.trim()),"다시 시도","repeated inline failure must restore focus to retry button");
        await t.on("integrationConnectionTest",{answer:{account:"kim"}});
        await t.page.locator(".ig-item .ui-notice").getByRole("button",{name:"다시 시도"}).click();
        await t.settle();
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","inline retry recovery must not drop focus to BODY");
    },
    async "Pass 16 integrations: failed integrationRepositories does not storm on mapping redraws and recovers on repository.changed (Pass 16 integrations #1)"(t) {
        const {tab} = await begin(t);
        await t.on("integrationRepositories",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.tell("repository.changed",{});
        await tab("솔루션 매핑");
        await t.page.waitForFunction(() => globalThis.t.failures.length >= 1);
        const callsAfterFirstFail = (await t.calls("integrationRepositories")).length;
        // Adding another solution redraws mapping -> must NOT storm integrationRepositories for already-failed project p!
        await t.page.getByRole("button",{name:"솔루션 추가"}).click();
        await t.settle();
        assert.equal((await t.calls("integrationRepositories")).length,callsAfterFirstFail,"redraw after failed integrationRepositories must not re-fetch automatically");
        // repository.changed clears failed cache so next load succeeds cleanly!
        await t.on("integrationRepositories",{answer:{fork:false,repositories:[{id:"g",name:"shop",checkouts:["c"]}]}});
        await t.tell("repository.changed",{});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "integrationRepositories").length > n,callsAfterFirstFail);
        assert.equal((await t.calls("integrationRepositories")).length,callsAfterFirstFail + 1,"repository.changed must clear failed cache and fetch repositories");
    },
    async "Pass 17 integrations: agreed() drops stale auto-start confirm on tab switch and switching tab or hiding closes popovers (Pass 17 W3B)"(t) {
        const w1 = watch("w1",{query:"project = A",enabled:true,autoStart:true});
        const {tab,press} = await begin(t,state({
            connections:[connection()],
            watches:[w1],
        }));

        // #9a: open condition select popover in 이슈 tab -> switch to 연결 tab -> popover closes & aria-expanded resets!
        const condSelect = t.page.locator('[data-key="watch"]');
        await condSelect.waitFor();
        await condSelect.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        await tab("연결");
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"switching integrations tabs must close open select popovers");
        assert.equal(await condSelect.getAttribute("aria-expanded"),"false");

        // #9b: open service select in 연결 tab -> setVisible(false) closes popover!
        await press("연결 추가");
        const svcSelect = t.page.getByRole("combobox",{name:"서비스"});
        await svcSelect.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        await t.visible(false);
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"setVisible(false) must close integrations select popovers");
        assert.equal(await svcSelect.getAttribute("aria-expanded"),"false");
        await t.visible(true);
        await press("취소");

        // #8: click 조건 저장 on enabled+autoStart watch with held integrationIssues -> switch tab to 연결 -> resolve -> 0 confirms and 0 saves!
        await tab("이슈");
        await t.on("integrationIssues",{held:true});
        await t.on("integrationWatchSave",{answer:w1});
        await t.agrees(true);
        const saidBefore = (await t.said()).length;
        await press("조건 저장");
        const checkCall = await t.open("integrationIssues");
        await tab("연결");
        await t.answer(checkCall.number,{issues:[{key:"A-1",title:"이슈",status:"open",fields:{},decision:{state:"ready",explanation:[]}}],complete:true});
        await t.settle();
        const newSaid = (await t.said()).slice(saidBefore);
        assert.equal(newSaid.some(s => String(s).startsWith("?")),false,"switching tab during agreed() must not pop auto-start confirm");
        assert.equal((await t.calls("integrationWatchSave")).length,0,"switching tab during agreed() must not call integrationWatchSave");
    },
    async "Pass 18 integrations: non-finite plugin number input (1e999) and inline error survive kinds redraw and block save (Pass 18 #25)"(t) {
        const numKind1 = {kind:"kit/num",title:"NumPlugin",settings:[{key:"port",title:"포트",type:"number"}]};
        const numKind2 = {kind:"kit/num",title:"NumPlugin v2",settings:[{key:"port",title:"포트",type:"number"}]};
        const pluginConn = connection({id:"p1",kind:"kit/num",name:"플러그인 연결",baseUrl:"",token:true,tracks:false,settings:{port:8080},saved:[]});
        const {tab,news} = await begin(t,state({connections:[connection(),pluginConn],kinds:[numKind1],watches:[watch("one")]}));
        await tab("연결");
        await t.page.locator(".ig-item",{hasText:"플러그인 연결"}).getByRole("button",{name:"수정"}).click();
        const portInput = t.page.getByLabel("포트");
        await portInput.fill("1e999");
        await portInput.evaluate(e => { e.dataset.samePort = "1"; });
        const saveBtn = t.page.getByRole("button",{name:"저장",exact:true});
        await saveBtn.click();
        await t.page.getByText("유효한 숫자를 입력하세요.").waitFor();
        assert.equal((await t.calls("integrationConnectionSave")).length,0);

        // Background kinds redraw must preserve the invalid input DOM node & inline error without wiping it!
        await news(state({connections:[connection(),pluginConn],kinds:[numKind2],watches:[watch("one")]}));
        await saveBtn.focus();
        await t.settle();
        assert.equal(await t.page.locator('input[data-same-port="1"]').count(),1,"non-finite number input DOM node must survive kinds redraw");
        const portState = await portInput.evaluate(e => ({bad:e.validity.badInput,value:e.value,invalid:e.getAttribute("aria-invalid")}));
        assert.equal(portState.bad || portState.value === "1e999",true,"non-finite number input must remain invalid/preserved across kinds redraw: " + JSON.stringify(portState));
        assert.equal(portState.invalid,"true","aria-invalid must survive kinds redraw");
        assert.equal(await t.page.getByText("유효한 숫자를 입력하세요.").count(),1,"inline numeric validation error must survive kinds redraw");
        await saveBtn.click();
        await t.settle();
        assert.equal((await t.calls("integrationConnectionSave")).length,0,"preserved non-finite input must still block integrationConnectionSave");
    },
    async "Pass 19 integrations: non-finite watch interval (1e999) survives drawForm redraw and blocks integrationWatchSave (Pass 19 #7)"(t) {
        const {press} = await begin(t,state({
            connections:[connection(),connection({id:"c2",name:"두 번째 Jira"})],
            watches:[watch("one",{enabled:true,everySeconds:300})],
        }));
        const everyInput = t.page.getByLabel("확인 간격 (분)");
        await everyInput.fill("1e999");
        await everyInput.evaluate(e => { e.dataset.sameEveryP19 = "1"; });
        await press("조건 저장");
        await t.page.getByText("0.5분에서 1440분 사이로 입력하세요.").waitFor();
        assert.equal((await t.calls("integrationWatchSave")).length,0,"non-finite interval must block integrationWatchSave");

        // Redraw via connection switch -> exact input DOM node, invalid state, and inline error must survive!
        await t.page.getByRole("combobox",{name:"연결"}).click();
        await t.page.getByRole("option",{name:"두 번째 Jira"}).click();
        await t.settle();
        assert.equal(await t.page.locator('input[data-same-every-p19="1"]').count(),1,"non-finite watch interval input node must survive drawForm()");
        const st = await everyInput.evaluate(e => ({bad:e.validity.badInput,value:e.value,invalid:e.getAttribute("aria-invalid")}));
        assert.equal(st.bad || st.value === "1e999",true,"non-finite watch interval must remain invalid/preserved across drawForm: " + JSON.stringify(st));
        assert.equal(st.invalid,"true","aria-invalid must survive drawForm");
        assert.equal(await t.page.getByText("0.5분에서 1440분 사이로 입력하세요.").count(),1,"inline range error must survive drawForm");
        await press("조건 저장");
        await t.settle();
        assert.equal((await t.calls("integrationWatchSave")).length,0,"preserved non-finite interval must still block save");
    },
    async "Pass 21 integrations: stale preview response cannot overwrite subsequent validation error in mapping view (Pass 21 #15)"(t) {
        const {tab,press} = await begin(t);
        await tab("솔루션 매핑");
        await t.on("integrationPreview",{held:true});
        await press("미리보기");
        const firstPreview = await t.open("integrationPreview");

        // Clear required solutionField and click 실제 이슈로 확인 while 미리보기 is still in flight -> hits early client-side validation error & bumps previewTurn!
        await t.page.getByRole("textbox",{name:"솔루션을 정하는 필드"}).fill("");
        await press("실제 이슈로 확인");
        await t.page.getByText("필드 이름과 기본 프로필을 입력하세요.").waitFor();

        // Resolving stale firstPreview must NOT populate stale preview result!
        await t.answer(firstPreview.number,{samples:[{solution:["1.0"],cycle:[],decision:{state:"waiting",explanation:["오래된 미리보기 P21"]}}],issues:[]});
        await t.settle();
        assert.equal(await t.page.getByText("오래된 미리보기 P21").count(),0,"stale preview response must be ignored after subsequent validation failure");
        assert.equal(await t.page.getByText("필드 이름과 기본 프로필을 입력하세요.").count(),1,"validation error must remain visible");
    },
    async "Pass 22 integrations: MR loading visible, hidden-tab error toasts, undo during mapping save, dirty mapping updates, and removeToken clears draft placeholder (Pass 22 #1-#5)"(t) {
        const secKind = {kind:"kit/sec",title:"SecretPlugin",settings:[{key:"apiKey",title:"API 키",type:"secret"}]};
        const pluginConn = connection({id:"psec",kind:"kit/sec",name:"비밀 플러그인",baseUrl:"",token:true,tracks:false,settings:{},saved:["apiKey"]});
        const rec = record({id:"r-p22",key:"BUG-22",state:"started",plan:{project:"p",repositories:[]},checkouts:[{checkout:"c",repository:"repo",branch:"feat",base:"main"}]});
        const st1 = state({kinds:[secKind],connections:[connection(),pluginConn],watches:[watch("one")],records:[rec]});
        const {tab,press} = await begin(t,st1);

        // Integ #1 & #2: MR loading text "확인하는 중" stays visible while in flight, and switching tab before rejection triggers global toast!
        await t.on("integrationMergeRequests",{held:true});
        await t.page.locator(".ig-item",{hasText:"BUG-22"}).getByRole("button",{name:"병합 요청"}).click();
        const mrWait = t.page.locator(".ig-wide",{hasText:"확인하는 중"});
        await mrWait.waitFor({state:"visible"});
        const mrCall = await t.open("integrationMergeRequests");
        const failuresBefore = (await t.failures()).length;
        await tab("연결");
        await t.fail(mrCall.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.page.waitForFunction(n => globalThis.t.failures.length > n,failuresBefore);

        // Integ #5: Editing plugin connection -> clicking 비밀값 삭제 clears "바꿀 때만 입력" placeholder!
        await t.agrees(true);
        await t.page.locator('[data-key="edit:psec"]').click();
        const secInput = t.page.getByLabel("API 키");
        assert.equal(await secInput.getAttribute("placeholder"),"바꿀 때만 입력");
        await t.on("integrationTokenSet",{answer:{}});
        await t.on("integrationState",{answer:state({kinds:[secKind],connections:[connection(),{...pluginConn,saved:[]}],watches:[watch("one")],records:[rec]})});
        await t.page.locator('[data-key="clear:psec"]').click();
        await t.page.waitForFunction(() => document.querySelector('input[type="password"]')?.getAttribute("placeholder") === "");

        // Integ #3 & #4: Undo while mapping save is in flight loads newly saved mapping cleanly, and dirty mapping updates project list & watch blocked!
        await tab("솔루션 매핑");
        const solField = t.page.getByRole("textbox",{name:"솔루션을 정하는 필드"});
        await solField.fill("labels");
        await t.on("integrationMappingSave",{held:true});
        await press("매핑 저장");
        const mapSaveCall = await t.open("integrationMappingSave");
        await press("되돌리기");
        assert.equal(await solField.inputValue(),"fixVersions");
        await t.on("integrationState",{answer:state({revision:2,kinds:[secKind],connections:[connection(),{...pluginConn,saved:[]}],watches:[watch("one")],mapping:{...st1.mapping,solutionField:"labels"},records:[rec]})});
        await t.answer(mapSaveCall.number,{revision:2});
        await t.page.waitForFunction(() => [...document.querySelectorAll("input")].some(i => i.checkVisibility() && i.value === "labels"));
        assert.equal(await t.dirty(),false,"undo during mapping save must converge cleanly without staying dirty");

        // Integ #4: Edit solutionField dirty, blur, remove watches & add project -> preview-issues updates while unsaved edit stays!
        await solField.fill("customLabels");
        await solField.blur();
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게",checkouts:[]},{id:"p2",name:"새 창고",checkouts:[]}]}});
        await t.on("integrationState",{answer:state({revision:2,kinds:[secKind],connections:[connection(),{...pluginConn,saved:[]}],watches:[],mapping:{...st1.mapping,solutionField:"labels"},records:[rec]})});
        await t.tell("project.changed",{});
        await t.page.waitForFunction(() => document.querySelector('[data-key="preview-issues"]')?.getAttribute("aria-disabled") === "true");
        assert.equal(await solField.inputValue(),"customLabels","dirty mapping redraw must preserve unsaved field edits");
    },
    async "Pass 23 integrations: built-in token placeholder, per-draft search key, closed-drawer look silence, dirty watch updates, MR retry focus, and preview validation clear (Pass 23 #1-#6)"(t) {
        const rec = record({id:"r-p23",connection:"c1",key:"BUG-23",state:"started",plan:{project:"p",repositories:[]},checkouts:[{checkout:"c",repository:"repo",branch:"feat",base:"main"}]});
        const w1 = watch("one",{connection:"c1",query:"project = ONE"});
        const w2 = watch("two",{connection:"c1",query:"project = TWO"});
        const st = state({connections:[connection({id:"c1",name:"Jira1",token:true}),connection({id:"c2",name:"Jira2",token:false})],watches:[w1,w2],records:[rec]});
        const {tab,press} = await begin(t,st);

        // Integ #2: Manual 조회 button busy state does NOT bleed from watch "one" to watch "two"!
        await t.on("integrationIssues",{held:true});
        const searchBtn = () => t.page.getByRole("button",{name:"조회",exact:true});
        await searchBtn().click();
        const s1 = await t.open("integrationIssues");
        assert.equal(await searchBtn().getAttribute("aria-busy"),"true");
        await t.page.getByRole("combobox",{name:"조건"}).click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:/project = TWO/}).click();
        await t.settle();
        assert.equal(await searchBtn().getAttribute("aria-busy"),null,"switching watch condition must not inherit aria-busy from earlier condition's 조회");
        await t.on("integrationIssues",{answer:{issues:[],complete:true}});
        await searchBtn().click();
        await t.answer(s1.number,{issues:[],complete:true});
        await t.settle();

        // Integ #4: Dirty watch form still receives remote watch additions after blur without losing unsaved query!
        const queryInput = t.page.getByLabel("JQL");
        await queryInput.fill("project = UNSAVED");
        await queryInput.blur();
        const w3 = watch("three",{connection:"c1",query:"project = THREE"});
        await t.on("integrationState",{answer:state({connections:st.connections,watches:[w1,w2,w3],records:[rec]})});
        await t.tell("integration.changed",{});
        await t.settle();
        assert.equal(await queryInput.inputValue(),"project = UNSAVED","dirty watch redraw must preserve unsaved query");
        await t.page.getByRole("combobox",{name:"조건"}).click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:/project = THREE/}).waitFor();
        await t.page.keyboard.press("Escape");

        // Integ #5: Retrying failed MR lookup keeps focus on "다시 시도" after repeated failure!
        await t.on("integrationMergeRequests",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        const item = t.page.locator(".ig-item",{hasText:"BUG-23"});
        await item.getByRole("button",{name:"병합 요청"}).click();
        const mrRetry = item.locator(".ig-wide").getByRole("button",{name:"다시 시도"});
        await mrRetry.waitFor();
        await mrRetry.focus();
        await t.on("integrationMergeRequests",{held:true});
        await t.page.keyboard.press("Enter");
        const mr2 = await t.open("integrationMergeRequests");
        await item.locator(".ig-wide",{hasText:"확인하는 중"}).waitFor();
        await t.fail(mr2.number,{code:"offline",kind:"outside",text:"또 끊김"});
        await mrRetry.waitFor();
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement?.textContent?.trim()),"다시 시도","MR lookup retry must restore focus to 다시 시도 on repeated failure");

        // Integ #3: MR drawer 상태 확인 (look()) stays silent when drawer is closed mid-request!
        await t.on("integrationMergeRequests",{answer:{repositories:[{checkout:"c",connection:"c1",repository:"repo",source:"feat",target:"main",kind:"github",requests:[]}]}});
        await mrRetry.click();
        await item.locator("summary",{hasText:"새로 만들기"}).click();
        await t.on("integrationMergeCreate",{failure:{code:"unconfirmed",kind:"unsure",text:"확인 안 됨"}});
        await item.getByRole("button",{name:"PR 만들기"}).click();
        const checkStatusBtn = item.getByRole("button",{name:"상태 확인"});
        await checkStatusBtn.waitFor();
        await t.on("integrationMergeRequests",{held:true});
        await checkStatusBtn.click();
        const lookCall = await t.open("integrationMergeRequests");
        const failsBeforeClose = (await t.failures()).length;
        await item.getByRole("button",{name:"병합 요청"}).click();
        await t.fail(lookCall.number,{code:"offline",kind:"outside",text:"닫힌 뒤 실패"});
        await t.settle();
        assert.equal((await t.failures()).length,failsBeforeClose,"closing MR drawer mid-look must not emit a global failure toast");

        // Integ #1: Built-in connection with token=false shows empty placeholder, and removing token on token=true clears "바꿀 때만 입력"!
        await tab("연결");
        await t.page.locator('[data-key="edit:c2"]').click();
        const tokenInput = () => t.page.getByLabel("토큰");
        assert.equal(await tokenInput().getAttribute("placeholder"),"","built-in connection with token=false must not show 바꿀 때만 입력");
        await t.page.locator('[data-key="edit:c1"]').click();
        assert.equal(await tokenInput().getAttribute("placeholder"),"바꿀 때만 입력");
        await t.agrees(true);
        await t.on("integrationTokenSet",{answer:{}});
        await t.on("integrationState",{answer:state({connections:[connection({id:"c1",name:"Jira1",token:false}),connection({id:"c2",name:"Jira2",token:false})],watches:[w1,w2,w3],records:[rec]})});
        await t.page.locator('[data-key="clear:c1"]').click();
        await t.page.waitForFunction(() => document.querySelector('input[type="password"]')?.getAttribute("placeholder") === "");

        // Integ #6: Mapping preview client-side validation error clears stale preview result!
        await tab("솔루션 매핑");
        await t.on("integrationPreview",{answer:{samples:[{solution:["1.0"],cycle:[],decision:{state:"ready",plan:{solution:"s",project:"p",repositories:[],runtime:"claude",profile:"default",environment:"local"},explanation:["이전 결과 P23"]}}],issues:[]}});
        await t.page.getByLabel("솔루션 필드 값").first().fill("1.0");
        await press("미리보기");
        await t.page.getByText("이전 결과 P23").waitFor();
        await t.page.getByRole("textbox",{name:"솔루션을 정하는 필드"}).fill("");
        await press("미리보기");
        await t.page.getByText("필드 이름과 기본 프로필을 입력하세요.").waitFor();
        assert.equal(await t.page.getByText("이전 결과 P23").count(),0,"client-side preview validation error must clear stale preview result");
    },
    async "Pass 24 integrations: in-flight create disables service switcher and mid-save limit revert survives reload (Pass 24 #2-#3)"(t) {
        const st = state({limit:3});
        const {tab} = await begin(t,st);

        // Integ #3: Type "5", click 적용 (held), revert input back to "3" mid-flight, resolve + reload limit=5 -> input stays "3"!
        const limitInput = t.page.getByLabel("동시에 개발할 이슈 수");
        await limitInput.fill("5");
        await t.on("integrationLimitSave",{held:true});
        await t.page.locator('[data-key="apply-limit"]').click();
        const limCall = await t.open("integrationLimitSave");
        await limitInput.fill("3");
        await limitInput.blur();
        await t.on("integrationState",{answer:state({limit:5})});
        await t.answer(limCall.number,{});
        await t.page.getByText("개발 중 0 / 5").waitFor();
        await t.settle();
        assert.equal(await limitInput.inputValue(),"3","reverting limit input to previous value during in-flight save must survive reload");

        // Integ #2: On 연결 tab, start new connection save (held) -> service combobox disables -> pre-create failure re-enables!
        await tab("연결");
        await t.page.locator('[data-key="add-connection"]').click();
        const svcBtn = t.page.locator('[data-key="service"]');
        assert.equal(await svcBtn.isDisabled(),false);
        await t.on("integrationConnectionSave",{held:true});
        await t.page.locator('[data-key^="save-connection:"]').click();
        const saveCall = await t.open("integrationConnectionSave");
        assert.equal(await svcBtn.isDisabled(),true,"service combobox must be disabled while creation save is in flight");
        await t.fail(saveCall.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.settle();
        assert.equal(await svcBtn.isDisabled(),false,"service combobox must re-enable after pre-create failure");
    },
    async "Pass 25 integrations: focused mapping input keeps edits typed after deferred remote revision bump (Pass 25 #1)"(t) {
        const st1 = state({revision:1,mapping:mapping({solutionField:"fixVersions"})});
        const {tab} = await begin(t,st1);
        await tab("솔루션 매핑");
        const solInput = t.page.getByRole("textbox",{name:"솔루션을 정하는 필드"});
        await solInput.focus();
        // Remote revision 2 arrives while input is focused (clean) -> takeOver deferred until draw!
        await t.on("integrationState",{answer:state({revision:2,mapping:mapping({solutionField:"labels"})})});
        await t.tell("integration.changed",{});
        await t.settle();
        // Typing while still focused mutates live draft -> blurring MUST preserve "customP25" (not wipe to "labels")!
        await solInput.fill("customP25");
        await solInput.blur();
        await t.settle();
        assert.equal(await solInput.inputValue(),"customP25","edits typed into focused mapping input after deferred revision bump must survive blur");
    },
};
