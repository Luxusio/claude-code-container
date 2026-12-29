import { strict as assert } from "node:assert";

const project = id => ({id,name:id,checkouts:[{id:"c" + id,path:"/" + id,name:id}]});
const talk = {runtime:"claude",environment:"docker",profile:"default",checkout:"cp"};
const thread = (id,more = {}) => ({id,title:"스레드 " + id,tool:"claude",at:1,state:"resting",runs:false,talk,...more});
const read = (threads,more = {}) => ({turns:0,stopped:false,most:3,threads,decisions:[],...more});
const entry = (id,text) => ({kind:"answer",id,at:1,text});
/** The project `p` is shown with these conversations. */
async function begin(t,first) {
    await t.state({projects:[project("p"),project("q")]});
    await t.on("threadRead",{answer:first});
    await t.on("environmentList",{answer:{effective:{profile:"default"}}});
    await t.on("talkRead",{held:true});
    await t.threads("p");
    await t.settle();
    const page = async of => { await t.threads(of); await t.settle(); };
    return {page,news:async next => { await t.on("threadRead",{answer:next}); await t.tell("thread.changed",{project:"p"}); await t.page.waitForTimeout(300); await t.settle(); },
        open:id => t.page.locator(`.thread-list [data-thread="${id}"]`).click(), beside:t.page.locator(".thread-open")};
}

export const parts = {
    async "what is written for a conversation stays when it gets its own id"(t) {
        const {news,open,beside} = await begin(t,read([thread("s1",{session:"s1",talk:undefined})]));
        await open("s1");
        const field = beside.getByLabel("세션에 할 말");
        await field.fill("이어서 해 줘");
        await news(read([thread("own",{session:"s1"})]));
        assert.equal(await field.inputValue(),"이어서 해 줘");
        assert.equal(await beside.isVisible(),true,"it is still the one that is shown");
    },
    async "a conversation that went on elsewhere is read again, and only its newest answer counts"(t) {
        const {news,open,beside} = await begin(t,read([thread("a")]));
        await open("a");
        const first = await t.open("threadTalk");
        await news(read([thread("a",{at:2})]));
        const second = await t.open("threadTalk",1);
        await t.answer(second.number,{entries:[entry("1","처음"),entry("2","나중")]});
        await t.answer(first.number,{entries:[entry("1","처음")]});
        await t.settle();
        await beside.getByText("나중").waitFor();
    },
    async "a container that is prepared for one project does not stand in another one"(t) {
        const {page} = await begin(t,read([])), field = t.page.locator(".thread-main").getByLabel("세션에 할 말");
        await t.on("threadSay",{failure:{code:"environment-not-ready",text:"준비되지 않았습니다."}});
        await field.fill("해 줘");
        await field.press("Enter");
        const box = t.page.getByRole("button",{name:"보내지 않기"});
        await box.waitFor();
        await page("q");
        assert.equal(await box.isVisible(),false);
        await page("p");
        assert.equal(await box.isVisible(),true);
    },
    async "words to another tool can go to this computer while Docker is off, and those to the same one cannot"(t) {
        await t.on("threadTalk",{answer:{entries:[entry("1","처음")]}});
        await begin(t,{...read([]),main:{tool:"claude",talk:{id:"m",runtime:"claude",environment:"docker",profile:"default",at:1}}});
        const main = t.page.locator(".thread-main"), field = main.getByLabel("세션에 할 말"), here = main.getByRole("button",{name:"이 컴퓨터에서 실행"});
        await t.on("threadSay",{failure:{code:"engine-unavailable",text:"Docker가 꺼져 있습니다."}});
        await t.on("environmentReady",{answer:{ready:false,reason:"unavailable",code:"engine-unavailable"}});
        const say = async () => { await field.fill("해 줘"); await field.press("Enter"); await main.getByText("아직 보내지 않았습니다").waitFor(); };
        await say();
        assert.equal(await here.isVisible(),false);
        await main.getByRole("button",{name:"보내지 않기"}).click();
        await main.locator(".ui-select").click();
        await t.page.locator('.ui-menu[role="listbox"]:popover-open').getByRole("option",{name:"Codex"}).click();
        await say();
        await t.on("threadSay",{held:true});
        await here.click();
        await main.getByText("대화를 시작하는 중입니다").waitFor();
        assert.equal(await main.getByText("아직 보내지 않았습니다").count(),0,"nothing is left to choose");
    },
    async "a preparation that has ended is not asked for again with its old id"(t) {
        await begin(t,read([]));
        const field = t.page.locator(".thread-main").getByLabel("세션에 할 말"), prepares = async () => (await t.calls("environmentPrepare")).map(c => c.params.requestId);
        await t.on("threadSay",{failure:{code:"environment-not-ready",text:"준비되지 않았습니다."}});
        await t.on("environmentReady",{answer:{ready:false,reason:"stopped"}});
        await t.on("environmentPrepare",{failure:{code:"unconfirmed",kind:"unsure"}});
        const send = async () => { await field.fill("해 줘"); await field.press("Enter"); await t.settle(); };
        await send();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "environmentPrepare"));
        const [first] = await prepares();
        await t.on("environmentOperation",{answer:{operation:{id:first,action:"prepare",state:"failed",phase:"setup",code:"prepare-failed"}}});
        await t.page.getByRole("button",{name:"다시 확인"}).click();
        // What was asked for by hand is seen for a moment.
        await t.page.waitForFunction(() => globalThis.t.calls.filter(c => c.action === "environmentPrepare").length > 1);
        await t.settle();
        const all = await prepares();
        assert.equal(all.length,2);
        assert.notEqual(all[1],first);
    },
    async "an answer that is being written stays when another conversation asks something"(t) {
        const ask = question => ({state:"waiting",runs:true,session:"s" + question,asks:[{id:"q" + question,tool:"AskUserQuestion",about:{},choices:[{question,options:[{label:"예"}]}]}]});
        const {news} = await begin(t,read([thread("a",ask("하나?"))])), field = t.page.locator(".thread-main").getByLabel("하나? 직접 쓰기");
        await field.pressSequentially("아니");
        await news(read([thread("b",ask("둘?")),thread("a",ask("하나?"))]));
        await t.page.locator(".thread-main").getByLabel("둘? 직접 쓰기").waitFor();
        assert.deepEqual([await field.inputValue(),await field.evaluate(e => e === document.activeElement)],["아니",true]);
    },
};
