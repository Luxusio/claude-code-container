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
};
