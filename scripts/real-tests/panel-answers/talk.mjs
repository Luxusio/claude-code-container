import { strict as assert } from "node:assert";
import { deflateSync } from "node:zlib";

function makePng(width, height) {
    const crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
    const crc32 = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
    const chunk = (type, data) => {
        const len = Buffer.alloc(4), kind = Buffer.from(type), crc = Buffer.alloc(4);
        len.writeUInt32BE(data.length,0);
        crc.writeUInt32BE(crc32(Buffer.concat([kind,data])),0);
        return Buffer.concat([len,kind,data,crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width,0); ihdr.writeUInt32BE(height,4); ihdr[8] = 8; ihdr[9] = 2;
    const raw = Buffer.alloc(height * (1 + width * 3),0x88);
    for (let y = 0; y < height; y++) raw[y * (1 + width * 3)] = 0;
    return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk("IHDR",ihdr),chunk("IDAT",deflateSync(raw)),chunk("IEND",Buffer.alloc(0))]).toString("base64");
}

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
    async "the focus goes to the conversation when what was pressed is gone, never to the message, and stays on steps that go on"(t) {
        const {hear,write,field} = await begin(t), step = (n,state) => ({kind:"step",id:"s" + n,at:n,tool:"Read",about:"a" + n,state}), at = () => t.page.evaluate(() => document.activeElement.ariaLabel ?? document.activeElement.textContent);
        await hear({busy:true,entries:[step(1,"running")],asks:[{id:"q",tool:"Bash",about:{command:"npm test"}}]});
        await t.page.getByRole("button",{name:"허락",exact:true}).press("Enter");
        await t.answer((await t.open("talkAnswer")).number,{});
        await hear({busy:true,entries:[step(1,"running")],asks:[]});
        assert.equal(await at(),"대화","after an answer");
        await t.page.keyboard.type("나머지");
        await t.page.keyboard.press("Enter");
        assert.deepEqual([await field.inputValue(),(await t.calls("talkSay")).length],["",0],"the rest of what was typed there");
        const steps = t.page.locator(".talk-log summary");
        await steps.press("Enter");
        await hear({busy:true,entries:[step(1,"done"),step(2,"running")]});
        assert.equal(await at(),"파일 읽기 2","the same steps");
        assert.equal(await t.page.locator(".talk-log details").evaluate(e => e.open),true);
        await t.page.getByRole("button",{name:"멈추기"}).press("Enter");
        await t.answer((await t.open("talkStop")).number,{});
        await hear({entries:[step(1,"done"),step(2,"done")]});
        assert.equal(await at(),"대화","after the stop");
        await t.fail((await write("고쳐 줘")).number,{text:"꺼져 있습니다."});
        await row(t,"고쳐 줘").getByRole("button",{name:"지우기"}).press("Enter");
        await row(t,"고쳐 줘").waitFor({state:"detached"});
        assert.equal((await t.calls("talkUnsay")).length,0,"definitely-failed local send deletes without talkUnsay RPC");
        assert.equal(await at(),"대화","after a message was taken away");
        assert.equal(await field.inputValue(),"");
    },
    async "Enter answers a question, says what is missing, and an own answer comes back when its option is let go"(t) {
        const {hear} = await begin(t), options = [{label:"여기"},{label:"저기"}];
        await hear({asks:[{id:"q",tool:"AskUserQuestion",about:{},choices:[{question:"어디에?",options},{question:"언제?",options}]}]});
        const where = t.page.getByLabel("어디에? 직접 쓰기"), when = t.page.getByLabel("언제? 직접 쓰기"), here = t.page.locator(".talk-choice").first().getByRole("button",{name:"여기"});
        await where.fill("거기");
        await where.press("Enter");
        assert.equal(await t.page.locator(".ui-tip:popover-open").textContent(),"‘언제?’에 답을 고르거나 쓰세요.");
        await here.click();
        assert.equal(await where.inputValue(),"");
        await here.click();
        assert.equal(await where.inputValue(),"거기");
        await when.fill("지금");
        await when.dispatchEvent("keydown",{key:"Enter",isComposing:true});
        assert.equal((await t.calls("talkAnswer")).length,0,"Korean is still composed");
        await when.press("Enter");
        assert.deepEqual((await t.open("talkAnswer")).params.answers,{"어디에?":"거기","언제?":"지금"});
    },
    async "Enter says why a message has to wait"(t) {
        const {field} = await begin(t), tip = t.page.locator(".ui-tip:popover-open");
        await field.press("Enter");
        assert.equal(await tip.count(),0,"nothing is written");
        await t.page.locator('input[type="file"]').setInputFiles({name:"a.txt",mimeType:"text/plain",buffer:Buffer.from("a")});
        await field.fill("보세요");
        await field.press("Enter");
        assert.match(await tip.textContent(),/파일을 전달하는 중입니다/);
        await t.answer((await t.open("file")).number,{path:"/files/1/a.txt"});
        await tip.waitFor({state:"detached"});
        assert.equal(await field.inputValue(),"보세요");
    },
    async "a message that may have arrived is not called unsent"(t) {
        const {write} = await begin(t), call = await write("고쳐 줘");
        await t.fail(call.number,{code:"unconfirmed",kind:"unsure"});
        await row(t,"전달됐는지 확인하지 못했습니다").waitFor();
        assert.equal(await row(t,"보내지 못했습니다").count(),0);
    },
    async "names of files fit above the message in a low window, and the chosen one is in view"(t) {
        const {field} = await begin(t), files = Array.from({length:8},(_,i) => "파일" + i + ".txt");
        await t.page.setViewportSize({width:380,height:300});
        await field.fill("@");
        await t.answer((await t.open("talkFind")).number,{files});
        const list = t.page.locator(".talk-names"), inView = name => list.locator(`[data-path="${name}"]`).evaluate(e => { const r = e.getBoundingClientRect(), l = e.parentElement.getBoundingClientRect(); return l.top >= 0 && r.top >= l.top - 1 && r.bottom <= l.bottom + 1; });
        await list.waitFor();
        assert.equal(await inView(files[0]),true);
        await field.press("ArrowUp");
        assert.equal(await inView(files[7]),true);
        await field.press("ArrowDown");
        assert.equal(await inView(files[0]),true);
    },
    async "short words stay whole beside long ones, in a table and among the steps"(t) {
        const {hear} = await begin(t), step = {kind:"step",id:"s",at:1,tool:"Read",about:"/a/" + "긴이름".repeat(80),state:"failed"};
        await hear({entries:[step,{kind:"answer",id:"a",at:2,text:"| 이름 | 설명 |\n|---|---|\n| a | " + "아주 긴 설명 ".repeat(60) + " |"}]});
        await t.page.locator(".talk-log summary").click();
        const lines = selector => t.page.locator(selector).first().evaluate(e => { const r = document.createRange(); r.selectNodeContents(e); return r.getClientRects().length; });
        assert.deepEqual([await lines(".talk-table th"),await lines(".talk-steps small.warn")],[1,1]);
    },
    async "after a comment on a picture is taken away a second Enter neither sends the others nor makes one"(t) {
        const {hear} = await begin(t), data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
        await t.on("talkPicture",{answer:{data}});
        await hear({entries:[{kind:"user",id:"u",at:1,text:"보세요\n\nAttached files:\n- /files/1/a.png"}]});
        await t.page.locator(".talk-picture img").waitFor();
        await t.page.locator(".talk-picture").click();
        const area = t.page.locator(".talk-area"), at = () => t.page.evaluate(() => document.activeElement.ariaLabel);
        await area.press("Enter");
        await area.press("Enter");
        await t.page.getByRole("button",{name:"1번 빼기"}).press("Enter");
        await t.page.getByLabel("1번 코멘트").fill("더 크게");
        await t.page.getByRole("button",{name:"1번 빼기"}).press("Enter");
        await t.page.keyboard.press("Enter");
        assert.deepEqual([await t.page.locator(".talk-comments li").count(),(await t.calls("talkSay")).length],[0,0]);
        await t.page.keyboard.press("Escape");
        assert.equal(await at(),"a.png 크게 보기","back at the picture");
    },
    async "a file that did not arrive can be sent again without choosing it anew"(t) {
        const {field} = await begin(t);
        await t.page.locator('input[type="file"]').setInputFiles({name:"a.txt",mimeType:"text/plain",buffer:Buffer.from("a")});
        await t.fail((await t.open("file")).number,{kind:"outside",text:"연결이 끊겼습니다."});
        const retry = t.page.getByRole("button",{name:"다시 시도",exact:true});
        await retry.click();
        assert.equal(await retry.count(),0,"it is on its way");
        await t.answer((await t.open("file")).number,{path:"/files/1/a.txt"});
        await field.fill("보세요");
        await field.press("Enter");
        assert.match((await t.open("talkSay")).params.text,/a\.txt/);
    },
    async "steps that go on keep the reader where they are, also with the focus on them"(t) {
        const {hear} = await begin(t), log = t.page.locator(".talk-log"), step = n => ({kind:"step",id:"s" + n,at:n,tool:"Read",about:"a" + n,state:"done"}), rest = Array.from({length:60},(_,i) => ({kind:"answer",id:"e" + i,at:i + 1000,text:"답 " + i}));
        await hear({busy:true,entries:[...rest.map((e,i) => ({...e,id:"f" + i,at:-60 + i})),step(1),...rest]});
        await t.page.locator(".talk-log summary").focus();
        await log.evaluate(e => { e.scrollTop = 40; });
        await t.settle();
        const top = await log.evaluate(e => e.scrollTop);
        await hear({busy:true,entries:[...rest.map((e,i) => ({...e,id:"f" + i,at:-60 + i})),step(1),step(2),...rest]});
        assert.equal(await log.evaluate(e => e.scrollTop),top);
        assert.equal(await t.page.evaluate(() => document.activeElement.textContent),"파일 읽기 2");
    },
    async "an answer that comes during a press takes the click not away"(t) {
        const {write,hear} = await begin(t), call = await write("고쳐 줘"), id = call.params.requestId;
        await t.answer(call.number,{});
        await hear({busy:true,said:[{id,text:"고쳐 줘",at:Date.now(),reach:"waiting"}]});
        const drop = row(t,"고쳐 줘").getByRole("button",{name:"지우기"});
        await drop.hover();
        await t.page.mouse.down();
        await hear({said:[{id,text:"고쳐 줘",at:Date.now(),reach:"kept"}]});
        await t.page.mouse.up();
        assert.equal((await t.open("talkUnsay")).params.requestId,id);
        await row(t,"보내지 않았습니다").waitFor();
    },
    async "a file that is taken away leaves the keyboard at the files, also when another one arrives"(t) {
        const {field} = await begin(t), at = () => t.page.evaluate(() => document.activeElement.ariaLabel), file = name => ({name,mimeType:"text/plain",buffer:Buffer.from("a")});
        await field.fill("보세요");
        await t.page.locator('input[type="file"]').setInputFiles([file("a.txt"),file("b.txt")]);
        await t.page.getByRole("button",{name:"b.txt 빼기"}).focus();
        await t.answer((await t.open("file")).number,{path:"/files/1/a.txt"});
        await t.settle();
        assert.equal(await at(),"b.txt 빼기");
        await t.page.keyboard.press("Enter");
        await t.page.keyboard.press("Enter");
        assert.deepEqual([await at(),(await t.calls("talkSay")).length],["함께 보낼 파일",0]);
        await t.page.getByRole("button",{name:"a.txt 빼기"}).press("Enter");
        await t.page.keyboard.press("Enter");
        assert.deepEqual([await at(),await field.inputValue()],["대화","보세요"]);
    },
    async "comments on another picture are neither sent along nor forgotten"(t) {
        const {hear} = await begin(t), data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
        await t.on("talkPicture",{answer:{data}});
        await t.on("talkMark",{answer:{}});
        await hear({entries:[{kind:"user",id:"u",at:1,text:"보세요\n\nAttached files:\n- /files/1/a.png\n- /files/2/b.png"}]});
        await t.page.waitForFunction(() => document.querySelectorAll(".talk-picture img").length === 2);
        await t.page.locator(".talk-picture").first().click();
        const comment = async text => { await t.page.locator(".talk-area").press("Enter"); await t.page.getByLabel("1번 코멘트").fill(text); }, box = t.page.locator(".talk-viewer");
        await comment("가");
        await t.page.getByRole("button",{name:"다음 사진"}).click();
        await comment("나");
        await box.getByRole("button",{name:"보내기",exact:true}).click();
        await t.answer((await t.open("file")).number,{path:"/files/3/b.png"});
        const said = await t.open("talkSay");
        assert.match(said.params.text,/나/);
        assert.doesNotMatch(said.params.text,/가/);
        await box.locator("header small",{hasText:"1/2"}).waitFor();
        assert.equal(await t.page.getByLabel("1번 코멘트").inputValue(),"가");
        await box.getByRole("button",{name:"보내기",exact:true}).click();
        await t.answer((await t.open("file")).number,{path:"/files/4/a.png"});
        await box.waitFor({state:"detached"});
    },
    async "what is said before the conversation was read stands there at once"(t) {
        await t.state({projects:[{id:project,name:"p",checkouts:[{id:"c"}]}],sessions:[session("a")]});
        await t.talk();
        await t.talkOf(project,"a");
        await t.page.getByLabel("세션에 할 말").fill("고쳐 줘");
        await t.page.locator(".talk-send").click();
        await row(t,"고쳐 줘").getByText("보내는 중").waitFor();
        await t.fail((await t.open("talkSay")).number,{text:"꺼져 있습니다."});
        await row(t,"고쳐 줘").getByText("보내지 못했습니다. 꺼져 있습니다.").waitFor();
        await t.answer((await t.open("talkRead")).number,answer());
        await row(t,"고쳐 줘").getByRole("button",{name:"다시 보내기"}).waitFor();
        assert.equal(await row(t,"고쳐 줘").count(),1);
    },
    async "a message that Claude refuses comes with the way to the terminal"(t) {
        const {write,hear} = await begin(t), call = await write("고쳐 줘"), id = call.params.requestId;
        await t.answer(call.number,{});
        await hear({said:[{id,text:"고쳐 줘",at:Date.now(),reach:"refused"}]});
        await row(t,"고쳐 줘").getByRole("button",{name:"터미널 열기"}).waitFor();
    },
    async "a program that is only starting is not called one that takes no messages"(t) {
        const {hear} = await begin(t), told = t.page.locator(".talk-closed");
        await hear({listens:false});
        assert.match(await told.textContent(),/플러그인이 꺼져/);
        await t.state({sessions:[{...session("a"),activity:undefined,createdAt:Date.now()},session("b")]});
        await t.talkOf(project,"a");
        await hear({listens:false});
        assert.match(await told.textContent(),/시작하는 중/);
    },
    async "a wide picture is whole in a narrow conversation, and a long name in the empty box takes one line"(t) {
        const {hear,field} = await begin(t);
        await t.page.setViewportSize({width:390,height:844});
        const data = await t.page.evaluate(() => { const c = Object.assign(document.createElement("canvas"),{width:1360,height:900}); c.getContext("2d").fillRect(0,0,1360,900); return c.toDataURL().split(",")[1]; });
        await t.on("talkPicture",{answer:{data}});
        await hear({entries:[{kind:"user",id:"u",at:1,text:"보세요\n\nAttached files:\n- /files/1/a.png"}]});
        await t.page.locator(".talk-picture img").waitFor();
        await t.settle();
        const [outer,inner] = await t.page.locator(".talk-picture").evaluate(e => [e.getBoundingClientRect().width,e.firstElementChild.getBoundingClientRect().width]);
        assert.ok(outer > 200 && Math.abs(outer - inner) < 1,outer + " " + inner);
        await field.evaluate(e => { e.placeholder = "아주 긴 이름의 대화 ".repeat(12); });
        const height = () => field.evaluate(e => e.getBoundingClientRect().height), empty = await height();
        await field.fill("가");
        assert.equal(await height(),empty);
    },
    async "the place in the text is the same after a look at the terminal, and when the page hides it first"(t) {
        const {hear} = await begin(t), log = t.page.locator(".talk-log"), entries = Array.from({length:60},(_,i) => ({kind:"answer",id:"e" + i,at:i + 9,text:"문단 " + i}));
        await hear({entries});
        await log.evaluate(e => { e.scrollTop = 300; });
        await t.settle();
        const top = () => log.evaluate(e => Math.round(e.scrollTop)), was = await top();
        await t.talkOf(project,"a",false);
        await t.talkOf(project,"a");
        await t.settle();
        assert.equal(await top(),was,"after the terminal");
        await t.page.evaluate(() => { const {style} = document.querySelector(".session-talk").parentElement; globalThis.before = style.display; style.display = "none"; });
        await t.talkOf(project,"b",false);
        await t.page.evaluate(() => { document.querySelector(".session-talk").parentElement.style.display = globalThis.before; });
        await t.talkOf(project,"a");
        await t.settle();
        assert.equal(await top(),was,"after the page hid it");
    },
    async "the names of files go away once the caret has left the word, so Enter sends"(t) {
        const {field} = await begin(t), list = t.page.locator(".talk-names");
        await field.fill("봐 @a");
        await t.answer((await t.open("talkFind")).number,{files:["a.txt"]});
        await list.waitFor();
        await field.press("Home");
        await list.waitFor({state:"hidden"});
        await field.press("Enter");
        assert.equal((await t.open("talkSay")).params.text,"봐 @a");
    },
    async "a message that was taken back in another window is gone here too"(t) {
        const {write,hear} = await begin(t), call = await write("고쳐 줘"), id = call.params.requestId;
        await t.answer(call.number,{});
        await hear({busy:true,said:[{id,text:"고쳐 줘",at:Date.now(),reach:"waiting"}]});
        await row(t,"고쳐 줘").getByRole("button",{name:"지우기"}).waitFor();
        await hear({busy:true,taken:[id]});
        assert.equal(await row(t,"고쳐 줘").count(),0);
    },
    async "a small movement up ends the following of what comes in"(t) {
        const {hear} = await begin(t), log = t.page.locator(".talk-log"), entries = n => Array.from({length:n},(_,i) => ({kind:"answer",id:"e" + i,at:i + 1,text:"답 " + i}));
        await hear({busy:true,entries:entries(60)});
        const left = () => log.evaluate(e => Math.round(e.scrollHeight - e.scrollTop - e.clientHeight));
        assert.equal(await left(),0);
        await log.evaluate(e => { e.scrollTop -= 8; });
        await t.settle();
        await hear({busy:true,entries:entries(62)});
        assert.ok(await left() > 40,"the reader stays where they are");
        await log.evaluate(e => { e.scrollTop = e.scrollHeight; });
        await t.settle();
        await hear({busy:true,entries:entries(64)});
        assert.equal(await left(),0,"at the end again");
    },
    async "a long text and many files leave the message box within a low window"(t) {
        const {field,send} = await begin(t);
        await t.page.setViewportSize({width:390,height:400});
        await t.page.locator('input[type="file"]').setInputFiles(Array.from({length:8},(_,i) => ({name:"아주 긴 이름의 파일 " + i + ".txt",mimeType:"text/plain",buffer:Buffer.from("a")})));
        await field.fill("줄\n".repeat(40));
        assert.ok(await send.evaluate(e => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }));
        assert.ok(await field.evaluate(e => e.getBoundingClientRect().bottom <= innerHeight));
    },
    async "the place in the text is the same after going away and back, also below pictures that come later"(t) {
        const {hear,other} = await begin(t), log = t.page.locator(".talk-log");
        const data = await t.page.evaluate(() => { const c = Object.assign(document.createElement("canvas"),{width:320,height:220}); c.getContext("2d").fillRect(0,0,320,220); return c.toDataURL().split(",")[1]; });
        await t.on("talkPicture",{answer:{data}});
        const entries = [1,2,3].map(n => ({kind:"user",id:"p" + n,at:n,text:"보세요\n\nAttached files:\n- /files/" + n + "/a.png"})).concat(Array.from({length:60},(_,i) => ({kind:"answer",id:"e" + i,at:i + 9,text:"문단 " + i})));
        await hear({entries});
        await t.page.waitForFunction(() => document.querySelectorAll(".talk-log img").length === 3);
        await log.evaluate(e => { const p = e.querySelector('[data-entry="e25"]'); e.scrollTop += p.getBoundingClientRect().top - e.getBoundingClientRect().top; });
        await t.settle();
        const first = () => log.evaluate(e => [...e.children].find(c => c.getBoundingClientRect().bottom > e.getBoundingClientRect().top + 1).dataset.entry), was = await first();
        for (let i = 0; i < 2; i++) {
            await other("b");
            await hear();
            await other("a");
            await t.page.waitForFunction(() => document.querySelectorAll(".talk-log img").length === 3);
            await t.settle();
            assert.equal(await first(),was);
        }
    },
    async "while talkRead is still loading, an arrived message does not expose duplicate retry or delete buttons"(t) {
        await t.state({projects:[{id:project,name:"p",checkouts:[{id:"c"}]}],sessions:[session("a")]});
        await t.on("talkRead",{held:true});
        await t.on("talkSay",{held:true});
        await t.talk();
        await t.talkOf(project,"a");
        await t.page.getByLabel("세션에 할 말").fill("확인 전 말");
        await t.page.locator(".talk-send").click();
        const sent = await t.open("talkSay");
        await t.answer(sent.number,{});
        await t.page.waitForTimeout(1700);
        await t.settle();
        await row(t,"확인 전 말").getByText("보내는 중").waitFor();
        assert.equal(await row(t,"확인 전 말").getByRole("button",{name:"다시 보내기"}).count(),0);
        assert.equal(await row(t,"확인 전 말").getByRole("button",{name:"지우기"}).count(),0);
    },
    async "refused guidance adapts to runtime, unknown runtime avoids duplicate word, and double-click repeat runs once"(t) {
        await t.state({projects:[{id:project,name:"p",checkouts:[{id:"c"}]}],sessions:[{...session("a"),refs:{runtime:"codex",cwdRef:"c"}},{...session("b"),refs:{runtime:"custom-plugin/ai",cwdRef:"c"}}]});
        await t.talk();
        await t.talkOf(project,"a");
        const hear = async more => { await t.answer((await t.open("talkRead")).number,answer(more)); await t.settle(); };
        await hear();
        await t.page.getByLabel("세션에 할 말").fill("고쳐 줘");
        await t.page.locator(".talk-send").click();
        const call = await t.open("talkSay"), id = call.params.requestId;
        await t.answer(call.number,{});
        await hear({said:[{id,text:"고쳐 줘",at:Date.now(),reach:"refused"}]});
        await row(t,"고쳐 줘").getByText(/확인 창이나 오류/).waitFor();
        const termBtn = row(t,"고쳐 줘").getByRole("button",{name:"터미널 열기"});
        await termBtn.waitFor();
        assert.equal(await termBtn.getAttribute("data-key"),"terminal " + id);
        // Double-click "다시 보내기" sends talkUnsay only once.
        const again = row(t,"고쳐 줘").getByRole("button",{name:"다시 보내기"});
        await again.click();
        await again.click({force:true});
        assert.equal((await t.calls("talkUnsay")).length,1);
        await t.answer((await t.open("talkUnsay")).number,{taken:true});
        await t.open("talkSay");
        // Unknown runtime does not produce "이 세션 세션에는".
        await t.talkOf(project,"b");
        await hear({listens:false});
        assert.equal(await t.page.locator(".talk-closed").innerText().then(s => s.split("\n")[0]),"이 세션에는 여기서 말을 보낼 수 없습니다.");
    },
    async "mention list closes on session switch and refreshes after pointer press ends"(t) {
        const {field,other,hear} = await begin(t), list = t.page.locator(".talk-names");
        await field.fill("@a");
        await t.answer((await t.open("talkFind")).number,{files:["a.txt","ab.txt"]});
        await list.waitFor();
        // Hold pointer on list while a newer talkFind arrives, then release outside options.
        await field.hover();
        await t.page.mouse.down();
        await field.fill("@ab");
        await t.answer((await t.open("talkFind")).number,{files:["ab.txt"]});
        assert.equal(await list.locator("[role=option]").count(),2,"held while pressing");
        await t.page.mouse.up();
        await t.page.waitForFunction(() => document.querySelectorAll(".talk-names [role=option]").length === 1,{timeout:1000});
        // Switching session closes mention list and clears aria-activedescendant.
        await other("b");
        await hear();
        await list.waitFor({state:"hidden"});
        assert.equal(await field.getAttribute("aria-activedescendant"),null);
    },
    async "closing picture viewer while sending still clears the draft without re-drawing or toasting"(t) {
        const {hear} = await begin(t), data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
        await t.on("talkPicture",{answer:{data}});
        await t.on("talkMark",{answer:{}});
        await hear({entries:[{kind:"user",id:"u",at:1,text:"보세요\n\nAttached files:\n- /files/1/a.png\n- /files/2/b.png"}]});
        await t.page.waitForFunction(() => document.querySelectorAll(".talk-picture img").length === 2);
        await t.page.locator(".talk-picture").first().click();
        const box = t.page.locator(".talk-viewer");
        await t.page.locator(".talk-area").press("Enter");
        await t.page.getByLabel("1번 코멘트").fill("첫째");
        await t.page.getByRole("button",{name:"다음 사진"}).click();
        await t.page.locator(".talk-area").press("Enter");
        await t.page.getByLabel("1번 코멘트").fill("둘째");
        await box.getByRole("button",{name:"보내기",exact:true}).click();
        const upload = await t.open("file");
        await t.page.keyboard.press("Escape");
        await box.waitFor({state:"detached"});
        await t.answer(upload.number,{path:"/files/3/b.png"});
        await t.settle();
        assert.equal(await box.count(),0);
        assert.equal((await t.said()).some(s => s.includes("아직 보내지 않았습니다")),false);
        // Reopening b.png has cleared draft; a.png still has its draft.
        await t.page.locator(".talk-picture").nth(1).click();
        assert.equal(await t.page.locator(".talk-comments textarea").count(),0);
    },
    async "folder approval card locks all buttons while request is in flight"(t) {
        const {hear} = await begin(t);
        await hear({asks:[{id:"f1",tool:"folder_request",about:{folder:"/tmp/work",description:"읽기"}}]});
        const allow = t.page.locator(".talk-ask").getByRole("button",{name:"허락",exact:true});
        const readOnly = t.page.locator(".talk-ask").getByRole("button",{name:"읽기만 허락",exact:true});
        await allow.click();
        await t.open("talkAnswer");
        assert.equal(await readOnly.getAttribute("aria-busy"),"true");
        await readOnly.click({force:true});
        assert.equal((await t.calls("talkAnswer")).length,1);
    },
    async "failed talk message after switching away names the session, offers 세션 열기, and clears toast on resend"(t) {
        await t.state({projects:[{id:project,name:"p",checkouts:[{id:"c"}]}],sessions:[{...session("a"),title:"주문 정리"},session("b")]});
        await t.talk();
        await t.talkOf(project,"a");
        const hear = async more => { await t.answer((await t.open("talkRead")).number,answer(more)); await t.settle(); };
        await hear();
        await t.on("talkSay",{held:true});
        await t.page.getByLabel("세션에 할 말").fill("고쳐 줘");
        await t.page.locator(".talk-send").click();
        const call = await t.open("talkSay");
        await t.talkOf(project,"b");
        await hear();
        await t.fail(call.number,{code:"refused",text:"꺼져 있습니다."});
        const note = t.page.locator(".ui-toast").filter({hasText:"주문 정리"});
        await note.waitFor();
        await note.getByRole("button",{name:"세션 열기"}).click();
        assert.deepEqual((await t.opened()).at(-1),["select",{project,session:"a"}]);
        // Switch back and resend -> toast closes automatically.
        await t.talkOf(project,"a");
        await hear();
        await t.on("talkSay",{answer:{}});
        await row(t,"고쳐 줘").getByRole("button",{name:"다시 보내기"}).click();
        await t.settle();
        assert.equal(await t.page.locator(".ui-toast:not(.leaving)").filter({hasText:"주문 정리"}).count(),0);
        await note.waitFor({state:"detached"});
    },
    async "picture viewer preserves comments typed during upload, protects other photo focus, and prevents duplicate send on reopen (M11)"(t) {
        const {hear} = await begin(t), data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
        await t.on("talkPicture",{answer:{data}});
        await t.on("talkMark",{answer:{}});
        await hear({shown:[{at:1,files:[{id:"f1",name:"shot1.png"},{id:"f2",name:"shot2.png"}]}]});
        await t.page.waitForFunction(() => document.querySelectorAll(".talk-picture img").length === 2);
        await t.page.locator(".talk-picture").first().click();
        const box = t.page.locator(".talk-viewer");
        // Create two pins, fill only first, press 보내기, then type into second while upload is in flight.
        await t.page.locator(".talk-area").press("Enter");
        await t.page.locator(".talk-area").press("Enter");
        await t.page.getByLabel("1번 코멘트").fill("첫째 수정");
        await box.getByRole("button",{name:"보내기",exact:true}).click();
        const upload = await t.open("file");
        // In-flight pin 1's remove button must be blocked while sending.
        assert.equal(await box.getByRole("button",{name:"1번 빼기"}).getAttribute("aria-disabled"),"true");
        await t.page.getByLabel("2번 코멘트").fill("업로드 중 추가");
        // Switch to photo 2 and start typing: photo 1 finishing must NOT disturb photo 2's focused textarea.
        await box.getByRole("button",{name:"다음 사진"}).click();
        await t.page.locator(".talk-area").press("Enter");
        const photo2Field = t.page.getByLabel("1번 코멘트");
        await photo2Field.fill("사진2 입력");
        // Switch back to photo 1, Esc & reopen while still uploading: must stay busy and refuse duplicate send.
        await box.getByRole("button",{name:"앞의 사진"}).click();
        await t.page.keyboard.press("Escape");
        await box.waitFor({state:"detached"});
        await t.page.locator(".talk-picture").first().click();
        await box.waitFor();
        const sendBtn = box.getByRole("button",{name:"보내기",exact:true});
        assert.equal(await sendBtn.getAttribute("aria-busy"),"true","reopened viewer knows send is still in flight");
        await sendBtn.click({force:true});
        await t.settle();
        assert.equal((await t.calls("file")).length,1,"no duplicate upload/send on reopen");
        // Complete upload while user is focused on photo 2: photo 2 keeps focus, photo 1 preserves pin 2 ("업로드 중 추가")!
        await box.getByRole("button",{name:"다음 사진"}).click();
        await t.page.getByLabel("1번 코멘트").focus();
        await t.answer(upload.number,{path:"/files/3/shot-marked.png"});
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement?.getAttribute("aria-label")),"1번 코멘트","photo 2 textarea kept focus");
        await box.getByRole("button",{name:"앞의 사진"}).click();
        const remaining = await t.page.locator(".talk-comments textarea").evaluateAll(els => els.map(e => e.value));
        assert.deepEqual(remaining,["업로드 중 추가"],"comment typed during upload must survive");
        // Upload failure re-enables send button and preserves draft.
        await box.getByRole("button",{name:"보내기",exact:true}).click();
        const upload2 = await t.open("file");
        await t.fail(upload2.number,{code:"offline",kind:"outside",text:"오프라인"});
        await t.settle();
        assert.equal(await box.getByRole("button",{name:"보내기",exact:true}).getAttribute("aria-busy"),null);
        assert.deepEqual(await t.page.locator(".talk-comments textarea").evaluateAll(els => els.map(e => e.value)),["업로드 중 추가"]);
    },
    async "user-attached pictures skip talkMark, while shown pictures send talkMark after retry, unsure resend, arrival, or late-shown bubble (M12 & L19)"(t) {
        const {hear} = await begin(t), data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
        await t.on("talkPicture",{answer:{data}});
        await t.on("file",{answer:{path:"/files/marked.png"}});
        await t.on("talkMark",{answer:{}});
        await t.on("talkUnsay",{answer:{taken:true}});
        const u2Text = "Comments on the picture below. Each place is given from the left and from the top:\n1. [50%, 50%] 예전 의견\n\nAttached files:\n- /shown/s1/shown.png";
        // Start with a cached comment bubble referencing s1 BEFORE s1 appears in `shown`, plus a user-attached picture.
        await hear({entries:[
            {kind:"user",id:"u1",at:1,text:"첨부\n\nAttached files:\n- /files/1/user.png"},
            {kind:"user",id:"u2",at:2,text:u2Text},
        ]});
        // Now `shown` arrives with s1 on a later poll — cached bubble u2 must dynamically recognize s1 as shown!
        await hear({entries:[
            {kind:"user",id:"u1",at:1,text:"첨부\n\nAttached files:\n- /files/1/user.png"},
            {kind:"user",id:"u2",at:2,text:u2Text},
        ],shown:[{at:2,files:[{id:"s1",name:"shown.png"}]}]});
        await t.page.waitForFunction(() => document.querySelectorAll(".talk-picture img").length === 3);
        // M12a: commenting on user-attached picture (first) must NOT call talkMark.
        await t.page.locator(".talk-picture").first().click();
        await t.page.locator(".talk-area").press("Enter");
        await t.page.getByLabel("1번 코멘트").fill("첨부 그림 의견");
        await t.page.locator(".talk-viewer").getByRole("button",{name:"보내기",exact:true}).click();
        await t.answer((await t.open("talkSay")).number,{});
        await t.settle();
        assert.equal((await t.calls("talkMark")).length,0,"attached picture must not call talkMark");

        // M12b: re-commenting from the cached comment bubble u2 (second .talk-picture) MUST call talkMark with file "s1".
        await t.page.locator(".talk-picture").nth(1).click();
        await t.page.locator(".talk-area").press("Enter");
        await t.page.getByLabel("2번 코멘트").fill("버블에서 추가 의견");
        await t.page.locator(".talk-viewer").getByRole("button",{name:"보내기",exact:true}).click();
        await t.answer((await t.open("talkSay")).number,{});
        await t.page.waitForFunction(() => globalThis.t.calls.filter(c => c.action === "talkMark").length === 1);
        assert.deepEqual((await t.calls("talkMark"))[0].params,{project,file:"s1",pins:[{x:50,y:50,text:"버블에서 추가 의견"}]});

        // L19a: commenting on shown picture when talkSay fails offline -> talkMark fires after 다시 보내기 succeeds.
        await t.page.locator(".talk-shown .talk-picture").first().click();
        await t.page.locator(".talk-area").press("Enter");
        await t.page.getByLabel("1번 코멘트").fill("보여준 그림 의견");
        await t.page.locator(".talk-viewer").getByRole("button",{name:"보내기",exact:true}).click();
        const firstSay = await t.open("talkSay");
        await t.fail(firstSay.number,{code:"offline",kind:"outside",text:"오프라인"});
        await t.settle();
        assert.equal((await t.calls("talkMark")).length,1,"no talkMark while failed");
        await row(t,"보여준 그림 의견").getByRole("button",{name:"다시 보내기"}).click();
        await t.answer((await t.open("talkSay")).number,{});
        await t.page.waitForFunction(() => globalThis.t.calls.filter(c => c.action === "talkMark").length === 2);

        // L19b: commenting on shown picture when talkSay fails unconfirmed -> talkMark fires when talkRead confirms arrival.
        await t.page.locator(".talk-shown .talk-picture").first().click();
        await t.page.locator(".talk-area").press("Enter");
        await t.page.getByLabel("1번 코멘트").fill("미확인 의견");
        await t.page.locator(".talk-viewer").getByRole("button",{name:"보내기",exact:true}).click();
        const secondSay = await t.open("talkSay");
        await t.fail(secondSay.number,{code:"unconfirmed",kind:"unsure",text:"확인 필요"});
        await t.settle();
        assert.equal((await t.calls("talkMark")).length,2,"still 2 while unconfirmed");
        await hear({entries:[
            {kind:"user",id:"u1",at:1,text:"첨부\n\nAttached files:\n- /files/1/user.png"},
            {kind:"user",id:"u2",at:2,text:u2Text},
        ],shown:[{at:2,files:[{id:"s1",name:"shown.png"}]}],said:[{id:secondSay.params.requestId,text:secondSay.params.text,at:3,reach:"waiting"}]});
        await t.page.waitForFunction(() => globalThis.t.calls.filter(c => c.action === "talkMark").length === 3);

        // L19c: refused message retried via takeBack -> sayNew preserves mark and sends talkMark.
        await t.page.locator(".talk-shown .talk-picture").first().click();
        await t.page.locator(".talk-area").press("Enter");
        await t.page.getByLabel("1번 코멘트").fill("거절 후 재전송");
        await t.page.locator(".talk-viewer").getByRole("button",{name:"보내기",exact:true}).click();
        const thirdSay = await t.open("talkSay");
        await t.fail(thirdSay.number,{code:"unconfirmed",kind:"unsure",text:"확인 필요"});
        await hear({entries:[
            {kind:"user",id:"u1",at:1,text:"첨부\n\nAttached files:\n- /files/1/user.png"},
            {kind:"user",id:"u2",at:2,text:u2Text},
        ],shown:[{at:2,files:[{id:"s1",name:"shown.png"}]}],said:[{id:thirdSay.params.requestId,text:thirdSay.params.text,at:4,reach:"refused"}]});
        assert.equal((await t.calls("talkMark")).length,3,"no talkMark while refused");
        await row(t,"거절 후 재전송").getByRole("button",{name:"다시 보내기"}).click();
        await t.answer((await t.open("talkSay")).number,{});
        await t.page.waitForFunction(() => globalThis.t.calls.filter(c => c.action === "talkMark").length === 4);
        assert.deepEqual((await t.calls("talkMark"))[3].params,{project,file:"s1",pins:[{x:50,y:50,text:"거절 후 재전송"}]});
    },
    async "restores saved scroll position when log regains height and cancels pending restore on user scroll (L20)"(t) {
        await t.page.setViewportSize({width:900,height:500});
        const entries = Array.from({length:40},(_,i) => ({kind:"answer",id:"a" + i,at:i + 1,text:"줄 " + i + "\n\n긴 문장 ".repeat(8)}));
        const {hear,other} = await begin(t);
        await hear({entries});
        const log = t.page.locator('[role="log"]');
        const maxTop = await log.evaluate(e => e.scrollHeight - e.clientHeight);
        assert.ok(maxTop > 400,"scrollable log");
        const mid = Math.round(maxTop * 0.4);
        await log.evaluate((e,y) => { e.scrollTop = y; },mid);
        await t.settle();
        // Part 1: Switch away to a LONG second conversation (60 entries), hide the log, switch back, unhide with browser clamping scroll (no user gesture) -> restores to mid!
        const longB = Array.from({length:60},(_,i) => ({kind:"answer",id:"b" + i,at:i + 1,text:"다른 대화 " + i + "\n\n긴 문장 ".repeat(8)}));
        await other("b");
        await hear({entries:longB});
        await t.settle();
        assert.ok(await log.evaluate(e => e.scrollTop) > 800,"second conversation is scrolled deep");
        await log.evaluate(e => { e.style.display = "none"; });
        await other("a");
        await hear({entries});
        await log.evaluate(e => { e.style.display = ""; e.scrollTop = e.scrollHeight; e.dispatchEvent(new Event("scroll")); });
        await t.settle();
        await t.page.waitForFunction(target => Math.abs(document.querySelector('[role="log"]').scrollTop - target) < 60,mid,{timeout:2000});
        // Part 2: Hide again with saved `back` STILL PENDING; unhide AND real user wheel gesture + scroll to `moved` before ResizeObserver fires -> cancels pending `back`!
        await other("b");
        await hear({entries:longB});
        await log.evaluate(e => { e.style.display = "none"; });
        await other("a");
        await hear({entries});
        const moved = Math.round(maxTop * 0.85);
        await log.evaluate((e,y) => { e.style.display = ""; e.dispatchEvent(new WheelEvent("wheel",{deltaY:100})); e.scrollTop = y; e.dispatchEvent(new Event("scroll")); },moved);
        await t.settle();
        await hear({entries:[...entries,{kind:"answer",id:"a40",at:41,text:"새 답"}]});
        const after = await log.evaluate(e => e.scrollTop);
        assert.ok(Math.abs(after - moved) < 60,"pending restore cancelled by user scroll: " + after + " vs " + moved);
    },
    async "picture viewer stays on navigated photo when earlier photo finishes sending (R5 L9 & L10)"(t) {
        const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=","base64").toString("base64");
        await t.on("talkPicture",{answer:{data:png}});
        await t.on("talkMark",{answer:{}});
        await t.on("talkSay",{answer:{}});
        const {hear} = await begin(t);
        await hear({entries:[{kind:"answer",id:"e1",at:1,text:"두 장"}],shown:[{id:"g1",at:2,files:[{id:"f1",name:"one.png"},{id:"f2",name:"two.png"}]}]});
        const viewer = t.page.locator(".talk-viewer");
        const area = viewer.locator(".talk-area");
        const sendBtn = viewer.getByRole("button",{name:"보내기",exact:true});

        // L9: 2 pins on photo 1, send pin 1 (upload held), fill pin 2 on photo 1, go to photo 2 and type -> resolving upload stays on 2/2 and keeps focus!
        await t.on("file",{held:true});
        await t.page.locator(".talk-shown .talk-picture").first().click();
        await area.press("Enter");
        await t.page.getByLabel("1번 코멘트").fill("첫째 코멘트");
        await area.press("Enter");
        await sendBtn.click();
        const upload1 = await t.open("file");
        await t.page.getByLabel("2번 코멘트").fill("남겨둔 코멘트");
        await viewer.getByRole("button",{name:"다음 사진"}).click();
        await viewer.getByText("2/2").waitFor();
        await area.press("Enter");
        const p2Field = t.page.getByLabel("1번 코멘트");
        await p2Field.click();
        await t.page.keyboard.type("사진2 ");
        await t.answer(upload1.number,{path:"/files/1/one-marked.png"});
        await t.settle();
        assert.equal(await viewer.getByText("2/2").count(),1,"stays on photo 2 even though photo 1 still has draft");
        await t.page.keyboard.type("계속");
        assert.equal(await p2Field.inputValue(),"사진2 계속","typing continues in photo 2 without losing focus");
        await viewer.getByRole("button",{name:"닫기"}).click();
        await viewer.waitFor({state:"detached"});

        // L10: photo 1 has only 1 pin (no draft left after send); user moves to photo 2 and clicks a spot (empty textarea focused) -> resolving upload must NOT close viewer!
        await t.page.locator(".talk-shown .talk-picture").first().click();
        await viewer.getByText("1/2").waitFor();
        await sendBtn.click();
        const upload2 = await t.open("file");
        await viewer.getByRole("button",{name:"다음 사진"}).click();
        await viewer.getByText("2/2").waitFor();
        // Clear previous photo 2 text so photo 2 only has an empty focused textarea!
        const emptyField = t.page.getByLabel("1번 코멘트");
        await emptyField.fill("");
        await emptyField.focus();
        await t.answer(upload2.number,{path:"/files/2/one-marked.png"});
        await t.settle();
        assert.equal(await viewer.count(),1,"viewer must not close while user is on photo 2");
        assert.equal(await viewer.getByText("2/2").count(),1);
        await t.page.keyboard.type("안 닫힘");
        assert.equal(await emptyField.inputValue(),"안 닫힘");
    },
    async "failed talk toast 세션 열기 switches terminal back to conversation view and disk attachment error includes title (R3 L1 & L2)"(t) {
        const s = {...session("a"),title:"주문 정리"};
        await t.state({projects:[{id:project,name:"p",checkouts:[{id:"c"}]}],sessions:[s]});
        await t.on("talkRead",{held:true});
        await t.on("sessionRead",{held:true});
        await t.on("talkSay",{held:true});
        await t.on("file",{failure:{code:"disk",kind:"outside",text:""}});
        await t.middle({project,session:"a"});
        await t.answer((await t.open("talkRead")).number,answer({asks:[{id:"q1",tool:"Bash",about:{command:"ls"}}]}));
        await t.settle();
        const talk = t.page.locator(".session-talk:not([hidden])");
        // R3 L2: uploading a file that fails with disk includes the title sentence.
        await talk.locator('input[type="file"]').setInputFiles({name:"memo.txt",mimeType:"text/plain",buffer:Buffer.from("hi")});
        await talk.getByText("디스크에 저장하지 못했습니다. 남은 공간과 폴더 권한을 확인하세요.").waitFor();
        // Remove failed attachment, send message, switch same session to terminal view before refusal, then click 세션 열기.
        await talk.locator(".talk-files").getByRole("button",{name:/빼기|지우기/}).click();
        await talk.getByLabel("세션에 할 말").fill("터미널 전환 후 실패");
        await talk.locator(".talk-send").click();
        const call = await t.open("talkSay");
        await talk.getByRole("button",{name:"터미널에서 답하기"}).click();
        await t.settle();
        await t.fail(call.number,{code:"limit",kind:"state",text:"자리가 없습니다."});
        const openBtn = t.page.getByRole("button",{name:"세션 열기"});
        await openBtn.waitFor();
        await openBtn.click();
        await t.settle();
        await talk.getByText("터미널 전환 후 실패").waitFor();
    },
    async "talk guards duplicate viewer stacking, room merge files/send, known state across session switch, openFile focus & extension, IME draft node, original summary height, and repeat/drop lock (Step 4 A#1-A#5, A#7-A#9)"(t) {
        const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=","base64").toString("base64");
        const txt = Buffer.from("hello").toString("base64");
        await t.on("talkFile",{answer:{data:txt}});
        await t.on("talkMark",{answer:{}});
        await t.on("talkSay",{answer:{}});
        await t.on("talkUnsay",{held:true});

        // A#1: Rapid double-click on loaded thumbnail while sibling image talkPicture is held opens ONLY 1 viewer dialog.
        await t.on("talkPicture",{answer:"=>asked.path.includes('one.png')?{data:" + JSON.stringify(png) + "}:null"});
        const {hear} = await begin(t);
        await t.on("talkPicture",{held:true});
        await hear({entries:[{kind:"answer",id:"e1",at:1,text:"사진 둘"}],shown:[{id:"g1",at:2,files:[{id:"f1",name:"one.png"},{id:"f2",name:"two.png"}]}]});
        const pic1Call = await t.open("talkPicture",0);
        const pic2Call = await t.open("talkPicture",1);
        const [firstCall,secondCall] = pic1Call.params.path.includes("one.png") ? [pic1Call,pic2Call] : [pic2Call,pic1Call];
        await t.answer(firstCall.number,{data:png});
        const thumb1 = t.page.locator(".talk-shown .talk-picture").first();
        await t.page.waitForFunction(() => !document.querySelector(".talk-shown .talk-picture")?.disabled);
        await thumb1.click();
        await thumb1.click();
        await t.answer(secondCall.number,{data:png});
        await t.page.locator("dialog.talk-viewer[open]").waitFor();
        await t.settle();
        assert.equal(await t.page.locator("dialog.talk-viewer").count(),1,"rapid double-click must open only one picture viewer");

        // A#5: Submitting pin 1 while typing in pin 2 preserves exact same textarea DOM node across draw().
        const viewer = t.page.locator("dialog.talk-viewer");
        const area = viewer.locator(".talk-area");
        await area.press("Enter");
        await t.page.getByLabel("1번 코멘트").fill("첫째 핀");
        await area.press("Enter");
        await t.on("file",{held:true});
        await viewer.getByRole("button",{name:"보내기",exact:true}).click();
        const up = await t.open("file");
        const pin2Field = t.page.getByLabel("2번 코멘트");
        await pin2Field.focus();
        await pin2Field.fill("둘째 핀");
        await t.page.evaluate(() => { window.__pin2Before = document.activeElement; });
        await t.answer(up.number,{path:"/files/1/marked.png"});
        await t.settle();
        const sameNode = await t.page.evaluate(() => window.__pin2Before === document.activeElement && document.activeElement?.tagName === "TEXTAREA");
        assert.equal(sameNode,true,"surviving draft textarea must stay the exact same DOM node");
        await viewer.getByRole("button",{name:"닫기"}).click();
        await viewer.waitFor({state:"detached"});

        // A#4 & A#9: Extensionless media names & Object.prototype keys ("mp4", "wav", "ogg", "foo.constructor") do NOT render <video>/<audio>, and openFile restores focus when opener is replaced.
        await hear({
            entries:[{kind:"answer",id:"e2",at:1,text:"파일들"}],
            shown:[{id:"g2",at:2,files:[{id:"x1",name:"mp4"},{id:"x2",name:"wav"},{id:"x3",name:"ogg"},{id:"x4",name:"foo.constructor"}]}],
        });
        for (const fname of ["mp4","wav","ogg","foo.constructor"]) {
            await t.page.locator(".talk-file",{hasText:fname}).first().click();
            const reader = t.page.locator("dialog.talk-reader[open]");
            await reader.waitFor();
            await reader.getByText("여기서는 미리 볼 수 없는 파일입니다. 저장해서 여세요.").waitFor();
            assert.equal(await reader.locator("video, audio").count(),0,fname + " must not render video/audio");
            if (fname === "mp4") {
                // Force redraw replacing the opener while openFile is open -> closing restores focus to redrawn file button (not body).
                await hear({
                    entries:[{kind:"answer",id:"e2",at:1,text:"파일들 바뀜"}],
                    shown:[{id:"g2",at:2,caption:"갱신",files:[{id:"x1",name:"mp4"},{id:"x2",name:"wav"},{id:"x3",name:"ogg"},{id:"x4",name:"foo.constructor"}]}],
                });
            }
            await t.page.keyboard.press("Escape");
            await reader.waitFor({state:"detached"});
            if (fname === "mp4") {
                const tag = await t.page.evaluate(() => document.activeElement?.tagName);
                assert.notEqual(tag,"BODY","closing openFile after opener redraw must not drop focus to BODY");
            }
        }

        // A#7: Collapsed .talk-original>summary height fits inside 16px gap without overhanging the next turn.
        await hear({
            entries:[
                {kind:"wrapped",id:"w1",at:1,raw:"<task-notification><status>completed</status><summary>작업 내용</summary></task-notification>",proof:"given"},
                {kind:"answer",id:"w2",at:2,text:"알겠습니다"},
            ],
        });
        const summary = t.page.locator(".talk-original:not([open]) > summary").first();
        await summary.waitFor();
        const {nextExists,overhang} = await t.page.evaluate(() => {
            const s = document.querySelector(".talk-original:not([open]) > summary");
            const turn = s.closest(".talk-turn");
            const next = turn.nextElementSibling;
            return {nextExists:!!next,overhang:next ? s.getBoundingClientRect().bottom - next.getBoundingClientRect().top : 0};
        });
        assert.equal(nextExists,true,"next turn must exist after wrapped entry");
        assert.ok(overhang <= 0.5,"collapsed .talk-original summary must not overhang next turn: " + overhang);

        // A#8: Clicking 지우기 while 다시 보내기 has talkUnsay in flight must not send a second talkUnsay.
        await hear({
            entries:[],
            said:[{id:"11111111-1111-4111-8111-111111111111",text:"거절된 말",at:5,reach:"refused"}],
        });
        const unsayBefore = (await t.calls("talkUnsay")).length;
        await row(t,"거절된 말").getByRole("button",{name:"다시 보내기"}).click();
        const unsay1 = await t.open("talkUnsay");
        await row(t,"거절된 말").getByRole("button",{name:"지우기"}).click();
        await t.settle();
        assert.equal((await t.calls("talkUnsay")).length,unsayBefore + 1,"drop must share in-flight lock with repeat");
        await t.answer(unsay1.number,{taken:true});
        await t.settle();
    },
    async "talk room merge refreshes ready/files and switching session drops predecessor known state (Step 4 A#2 & A#3)"(t) {
        // A#2: Merging a room with draft+file into the currently viewed room (here === to) calls ready() and drawFiles().
        // A#3: Switching session inside the same room ("main p") drops predecessor known state.
        const th = (id,more = {}) => ({id,title:"스레드 " + id,tool:"claude",at:1,state:"resting",runs:false,talk:{runtime:"claude",environment:"docker",profile:"default",checkout:"c"},...more});
        await t.state({projects:[{id:project,name:"p",checkouts:[{id:"c",path:"/p",name:"p"}]}],sessions:[session("a"),session("b")]});
        await t.on("file",{answer:{path:"/files/1/note.txt"}});
        await t.on("environmentList",{answer:{effective:{profile:"default"}}});
        await t.on("talkRead",{held:true});
        await t.on("threadTalk",{answer:{entries:[]}});
        await t.on("threadRead",{answer:{main:{session:"a",conversation:"cv1",tool:"claude",runs:true},threads:[th("s1",{session:"s1",talk:undefined}),th("own")],turns:1,stopped:false,most:3,decisions:[]}});
        await t.threads(project);
        await t.settle();
        // Open s1, write draft and attach a file under room "thread s1".
        await t.page.locator('.thread-list [data-thread="s1"]').click();
        const beside = t.page.locator(".thread-open");
        await beside.getByLabel("세션에 할 말").fill("병합할 초안");
        await beside.locator('input[type="file"]').setInputFiles({name:"note.txt",mimeType:"text/plain",buffer:Buffer.from("hi")});
        await beside.locator(".talk-files .talk-file").waitFor();
        // Switch to empty room "thread own" (here === "thread own", send button disabled, 0 files).
        await beside.getByRole("button",{name:"스레드 목록"}).click();
        await t.page.locator('.thread-list [data-thread="own"]').click();
        await t.settle();
        assert.equal(await beside.locator(".talk-send").getAttribute("aria-disabled"),"true");
        assert.equal(await beside.locator(".talk-files .talk-file").count(),0);
        // Server identifies s1 as own -> beside.move("thread s1", "thread own") merges into currently shown room!
        await t.on("threadRead",{answer:{main:{session:"a",conversation:"cv1",tool:"claude",runs:true},threads:[th("own",{session:"s1"})],turns:1,stopped:false,most:3,decisions:[]}});
        await t.tell("thread.changed",{project});
        await t.page.waitForTimeout(300);
        await t.settle();
        assert.equal(await beside.getByLabel("세션에 할 말").inputValue(),"병합할 초안");
        assert.equal(await beside.locator(".talk-send").getAttribute("aria-disabled"),null,"merged room send button must be enabled");
        assert.equal(await beside.locator(".talk-files .talk-file").count(),1,"merged room must show attached file");
        // A#3: Answer a's talkRead with state "st-main-a", then switch main session to "b" -> b's first talkRead must NOT send known: "st-main-a"!
        const aReads = (await t.calls("talkRead")).filter(c => c.open && !c.gone && c.params.session === "a");
        assert.ok(aReads.length > 0,"a must have an open talkRead");
        for (const r of aReads) await t.answer(r.number,answer({state:"st-main-a"}));
        await t.settle();
        await t.on("threadRead",{answer:{main:{session:"b",conversation:"cv1",tool:"claude",runs:true},threads:[th("own",{session:"s1"})],turns:1,stopped:false,most:3,decisions:[]}});
        await t.tell("thread.changed",{project});
        await t.page.waitForTimeout(300);
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "talkRead" && c.params.session === "b"));
        const firstB = (await t.calls("talkRead")).find(c => c.params.session === "b");
        assert.equal(firstB.params.known,undefined,"resumed/switched session must not send predecessor known state");
    },
    async "talk guards unsure takeBack re-read and local viewer told timing (Step 4 P2A-1, P2A-5)"(t) {
        // P2A-1(a): Active-session unsure message (talkSay succeeded, 1500ms passed, stale answer) -> 다시 보내기 checks talkRead(wait:0) when talkUnsay returns taken:false and does NOT resend if already entered!
        const {hear} = await begin(t);
        await t.on("talkSay",{answer:{}});
        await t.on("talkUnsay",{answer:{taken:false}});
        await t.page.getByLabel("세션에 할 말").fill("중요한 한 번짜리 말");
        await t.page.getByLabel("세션에 할 말").press("Enter");
        const sent1 = await t.page.waitForFunction(() => globalThis.t.calls.find(c => c.action === "talkSay")).then(h => h.jsonValue());
        // Wait past 1500ms timer so state becomes "unsure" while mine().answer stays stale.
        await t.page.waitForTimeout(1650);
        const retryBtn = row(t,"중요한 한 번짜리 말").getByRole("button",{name:"다시 보내기"});
        await retryBtn.waitFor();
        await t.on("talkRead",{answer:answer({entered:[sent1.params.requestId]})});
        await retryBtn.click();
        await t.settle();
        assert.equal((await t.calls("talkSay")).length,1,"must NOT send duplicate talkSay when talkRead confirms delivery");
        assert.ok((await t.said()).some(s => s.includes("이미 전달된 말입니다.")));

        // P2A-1(b): Unsure-origin failed message -> 지우기 checks talkRead(wait:0) when talkUnsay returns taken:false, updates mine().answer when still in said[], and reports delivery without flashing unsure!
        await t.on("talkRead",{held:true});
        await t.on("talkSay",{failure:{code:"unconfirmed",kind:"unsure",text:"확인 불가"}});
        await t.page.getByLabel("세션에 할 말").fill("확인 안 된 말");
        await t.page.getByLabel("세션에 할 말").press("Enter");
        const sent2 = await t.page.waitForFunction(() => globalThis.t.calls.filter(c => c.action === "talkSay")[1]).then(h => h.jsonValue());
        const dropBtn = row(t,"확인 안 된 말").getByRole("button",{name:"지우기"});
        await dropBtn.waitFor();
        await t.on("talkRead",{answer:answer({said:[{id:sent2.params.requestId,text:"확인 안 된 말",at:Date.now(),reach:"entered"}],entered:[sent2.params.requestId]})});
        await dropBtn.click();
        await t.settle();
        assert.equal((await t.said()).filter(s => s.includes("이미 전달된 말입니다.")).length,2,"unsure-origin failed drop must report delivery");
        assert.equal(await row(t,"확인 안 된 말").getByText("전달됐는지 확인하지 못했습니다.").count(),0,"updating mine().answer on said[] delivery must not flash unsure state");

        // P2A-5: Local picture viewer clears draft immediately on file upload, but marks li.told ONLY when talkSay resolves true (never on offline failure).
        const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
        await t.on("talkPicture",{answer:{data:png}});
        await t.on("file",{answer:{path:"/files/1/marked.png"}});
        await t.on("talkRead",{held:true});
        await hear({
            entries:[{kind:"answer",id:"a1",at:1,text:"사진을 봐 주세요"}],
            shown:[{id:"sh1",at:2,session:"s",files:[{id:"f1",name:"one.png",size:68},{id:"f2",name:"two.png",size:68}]}],
        });
        await t.page.locator(".talk-picture").first().click();
        const dlg = t.page.locator("dialog.talk-viewer[open]");
        await dlg.waitFor();
        // Add comment on photo 1, then move to photo 2 and add comment so viewer stays open after photo 1 send.
        await dlg.locator(".talk-area").click();
        await dlg.locator(".talk-comments textarea").first().fill("첫 사진 코멘트");
        await dlg.getByRole("button",{name:"다음 사진"}).click();
        await dlg.locator(".talk-area").click();
        await dlg.locator(".talk-comments textarea").first().fill("둘째 사진 코멘트");
        await dlg.getByRole("button",{name:"앞의 사진"}).click();
        // Hold talkSay, submit photo 1 -> draft clears, viewer jumps to photo 2; go back to photo 1 -> 0 li.told!
        await t.on("talkSay",{held:true});
        await dlg.getByRole("button",{name:"보내기",exact:true}).click();
        const sayPin1 = await t.open("talkSay");
        await t.settle();
        await dlg.getByRole("button",{name:"앞의 사진"}).click();
        assert.equal(await dlg.locator(".talk-comments li.told").count(),0,"pending talkSay must not yet mark pin as told");
        await t.fail(sayPin1.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.settle();
        assert.equal(await dlg.locator(".talk-comments li.told").count(),0,"failed talkSay must never mark pin as told");
        // Keep a draft on photo 1 so viewer stays open while photo 2's talkSay resolves, then confirm photo 2's 2 pins turn li.told!
        await dlg.locator(".talk-area").click();
        await dlg.locator(".talk-comments textarea").first().fill("남은 초안");
        await dlg.getByRole("button",{name:"다음 사진"}).click();
        await dlg.locator(".talk-area").click();
        const secondArea = dlg.locator(".talk-comments textarea").nth(1);
        await secondArea.fill("보류 코멘트");
        await dlg.getByRole("button",{name:"보내기",exact:true}).click();
        const sayPin2 = await t.open("talkSay");
        await t.answer(sayPin2.number,{});
        await t.settle();
        await dlg.getByRole("button",{name:"다음 사진"}).click();
        assert.equal(await dlg.locator(".talk-comments li.told").count(),2,"confirmed talkSay marks sent pins as told");
        await t.page.keyboard.press("Escape");
    },
    async "talk defers merged room draft during active Korean IME composition until compositionend (Step 4 P2A-4)"(t) {
        const th = (id,more = {}) => ({id,title:"스레드 " + id,tool:"claude",at:1,state:"resting",runs:false,talk:{runtime:"claude",environment:"docker",profile:"default",checkout:"c"},...more});
        await t.state({projects:[{id:project,name:"p",checkouts:[{id:"c",path:"/p",name:"p"}]}],sessions:[]});
        await t.on("environmentList",{answer:{effective:{profile:"default"}}});
        await t.on("talkRead",{held:true});
        await t.on("threadTalk",{answer:{entries:[]}});
        await t.on("threadRead",{answer:{threads:[th("s1",{session:"s1",talk:undefined}),th("own")],turns:1,stopped:false,most:3,decisions:[]}});
        await t.threads(project);
        await t.settle();
        await t.page.locator('.thread-list [data-thread="s1"]').click();
        const beside = t.page.locator(".thread-open");
        const field = beside.getByLabel("세션에 할 말");
        await field.fill("앞의 글");
        await beside.getByRole("button",{name:"스레드 목록"}).click();
        await t.page.locator('.thread-list [data-thread="own"]').click();
        await t.settle();
        await field.focus();
        // Start Korean IME composition in "own" while room merge arrives from s1 -> field.value must NOT be overwritten mid-composition!
        await field.evaluate(el => {
            el.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true,data:""}));
            el.value = "안녕";
            el.dispatchEvent(new Event("input",{bubbles:true}));
        });
        await t.on("threadRead",{answer:{threads:[th("own",{session:"s1"})],turns:1,stopped:false,most:3,decisions:[]}});
        await t.tell("thread.changed",{project});
        await t.page.waitForTimeout(300);
        await t.settle();
        assert.equal(await field.inputValue(),"안녕","must not clobber field.value during active IME composition");
        // End composition -> merged draft applies cleanly without duplicating prefix!
        await field.evaluate(el => {
            el.value = "안녕하세요";
            el.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true,data:"안녕하세요"}));
        });
        await t.settle();
        assert.equal(await field.inputValue(),"앞의 글\n\n안녕하세요","compositionend flushes deferred merged draft");
        // Also verify clicking send during active composition preserves pendingDraft prefix instead of dropping it!
        await t.on("threadRead",{answer:{threads:[th("s2",{session:"s2",talk:undefined}),th("own2")],turns:1,stopped:false,most:3,decisions:[]}});
        await t.tell("thread.changed",{project});
        await t.page.waitForTimeout(300);
        await beside.getByRole("button",{name:"스레드 목록"}).click();
        await t.page.locator('.thread-list [data-thread="s2"]').click();
        await field.fill("먼저 쓴 말");
        await beside.getByRole("button",{name:"스레드 목록"}).click();
        await t.page.locator('.thread-list [data-thread="own2"]').click();
        await t.settle();
        await field.focus();
        await field.evaluate(el => {
            el.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true,data:""}));
            el.value = "";
            el.dispatchEvent(new Event("input",{bubbles:true}));
        });
        await t.on("threadRead",{answer:{threads:[th("own2",{session:"s2"})],turns:1,stopped:false,most:3,decisions:[]}});
        await t.tell("thread.changed",{project});
        await t.page.waitForTimeout(300);
        await t.settle();
        // Even with empty field.value while composing, pendingDraft.prefix keeps submit enabled (ready() uses draftValue())!
        assert.equal(await beside.locator(".talk-send").getAttribute("aria-disabled"),null,"submit must stay enabled when pendingDraft.prefix is non-empty");
        await field.evaluate(el => {
            el.value = "조합중";
            el.dispatchEvent(new Event("input",{bubbles:true}));
        });
        await t.on("threadSay",{answer:{session:"s2",project}});
        await beside.locator(".talk-send").click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "threadSay"));
        const sentComposing = (await t.calls("threadSay")).at(-1);
        assert.equal(sentComposing.params.text,"먼저 쓴 말\n\n조합중","sending during active composition must include deferred pendingDraft prefix");
    },
    async "talk @ mention input exposes combobox ARIA state while listbox opens and closes (Step 4 P3A-13)"(t) {
        const {field} = await begin(t);
        assert.equal(await field.getAttribute("role"),"combobox");
        assert.equal(await field.getAttribute("aria-autocomplete"),"list");
        assert.equal(await field.getAttribute("aria-haspopup"),"listbox");
        assert.equal(await field.getAttribute("aria-expanded"),"false");
        await field.fill("@src");
        await t.answer((await t.open("talkFind")).number,{files:["src/a.ts"]});
        await t.page.locator(".talk-names:not([hidden])").waitFor();
        assert.equal(await field.getAttribute("aria-expanded"),"true");
        assert.ok(await field.getAttribute("aria-activedescendant"));
        await field.press("Escape");
        await t.page.locator(".talk-names").waitFor({state:"hidden"});
        assert.equal(await field.getAttribute("aria-expanded"),"false");
        assert.equal(await field.getAttribute("aria-activedescendant"),null);
    },
    async "talk refreshes @ mention suggestions on caret move between tokens while ArrowDown navigates without re-querying (Step 4 P4B-10)"(t) {
        const {field} = await begin(t), list = t.page.locator(".talk-names");
        await field.fill("@bar @foo");
        await t.answer((await t.open("talkFind")).number,{files:["foo1.txt","foo2.txt"]});
        await list.waitFor();
        const beforeDown = (await t.calls("talkFind")).length;
        await field.press("ArrowDown");
        await t.settle();
        assert.equal(await list.locator('[aria-selected="true"]').getAttribute("data-path"),"foo2.txt");
        assert.equal((await t.calls("talkFind")).length,beforeDown,"ArrowDown must not re-query talkFind");
        // Move caret from @foo back onto @bar -> triggers talkFind("bar") and updates suggestions!
        await field.evaluate(el => el.setSelectionRange(5,5));
        await field.press("ArrowLeft");
        const barCall = await t.open("talkFind");
        assert.equal(barCall.params.query,"bar");
        await t.answer(barCall.number,{files:["bar1.txt"]});
        await list.locator('[data-path="bar1.txt"]').waitFor();
    },
    async "talk handles replacing an expanded wrapped entry by an answer entry with same id without error (Step 4 P5B-3)"(t) {
        const {hear} = await begin(t);
        await hear({entries:[{kind:"wrapped",id:"line:1",at:1,raw:"<task-notification><summary>알림</summary></task-notification>",proof:"given"}]});
        const detailsEl = t.page.locator(".talk-log details");
        await detailsEl.waitFor();
        await detailsEl.locator("summary").click();
        assert.equal(await detailsEl.evaluate(e => e.open),true);
        // Replace line:1 with plain answer entry (no <details>) on next poll!
        await hear({entries:[{kind:"answer",id:"line:1",at:2,text:"정상 답변으로 교체됨"}]});
        await t.page.getByText("정상 답변으로 교체됨").waitFor();
        assert.equal(await detailsEl.count(),0,"old details element must be replaced cleanly");
        assert.equal((await t.failures()).length,0,"replacing wrapped with answer must cause zero errors");
    },
    async "shown picture pins align accurately on single portrait, mixed portrait+landscape row, and narrow 380px wide pair (Step 4 P6B talk #2)"(t) {
        const portrait = makePng(200,600), landscape = makePng(600,200), wide = makePng(600,300);
        const byName = {portrait,landscape,wide1:wide,wide2:wide};
        await t.on("talkPicture",{answer:"=>({data:" + JSON.stringify(byName) + "[asked.path.split('/').pop().replace('.png','')]})"});
        const {hear} = await begin(t);
        const pins = [{x:25,y:30,text:"위 핀"},{x:75,y:80,text:"아래 핀"}];
        const checkGeometry = async (label, expectedCount) => {
            await t.page.waitForFunction(n => {
                const imgs = [...document.querySelectorAll(".talk-shown .talk-picture img")];
                return imgs.length === n && imgs.every(i => i.complete && i.naturalWidth > 0);
            },expectedCount);
            await t.settle();
            const report = await t.page.evaluate(expectedPins => {
                const row = document.querySelector(".talk-shown .talk-row");
                const overflow = row ? row.scrollWidth - row.clientWidth : 0;
                const pics = [...document.querySelectorAll(".talk-shown .talk-picture")].map(pic => {
                    const img = pic.querySelector("img");
                    const pr = pic.getBoundingClientRect(), ir = img.getBoundingClientRect();
                    const pinErrors = [...pic.querySelectorAll(".talk-pin")].map((pin,i) => {
                        const r = pin.getBoundingClientRect();
                        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
                        const ex = ir.left + ir.width * expectedPins[i].x / 100;
                        const ey = ir.top + ir.height * expectedPins[i].y / 100;
                        return {dx:Math.abs(cx - ex),dy:Math.abs(cy - ey)};
                    });
                    return {
                        dw:Math.abs(pr.width - ir.width),
                        dh:Math.abs(pr.height - ir.height),
                        imgW:ir.width,imgH:ir.height,
                        pinErrors,
                    };
                });
                return {overflow,pics};
            },pins);
            assert.ok(report.overflow <= 1,`${label}: row must not overflow horizontally (${report.overflow}px)`);
            assert.equal(report.pics.length,expectedCount);
            for (const p of report.pics) {
                assert.ok(p.dw <= 1 && p.dh <= 1,`${label}: .talk-picture must hug img tightly (dw=${p.dw}, dh=${p.dh})`);
                for (const err of p.pinErrors) {
                    assert.ok(err.dx <= 1.5 && err.dy <= 1.5,`${label}: pin center must match img coords (dx=${err.dx}, dy=${err.dy})`);
                }
            }
        };

        // 1) Single portrait 200x600 PNG
        await hear({entries:[{kind:"answer",id:"p1",at:1,text:"세로 한 장"}],shown:[{id:"g1",at:2,files:[{id:"f1",name:"portrait.png",pins}]}]});
        await checkGeometry("single portrait 200x600",1);

        // 2) Mixed-height row: portrait 200x600 + landscape 600x200
        await hear({entries:[{kind:"answer",id:"p2",at:3,text:"세로+가로"}],shown:[{id:"g2",at:4,files:[{id:"f2",name:"portrait.png",pins},{id:"f3",name:"landscape.png",pins}]}]});
        await checkGeometry("mixed portrait+landscape",2);

        // 3) Narrow 380px viewport: two wide 600x300 PNGs
        await t.page.setViewportSize({width:380,height:700});
        await hear({entries:[{kind:"answer",id:"p3",at:5,text:"좁은 화면 두 장"}],shown:[{id:"g3",at:6,files:[{id:"f4",name:"wide1.png",pins},{id:"f5",name:"wide2.png",pins}]}]});
        await checkGeometry("narrow 380px two wide PNGs",2);
    },
    async "follow() flushes talkMark on entry delivery, createRooms().move saves talk-of, putOwn updates when opens clears, and .talk-names mousedown keeps dropdown open (Step 4 P7B talk #1-#4)"(t) {
        // #1: follow() deletes delivered own message matched via transcript entry -> MUST flush own.mark via talkMark!
        await t.on("talkPicture",{answer:{data:makePng(80,80)}});
        await t.on("file",{answer:{path:"/files/marked.png"}});
        await t.on("talkMark",{answer:{}});
        const {hear} = await begin(t);
        await hear({entries:[{kind:"answer",id:"a1",at:1,text:"그림"}],shown:[{id:"g1",at:2,files:[{id:"f-follow",name:"p.png"}]}]});
        await t.page.waitForFunction(() => document.querySelectorAll(".talk-shown .talk-picture img").length === 1);
        await t.page.locator(".talk-shown .talk-picture").click();
        await t.page.locator(".talk-area").press("Enter");
        await t.page.getByLabel("1번 코멘트").fill("여기 고쳐 줘");
        await t.on("talkSay",{failure:{code:"unconfirmed",kind:"unsure",text:"확인 불가"}});
        await t.page.locator(".talk-viewer").getByRole("button",{name:"보내기",exact:true}).click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "talkSay"));
        await t.settle();
        assert.equal((await t.calls("talkMark")).length,0,"talkMark must wait until message delivery is confirmed");
        const sentSay = (await t.calls("talkSay")).at(-1).params;
        // Server reports reach:"kept" (sets own.sent=true without flushing mark yet):
        await hear({entries:[{kind:"answer",id:"a1",at:1,text:"그림"}],shown:[{id:"g1",at:2,files:[{id:"f-follow",name:"p.png"}]}],said:[{id:sentSay.id,text:sentSay.text,at:Date.now(),reach:"kept"}]});
        await t.settle();
        assert.equal((await t.calls("talkMark")).length,0,"kept must not flush talkMark yet");
        // Now message is evicted from said/entered but matched in transcript entries -> follow() deletes own and MUST flush talkMark!
        await hear({entries:[{kind:"answer",id:"a1",at:1,text:"그림"},{kind:"user",id:"u-follow",at:Date.now(),text:sentSay.text}],shown:[{id:"g1",at:2,files:[{id:"f-follow",name:"p.png"}]}],said:[],entered:[]});
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "talkMark" && c.params.file === "f-follow"));

        // #4: Clicking .talk-names padding / scrollbar keeps field focused and listbox open!
        await t.page.setViewportSize({width:380,height:300});
        const box = t.page.getByLabel("세션에 할 말");
        await box.fill("@");
        await t.answer((await t.open("talkFind")).number,{files:Array.from({length:20},(_,i) => `src/file-${i}.ts`)});
        const list = t.page.locator(".talk-names");
        await list.waitFor();
        const lb = await list.boundingBox();
        await t.page.mouse.click(lb.x + 2,lb.y + 2);
        await t.settle();
        assert.equal(await list.isVisible(),true,"clicking .talk-names padding must not dismiss dropdown");
        assert.equal(await t.page.evaluate(() => document.activeElement?.getAttribute("aria-label")),"세션에 할 말");
        await t.page.mouse.click(lb.x + lb.width - 2,lb.y + lb.height / 2);
        await t.settle();
        assert.equal(await list.isVisible(),true,"clicking .talk-names scrollbar edge must not dismiss dropdown");
        await t.page.setViewportSize({width:1200,height:800});
    },
    async "createRooms().move saves talk-of across close/reopen (Step 4 P7B talk #2)"(t) {
        // #2: Moving thread s1 -> conv-1 persists talk-of so reopening session s1 directly keeps its draft!
        const s1 = {id:"s1",project:"p",source:"ccc",title:"새 스레드",state:"running",refs:{runtime:"claude",environment:"local",profile:"default",cwdRef:"c"}};
        await t.state({projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/p",state:"ready"}]}],sessions:[s1],options:{defaultTool:"claude",missing:[],profiles:[{id:"default",name:"기본"}]}});
        await t.on("environmentList",{answer:{environments:[{id:"local",title:"이 컴퓨터",source:"local",prepares:false}],profiles:["default"],standard:{environment:"local",profile:"default"},project:null,effective:{environment:"local",profile:"default"}}});
        await t.on("threadRead",{answer:{threads:[{id:"s1",title:"새 스레드",tool:"claude",at:1,state:"resting",runs:true,session:"s1"}],turns:0,stopped:false,most:3,decisions:[]}});
        await t.on("talkRead",{held:true});
        await t.threads("p");
        await t.settle();
        await t.page.locator('.thread-list [data-thread="s1"]').click();
        const besideInput = t.page.locator(".thread-open").getByLabel("세션에 할 말");
        await besideInput.waitFor();
        await besideInput.fill("이동 후 남을 글");
        // Rename thread id s1 -> conv-1 (calls beside.move("thread s1", "thread conv-1") -> names.save()!)
        await t.on("threadRead",{answer:{threads:[{id:"conv-1",title:"새 스레드",tool:"claude",at:2,state:"resting",runs:true,session:"s1"}],turns:0,stopped:false,most:3,decisions:[]}});
        await t.tell("thread.changed",{project:"p"});
        await t.settle();
        await t.talk();
        await t.talkOf("p","s1",true);
        await t.settle();
        assert.equal(await t.page.locator(".session-talk").last().getByLabel("세션에 할 말").inputValue(),"이동 후 남을 글","renamed thread draft must follow session s1 into talk view");
    },
    async "putOwn refreshes when own.opens clears via beganOtherwise (Step 4 P7B talk #3)"(t) {
        // #3: own.opens clearing via beganOtherwise immediately updates status text from "대화를 시작하는 중입니다" to "보내는 중"!
        const sOpen = {id:"s-open",project:"p",source:"ccc",title:"여는 대화",state:"running",createdAt:Date.now() - 600_000,refs:{runtime:"claude",environment:"local",profile:"default",cwdRef:"c"}};
        await t.state({projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/p",state:"ready"}]}],sessions:[],options:{defaultTool:"claude",missing:[],profiles:[{id:"default",name:"기본"}]}});
        await t.on("environmentList",{answer:{environments:[{id:"local",title:"이 컴퓨터",source:"local",prepares:false}],profiles:["default"],standard:{environment:"local",profile:"default"},project:null,effective:{environment:"local",profile:"default"}}});
        await t.on("threadRead",{answer:{threads:[],turns:0,stopped:false,most:3,decisions:[]}});
        await t.on("threadSay",{answer:{session:"s-open",project:"p"}});
        await t.on("talkRead",{held:true});
        await t.threads("p");
        const mainInput = t.page.locator(".thread-main").getByLabel("세션에 할 말");
        await mainInput.fill("여는 말");
        await mainInput.press("Enter");
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "threadSay"));
        await t.state({sessions:[sOpen]});
        await t.on("threadRead",{answer:{main:{session:"s-open",tool:"claude",runs:true},threads:[],turns:0,stopped:false,most:3,decisions:[]}});
        await t.tell("thread.changed",{project:"p"});
        const r1 = await t.open("talkRead");
        await t.answer(r1.number,{state:"o1",entries:[],listens:false,busy:false,said:[],entered:[]});
        await t.page.locator(".thread-main").getByText(/대화를 시작하는 중입니다/).waitFor();
        const r2 = await t.open("talkRead");
        await t.answer(r2.number,{state:"o2",entries:[{kind:"user",id:"u-other",at:Date.now() + 1000,text:"터미널에서 먼저 보낸 말"}],listens:false,busy:false,said:[],entered:[]});
        await t.page.locator(".thread-main").getByText("보내는 중",{exact:true}).waitFor();
        assert.equal(await t.page.locator(".thread-main").getByText(/대화를 시작하는 중입니다/).count(),0,"clearing own.opens via beganOtherwise must update putOwn status text");
    },
    async "unsure-failed message prunes on transcript arrival while active retry stays, definitely-failed deletes locally offline, and markdown table is focusable (Pass 9 talk #1, #2 & tasks #4)"(t) {
        const {hear,write} = await begin(t);
        // talk #1: send fails unsure (unconfirmed) -> transcript entries deliver the message -> pruned and retry button gone!
        const first = await write("불확실 전송");
        await t.fail(first.number,{code:"unconfirmed",kind:"unsure",text:"확인 불가"});
        await row(t,"불확실 전송").getByRole("button",{name:"다시 보내기"}).waitFor();
        await hear({entries:[{kind:"user",id:"u-arrived",at:Date.now() + 1000,text:"불확실 전송"}]});
        await t.settle();
        assert.equal(await row(t,"불확실 전송").getByRole("button",{name:"다시 보내기"}).count(),0,"unsure-failed message must prune once matched in transcript entries");

        // talk #1 negative guard: active in-flight retry (unsure: true, failed: undefined) must NOT be deleted from mine.own by follow() even when deliveredIn() matches in transcript entries:
        const second = await write("재시도 중 메시지");
        await t.fail(second.number,{code:"unconfirmed",kind:"unsure",text:"확인 불가"});
        await row(t,"재시도 중 메시지").getByRole("button",{name:"다시 보내기"}).waitFor();
        await t.on("talkSay",{held:true});
        await row(t,"재시도 중 메시지").getByRole("button",{name:"다시 보내기"}).click();
        const retryReq = await t.open("talkSay");
        await t.settle();
        // Matching transcript entry arrives while retryReq is STILL in flight -> follow() must NOT delete own from mine.own!
        await hear({entries:[
            {kind:"user",id:"u-arrived",at:Date.now() + 1000,text:"불확실 전송"},
            {kind:"user",id:"u-retry",at:Date.now() + 2000,text:"재시도 중 메시지"},
        ]});
        await t.settle();
        // Next poll without u-retry while retryReq is STILL held proves own stayed in mine.own ("보내는 중" reappears)!
        await hear({entries:[{kind:"user",id:"u-arrived",at:Date.now() + 1000,text:"불확실 전송"}]});
        await t.settle();
        assert.equal(await row(t,"재시도 중 메시지").getByText("보내는 중").count(),1,"active in-flight retry must stay in mine.own until talkSay resolves");
        await t.answer(retryReq.number,{});
        await hear({entries:[
            {kind:"user",id:"u-arrived",at:Date.now() + 1000,text:"불확실 전송"},
            {kind:"user",id:"u-retry",at:Date.now() + 2000,text:"재시도 중 메시지"},
        ]});
        await t.settle();

        // talk #2: definitely-failed message deletes locally while talkUnsay would fail offline with 0 talkUnsay calls!
        await t.on("talkUnsay",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        const third = await write("확정 실패 말");
        await t.fail(third.number,{code:"not-found",kind:"state",text:"꺼져 있습니다."});
        const unsayBefore = (await t.calls("talkUnsay")).length;
        await row(t,"확정 실패 말").getByRole("button",{name:"지우기"}).click();
        await row(t,"확정 실패 말").waitFor({state:"detached"});
        assert.equal((await t.calls("talkUnsay")).length,unsayBefore,"definitely-failed message must delete locally without calling talkUnsay");

        // tasks #4: markdown .talk-table wrapper is keyboard-focusable region with aria-label="표".
        await hear({entries:[{kind:"answer",id:"a-tbl",at:Date.now() + 3000,text:"| A | B |\n|---|---|\n| 1 | 2 |"}]});
        const tbl = t.page.locator(".talk-table").first();
        await tbl.waitFor();
        const attrs = await tbl.evaluate(el => ({tabIndex:el.tabIndex,role:el.getAttribute("role"),label:el.getAttribute("aria-label")}));
        assert.deepEqual(attrs,{tabIndex:0,role:"region",label:"표"},"markdown .talk-table must be keyboard-scrollable region");
    },
    async "Pass 12 talk: read-only image viewer avoids comment button/crosshair and ignores modified arrow chords (Pass 12 talk #1 & #2)"(t) {
        const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
        await t.on("talkPicture",{answer:{data:png}});
        const {hear} = await begin(t);
        // listens: false -> read-only image viewer (receiver() === undefined):
        await hear({
            listens:false,
            entries:[{kind:"user",id:"u-ro",at:1,text:"사진들\n\nAttached files:\n- /files/1/one.png\n- /files/2/two.png"}],
        });
        await t.page.waitForFunction(() => document.querySelectorAll(".talk-picture img").length === 2);
        await t.page.locator(".talk-picture").first().click();
        const viewer = t.page.locator("dialog.talk-viewer[open]");
        await viewer.waitFor();
        const roInfo = await viewer.evaluate(el => {
            const area = el.querySelector(".talk-area");
            return {
                tag:area.tagName,
                cursor:getComputedStyle(area).cursor,
                ariaLabel:area.getAttribute("aria-label"),
                activeTag:document.activeElement?.tagName,
                activeText:document.activeElement?.textContent,
            };
        });
        assert.equal(roInfo.tag,"DIV","read-only viewer .talk-area must not be a button");
        assert.notEqual(roInfo.cursor,"crosshair","read-only viewer .talk-area must not show crosshair cursor");
        assert.equal(roInfo.ariaLabel,null,"read-only viewer must not advertise comment-placement aria-label");
        assert.equal(roInfo.activeTag,"STRONG","read-only viewer should rest focus on picture title");
        assert.equal(roInfo.activeText,"one.png");

        // #2: Modified arrow key chords must NOT switch images; plain ArrowRight advances to 2/2!
        for (const chord of ["Alt+ArrowRight","Control+ArrowRight","Shift+ArrowRight"]) {
            await t.page.keyboard.press(chord);
            await t.settle();
            assert.equal(await viewer.locator("header small").textContent(),"1/2",chord + " must not switch image");
        }
        await t.page.keyboard.press("ArrowRight");
        await viewer.locator("header small",{hasText:"2/2"}).waitFor();
    },
    async "Pass 13 talk: actual-size horizontally overflowing picture yields ArrowLeft/ArrowRight to scroll panning instead of switching pictures (Pass 13 talk #2)"(t) {
        const {hear} = await begin(t);
        const widePng = await t.page.evaluate(() => {
            const c = document.createElement("canvas");
            c.width = 1600;
            c.height = 60;
            const ctx = c.getContext("2d");
            ctx.fillStyle = "#336699";
            ctx.fillRect(0,0,1600,60);
            return c.toDataURL("image/png").split(",")[1];
        });
        await t.on("talkPicture",{answer:{data:widePng}});
        await t.page.setViewportSize({width:700,height:600});
        await hear({
            listens:true,
            entries:[{kind:"user",id:"u-wide",at:1,text:"넓은 사진들\n\nAttached files:\n- /files/1/wide1.png\n- /files/2/wide2.png"}],
        });
        await t.page.waitForFunction(() => document.querySelectorAll(".talk-picture img").length === 2);
        await t.page.locator(".talk-picture").first().click();
        const viewer = t.page.locator("dialog.talk-viewer[open]");
        await viewer.waitFor();
        // Fit mode -> ArrowRight switches 1/2 -> 2/2 and ArrowLeft returns 2/2 -> 1/2:
        await t.page.keyboard.press("ArrowRight");
        await viewer.locator("header small",{hasText:"2/2"}).waitFor();
        await t.page.keyboard.press("ArrowLeft");
        await viewer.locator("header small",{hasText:"1/2"}).waitFor();

        // Toggle actual size ("원래 크기"): stage overflows horizontally -> ArrowRight pans stage instead of switching pictures!
        await viewer.getByRole("button",{name:"원래 크기"}).click();
        await t.page.waitForFunction(() => {
            const s = document.querySelector("dialog.talk-viewer .talk-stage");
            return !!document.querySelector("dialog.talk-viewer[data-actual]") && s && s.scrollWidth > s.clientWidth + 1;
        });
        await viewer.locator(".talk-area").focus();
        await t.page.keyboard.press("ArrowRight");
        await t.page.waitForFunction(() => (document.querySelector("dialog.talk-viewer .talk-stage")?.scrollLeft ?? 0) > 0);
        assert.equal(await viewer.locator("header small").textContent(),"1/2","ArrowRight in overflowing actual-size viewer must pan instead of switching pictures");
        await t.page.keyboard.press("ArrowLeft");
        await t.page.waitForFunction(() => (document.querySelector("dialog.talk-viewer .talk-stage")?.scrollLeft ?? 1) === 0);
        assert.equal(await viewer.locator("header small").textContent(),"1/2","ArrowLeft in overflowing actual-size viewer must pan back instead of switching pictures");
    },
    async "Pass 14 talk: Shift+Tab/Enter bypass mention, edge pins unclipped, hidden opener restores focus, async open checks visible, and pending comment says 보내는 중 (Pass 14 talk #15-#18, #22)"(t) {
        const {hear} = await begin(t);
        // #16: @mention open -> Shift+Tab and Shift+Enter do NOT pick mention!
        await t.on("talkFind",{answer:{files:["alpha.ts"]}});
        const box = t.page.getByLabel("세션에 할 말");
        await box.fill("@al");
        await t.page.locator(".talk-names [role='option']").first().waitFor();
        await t.page.keyboard.press("Shift+Enter");
        assert.ok((await box.inputValue()).includes("\n"),"Shift+Enter must insert newline instead of picking @mention");
        await box.fill("@al");
        await t.page.locator(".talk-names [role='option']").first().waitFor();
        await t.page.keyboard.press("Shift+Tab");
        assert.equal(await box.inputValue(),"@al","Shift+Tab must not pick @mention");

        // #22: edge pin on .talk-picture is not clipped (overflow: visible on loaded thumbnail button)
        const png = await t.page.evaluate(() => {
            const c = document.createElement("canvas");
            c.width = 40;
            c.height = 40;
            return c.toDataURL("image/png").split(",")[1];
        });
        await t.on("talkPicture",{answer:{data:png}});
        await t.on("file",{answer:{path:"/files/1/marked.png"}});
        await hear({
            listens:true,
            entries:[{kind:"answer",id:"a-edge",at:1,text:"결과"}],
            shown:[{id:"sh1",at:1,caption:"사진",files:[{id:"f1",name:"one.png",pins:[{x:0,y:0,text:"모서리"}]},{id:"f2",name:"two.png",pins:[]}]}],
        });
        await t.page.waitForFunction(() => document.querySelectorAll(".talk-picture img").length === 2);
        const overflowStyle = await t.page.locator(".talk-picture").first().evaluate(el => getComputedStyle(el).overflow);
        assert.equal(overflowStyle,"visible","loaded .talk-picture button must not clip edge pins with overflow:hidden");

        // #15: local picture comment with held talkSay announces "대화에 보내는 중입니다." (never premature "보냈습니다.") and reports error if talkSay fails while viewer stays open!
        await t.on("talkSay",{held:true});
        await t.page.locator(".talk-picture").first().click();
        const viewer = t.page.locator("dialog.talk-viewer[open]");
        await viewer.waitFor();
        await viewer.locator(".talk-area").click({position:{x:20,y:20}});
        await viewer.locator(".talk-comments textarea").first().fill("첫 사진 코멘트");
        await viewer.getByRole("button",{name:"다음 사진"}).click();
        await viewer.locator(".talk-area").click({position:{x:20,y:20}});
        await viewer.locator(".talk-comments textarea").first().fill("둘째 사진 코멘트");
        await viewer.getByRole("button",{name:"앞의 사진"}).click();
        const saidBefore = (await t.said()).length;
        await viewer.getByRole("button",{name:"보내기",exact:true}).click();
        const sayCall = await t.open("talkSay");
        await t.settle();
        const midSaid = (await t.said()).slice(saidBefore);
        assert.ok(midSaid.some(s => String(s).includes("대화에 보내는 중입니다.")),"must say 보내는 중 while talkSay is in flight");
        assert.equal(midSaid.some(s => String(s).includes("보냈습니다.")),false,"must NOT say 보냈습니다 before talkSay confirms");
        await t.fail(sayCall.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.settle();
        const afterFailSaid = (await t.said()).slice(saidBefore);
        assert.ok(afterFailSaid.some(s => String(s).includes("코멘트를 보내지 못했습니다")),"failed talkSay while viewer stays open must announce error");

        // #17: disabling opener while viewer is open -> closing viewer invokes rest() so focus does not drop to BODY!
        await t.page.locator(".talk-picture").first().evaluate(el => { el.disabled = true; });
        await t.page.keyboard.press("Escape");
        await viewer.waitFor({state:"detached"});
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","closing viewer when opener is disabled must fall back to rest(), not BODY");

        // #18: async open() checks !visible || root.hidden before opening viewer!
        await t.page.locator(".talk-picture").first().evaluate(el => { el.disabled = false; });
        await t.on("talkPicture",{held:true});
        await hear({
            listens:true,
            entries:[{kind:"user",id:"u-late",at:2,text:"사진들\n\nAttached files:\n- /files/1/a.png\n- /files/2/b.png"}],
        });
        await t.page.waitForFunction(() => globalThis.t.calls.filter(c => c.action === "talkPicture" && c.open).length >= 2);
        const picCalls = (await t.calls("talkPicture")).filter(c => c.open);
        await t.answer(picCalls[0].number,{data:png});
        const picA = t.page.locator('.talk-picture[data-key="picture 1/a.png"]:has(img)');
        await picA.waitFor();
        await picA.click();
        await t.page.evaluate(() => { document.querySelector(".session-talk").hidden = true; });
        await t.answer(picCalls[1].number,{data:png});
        await t.settle();
        assert.equal(await t.page.locator("dialog.talk-viewer[open]").count(),0,"async picture open completing while hidden must NOT pop viewer");
    },
    async "Pass 15 talk: closing running session hides composer while talkRead is still loading (!now branch) (Pass 15 talk #2)"(t) {
        const closing = {id:"s-cl",project:"p",title:"닫는 세션",source:"ccc",state:"running",closed:Date.now(),refs:{runtime:"claude"}};
        await t.state({projects:[{id:"p",name:"가게",checkouts:[]}],sessions:[closing]});
        await t.on("talkRead",{held:true});
        await t.talk();
        await t.talkOf("p","s-cl");
        await t.open("talkRead");
        await t.settle();
        assert.equal(await t.page.locator(".talk-write").isHidden(),true,"closing running session must keep composer hidden even while talkRead is pending (!now)");
    },
    async "Pass 16 talk: exited session hides composer during pending talkRead and wrapped constructor sender does not leak Object.prototype (Pass 16 talk #2 & #5)"(t) {
        // #2: exited session while talkRead is pending (!now) keeps composer hidden!
        const exited = {id:"s-ex",project:"p",title:"종료 세션",source:"ccc",state:"exited",refs:{runtime:"claude"}};
        await t.state({projects:[{id:"p",name:"가게",checkouts:[]}],sessions:[exited]});
        await t.on("talkRead",{held:true});
        await t.talk();
        await t.talkOf("p","s-ex");
        await t.open("talkRead");
        await t.settle();
        assert.equal(await t.page.locator(".talk-write").isHidden(),true,"exited session must keep composer hidden while talkRead is pending (!now)");

        // #5: wrapped cross-session-message with from-name="constructor" displays ‘constructor’의 메시지 (never function Object())!
        const {hear} = await begin(t);
        await hear({entries:[{kind:"wrapped",id:"w-proto",at:1,raw:'<cross-session-message from-name="constructor">안녕</cross-session-message>',proof:"given"}]});
        await t.page.locator(".talk-from").getByText("‘constructor’의 메시지").waitFor();
        assert.doesNotMatch(await t.page.locator(".talk-from").first().textContent() ?? "",/function Object/,"prototype key must never leak Object.prototype.constructor");
    },
    async "Pass 17 talk: openFile and ask step truncation never split UTF-16 surrogate pairs (Pass 17 talk #8 & #9)"(t) {
        // #8: openFile with UTF-16 surrogate straddling 400000-char longest limit renders well-formed text!
        const bigStraddle = "a".repeat(399_999) + "😀" + "tail";
        await t.on("talkFile",{answer:{data:Buffer.from(bigStraddle,"utf8").toString("base64")}});
        const {hear} = await begin(t);
        const qEdge = "x".repeat(38) + "😀" + "tail";
        await hear({
            entries:[{kind:"answer",id:"e-big",at:1,text:"파일 보기"}],
            shown:[{id:"g-big",at:2,files:[{id:"f-big",name:"huge.txt"}]}],
            asks:[{id:"q-surr",tool:"AskUserQuestion",about:{},choices:[
                {question:qEdge,options:[{label:"A",description:""}],many:false},
                {question:"둘째 질문",options:[{label:"B",description:""}],many:false},
            ]}],
        });
        // #9: multi-choice ask blocked tooltip uses surrogate-safe cut(question, 40) in web/talk/ask.ts:87!
        const answerBtn = t.page.locator(".talk-ask").getByRole("button",{name:"답하기",exact:true});
        await answerBtn.waitFor();
        const blockedDesc = await answerBtn.getAttribute("aria-description");
        assert.ok(blockedDesc && blockedDesc.includes("x".repeat(38) + "…"),"multi-choice blocked tooltip must contain surrogate-safe cut prefix: " + blockedDesc);
        assert.equal(blockedDesc.isWellFormed(),true,"multi-choice ask blocked tooltip must not split UTF-16 surrogate pairs");
        await t.page.getByRole("button",{name:"huge.txt"}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        const preText = await dlg.locator("pre").textContent();
        assert.equal(preText.length,399_999,"opened file preview must back off before straddling surrogate pair at 400000 limit");
        assert.equal(preText.isWellFormed(),true,"openFile truncation must not split UTF-16 surrogate pairs");
        await t.page.keyboard.press("Escape");
        await dlg.waitFor({state:"detached"});
    },
    async "Pass 18 talk: wrapped splits distinct senders and kinds and suppresses raw internal quoted IDs (Pass 18 talk #10 & #11)"(t) {
        const {hear} = await begin(t);
        await hear({entries:[
            {kind:"wrapped",id:"w-multi",at:1,proof:"given",raw:'<cross-session-message from-name="검색">첫 말</cross-session-message><cross-session-message from-name="빌드">둘째 말</cross-session-message>'},
            {kind:"wrapped",id:"w-kind",at:2,proof:"given",raw:'<cross-session-message from-name="a1">일반</cross-session-message><agent-message from="a1">보고</agent-message>'},
            {kind:"wrapped",id:"w-relay",at:3,proof:"given",raw:'<relay from="coordinator"><cited author="uds:secret-99">인용 내용</cited><note>답변 내용</note></relay>'},
        ]});
        await t.page.locator(".talk-from").getByText("‘빌드’의 메시지").waitFor();
        const headers = await t.page.locator(".talk-told > .talk-from").allInnerTexts();
        assert.deepEqual(headers.map(h => h.trim()),["‘검색’의 메시지","‘빌드’의 메시지","‘a1’의 메시지","하위 에이전트 ‘a1’의 보고","총괄 대화의 메시지"]);
        const quote = t.page.locator(".talk-quote").first();
        await quote.getByText("인용 내용").waitFor();
        assert.equal(await quote.locator(".talk-from").count(),0,"raw uds: quoted sender must omit .talk-from header");
        assert.equal((await quote.innerText()).includes("uds:secret-99"),false,"raw uds: address must not leak into quoted block");
    },
};
