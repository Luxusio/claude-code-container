import { strict as assert } from "node:assert";

const notice = (id,more = {}) => ({id,revision:1,kind:"failed",state:"open",title:"알림 " + id,at:1,feature:"session",attention:true,answerable:false,read:false,...more});
async function begin(t,notices) {
    await t.on("projectList",{answer:{projects:[]}});
    await t.on("settingsRead",{answer:{}});
    await t.on("inboxList",{answer:{notices}});
    await t.panel("inbox",{});
    await t.settle();
    /** The button with the focus and its card, or the list. */
    return {active:() => t.page.evaluate(() => { const e = document.activeElement; return [e.closest("article")?.dataset.id,e.tagName === "BUTTON" ? e.textContent : e.className]; })};
}

export const parts = {
    async "the focus stays in the list when the card or button that was pressed goes"(t) {
        const {active} = await begin(t,[notice("a"),notice("b"),notice("c")]), of = id => t.page.locator(`[data-id="${id}"]`).getByRole("button",{name:"확인",exact:true});
        await t.on("inboxRead",{held:true});
        await of("a").press("Enter");
        await t.settle();
        assert.deepEqual(await active(),["a","확인"],"while it is on its way");
        await t.on("inboxList",{answer:{notices:[notice("a",{read:true,attention:false}),notice("b"),notice("c")]}});
        await t.answer((await t.open("inboxRead")).number,null);
        await of("a").waitFor({state:"detached"});
        assert.deepEqual(await active(),[undefined,"inbox-list"],"the next one is not asked about by the same key");
        await t.on("inboxRead",{answer:null});
        await t.on("inboxList",{answer:{notices:["a","b","c"].map(id => notice(id,{read:true,attention:false}))}});
        await t.page.getByRole("button",{name:"모두 확인"}).press("Enter");
        const past = t.page.getByRole("button",{name:"지난 알림 보기"});
        await past.waitFor();
        assert.deepEqual(await active(),[undefined,"inbox-list"]);
        await past.press("Enter");
        assert.deepEqual(await active(),[undefined,"inbox-list"]);
    },
};
