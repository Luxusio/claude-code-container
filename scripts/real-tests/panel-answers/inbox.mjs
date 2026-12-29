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
    async "a long question and its choices stay inside of a narrow window"(t) {
        const words = "운영 서버에 먼저 배포하고 문제가 없으면 나머지 서버에도 차례대로 배포합니다 ".repeat(2), name = "공백없이이어지는긴이름".repeat(8);
        await t.page.setViewportSize({width:380,height:700});
        const outside = () => t.page.evaluate(() => [...document.querySelectorAll("article *")].filter(e => e.checkVisibility() && e.getBoundingClientRect().right > innerWidth).map(e => e.tagName + "." + e.className));
        await begin(t,[notice("a",{kind:"question",answerable:true,reply:true,title:name,text:name,choices:[{id:"1",label:words},{id:"2",label:name}]})]);
        assert.deepEqual(await outside(),[]);
        const [talk] = await t.page.evaluate(([text,choice]) => {
            const ask = document.createElement("article");
            ask.innerHTML = '<div class="ui-group talk-ask"><strong></strong><div class="ui-actions"><button class="ui-button main"><span class="ui-label"></span></button></div></div>';
            ask.querySelector("strong").textContent = text;
            ask.querySelector("span").textContent = choice;
            document.querySelector(".inbox-list").replaceChildren(ask);
            return [ask.scrollWidth - ask.clientWidth];
        },[name,words]);
        assert.equal(talk,0,"the same question in the conversation with the main agent");
    },
    async "a click counts also when its card changes under the press"(t) {
        await begin(t,[notice("a",{project:"p",session:"s"})]);
        const {x,y,width,height} = await t.page.getByRole("button",{name:"세션 열기"}).boundingBox();
        await t.page.mouse.move(x + width / 2,y + height / 2);
        await t.page.mouse.down();
        await t.on("inboxList",{answer:{notices:[notice("a",{project:"p",session:"s",text:"더 읽을 말",revision:2})]}});
        await t.tell("inbox.changed",{});
        await t.page.waitForTimeout(300);
        await t.page.mouse.up();
        await t.settle();
        assert.deepEqual((await t.opened()).at(-1),["select",{project:"p",session:"s"}]);
        await t.page.getByText("더 읽을 말").waitFor();
    },
    async "heading says 확인할 알림 N개 and filters by the selected project"(t) {
        await t.on("projectList",{answer:{projects:[{id:"p1",name:"가게"},{id:"p2",name:"창고"}]}});
        await t.on("settingsRead",{answer:{}});
        await t.on("inboxList",{answer:{notices:[
            notice("a",{project:"p1"}),notice("b",{project:"p1"}),notice("c",{project:"p2"}),notice("d",{project:"p1",read:true,attention:false}),
        ]}});
        await t.panel("inbox",{});
        await t.settle();
        await t.page.locator(".inbox-bar").getByText("확인할 알림 3개").waitFor();
        await t.page.locator(".inbox-bar .ui-select").nth(1).click();
        await t.page.getByRole("option",{name:"가게"}).click();
        await t.page.locator(".inbox-bar").getByText("확인할 알림 2개").waitFor();
    },
};
