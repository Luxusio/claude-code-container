import { strict as assert } from "node:assert";

const session = id => ({id,project:"p",title:id,state:"running",source:"ccc",mode:"terminal",refs:{runtime:"claude"}});
const create = {enabled:true,depth:1,children:2,runtimes:["claude"],environments:["docker"]};
const view = id => ({session:{id,receives:true,queued:0,delegates:true,create,environment:"docker",parentMissing:false},others:[],elsewhere:[],messages:[]});
const at = session => ({project:"p",session});
async function begin(t) {
    await t.state({projects:[{id:"p",name:"p",checkouts:[]}],sessions:[session("a"),session("b")]});
    await t.on("messageList",{answer:"=>({session:" + JSON.stringify(view("a").session) + ",others:[],elsewhere:[],messages:[]})"});
    await t.panel("messages",at("a"));
    await t.settle();
    const turn = async id => { await t.scope(at(id)); await t.settle(); };
    return {turn,message:t.page.getByLabel("보낼 메시지"),send:t.page.getByRole("button",{name:"보내기",exact:true})};
}

export const parts = {
    async "changed permissions stay with their session"(t) {
        const {turn} = await begin(t);
        await t.page.getByText("만들기 권한").click();
        const depth = t.page.getByLabel("아래로");
        await depth.fill("3");
        await turn("b");
        assert.equal(await depth.inputValue(),"1");
        assert.equal(await t.dirty(),true);
        await turn("a");
        assert.equal(await depth.inputValue(),"3");
        await t.on("delegatePermit",{answer:{reduced:false}});
        await t.page.getByRole("button",{name:"권한 저장"}).click();
        await t.settle();
        assert.equal((await t.calls("delegatePermit"))[0].params.create.depth,3);
        assert.equal(await t.dirty(),false);
    },
    async "a message without an answer is asked for again with the same id, and another one is not"(t) {
        const {message,send} = await begin(t);
        await t.on("messageSend",{failure:{code:"unconfirmed",kind:"unsure",text:"모릅니다."}});
        for (const text of ["하나","하나","둘"]) { await message.fill(text); await send.click(); await t.settle(); }
        const [first,again,other] = (await t.calls("messageSend")).map(c => c.params.requestId);
        assert.equal(first,again);
        assert.notEqual(first,other);
        assert.equal(await message.inputValue(),"둘");
    },
};
