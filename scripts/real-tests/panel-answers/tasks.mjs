import { strict as assert } from "node:assert";

const id = n => `00000000-0000-4000-8000-00000000000${n}`;
const task = (n,more = {}) => ({id:id(n),project:"p",title:"작업 " + n,revision:1,state:"doing",steps:[{id:"s1",title:"하나",done:false},{id:"s2",title:"둘",done:false}],changed:n,log:[],pieces:[],shown:{state:"doing"},...more});
async function begin(t,tasks) {
    await t.on("taskList",{answer:{tasks}});
    await t.on("taskRead",{answer:"=>({task:" + JSON.stringify(tasks) + ".find(t => t.id === asked.id)})"});
    await t.on("projectList",{answer:{projects:[{id:"p",name:"p"}]}});
    await t.on("inboxList",{answer:{notices:[]}});
    await t.on("boardOf",{answer:{}});
    await t.on("sessionList",{answer:{sessions:[{id:"s",project:"p",title:"s",state:"running",source:"ccc",refs:{runtime:"claude"}}]}});
}

export const parts = {
    async "a new task whose answer was lost is asked for again with the same id"(t) {
        await begin(t,[]);
        await t.on("taskAdd",{failure:{code:"unconfirmed",kind:"unsure",text:"모릅니다."}});
        await t.panel("tasks",{});
        await t.page.getByRole("button",{name:"작업 추가"}).click();
        await t.page.getByLabel("제목").fill("새 작업");
        for (const _ of [1,2]) { await t.page.getByRole("button",{name:"추가",exact:true}).click(); await t.settle(); }
        const ids = (await t.calls("taskAdd")).map(c => c.params.requestId);
        assert.equal(ids.length,2);
        assert.equal(ids[0],ids[1]);
        await t.page.getByLabel("제목").fill("다른 작업");
        await t.page.getByRole("button",{name:"추가",exact:true}).click();
        await t.settle();
        assert.notEqual((await t.calls("taskAdd"))[2].params.requestId,ids[0],"another content is another task");
    },
    async "the end of a message to one task clears nothing that is written for another"(t) {
        await begin(t,[task(1,{session:"s"}),task(2,{session:"s"})]);
        await t.panel("tasks",{task:id(1)});
        await t.settle();
        const field = t.page.getByLabel("이 작업에 대해 말하기");
        await field.fill("같은 말");
        await field.press("Enter");
        const sent = await t.open("messageSend");
        await t.scope({task:id(2)});
        await t.settle();
        await field.fill("같은 말");
        await t.answer(sent.number,{});
        await t.settle();
        assert.equal(await field.inputValue(),"같은 말");
    },
    async "a step that could not be saved is not shown as done"(t) {
        await begin(t,[task(1)]);
        await t.on("taskChange",{failure:{}});
        await t.panel("tasks",{task:id(1)});
        const box = t.page.getByLabel("하나");
        await box.click();
        await t.settle();
        assert.equal((await t.calls("taskChange")).length,1);
        assert.equal(await box.isChecked(),false);
        assert.equal((await t.failures()).length,1,"it is said once, by the page of the task");
    },
    async "a step that is refused because the agent changed the task is not shown as done"(t) {
        await begin(t,[task(1)]);
        await t.on("taskChange",{held:true});
        await t.panel("tasks",{task:id(1)});
        await t.page.getByLabel("하나").click();
        const asked = await t.open("taskChange");
        await t.on("taskRead",{answer:{task:task(1,{revision:2,title:"새 제목"})}});
        await t.on("taskList",{answer:{tasks:[task(1,{revision:2,title:"새 제목"})]}});
        await t.fail(asked.number,{code:"changed"});
        await t.page.getByRole("heading",{name:"새 제목"}).waitFor();
        await t.settle();
        assert.equal(await t.page.getByLabel("하나").isChecked(),false);
    },
    async "of two quick ticks only the one that was saved is shown as done"(t) {
        await begin(t,[task(1)]);
        await t.on("taskChange",{held:true});
        await t.panel("tasks",{task:id(1)});
        await t.page.getByLabel("하나").click();
        await t.page.getByLabel("둘").click();
        const now = task(1,{revision:2,steps:task(1).steps.map(s => ({...s,done:s.id === "s1"}))});
        await t.on("taskRead",{answer:{task:now}});
        await t.on("taskList",{answer:{tasks:[now]}});
        await t.answer((await t.open("taskChange")).number,{});
        await t.settle();
        await t.fail((await t.open("taskChange")).number,{});
        await t.settle();
        assert.deepEqual([await t.page.getByLabel("하나").isChecked(),await t.page.getByLabel("둘").isChecked()],[true,false]);
    },
    async "steps that are ticked one after the other are all saved, each on top of the one before"(t) {
        await begin(t,[task(1)]);
        await t.panel("tasks",{task:id(1)});
        await t.page.getByLabel("하나").click();
        await t.page.getByLabel("둘").click();
        const first = await t.open("taskChange");
        assert.equal((await t.calls("taskChange")).length,1);
        const now = task(1,{revision:2,steps:task(1).steps.map(s => ({...s,done:s.id === "s1"}))});
        await t.on("taskList",{answer:{tasks:[now]}});
        await t.on("taskRead",{answer:{task:now}});
        await t.answer(first.number,{task:now});
        const second = await t.open("taskChange");
        assert.deepEqual([second.params.revision,second.params.steps.map(s => s.done)],[2,[true,true]]);
    },
    async "an edit goes on when the agent changed the task meanwhile, and loses neither side"(t) {
        await begin(t,[task(1)]);
        await t.panel("tasks",{task:id(1)});
        await t.page.getByRole("button",{name:"작업 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"수정"}).click();
        const steps = t.page.getByLabel("단계"), save = t.page.getByRole("button",{name:"저장",exact:true});
        await steps.fill("하나\n둘\n내가 쓴 것");
        await t.on("taskRead",{answer:{task:task(1,{revision:5,steps:[{id:"s1",title:"하나",done:true},{id:"s2",title:"둘",done:false},{id:"s3",title:"AI가 쓴 것",done:false}]})}});
        await t.on("taskChange",{failure:{code:"changed"}});
        await save.click();
        await t.page.getByText("새 내용을 합쳤습니다").waitFor();
        assert.equal(await steps.inputValue(),"하나\n둘\n내가 쓴 것\nAI가 쓴 것");
        await t.on("taskChange",{answer:{}});
        await save.click();
        await t.settle();
        const {revision,steps:sent} = (await t.calls("taskChange")).at(-1).params;
        assert.deepEqual([revision,sent[0]],[5,{id:"s1",title:"하나",done:true}]);
    },
    async "what was typed for one task does not appear in the dialog of another with the same words"(t) {
        await begin(t,[task(1,{title:"청소"}),task(2,{title:"청소"})]);
        const title = t.page.getByLabel("제목");
        async function edit(n) {
            await t.scope({task:id(n)});
            await t.settle();
            await t.page.getByRole("button",{name:"작업 메뉴"}).click();
            await t.page.getByRole("menuitem",{name:"수정"}).click();
            await title.waitFor();
        }
        const leave = async () => { await t.page.keyboard.press("Escape"); await title.waitFor({state:"detached"}); };
        await t.panel("tasks",{task:id(1)});
        await edit(1);
        await title.fill("창고 청소");
        await leave();
        await edit(2);
        assert.equal(await title.inputValue(),"청소");
        await leave();
        await edit(1);
        assert.equal(await title.inputValue(),"창고 청소");
    },
    async "too many steps are said at the field, and nothing is sent"(t) {
        await begin(t,[]);
        await t.panel("tasks",{});
        await t.page.getByRole("button",{name:"작업 추가"}).click();
        await t.page.getByLabel("제목").fill("긴 작업");
        await t.page.getByLabel("단계").fill(Array.from({length:51},(_,i) => "단계 " + i).join("\n"));
        await t.page.getByRole("button",{name:"추가",exact:true}).click();
        await t.page.getByText("단계는 50개까지 적을 수 있습니다.").waitFor();
        assert.equal((await t.calls("taskAdd")).length,0);
    },
    async "the task of a project that was put away is still there"(t) {
        await begin(t,[]);
        await t.on("projectList",{answer:{projects:[{id:"p",name:"p",archived:true}]}});
        await t.on("taskList",{answer:"=>({tasks:asked.project === 'p' ? [" + JSON.stringify(task(1)) + "] : []})"});
        await t.on("taskRead",{answer:{task:task(1)}});
        await t.panel("tasks",{task:id(1)});
        await t.page.getByRole("heading",{name:"작업 1"}).waitFor();
    },
    async "long words of an agent stay inside the page of the task"(t) {
        const long = "낱말".repeat(150);
        await begin(t,[task(1,{title:long.slice(0,200),state:"blocked",reason:long,steps:[{id:"s1",title:long.slice(0,200),done:false}],shown:{state:"attention",why:"blocked"},
            pieces:[{type:"text",title:long.slice(0,200),text:long},{type:"table",columns:["가"],rows:[[long.slice(0,200)]]},{type:"checks",items:[{text:long,ok:true}]},{type:"chart",bars:[{label:long.slice(0,60),value:3}]}]})]);
        await t.panel("tasks",{task:id(1)});
        await t.page.getByRole("heading",{level:2}).waitFor();
        for (const width of [380,1200]) {
            await t.page.setViewportSize({width,height:700});
            const [inside,room,bar] = await t.page.evaluate(() => { const place = document.querySelector(".item").parentElement; return [place.scrollWidth,place.clientWidth,document.querySelector(".piece-chart>i").getBoundingClientRect().width]; });
            assert.equal(inside,room,"nothing stands out at " + width);
            assert.ok(bar >= 40,"the bar has room: " + bar);
        }
    },
    async "the folder of a session without a project is no choice for a new task, and its tasks do not show its name"(t) {
        await begin(t,[task(1),task(2,{project:"l"})]);
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게"},{id:"l",name:"20261228-1",loose:true}]}});
        await t.panel("tasks",{});
        await t.page.getByText("프로젝트 없음").waitFor();
        await t.page.getByRole("button",{name:"작업 추가"}).click();
        await t.page.getByRole("combobox",{name:"프로젝트"}).click();
        assert.deepEqual(await t.page.getByRole("option").allInnerTexts(),["가게"]);
    },
    async "the way to a task and back keeps the keyboard and the place in the list"(t) {
        const done = Array.from({length:40},(_,i) => task(1,{id:"00000000-0000-4000-8000-0000000001" + String(i).padStart(2,"0"),title:"일 " + i,changed:i,state:"done",shown:{state:"done"}}));
        await begin(t,done);
        await t.page.setViewportSize({width:380,height:500});
        await t.panel("tasks",{});
        const at = () => t.page.evaluate(() => document.activeElement.innerText.split("\n")[0]), place = () => t.page.locator(".panel-body").evaluate(e => e.scrollTop);
        await t.page.getByRole("button",{name:/더 보기/}).press("Enter");
        assert.equal(await at(),"일 29","the first of those that were hidden");
        await t.page.locator(".panel-body").evaluate(e => { e.scrollTop = 500; });
        await t.page.locator('[data-key="task-' + done[25].id + '"]').focus();
        const top = await place();
        await t.scope({task:done[25].id});
        await t.settle();
        assert.equal(await at(),"일 25","the heading: a second Enter leads nowhere");
        await t.scope({});
        await t.settle();
        assert.deepEqual([await at(),await place()],["일 25",top]);
        await t.on("taskList",{answer:{tasks:done.slice(0,5)}});
        await t.tell("task.changed");
        await t.page.locator('[data-key="task-' + done[25].id + '"]').waitFor({state:"detached"});
        assert.equal(await at(),"작업");
    },
    async "a press counts when the list or the page of a task is drawn anew in the middle of it"(t) {
        const news = more => async () => { await begin(t,[task(1,{session:"s",...more})]); await t.tell("task.changed"); };
        await begin(t,[task(1,{session:"s"})]);
        await t.panel("tasks",{});
        await t.slowly(t.page.getByRole("button",{name:/작업 1/}),news({title:"작업 1 새 이름"}),"taskList");
        assert.equal((await t.opened()).length,1);
        await t.page.getByText("작업 1 새 이름").waitFor();
        await t.scope({task:id(1)});
        await t.page.getByLabel("하나").waitFor();
        await t.slowly(t.page.getByLabel("하나"),news({title:"또 다른 이름",revision:2}),"taskRead");
        assert.deepEqual((await t.calls("taskChange")).map(c => c.params.steps[0].done),[true]);
        await t.page.getByRole("heading",{name:"또 다른 이름"}).waitFor();
        await t.taskLine({project:"p",session:"s"});
        const line = t.page.locator(".task-line button");
        await line.waitFor();
        await t.slowly(line,news({title:"셋째 이름"}),"taskList");
        assert.equal((await t.opened()).length,2);
        await line.getByText("셋째 이름").waitFor();
    },
    async "the focus never lands on another action when a button of a task is gone, and what did not change stays as it was"(t) {
        const pieces = [{type:"table",columns:["가","나"],rows:[["1","2"]]}], changed = async more => { await begin(t,[task(1,{pieces,...more})]); await t.tell("task.changed"); };
        await begin(t,[task(1,{pieces,state:"todo",shown:{state:"todo"}})]);
        await t.panel("tasks",{task:id(1)});
        const at = () => t.page.evaluate(() => document.activeElement.tagName + " " + document.activeElement.innerText.split("\n")[0]);
        const give = t.page.getByRole("button",{name:"맡기기"}), table = t.page.getByRole("region",{name:"표"});
        await table.focus();
        await table.evaluate(e => { e.dataset.old = ""; });
        await changed({state:"todo",shown:{state:"todo"},revision:2,steps:[{id:"s1",title:"새 단계",done:true}]});
        await t.page.getByLabel("새 단계").waitFor();
        assert.ok(await table.evaluate(e => e === document.activeElement && "old" in e.dataset));
        await t.page.getByText("기록",{exact:true}).focus();
        await changed({state:"todo",shown:{state:"todo"},revision:3,title:"셋째"});
        await t.page.getByRole("heading",{name:"셋째"}).waitFor();
        assert.equal(await at(),"SUMMARY 기록");
        await begin(t,[task(1,{pieces,session:"s"})]);
        await t.on("taskGive",{answer:{}});
        await give.press("Enter");
        await give.waitFor({state:"detached"});
        assert.equal((await t.calls("taskGive"))[0].params.revision,3);
        assert.equal(await at(),"H2 작업 1");
    },
    async "deleting a task replaces history when still shown, and does not pull the user back when they already left (M17 & L23)"(t) {
        await begin(t,[task(1),task(2,{title:"작업 2"}),task(3,{title:"작업 3"})]);
        await t.panel("tasks",{task:id(1)});
        await t.page.getByRole("heading",{name:"작업 1"}).waitFor();
        await t.on("taskRemove",{held:true});
        await t.page.getByRole("button",{name:"작업 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"삭제"}).click();
        const del1 = await t.open("taskRemove");
        // Still visible and on task 1 -> calls app.open("tasks", {}, {replace: true}).
        await t.answer(del1.number,{});
        await t.settle();
        assert.deepEqual((await t.opened()).at(-1),["tasks",{},{replace:true}]);

        // Switching browser tab (document.hidden = true, panel still inFront) before taskRemove answers STILL replaces back to tasks list.
        await t.scope({task:id(3)});
        await t.page.getByRole("heading",{name:"작업 3"}).waitFor();
        await t.page.getByRole("button",{name:"작업 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"삭제"}).click();
        const del3 = await t.open("taskRemove");
        const countHidden = (await t.opened()).length;
        await t.page.evaluate(() => Object.defineProperty(document,"hidden",{value:true,configurable:true}));
        await t.visible(false);
        await t.answer(del3.number,{});
        await t.settle();
        assert.equal((await t.opened()).length,countHidden + 1,"background browser tab still leaves deleted task");
        assert.deepEqual((await t.opened()).at(-1),["tasks",{},{replace:true}]);
        await t.page.evaluate(() => Object.defineProperty(document,"hidden",{value:false,configurable:true}));
        await t.visible(true);

        // Now delete task 2, hide panel (user navigated to a session) before taskRemove answers -> must NOT call app.open!
        await t.scope({task:id(2)});
        await t.page.getByRole("heading",{name:"작업 2"}).waitFor();
        await t.page.getByRole("button",{name:"작업 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"삭제"}).click();
        const del2 = await t.open("taskRemove");
        const countBefore = (await t.opened()).length;
        await t.visible(false);
        await t.answer(del2.number,{});
        await t.settle();
        assert.equal((await t.opened()).length,countBefore,"must not yank user back to tasks after leaving");
    },
    async "failed task image does not loop and transient failure offers manual 다시 시도 (Batch 5)"(t) {
        const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=","base64").toString("base64");
        const pieces = [{type:"images",images:[{image:"bad.png"}]},{type:"table",columns:["가"],rows:[["1"]]}];
        await begin(t,[task(1,{pieces})]);
        await t.on("taskImage",{failure:{code:"not-found",kind:"state",text:"없음"}});
        await t.panel("tasks",{task:id(1)});
        await t.page.getByText("그림을 읽지 못했습니다.").waitFor();
        assert.equal(await t.page.getByRole("button",{name:"다시 시도"}).count(),0,"not-found image offers no retry");
        const tbl = t.page.getByRole("region",{name:"표"});
        await tbl.evaluate(e => { e.dataset.old = "1"; });
        await t.tell("task.changed",{project:"p"});
        await t.page.waitForTimeout(300);
        await t.settle();
        assert.equal((await t.calls("taskImage")).length,1,"not-found image does not loop taskImage");
        assert.equal(await tbl.evaluate(e => e.dataset.old),"1","body was not rebuilt");

        // Transient failure offers manual 다시 시도 which keeps focus while failing and restores focus safely on success.
        await t.close();
        await begin(t,[task(2,{pieces:[{type:"images",images:[{image:"retry.png"}]}]})]);
        await t.on("taskImage",{failure:{code:"unreachable",kind:"outside",text:"잠시 불가"}});
        await t.panel("tasks",{task:id(2)});
        const retry = t.page.getByRole("button",{name:"다시 시도"});
        await retry.waitFor();
        await retry.focus();
        await t.page.keyboard.press("Enter");
        await t.settle();
        assert.equal(await retry.evaluate(e => e === document.activeElement),true,"transient retry failure keeps focus on retry button");
        await t.on("taskImage",{answer:{type:"image/png",data:png}});
        await t.page.keyboard.press("Enter");
        await t.page.locator(".piece-frame img[src^='blob:']").waitFor();
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","successful retry moves focus safely off removed button");
        assert.equal((await t.calls("taskImage")).filter(c => c.params.image === "retry.png").length,3);
    },
    async "task item shows whole-folder git wording, sessionless text, issue vs PR link labels, scroll reset, delete josa, and live focus recovery (Batch 5)"(t) {
        const longPieces = Array.from({length:25},(_,i) => ({type:"text",text:`문단 ${i + 1}: ` + "내용 ".repeat(20)}));
        await t.page.setViewportSize({width:380,height:400});
        await begin(t,[
            task(1,{title:"배포",session:"s",pieces:longPieces}),
            task(2,{title:"로그인 개선",session:undefined,state:"done",shown:{state:"done"},pieces:[]}),
        ]);
        await t.on("sessionList",{answer:{sessions:[{id:"s",project:"p",title:"s",state:"running",source:"ccc",refs:{runtime:"claude",cwdRef:"c1"}}]}});
        await t.on("gitStatus",{answer:{changes:[{path:"other.ts"}]}});
        await t.on("boardOf",{answer:{link:{key:"org/repo#12",url:"https://github.com/org/repo/issues/12"}}});
        await t.on("liveList",{answer:{screens:[{title:"앱",address:"http://127.0.0.1:3000"}]}});
        await t.panel("tasks",{task:id(1)});
        await t.page.getByRole("heading",{name:"이 폴더에서 바뀐 파일"}).waitFor();
        await t.page.getByText(/같은 폴더의 다른 세션이나 직접 바꾼 파일도 함께 보입니다/).waitFor();
        await t.page.getByRole("button",{name:/폴더 변경/}).waitFor();
        await t.page.getByRole("link",{name:/이슈 페이지/}).waitFor();

        // Focus "직접 눌러 보기", then hide live via session.* -> focus rests on H2 heading (not BODY)!
        const liveBtn = t.page.getByRole("button",{name:"직접 눌러 보기"});
        await liveBtn.waitFor();
        await liveBtn.focus();
        await t.on("liveList",{answer:{screens:[]}});
        await t.tell("session.changed",{project:"p"});
        await t.page.waitForTimeout(300);
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement?.tagName),"H2","hiding live moves focus to heading, not body");

        // Scroll item pane down, verify scrollTop actually moved > 0, then switch to task 2 -> scroll resets to 0 & sessionless done copy appears!
        const scrolled = await t.page.evaluate(() => {
            const box = document.querySelector(".item").parentElement;
            box.scrollTop = 300;
            return box.scrollTop;
        });
        assert.ok(scrolled > 0,"item scroll container actually scrolled before switching tasks: " + scrolled);
        await t.scope({task:id(2)});
        await t.page.getByText("남긴 결과가 없습니다.").waitFor();
        assert.equal(await t.page.locator(".item").evaluate(e => e.parentElement.scrollTop),0,"item scroll resets on task switch");
        assert.equal(await t.page.getByText(/에이전트가 아직 정리한/).count(),0);

        // Delete confirm uses proper Korean josa for consonant-final vs vowel-final titles!
        await t.agrees(false);
        await t.page.getByRole("button",{name:"작업 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"삭제"}).click();
        await t.settle();
        assert.match((await t.page.evaluate(() => globalThis.t.questions.at(-1))),/‘로그인 개선’과 그 기록을 삭제합니다/);
        await t.scope({task:id(1)});
        await t.page.getByRole("heading",{name:"배포"}).waitFor();
        await t.page.getByRole("button",{name:"작업 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"삭제"}).click();
        await t.settle();
        assert.match((await t.page.evaluate(() => globalThis.t.questions.at(-1))),/‘배포’와 그 기록을 삭제합니다/);

        // PR/MR link label check.
        await t.on("boardOf",{answer:{link:{key:"repo #12",url:"https://github.com/org/repo/pull/12"}}});
        await t.tell("board.changed",{project:"p"});
        await t.page.waitForTimeout(300);
        await t.settle();
        await t.page.getByRole("link",{name:/변경 요청 페이지/}).waitFor();
    },
    async "task item isolates sending, message intents, drafts, and tick queues per task (Batch 5)"(t) {
        await begin(t,[task(1,{session:"s"}),task(2,{session:"s"})]);
        await t.panel("tasks",{task:id(1)});
        await t.settle();
        const field = t.page.getByLabel("이 작업에 대해 말하기"), send = t.page.getByRole("button",{name:"보내기"});
        // 1) Draft edited after returning clears cleanly on send (dirty() becomes false).
        await field.fill("hello");
        await t.scope({task:id(2)});
        await t.settle();
        await t.scope({task:id(1)});
        await t.settle();
        await field.fill("hello world");
        await t.on("messageSend",{answer:{}});
        await field.press("Enter");
        await t.settle();
        assert.equal(await field.inputValue(),"");
        assert.equal(await t.dirty(),false,"edited draft is forgotten after send");

        // 2) Unconfirmed send on task 1 keeps its requestId even after sending on task 2!
        await t.on("messageSend",{failure:{code:"unconfirmed",kind:"unsure",text:"확인 필요"}});
        await field.fill("task1 msg");
        await field.press("Enter");
        await t.settle();
        await t.scope({task:id(2)});
        await t.settle();
        await t.on("messageSend",{answer:{}});
        await field.fill("task2 msg");
        await field.press("Enter");
        await t.settle();
        await t.scope({task:id(1)});
        await t.settle();
        await t.on("messageSend",{answer:{}});
        await field.press("Enter");
        await t.settle();
        const msgs = (await t.calls("messageSend")).filter(c => c.params.text === "task1 msg");
        assert.equal(msgs.length,2);
        assert.equal(msgs[1].params.requestId,msgs[0].params.requestId,"per-task createIntents preserves task 1 requestId");

        // 3) Per-task sending & per-task tick queue: holding task 1 does not block task 2!
        await t.on("messageSend",{held:true});
        await field.fill("slow1");
        await field.press("Enter");
        await t.open("messageSend");
        await t.scope({task:id(2)});
        await t.settle();
        await field.fill("fast2");
        assert.notEqual(await send.getAttribute("aria-busy"),"true","task 1 sending does not lock task 2");
        await t.on("taskChange",{held:true});
        await t.scope({task:id(1)});
        await t.settle();
        await t.page.getByLabel("하나").click();
        const firstTick = await t.open("taskChange");
        await t.scope({task:id(2)});
        await t.settle();
        await t.page.getByLabel("하나").click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "taskChange" && c.params.id.endsWith("2")));
        await t.answer(firstTick.number,{});
    },
    async "task item clears waiting notice immediately on switch or delete and keeps queued step checkbox busy across redraws (Step 4 C#2 & C#4)"(t) {
        const noticeFor = (session,text) => ({id:"n-" + session,revision:1,kind:"question",state:"open",title:"질문",text,at:1,project:"p",session,feature:"session",attention:true,answerable:true,reply:true,choices:[{id:"yes",label:"예"}],read:false});
        const t1 = task(1,{session:"s1",steps:[{id:"s1",title:"하나",done:false},{id:"s2",title:"둘",done:false}]});
        const t2 = task(2,{title:"작업 2"});
        await begin(t,[t1,t2]);
        await t.on("inboxList",{answer:{notices:[noticeFor("s1","작업 1 질문 내용")]}});
        await t.panel("tasks",{task:id(1)});
        await t.page.getByText("작업 1 질문 내용").waitFor();

        // C#2 (a): switching to task 2 while taskRead is held clears task 1's waiting notice immediately.
        await t.on("taskRead",{held:true});
        await t.on("inboxList",{answer:{notices:[]}});
        await t.scope({task:id(2)});
        const read2 = await t.open("taskRead");
        await t.settle();
        assert.equal(await t.page.getByText("작업 1 질문 내용").count(),0,"stale waiting notice must disappear immediately on task switch");
        await t.answer(read2.number,{task:t2});
        await t.page.getByRole("heading",{name:"작업 2"}).waitFor();

        // C#2 (b): task deleted while open clears waiting notice immediately alongside "삭제된 작업입니다".
        await t.on("taskRead",{answer:{task:t1}});
        await t.on("inboxList",{answer:{notices:[noticeFor("s1","작업 1 질문 내용")]}});
        await t.scope({task:id(1)});
        await t.page.getByText("작업 1 질문 내용").waitFor();
        await t.on("taskRead",{answer:{}});
        await t.tell("task.changed",{project:"p"});
        await t.page.getByRole("heading",{name:"삭제된 작업입니다"}).waitFor();
        assert.equal(await t.page.getByText("작업 1 질문 내용").count(),0,"deleted task must clear its waiting notice immediately");

        // C#4: queued second step keeps aria-busy="true" after step 1 finishes and redraws steps.
        await t.on("taskRead",{answer:{task:t1}});
        await t.tell("task.changed",{project:"p"});
        const step1 = t.page.getByLabel("하나"), step2 = t.page.getByLabel("둘");
        await step2.waitFor();
        await t.on("taskChange",{held:true});
        await step1.click();
        const call1 = await t.open("taskChange",0);
        await step2.click();
        assert.equal(await step2.getAttribute("aria-busy"),"true");
        // Answer step 1 -> steps redraw while step 2 starts its own taskChange; step 2 MUST stay aria-busy="true"!
        const afterStep1 = {...t1,revision:2,steps:[{id:"s1",title:"하나",done:true},{id:"s2",title:"둘",done:false}]};
        await t.on("taskRead",{answer:{task:afterStep1}});
        await t.answer(call1.number,{task:afterStep1});
        const call2 = await t.open("taskChange",0);
        await t.settle();
        assert.equal(await step2.getAttribute("aria-busy"),"true","queued step must stay aria-busy across steps redraw");
        // Clicking step 2 while busy must NOT queue a 3rd taskChange.
        await step2.click();
        await t.settle();
        assert.equal((await t.calls("taskChange")).length,2,"clicking busy second step must not send duplicate taskChange");
        const afterStep2 = {...t1,revision:3,steps:[{id:"s1",title:"하나",done:true},{id:"s2",title:"둘",done:true}]};
        await t.on("taskRead",{answer:{task:afterStep2}});
        await t.answer(call2.number,{task:afterStep2});
        await t.settle();
        assert.equal(await step2.getAttribute("aria-busy"),null,"aria-busy clears once step 2 finishes");
    },
    async "tasks forced-colors keeps item-write outline and chart bar contrast, and returning to list clears stale item id (Step 4 P2B-6, P2B-8, P2B-13)"(t) {
        const running = {id:"s1",project:"p",title:"s1",source:"ccc",state:"running",refs:{runtime:"claude",environment:"docker",cwdRef:"c"}};
        const chartPiece = {id:"ch1",type:"chart",title:"진행률",bars:[{label:"A",value:60}]};
        const t1 = task(1,{session:"s1",pieces:[chartPiece]});
        await t.state({projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/p",state:"ready"}]}],sessions:[running]});
        await begin(t,[t1]);
        await t.on("sessionList",{answer:{sessions:[running]}});
        await t.on("gitStatus",{answer:{changes:[]}});
        await t.on("liveList",{answer:{screens:[]}});
        await t.on("taskRead",{answer:{task:t1}});
        await t.panel("tasks",{task:id(1)});
        await t.page.getByRole("heading",{name:"작업 1"}).waitFor();
        // P2B-8 & P2B-13 under forced-colors: active:
        await t.page.emulateMedia({forcedColors:"active"});
        const writeField = t.page.locator(".item-write textarea");
        await writeField.focus();
        const writeOutline = await t.page.locator(".item-write > div").evaluate(el => getComputedStyle(el).outlineStyle);
        assert.notEqual(writeOutline,"none",".item-write>div:focus-within must have visible outline in forced-colors");
        const barColors = await t.page.evaluate(() => {
            const bar = document.querySelector(".piece-chart > i");
            return {has:!!bar,barBg:bar ? getComputedStyle(bar).backgroundColor : "",canvasBg:getComputedStyle(document.body).backgroundColor};
        });
        assert.equal(barColors.has,true,"chart bar must render");
        assert.notEqual(barColors.barBg,barColors.canvasBg,".piece-chart>i must contrast against Canvas in forced-colors");
        await t.page.emulateMedia({forcedColors:"none"});

        // P2B-6: navigating back to task list during in-flight taskRemove clears item id so back(true) is NOT called!
        await t.on("taskRemove",{held:true});
        await t.page.getByRole("button",{name:"작업 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"삭제"}).click();
        const delCall = await t.open("taskRemove");
        const openedBefore = (await t.opened()).length;
        await t.scope({});
        await t.settle();
        await t.answer(delCall.number,{});
        await t.settle();
        assert.equal((await t.opened()).length,openedBefore,"returning to list must clear item id so resolved taskRemove does not call back(true)");
    },
    async "task queued steps advance revision on failed refresh, empty asks wrapper collapses gap, and dismissing last ask focuses heading (Step 4 P5B-10 & P5B-12)"(t) {
        const running = {id:"s1",project:"p",title:"s1",source:"ccc",state:"running",refs:{runtime:"claude",environment:"docker",cwdRef:"c"}};
        const t1 = task(1,{session:"s1",revision:1,steps:[{id:"s1",title:"하나",done:false},{id:"s2",title:"둘",done:false}]});
        await t.state({projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/p",state:"ready"}]}],sessions:[running]});
        await begin(t,[t1]);
        await t.on("sessionList",{answer:{sessions:[running]}});
        await t.on("gitStatus",{answer:{changes:[]}});
        await t.on("liveList",{answer:{screens:[]}});
        await t.on("taskRead",{answer:{task:t1}});
        await t.on("inboxList",{answer:{notices:[{id:"n1",revision:1,kind:"question",state:"open",title:"질문",text:"확인?",at:1,project:"p",session:"s1",feature:"agent",attention:true,answerable:true,reply:true,read:false}]}});
        await t.panel("tasks",{task:id(1)});
        await t.page.getByRole("heading",{name:"작업 1"}).waitFor();

        // P5B-10: Rapidly toggle step 1 & step 2 while intermediate taskRead refresh fails -> step 2 still uses revision 2 from taskChange response!
        await t.on("taskChange",{held:true});
        await t.page.getByLabel("하나").click();
        const c1 = await t.open("taskChange",0);
        await t.page.getByLabel("둘").click();
        await t.on("taskRead",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        const rev2 = {...t1,revision:2,steps:[{id:"s1",title:"하나",done:true},{id:"s2",title:"둘",done:false}]};
        await t.answer(c1.number,{task:rev2});
        const c2 = await t.open("taskChange",0);
        assert.equal(c2.params.revision,2,"queued step 2 must send revision 2 even when intermediate taskRead refresh fails");
        const rev3 = {...t1,revision:3,steps:[{id:"s1",title:"하나",done:true},{id:"s2",title:"둘",done:true}]};
        await t.on("taskRead",{answer:{task:rev3}});
        await t.answer(c2.number,{task:rev3});
        await t.settle();

        // P5B-12: Dismissing the last ask collapses asks wrapper via CSS :has(...) (display:none) and focuses item heading h2!
        const dismiss = t.page.getByRole("button",{name:"답변하지 않고 닫기"});
        await dismiss.waitFor();
        await dismiss.focus();
        await t.on("inboxDismiss",{answer:{}});
        await t.on("inboxList",{answer:{notices:[]}});
        await dismiss.click();
        await t.page.waitForFunction(() => document.querySelectorAll(".inbox-list > *").length === 0);
        await t.settle();
        const collapsed = await t.page.evaluate(() => {
            const asks = document.querySelector(".item-body > :has(> .inbox-brief)");
            return {display:asks ? getComputedStyle(asks).display : "",activeTag:document.activeElement?.tagName,activeText:document.activeElement?.textContent};
        });
        assert.equal(collapsed.display,"none","empty asks wrapper must collapse to display:none so gap does not double");
        assert.equal(collapsed.activeTag,"H2","dismissing last ask must move focus to task heading");
        assert.equal(collapsed.activeText,"작업 1");
    },
    async "task menu and 맡기기 use latest revision after failed taskRead refresh, and taskList surfaces unread projects banner (Step 4 P7C tasks #1 & #2)"(t) {
        // tasks #2: taskList with unread project shows notice banner naming failed project while keeping healthy project tasks visible.
        const t1 = task(1,{state:"todo",session:undefined,revision:1,shown:{state:"todo"},steps:[{id:"s1",title:"하나",done:false}]});
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게"},{id:"q",name:"창고"}]}});
        await t.on("taskList",{answer:{tasks:[t1],unread:["q"]}});
        await t.on("taskRead",{answer:{task:t1}});
        await t.on("inboxList",{answer:{notices:[]}});
        await t.on("boardOf",{answer:{}});
        await t.on("sessionList",{answer:{sessions:[]}});
        await t.panel("tasks",{});
        await t.page.getByText("일부 프로젝트의 작업을 읽지 못했습니다: 창고").waitFor();
        await t.page.getByText("작업 1").waitFor();

        // tasks #1: toggle step -> revision advances to 2 while taskRead fails -> both 맡기기 and 작업 메뉴 완료로 표시 send revision 2!
        await t.panel("tasks",{task:id(1)});
        await t.page.getByRole("heading",{name:"작업 1"}).waitFor();
        const rev2 = {...t1,revision:2,steps:[{id:"s1",title:"하나",done:true}]};
        await t.on("taskChange",{answer:{task:rev2}});
        await t.on("taskRead",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.page.getByLabel("하나").click();
        await t.settle();

        await t.on("taskGive",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.page.getByRole("button",{name:"맡기기",exact:true}).click();
        await t.settle();
        assert.equal((await t.calls("taskGive")).at(-1)?.params?.revision,2,"맡기기 must send latest revision 2 after failed taskRead");

        await t.on("taskChange",{answer:{task:{...rev2,revision:3,state:"done",shown:{state:"done"}}}});
        await t.page.getByRole("button",{name:"작업 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"완료로 표시"}).click();
        await t.settle();
        assert.equal((await t.calls("taskChange")).at(-1)?.params?.revision,2,"작업 메뉴 완료로 표시 must send latest revision 2 after failed taskRead");
    },
    async "task pieces pre/markdown-table/ui-table scroll inside themselves at 380px without page overflow (Step 4 P8C tasks #2 & #3)"(t) {
        const wideLine = "const veryLongIdentifierWithoutSpaces = '" + "x".repeat(160) + "';";
        const mdText = "```ts\n" + wideLine + "\n```\n\n| ColA | ColB | ColC | ColD | ColE |\n| --- | --- | --- | --- | --- |\n| " + "aaaaaaaaaaaaaaa | ".repeat(5);
        const wideTable = {type:"table",title:"넓은 표",columns:["열1","열2","열3","열4","열5","열6"],rows:[["값하나긴문자열","값둘긴문자열","값셋긴문자열","값넷긴문자열","값다섯긴문자열","값여섯긴문자열"]]};
        await begin(t,[task(1,{pieces:[{type:"text",title:"코드와 표",text:mdText},wideTable]})]);
        await t.page.setViewportSize({width:380,height:700});
        await t.panel("tasks",{task:id(1)});
        await t.page.locator(".piece-text pre").waitFor();
        await t.page.locator(".piece-text .talk-table").waitFor();
        await t.page.locator(".ui-table").waitFor();
        const metrics = await t.page.evaluate(() => {
            const place = document.querySelector(".item").parentElement;
            const pre = document.querySelector(".piece-text pre");
            const talkTable = document.querySelector(".piece-text .talk-table");
            const uiTable = document.querySelector(".ui-table");
            return {
                pageOverflow:place.scrollWidth > place.clientWidth,
                preOverflowX:getComputedStyle(pre).overflowX,
                preScrollsInside:pre.scrollWidth > pre.clientWidth && pre.getBoundingClientRect().right <= place.getBoundingClientRect().right + 1,
                talkTableOverflowX:getComputedStyle(talkTable).overflowX,
                talkTableScrollsInside:talkTable.scrollWidth > talkTable.clientWidth && talkTable.getBoundingClientRect().right <= place.getBoundingClientRect().right + 1,
                uiTableOverflowX:getComputedStyle(uiTable).overflowX,
                uiTableFits:uiTable.getBoundingClientRect().right <= place.getBoundingClientRect().right + 1,
            };
        });
        assert.equal(metrics.pageOverflow,false,"380px task item must not overflow horizontally: " + JSON.stringify(metrics));
        assert.equal(metrics.preOverflowX,"auto",".piece-text pre must scroll horizontally");
        assert.equal(metrics.preScrollsInside,true,".piece-text pre must stay within item bounds while scrolling");
        assert.equal(metrics.talkTableOverflowX,"auto",".piece-text .talk-table must scroll horizontally");
        assert.equal(metrics.talkTableScrollsInside,true,".piece-text .talk-table must stay within item bounds while scrolling");
        assert.equal(metrics.uiTableOverflowX,"auto",".ui-table must scroll horizontally");
        assert.equal(metrics.uiTableFits,true,".ui-table must stay within item bounds");
    },
    async "task-line collapses below 560px, task delete drops list row immediately focusing heading, and step tick serializes with menu mutation (Pass 9 tasks #1, #2 & #5)"(t) {
        // tasks #5: .task-line collapses at <=560px and restores main>header>strong width; stays within bounds at 640px!
        const t1 = task(1,{session:"s",revision:1,title:"매우긴작업제목".repeat(15),steps:[{id:"s1",title:"하나",done:false},{id:"s2",title:"둘",done:false}]});
        const t2 = task(2,{title:"작업 2"});
        await begin(t,[t1,t2]);
        await t.taskLine({project:"p",session:"s"});
        await t.page.locator(".task-line button").waitFor();
        await t.page.setViewportSize({width:640,height:600});
        await t.settle();
        const at640 = await t.page.evaluate(() => {
            const line = document.querySelector(".task-line");
            return {display:getComputedStyle(line).display,overflow:line.scrollWidth > line.clientWidth + 1};
        });
        assert.notEqual(at640.display,"none",".task-line stays visible at 640px");
        assert.equal(at640.overflow,false,".task-line must not overflow at 640px");
        await t.page.setViewportSize({width:500,height:600});
        await t.settle();
        const at500 = await t.page.evaluate(() => getComputedStyle(document.querySelector(".task-line")).display);
        assert.equal(at500,"none",".task-line must collapse below 560px (Pass 9 tasks #5)");
        await t.page.setViewportSize({width:1280,height:800});

        // tasks #1: concurrent step tick + menu "완료로 표시" serialize through per-task queue and send rev 2!
        await t.panel("tasks",{});
        await t.page.locator('[data-key="task-' + id(1) + '"]').waitFor();
        await t.scope({task:id(1)});
        await t.page.getByLabel("하나").waitFor();
        await t.on("taskChange",{held:true});
        await t.page.getByLabel("하나").click();
        const tickCall = await t.open("taskChange",0);
        await t.page.getByRole("button",{name:"작업 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"완료로 표시"}).click();
        await t.settle();
        assert.equal((await t.calls("taskChange")).length,1,"menu mutation must wait behind in-flight step tick");
        assert.equal(await t.page.getByRole("button",{name:"작업 메뉴"}).getAttribute("aria-busy"),"true","options button stays busy during queued menu mutation");
        const rev2 = {...t1,revision:2,steps:[{id:"s1",title:"하나",done:true},{id:"s2",title:"둘",done:false}]};
        await t.on("taskRead",{answer:{task:rev2}});
        await t.answer(tickCall.number,{task:rev2});
        const menuCall = await t.open("taskChange",0);
        assert.equal(menuCall.params.revision,2,"queued menu mutation must use updated revision 2");
        assert.equal(menuCall.params.state,"done");
        const rev3 = {...rev2,revision:3,state:"done",shown:{state:"done"}};
        await t.on("taskRead",{answer:{task:rev3}});
        await t.answer(menuCall.number,{task:rev3});
        await t.settle();
        assert.equal(await t.page.getByRole("button",{name:"작업 메뉴"}).getAttribute("aria-busy"),null);

        // tasks #2: deleting task via menu immediately drops row from cached list and focuses list heading h2 on return (not BODY)!
        await t.agrees(true);
        await t.on("taskRemove",{answer:{}});
        await t.on("taskList",{held:true});
        await t.page.getByRole("button",{name:"작업 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"삭제"}).click();
        await t.page.waitForFunction(() => globalThis.t.opened.some(o => o[0] === "tasks"));
        await t.scope({});
        await t.settle();
        assert.equal(await t.page.locator('[data-key="task-' + id(1) + '"]').count(),0,"deleted task row must drop from list immediately without waiting for taskList refresh");
        const focusInfo = await t.page.evaluate(() => ({tag:document.activeElement?.tagName,text:document.activeElement?.textContent}));
        assert.equal(focusInfo.tag,"H2","focus after deleting task must land on list heading, not BODY");
        assert.equal(focusInfo.text,"작업");
    },
    async "Pass 10 tasks: queued edit rebases over tick, failed refresh keeps saved state via mergedTask, and deleting task closes open menu popover (Pass 10 tasks #2, #3 & #4)"(t) {
        const t1 = task(1,{title:"원래 제목",revision:1,steps:[{id:"s1",title:"하나",done:false},{id:"s2",title:"둘",done:false}]});
        await t.state({projects:[{id:"p",name:"가게",checkouts:[]}],sessions:[]});
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게"}]}});
        await t.on("taskList",{answer:{tasks:[t1]}});
        await t.on("taskRead",{answer:{task:t1}});
        await t.on("inboxList",{answer:{notices:[]}});
        await t.panel("tasks",{task:id(1)});
        await t.page.getByLabel("하나").waitFor();

        // tasks #2: hold step tick (rev 1 -> 2, s1.done = true), open 수정 & save new title -> rebases to rev 2 preserving s1.done = true!
        await t.on("taskChange",{held:true});
        await t.page.getByLabel("하나").click();
        const tickCall = await t.open("taskChange",0);
        await t.page.getByRole("button",{name:"작업 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"수정"}).click();
        const editDlg = t.page.locator("dialog[open]");
        await editDlg.waitFor();
        await editDlg.getByLabel("제목").fill("고친 제목");
        await editDlg.getByRole("button",{name:"저장",exact:true}).click();
        const rev2 = {...t1,revision:2,steps:[{id:"s1",title:"하나",done:true},{id:"s2",title:"둘",done:false}]};
        await t.on("taskRead",{answer:{task:rev2}});
        await t.answer(tickCall.number,{task:rev2});
        const editCall = await t.open("taskChange",0);
        assert.equal(editCall.params.revision,2,"queued edit must rebase to updated revision 2");
        assert.equal(editCall.params.steps[0].done,true,"queued edit must preserve concurrent step tick");
        const rev3 = {...rev2,revision:3,title:"고친 제목"};
        await t.on("taskRead",{answer:{task:rev3}});
        await t.answer(editCall.number,{task:rev3});
        await editDlg.waitFor({state:"detached"});
        await t.page.locator("h2",{hasText:"고친 제목"}).waitFor();

        // tasks #3: 완료로 표시 succeeds with rev 4 while follow-up taskRead fails offline -> meta immediately shows 완료 via mergedTask!
        const rev4 = {...rev3,revision:4,state:"done",shown:{state:"done"}};
        await t.on("taskChange",{answer:{task:rev4}});
        await t.on("taskRead",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.page.getByRole("button",{name:"작업 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"완료로 표시"}).click();
        await t.page.getByText(/가게 · 완료/).waitFor();

        // tasks #4: open 작업 메뉴 popover, then delete task via task.changed -> popover closes automatically!
        await t.page.getByRole("button",{name:"작업 메뉴"}).click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        await t.on("taskRead",{answer:{}});
        await t.tell("task.changed",{});
        await t.page.locator("h2",{hasText:"삭제된 작업입니다"}).waitFor();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"deleting task while menu is open must close the popover");
    },
    async "Pass 11 tasks: mergedTask drops deleted result, evidence, and reason when taskChange succeeds and follow-up taskRead fails (Pass 11 tasks #1)"(t) {
        const doneTask = task(1,{
            revision:1,state:"done",shown:{state:"done"},
            result:"이전 완료 결과",evidence:["npm test 통과"],
            log:[{at:1,what:"done",by:{kind:"user"}}],
        });
        await begin(t,[doneTask]);
        await t.panel("tasks",{task:id(1)});
        await t.page.getByText("이전 완료 결과").waitFor();
        await t.page.getByText("npm test 통과").waitFor();

        // Reopen task: taskChange returns rev 2 WITHOUT result/evidence, while trailing taskRead fails offline!
        const reopened = task(1,{revision:2,state:"todo",shown:{state:"todo"}});
        await t.on("taskChange",{answer:{task:reopened}});
        await t.on("taskRead",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.page.getByRole("button",{name:"작업 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"다시 열기"}).click();
        await t.page.getByText(/할 일/).waitFor();
        assert.equal(await t.page.getByText("이전 완료 결과").count(),0,"reopened task must not retain stale result from raw");
        assert.equal(await t.page.getByText("npm test 통과").count(),0,"reopened task must not retain stale evidence from raw");
    },
    async "Pass 12 tasks: empty title submit shows inline error and aria-invalid instead of native required popup (Pass 12 tasks #1)"(t) {
        await begin(t,[]);
        await t.panel("tasks",{});
        await t.page.getByRole("button",{name:"작업 추가"}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        const titleInput = dlg.getByLabel("제목");
        assert.equal(await titleInput.getAttribute("required"),null,"title input must not set native required attribute");
        assert.equal(await titleInput.getAttribute("aria-required"),"true","title input keeps aria-required=true");
        // Submit completely empty "" title -> MUST trigger shownTitle.read() inline error!
        await dlg.getByRole("button",{name:"추가",exact:true}).click();
        await dlg.getByText("제목을 입력하세요.").waitFor();
        assert.equal(await titleInput.getAttribute("aria-invalid"),"true");
        assert.equal((await t.calls("taskAdd")).length,0);
    },
    async "Pass 13 tasks: ended session keeps draft textarea enabled with reason, task-line clear restores focus, item-needs wraps at 380px, and deleted step tick skips taskChange (Pass 13 tasks #2-#5)"(t) {
        // #2 & #5: active task with 2 steps -> draft text in textarea -> session ends -> textarea stays enabled (copyable) with visible reason & blocked send;
        // also step 1 tick held + step 2 queued while step 2 is removed on rev 2 -> sends ZERO second taskChange!
        const t1 = task(1,{session:"s",revision:1,title:"작업 1",steps:[{id:"s1",title:"하나",done:false},{id:"s2",title:"둘",done:false}]});
        await begin(t,[t1]);
        await t.panel("tasks",{task:id(1)});
        const field = t.page.getByLabel("이 작업에 대해 말하기");
        await field.waitFor();
        await field.fill("남겨 둔 초안");

        // Queue s1 + s2 ticks while s1 taskChange is held; rev 2 removes s2 -> s2 tick skips taskChange!
        await t.on("taskChange",{held:true});
        await t.page.getByLabel("하나").click();
        const c1 = await t.open("taskChange",0);
        await t.page.getByLabel("둘").click();
        const rev2NoS2 = {...t1,revision:2,steps:[{id:"s1",title:"하나",done:true}]};
        await t.on("taskRead",{answer:{task:rev2NoS2}});
        await t.answer(c1.number,{task:rev2NoS2});
        await t.settle();
        assert.equal((await t.calls("taskChange")).length,1,"queued tick for a step removed by earlier revision must skip no-op taskChange");

        // Session ends -> textarea stays enabled with preserved draft, visible reason, and blocked send button!
        await t.on("sessionList",{answer:{sessions:[{id:"s",project:"p",title:"s",state:"exited",source:"ccc",refs:{runtime:"claude"}}]}});
        await t.tell("session.changed",{project:"p"});
        await t.page.locator(".item-write").getByText("세션이 끝나서 말할 수 없습니다.").waitFor();
        assert.equal(await field.isDisabled(),false,"ended session must keep draft textarea enabled so user can copy/edit");
        assert.equal(await field.inputValue(),"남겨 둔 초안");
        assert.equal(await t.page.locator(".item-send").getAttribute("aria-disabled"),"true","ended session must block send button");

        // #4: Long unbroken reason in .item-needs > span wraps at 380px without horizontal overflow!
        await t.page.setViewportSize({width:380,height:700});
        await t.on("taskRead",{answer:{task:{...rev2NoS2,shown:{state:"attention",why:"blocked"},reason:"VeryLongUnbrokenNoticeReason_" + "X".repeat(80)}}});
        await t.tell("task.changed",{project:"p"});
        await t.page.locator(".item-needs").waitFor({state:"visible"});
        const overflow380 = await t.page.evaluate(() => {
            const place = document.querySelector(".item").parentElement;
            return place.scrollWidth > place.clientWidth + 1;
        });
        assert.equal(overflow380,false,"long unbroken .item-needs title must wrap cleanly at 380px");
        await t.page.setViewportSize({width:1280,height:800});

        // #3: .task-line hiding when focused task disappears moves focus off BODY!
        await t.close();
        await begin(t,[task(1,{session:"s",title:"끝날 작업"})]);
        await t.taskLine({project:"p",session:"s"});
        const lineBtn = t.page.locator(".task-line button").first();
        await lineBtn.waitFor();
        await lineBtn.focus();
        await t.on("taskList",{answer:{tasks:[]}});
        await t.tell("task.changed",{});
        await t.page.locator(".task-line").waitFor({state:"hidden"});
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","hiding focused .task-line must not drop focus to BODY");
    },
    async "Pass 14 tasks: .item-live text wrapper does not overflow horizontally at 240px narrow viewport (Pass 14 tasks #10)"(t) {
        await t.page.setViewportSize({width:240,height:600});
        const t1 = task(1,{session:"s",title:"좁은 화면 작업"});
        await begin(t,[t1]);
        await t.on("taskRead",{answer:{task:t1}});
        await t.on("sessionList",{answer:{sessions:[{id:"s",project:"p",title:"작업 세션",state:"running",source:"ccc",refs:{runtime:"claude"}}]}});
        await t.on("liveList",{answer:{screens:[{id:"1",title:"아주긴라이브화면이름".repeat(6),address:"http://x"}]}});
        await t.panel("tasks",{task:id(1)});
        await t.page.locator(".item-live").waitFor({state:"visible"});
        const overflow240 = await t.page.locator(".item-live").evaluate(el => el.scrollWidth > el.clientWidth + 1);
        assert.equal(overflow240,false,".item-live must not overflow horizontally at 240px");
        await t.page.setViewportSize({width:1280,height:800});
    },
    async "Pass 15 tasks: queued 맡기기 skips completed task, edit dialog closes on dispose, and forced-colors styles chart bars (Pass 15 tasks #1-#3)"(t) {
        const t1 = task(1,{
            revision:1,state:"todo",shown:{state:"todo"},
            pieces:[{type:"chart",title:"진행",bars:[{label:"A",value:50}]}],
        });
        await begin(t,[t1]);
        await t.on("taskRead",{answer:{task:t1}});
        await t.on("taskGive",{answer:{}});
        await t.panel("tasks",{task:id(1)});

        // #3 (verified in contrast.css): chart bar renders with forced-color-adjust:none under forced-colors!
        await t.page.emulateMedia({forcedColors:"active"});
        try {
            const barAdjust = await t.page.locator(".piece-chart > i").first().evaluate(el => getComputedStyle(el).forcedColorAdjust);
            assert.equal(barAdjust,"none",".piece-chart > i must use forced-color-adjust:none under forced-colors");
        } finally {
            await t.page.emulateMedia({forcedColors:"none"});
        }

        // #1: queue 완료로 표시 (held) then click 맡기기 -> resolve done -> zero taskGive calls and zero failure toasts!
        await t.on("taskChange",{held:true});
        await t.page.getByRole("button",{name:"작업 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"완료로 표시"}).click();
        const doneCall = await t.open("taskChange");
        await t.page.getByRole("button",{name:"맡기기",exact:true}).click();
        const doneRev2 = {...t1,revision:2,state:"done",shown:{state:"done"}};
        await t.on("taskRead",{answer:{task:doneRev2}});
        await t.answer(doneCall.number,{task:doneRev2});
        await t.settle();
        assert.equal((await t.calls("taskGive")).length,0,"queued 맡기기 must skip taskGive once task transitioned to done");
        assert.equal((await t.failures()).length,0,"skipping queued 맡기기 on done task must emit zero errors");

        // #2: open 수정 dialog -> dispose panel -> edit dialog closes cleanly!
        await t.page.getByRole("button",{name:"작업 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"수정"}).click();
        const editDlg = t.page.locator("dialog[open]");
        await editDlg.waitFor();
        await t.close();
        assert.equal(await t.page.locator("dialog[open]").count(),0,"disposing tasks panel must close open 수정 dialog");
    },
    async "Pass 16 tasks: item deduplicates staged+unstaged changed paths and panel dispose closes 새 작업 dialog (Pass 16 tasks #1 & #2)"(t) {
        const running = {id:"s1",project:"p",title:"작업 세션",source:"ccc",state:"running",refs:{runtime:"claude",environment:"local",cwdRef:"c"}};
        const t1 = task(1,{session:"s1"});
        await t.state({projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/p",state:"ready"}]}],sessions:[running]});
        await begin(t,[t1]);
        await t.on("sessionList",{answer:{sessions:[running]}});
        await t.on("taskRead",{answer:{task:t1}});
        await t.on("gitStatus",{answer:{changes:[
            {id:"s-a",path:"src/dup.ts",code:"M",layer:"staged"},
            {id:"u-a",path:"src/dup.ts",code:"M",layer:"unstaged"},
            {id:"u-b",path:"src/other.ts",code:"A",layer:"unstaged"},
        ]}});
        await t.panel("tasks",{task:id(1)});
        await t.page.locator(".item-files").waitFor();
        assert.equal(await t.page.locator(".item-files li").count(),2,"staged+unstaged duplicate path must collapse to 2 unique files");
        assert.equal(await t.page.locator(".item-files").getByText("src/dup.ts").count(),1,"staged+unstaged same path must render once");

        // #2: open 작업 추가 dialog from tasks list -> dispose panel -> dialog closes cleanly!
        await t.scope({});
        await t.page.getByRole("button",{name:"작업 추가"}).click();
        await t.page.locator("dialog[open]").waitFor();
        await t.close();
        assert.equal(await t.page.locator("dialog[open]").count(),0,"disposing tasks list panel must close open 작업 추가 dialog");
    },
    async "Pass 17 tasks: hiding or switching tasks closes modals and switching mid-IME does not leak draft into next task (Pass 17 W3A)"(t) {
        const running = {id:"s1",project:"p",title:"작업 세션",source:"ccc",state:"running",refs:{runtime:"claude",environment:"local",cwdRef:"c"}};
        const t1 = task(1,{title:"첫 작업",session:"s1"});
        const t2 = task(2,{title:"둘째 작업",session:"s1"});
        await t.state({projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/p",state:"ready"}]}],sessions:[running]});
        await begin(t,[t1,t2]);
        await t.on("sessionList",{answer:{sessions:[running]}});
        await t.on("taskRead",{answer:"=>asked.id===" + JSON.stringify(id(1)) + "?{task:" + JSON.stringify(t1) + "}:{task:" + JSON.stringify(t2) + "}"});
        await t.on("gitStatus",{answer:{changes:[]}});

        // 1) tasks/panel.ts: hiding list panel closes open "작업 추가" modal!
        await t.panel("tasks",{});
        await t.page.getByRole("button",{name:"작업 추가"}).click();
        await t.page.locator("dialog[open]").waitFor();
        await t.visible(false);
        await t.page.locator("dialog[open]").waitFor({state:"detached"});
        await t.visible(true);

        // 2) tasks/item.ts: hiding or switching task closes open "수정" modal!
        await t.scope({task:id(1)});
        await t.page.locator("h2",{hasText:"첫 작업"}).waitFor();
        await t.page.getByRole("button",{name:"작업 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"수정"}).click();
        await t.page.locator("dialog[open]").waitFor();
        await t.visible(false);
        await t.page.locator("dialog[open]").waitFor({state:"detached"});
        await t.visible(true);
        await t.page.getByRole("button",{name:"작업 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"수정"}).click();
        await t.page.locator("dialog[open]").waitFor();
        await t.scope({task:id(2)});
        await t.page.locator("dialog[open]").waitFor({state:"detached"});

        // 3) tasks/item.ts: switching task mid-IME composition settles draft onto task 1 and ignores late compositionend on task 2!
        await t.scope({task:id(1)});
        await t.page.locator("h2",{hasText:"첫 작업"}).waitFor();
        const composer = t.page.getByLabel("이 작업에 대해 말하기");
        await composer.focus();
        await composer.evaluate(el => {
            el.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true}));
            el.value = "한글조합초안";
            el.dispatchEvent(new Event("input",{bubbles:true}));
        });
        await t.scope({task:id(2)});
        await t.page.locator("h2",{hasText:"둘째 작업"}).waitFor();
        // Simulate late compositionend firing after task switch:
        await composer.evaluate(el => { el.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true})); });
        await t.settle();
        assert.equal(await composer.inputValue(),"","task 2 composer must stay empty after switching mid-IME from task 1");
        await t.scope({task:id(1)});
        await t.page.locator("h2",{hasText:"첫 작업"}).waitFor();
        assert.equal(await composer.inputValue(),"한글조합초안","task 1 draft composed before switch must be preserved on task 1");
    },
    async "Pass 18 tasks: settling task 1 messageSend does not clear aria-busy on shared send button while task 2 send is still in flight (Pass 18 #21)"(t) {
        const s1 = {id:"s1",project:"p",title:"세션 1",source:"ccc",state:"running",refs:{runtime:"claude",environment:"local",cwdRef:"c"}};
        const s2 = {id:"s2",project:"p",title:"세션 2",source:"ccc",state:"running",refs:{runtime:"claude",environment:"local",cwdRef:"c"}};
        const t1 = task(1,{title:"작업 1",session:"s1"});
        const t2 = task(2,{title:"작업 2",session:"s2"});
        await t.state({projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/p",state:"ready"}]}],sessions:[s1,s2]});
        await begin(t,[t1,t2]);
        await t.on("sessionList",{answer:{sessions:[s1,s2]}});
        await t.on("taskRead",{answer:"=>asked.id===" + JSON.stringify(id(1)) + "?{task:" + JSON.stringify(t1) + "}:{task:" + JSON.stringify(t2) + "}"});
        await t.on("gitStatus",{answer:{changes:[]}});
        await t.on("messageSend",{held:true});

        await t.panel("tasks",{task:id(1)});
        await t.page.locator("h2",{hasText:"작업 1"}).waitFor();
        const composer = t.page.getByLabel("이 작업에 대해 말하기");
        const sendBtn = t.page.locator(".item-send");
        await composer.fill("첫째 말");
        await sendBtn.click();
        const send1 = await t.open("messageSend",0);
        assert.equal(await sendBtn.getAttribute("aria-busy"),"true");

        await t.scope({task:id(2)});
        await t.page.locator("h2",{hasText:"작업 2"}).waitFor();
        assert.equal(await sendBtn.getAttribute("aria-busy"),null,"task 2 send button starts idle");
        await composer.fill("둘째 말");
        await sendBtn.click();
        const send2 = await t.open("messageSend",1);
        assert.equal(await sendBtn.getAttribute("aria-busy"),"true");

        // Resolve task 1's send while task 2's send is still in flight -> sendBtn MUST remain aria-busy="true"!
        await t.answer(send1.number,{});
        await t.settle();
        assert.equal(await sendBtn.getAttribute("aria-busy"),"true","settling earlier task 1 send must not clear aria-busy while task 2 send is still in flight");

        await t.answer(send2.number,{});
        await t.settle();
        assert.equal(await sendBtn.getAttribute("aria-busy"),null,"send button clears aria-busy once task 2 send settles");
    },
};
