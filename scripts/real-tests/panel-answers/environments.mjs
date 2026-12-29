import { strict as assert } from "node:assert";

const list = {environments:[{id:"docker",title:"Docker",source:"ccc",prepares:true},{id:"local",title:"local",source:"ccc",prepares:false}],profiles:["default"],
    standard:{environment:"docker"},project:null,effective:{environment:"docker",profile:"default"}};
const state = (operation,container = {state:"stopped",id:"c",kept:false}) => ({container,sessions:[],mise:null,newSocket:false,operation});
async function begin(t) {
    await t.on("projectList",{answer:{projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/p",state:"ready"}]}]}});
    await t.on("environmentList",{answer:list});
    await t.on("environmentLeft",{answer:{containers:[]}});
    await t.on("environmentState",{answer:state(null)});
    await t.panel("environments",{project:"p"});
    await t.settle();
    const ids = async () => (await t.calls("environmentPrepare")).map(c => c.params.requestId);
    return {ids,press:async () => { await t.page.getByRole("button",{name:"시작",exact:true}).click(); await t.settle(); },
        found:async operation => { await t.on("environmentState",{answer:state(operation)}); await t.tell("environment.changed",{project:"p"}); await t.page.waitForTimeout(300); await t.settle(); }};
}

export const parts = {
    async "a preparation whose answer was lost keeps its id until it has ended"(t) {
        const {ids,press,found} = await begin(t);
        await t.on("environmentPrepare",{failure:{code:"unconfirmed",kind:"unsure"}});
        await press();
        await press();
        const [first,second] = await ids();
        assert.equal(first,second);
        await found({id:"earlier",action:"prepare",state:"done",phase:"setup",at:1});
        await press();
        assert.equal((await ids())[2],first,"the end of another one says nothing");
        await found({id:first,action:"prepare",state:"failed",phase:"setup",at:1,code:"prepare-failed"});
        await press();
        assert.notEqual((await ids())[3],first);
    },
    async "a refusal about Docker stands in the open question, and nothing is said twice"(t) {
        await begin(t);
        const box = t.page.getByRole("switch"), asked = t.page.locator("dialog[open]");
        await t.on("environmentSocket",{failure:{code:"busy",kind:"state"}});
        await box.click();
        await asked.getByRole("button",{name:"켜기"}).click();
        await t.settle();
        assert.equal(await asked.locator(".ui-notice").count(),1);
        assert.deepEqual(await t.failures(),[]);
        await t.on("environmentSocket",{answer:{}});
        await asked.getByRole("button",{name:"켜기"}).click();
        await t.settle();
        assert.equal(await asked.count(),0);
        assert.deepEqual(await t.said(),[]);
    },
};
