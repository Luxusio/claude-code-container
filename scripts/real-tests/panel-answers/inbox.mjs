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
    async "모두 확인 excludes unconfirmed notices, answer keeps text edited mid-send, and lateDrawing protects typing (Batch 5)"(t) {
        // 1) Only an unconfirmed notice -> 모두 확인 is hidden.
        await begin(t,[notice("u1",{state:"unconfirmed"})]);
        assert.equal(await t.page.getByRole("button",{name:"모두 확인"}).isVisible(),false,"unconfirmed notice must not show 모두 확인");

        // 2) Open + unconfirmed -> 모두 확인 sends inboxRead only for the open notice.
        await t.on("inboxList",{answer:{notices:[notice("o1"),notice("u1",{state:"unconfirmed"})]}});
        await t.tell("inbox.changed",{});
        await t.page.waitForTimeout(300);
        await t.settle();
        await t.on("inboxRead",{answer:null});
        await t.page.getByRole("button",{name:"모두 확인"}).click();
        await t.settle();
        assert.deepEqual((await t.calls("inboxRead")).at(-1).params.ids,["o1"]);

        // 3) Answer keeps text edited while sending AND keeps busy through follow-up inboxList refresh; typing defers background redraw!
        await t.on("inboxList",{answer:{notices:[notice("q1",{kind:"question",answerable:true,reply:true,title:"질문",text:"원래 내용"})]}});
        await t.tell("inbox.changed",{});
        await t.page.waitForTimeout(300);
        await t.settle();
        const box = t.page.getByLabel("질문 답변");
        await box.fill("초안");
        // Background update while typing in textarea defers redraw until blur!
        await box.evaluate(e => { e.dataset.same = "1"; });
        await t.on("inboxList",{answer:{notices:[notice("q1",{kind:"question",answerable:true,reply:true,title:"질문",text:"새 내용",revision:2})]}});
        await t.tell("inbox.changed",{});
        await t.page.waitForTimeout(300);
        await t.settle();
        assert.equal(await box.evaluate(e => e.dataset.same),"1","lateDrawing keeps textarea alive while typing");
        assert.equal(await box.inputValue(),"초안");
        await box.blur();
        await t.page.getByText("새 내용").waitFor();

        // Send answer, edit text while in flight, hold refresh inboxList -> button stays busy through refresh and edited text survives!
        await t.on("inboxAnswer",{held:true});
        await t.on("inboxList",{held:true});
        await t.page.getByLabel("질문 답변").fill("foo");
        await t.page.getByRole("button",{name:"답변 보내기"}).click();
        const ans = await t.open("inboxAnswer");
        await t.page.getByLabel("질문 답변").fill("foo bar");
        await t.answer(ans.number,{});
        const refreshCall = await t.open("inboxList");
        await t.settle();
        assert.equal(await t.page.getByRole("button",{name:"답변 보내기"}).getAttribute("aria-busy"),"true","busy stays true until refresh completes");
        await t.answer(refreshCall.number,{notices:[notice("q1",{kind:"question",answerable:true,reply:true,title:"질문",text:"새 내용",revision:3})]});
        await t.settle();
        assert.equal(await t.page.getByLabel("질문 답변").inputValue(),"foo bar","text edited while sending must survive answer()");

        // 4) Unedited answer when notice remains answerable rebuilds card, clears textarea, and disables 답변 보내기!
        await t.on("inboxAnswer",{answer:{}});
        await t.on("inboxList",{answer:{notices:[notice("q1",{kind:"question",answerable:true,reply:true,title:"질문",text:"새 내용",revision:3})]}});
        await t.page.getByRole("button",{name:"답변 보내기"}).click();
        await t.settle();
        assert.equal(await t.page.getByLabel("질문 답변").inputValue(),"","unedited submitted draft must be cleared in card DOM");
        assert.equal(await t.page.getByRole("button",{name:"답변 보내기"}).getAttribute("aria-disabled"),"true","send button disabled once draft is forgotten");

        // 5) Dismissing a notice with draft when notice stays in list clears textarea immediately!
        await t.page.getByLabel("질문 답변").fill("버릴 초안");
        await t.on("inboxDismiss",{answer:{}});
        await t.page.getByRole("button",{name:"답변하지 않고 닫기"}).click();
        await t.settle();
        assert.equal(await t.page.getByLabel("질문 답변").inputValue(),"","dismiss must invalidate card cache and clear textarea");
    },
};
