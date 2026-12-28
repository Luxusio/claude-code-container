import { strict as assert } from "node:assert";

const project = "p", session = id => ({id,project,source:"ccc",title:id,state:"running",activity:{state:"idle"},createdAt:1,refs:{runtime:"claude",cwdRef:"c"}});
const answer = more => ({state:"s" + Math.random(),entries:[],listens:true,busy:false,said:[],entered:[],...more});
/** Two sessions, of which the first is shown. */
async function begin(t) {
    await t.state({projects:[{id:project,name:"p",checkouts:[{id:"c"}]}],sessions:[session("a"),session("b")]});
    await t.talk();
    await t.talkOf(project,"a");
    const field = t.page.getByLabel("세션에 할 말"), send = t.page.locator(".talk-send");
    /** The server's news about the session that is shown. */
    const hear = async more => { await t.answer((await t.open("talkRead")).number,answer(more)); await t.settle(); };
    await hear();
    return {field,send,hear,other:async id => { await t.talkOf(project,id); await t.settle(); },
        write:async text => { await field.fill(text); await send.click(); return t.open("talkSay"); }};
}
const row = (t,text) => t.page.locator(".talk-log > *").filter({hasText:text});

export const parts = {
    async "a message beside the work leaves the field and the way to the terminal free, also on a page that comes after it"(t) {
        const {hear} = await begin(t);
        await t.page.evaluate(() => { document.querySelector(".session-talk").hidden = true; });
        await t.toast("세션을 닫았습니다.");
        await t.settle();
        await t.page.evaluate(() => { document.querySelector(".session-talk").hidden = false; });
        await t.settle();
        const over = () => t.page.evaluate(() => { const r = document.querySelector(".ui-toasts").getBoundingClientRect(); return [".talk-compose",".talk-now"].filter(s => { const o = document.querySelector(s).getBoundingClientRect(); return o.left < r.right && o.right > r.left && o.top < r.bottom && o.bottom > r.top; }); });
        assert.deepEqual(await over(),[]);
        await hear({busy:true});
        assert.deepEqual(await over(),[]);
    },
    async "what is written stays with its session"(t) {
        const {field,other,hear} = await begin(t);
        await field.fill("가에게");
        await other("b");
        await hear();
        assert.equal(await field.inputValue(),"");
        await field.fill("나에게");
        await other("a");
        assert.equal(await field.inputValue(),"가에게");
        assert.equal(await t.dirty(),true);
    },
    async "a message whose answer comes late belongs to the session where it was sent"(t) {
        const {write,other,hear} = await begin(t), call = await write("고쳐 줘");
        assert.equal(call.params.session,"a");
        await other("b");
        await hear();
        await t.fail(call.number,{code:"refused",text:"꺼져 있습니다."});
        await t.settle();
        assert.equal(await row(t,"고쳐 줘").count(),0);
        await other("a");
        await row(t,"보내지 못했습니다").waitFor();
    },
    async "a message without an answer is asked for again with the same id, and is there once when the server has it"(t) {
        const {write,hear} = await begin(t), call = await write("고쳐 줘");
        await t.fail(call.number,{code:"unconfirmed",kind:"unsure"});
        await row(t,"고쳐 줘").getByRole("button",{name:"다시 보내기"}).click();
        const again = await t.open("talkSay");
        assert.equal(again.params.requestId,call.params.requestId);
        assert.deepEqual(await t.calls("talkUnsay"),[],"nothing is taken back");
        await t.fail(again.number,{code:"unconfirmed",kind:"unsure"});
        await hear({said:[{id:call.params.requestId,text:"고쳐 줘",at:Date.now(),reach:"handed"}]});
        assert.equal(await row(t,"고쳐 줘").count(),1);
        assert.equal(await row(t,"보내지 못했습니다").count(),0);
    },
    async "a kept message goes out again only after it was taken back, and to its own session"(t) {
        const {write,hear,other} = await begin(t), call = await write("고쳐 줘"), id = call.params.requestId;
        await t.answer(call.number,{});
        await hear({said:[{id,text:"고쳐 줘",at:Date.now(),reach:"kept"}]});
        const send = () => row(t,"고쳐 줘").getByRole("button",{name:"보내기",exact:true}).click();
        await send();
        await t.fail((await t.open("talkUnsay")).number,{text:"지금은 안 됩니다."});
        await t.settle();
        assert.equal((await t.calls("talkSay")).length,1,"not twice");
        assert.equal(await row(t,"고쳐 줘").count(),1,"it is still there");
        await send();
        await t.answer((await t.open("talkUnsay")).number,{taken:false});
        await t.settle();
        assert.equal((await t.calls("talkSay")).length,1,"its CLI has it by now");
        await send();
        const taken = await t.open("talkUnsay");
        await other("b");
        await t.answer(taken.number,{taken:true});
        const again = await t.open("talkSay");
        assert.deepEqual([again.params.session,again.params.requestId === id],["a",false]);
    },
    async "a message that could not go out comes with the way to what is missing"(t) {
        const {write} = await begin(t), call = await write("고쳐 줘");
        await t.fail(call.number,{code:"runtime-missing",kind:"outside",details:{tool:"codex"}});
        await row(t,"고쳐 줘").getByRole("button",{name:"Codex 설치"}).click();
        assert.deepEqual(await t.opened(),[["install",{project,checkout:"c",tool:"codex"}]]);
    },
    async "the way to the container leads to the one of this session, and of this project"(t) {
        const {write} = await begin(t), call = await write("고쳐 줘");
        await t.fail(call.number,{code:"environment-not-ready",text:"준비되지 않았습니다."});
        await row(t,"고쳐 줘").getByRole("button",{name:"실행 환경 열기"}).click();
        assert.deepEqual(await t.opened(),[["environments",{project,checkout:"c"}]]);
    },
    async "a file that did not arrive holds the message back"(t) {
        const {field,send} = await begin(t);
        await t.page.locator('input[type="file"]').setInputFiles({name:"a.txt",mimeType:"text/plain",buffer:Buffer.from("a")});
        await field.fill("보세요");
        await t.fail((await t.open("file")).number,{text:"너무 큽니다."});
        await t.settle();
        assert.equal(await send.getAttribute("aria-disabled"),"true");
        await t.page.getByRole("button",{name:"a.txt 빼기"}).click();
        assert.notEqual(await send.getAttribute("aria-disabled"),"true");
        assert.equal(await field.inputValue(),"보세요");
    },
    async "a command is asked about in the same way in every shell"(t) {
        const {hear} = await begin(t);
        await hear({asks:["Bash","PowerShell"].map(tool => ({id:tool,tool,about:{command:"npm test"}}))});
        assert.deepEqual(await t.page.locator(".talk-ask strong").allTextContents(),Array(2).fill("이 명령을 실행할까요?"));
    },
    async "an answer to a question is sent once, and can be given again when it failed"(t) {
        const {hear} = await begin(t), ask = {id:"q",tool:"AskUserQuestion",about:{},choices:[{question:"어디에?",options:[{label:"여기"},{label:"저기"}]}]};
        await hear({asks:[ask]});
        await t.page.getByLabel("어디에? 직접 쓰기").fill("거기");
        const send = t.page.locator(".talk-ask").getByRole("button",{name:"답하기",exact:true});
        await send.click();
        const first = await t.open("talkAnswer");
        await send.click({force:true});
        assert.equal((await t.calls("talkAnswer")).length,1);
        await t.fail(first.number,{});
        await t.settle();
        await send.click();
        assert.deepEqual((await t.open("talkAnswer")).params.answers,{"어디에?":"거기"});
    },
    async "the answer that was begun and the place in the text are there again"(t) {
        const {hear,other} = await begin(t), entries = Array.from({length:60},(_,i) => ({kind:"user",id:"e" + i,at:i + 1,text:"말 " + i + "\n둘째 줄"}));
        await hear({entries,asks:[{id:"q",tool:"AskUserQuestion",about:{},choices:[{question:"어디에?",options:[{label:"여기"}]}]}]});
        await t.page.getByLabel("어디에? 직접 쓰기").fill("거기");
        const log = t.page.locator(".talk-log");
        await log.evaluate(e => { e.scrollTop = 200; });
        await t.settle();
        await other("b");
        await hear();
        await other("a");
        await t.settle();
        assert.equal(await log.evaluate(e => e.scrollTop),200);
        assert.equal(await t.page.getByLabel("어디에? 직접 쓰기").inputValue(),"거기");
    },
    async "the end stays in view while pictures get their height, unless the user has scrolled up"(t) {
        const {field,send,hear} = await begin(t), log = t.page.locator(".talk-log");
        await t.page.setViewportSize({width:900,height:460});
        // As with a big picture: its size is known before the browser tells that the page scrolled, and all of it is there only later.
        await log.evaluate(e => {
            new MutationObserver(all => {
                for (const picture of all.flatMap(({addedNodes}) => [...addedNodes]).filter(n => n.nodeName === "IMG")) {
                    const {src} = picture;
                    Object.assign(picture.parentElement.style,{width:"320px",height:"220px"});
                    picture.removeAttribute("src");
                    setTimeout(() => { picture.src = src; },100);
                }
            }).observe(e,{childList:true,subtree:true});
        });
        // Bigger than the window together.
        const picture = Buffer.from(await t.page.evaluate(() => {
            const canvas = Object.assign(document.createElement("canvas"),{width:1600,height:1100});
            canvas.getContext("2d").fillRect(0,0,1600,1100);
            return canvas.toDataURL().split(",")[1];
        }),"base64");
        const names = ["a.png","b.png"], paths = names.map(name => "/files/1/" + name), left = () => log.evaluate(e => Math.round(e.scrollHeight - e.scrollTop - e.clientHeight));
        const drawn = count => t.page.waitForFunction(n => { const all = [...document.querySelectorAll(".talk-log img")]; return all.length === n && all.every(i => i.complete && i.naturalWidth); },count);
        await t.page.locator('input[type="file"]').setInputFiles(names.map(name => ({name,mimeType:"image/png",buffer:picture})));
        for (const path of paths) await t.answer((await t.open("file")).number,{path});
        await field.fill("보세요");
        await send.click();
        const call = await t.open("talkSay");
        await drawn(2);
        await t.settle();
        assert.equal(await left(),0,"what was sent");
        await t.answer(call.number,{});
        const said = {kind:"user",id:"u",at:Date.now(),text:call.params.text}, answers = n => ({kind:"answer",id:"n" + n,at:Date.now() + n,text:"답 " + n});
        await hear({entries:[said,answers(1)]});
        await drawn(2);
        await t.settle();
        assert.equal(await left(),0,"the answer below the pictures");
        // Pictures that are read from the server come later than what stands around them.
        await t.on("talkPicture",{held:true});
        const shown = (id, at) => ({...said,id,at,text:said.text.replaceAll("/files/1/","/files/" + id + "/")});
        await hear({entries:[said,answers(1),shown("2",Date.now() + 2),answers(3)]});
        for (let i = 0; i < 2; i++) await t.answer((await t.open("talkPicture")).number,{data:picture.toString("base64")});
        await drawn(4);
        await t.settle();
        assert.equal(await left(),0,"pictures of the server");
        await hear({entries:[said,answers(1),shown("2",Date.now() + 2),answers(3),shown("4",Date.now() + 4),answers(5)]});
        await log.hover();
        await t.page.mouse.wheel(0,-300);
        await t.page.waitForTimeout(200);
        const at = await log.evaluate(e => e.scrollTop);
        for (let i = 0; i < 2; i++) await t.answer((await t.open("talkPicture")).number,{data:picture.toString("base64")});
        await drawn(6);
        await t.settle();
        assert.equal(await log.evaluate(e => e.scrollTop),at,"the user reads further up");
    },
    async "what was written for a removed session is no reason to ask"(t) {
        const {field,other} = await begin(t);
        await field.fill("가에게");
        await other("b");
        await t.state({sessions:[session("b")]});
        assert.equal(await t.dirty(),false);
    },
};
