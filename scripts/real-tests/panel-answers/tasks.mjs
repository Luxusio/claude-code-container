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
};
