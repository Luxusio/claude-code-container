import { strict as assert } from "node:assert";

const session = id => ({id,project:"p",title:id,state:"running",source:"ccc",mode:"terminal",refs:{runtime:"claude"}});
const at = session => ({project:"p",session});
async function begin(t) {
    await t.state({projects:[{id:"p",name:"p",checkouts:[]}],sessions:[session("a"),session("b")]});
    await t.on("liveList",{answer:{screens:[{id:"1",kind:"web",title:"앱",address:"http://x"}]}});
    await t.panel("live",at("a"));
    await t.settle();
    return t.page.getByLabel("고칠 점 말하기");
}
/** Opens the screen, and answers what was typed into it. */
async function open(t) {
    await t.answer((await t.open("liveOpen")).number,{view:"v"});
    const read = await t.open("liveRead");
    await t.answer(read.number,{items:[{number:1,event:{type:"ready",kind:"web",width:1280,height:800,resize:false,inspect:false}}]});
    await t.settle();
}

export const parts = {
    async "the way to a container that has stopped leads to the one of the session"(t) {
        const own = {...session("a"),refs:{runtime:"claude",cwdRef:"tree",environment:"docker",profile:"work"}}, place = {project:"p",checkout:"tree",profile:"work"};
        const stopped = {failure:{code:"environment-not-ready",text:"준비되지 않았습니다."}}, way = t.page.getByRole("button",{name:"실행 환경 열기"});
        await t.state({projects:[{id:"p",name:"p",checkouts:[]}],sessions:[own]});
        await t.on("liveList",stopped);
        await t.panel("live",at("a"));
        await way.click();
        assert.deepEqual((await t.opened()).at(-1),["environments",place]);
    },
    async "an app that starts is there soon, and a container without web pages names the other way"(t) {
        await begin(t);
        await t.on("liveList",{answer:{screens:[],reason:"shared"}});
        await t.scope(at("b"));
        await t.page.getByText("그 주소를 이 컴퓨터의 브라우저에서 여세요").waitFor();
        await t.on("liveList",{answer:{screens:[{id:"x11",kind:"x11",title:"새 앱",address:""}]}});
        await t.page.locator(".live-name").getByText("새 앱").waitFor({timeout:6000});
    },
    async "what to change in the app stays with its session, also when an earlier message ends late"(t) {
        const words = await begin(t);
        await words.fill("단추를 키워 줘");
        await words.press("Enter");
        const sent = await t.open("messageSend");
        await t.scope(at("b"));
        await t.settle();
        assert.equal(await words.inputValue(),"");
        await words.fill("단추를 키워 줘");
        await t.answer(sent.number,{});
        await t.settle();
        assert.equal(await words.inputValue(),"단추를 키워 줘");
        assert.equal(await t.dirty(),true);
        await t.scope(at("a"));
        await t.settle();
        assert.equal(await words.inputValue(),"");
    },
    async "letters that need AltGr go to the app as text, without a key that stays down"(t) {
        await begin(t);
        await open(t);
        const press = (key,code,more = {}) => t.page.locator(".live-keys").evaluate((e,[key,code,altGraph]) => e.dispatchEvent(new KeyboardEvent("keydown",{key,code,ctrlKey:altGraph,altKey:altGraph,modifierAltGraph:altGraph,bubbles:true,cancelable:true})),[key,code,!!more.third]);
        await press("Control","ControlLeft");
        await press("AltGraph","AltRight",{third:true});
        await press("@","KeyQ",{third:true});
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "liveInput"));
        while ((await t.calls("liveInput")).some(c => c.open)) { await t.answer((await t.open("liveInput")).number,{}); await t.settle(); }
        const sent = (await t.calls("liveInput")).flatMap(c => c.params.requests);
        assert.deepEqual(sent.at(-1),{type:"text",text:"@"});
        const down = new Set();
        for (const s of sent) if (s.type === "key") down[s.down ? "add" : "delete"](s.key);
        assert.equal(down.size,0);
    },
    async "a question of the app is answered once, and with Enter where the answer is typed"(t) {
        await begin(t);
        await open(t);
        const sent = async () => (await t.calls("liveInput")).flatMap(c => c.params.requests);
        const ask = async (number,question) => t.answer((await t.open("liveRead")).number,{items:[{number,event:{type:"question",question}}]});
        await t.on("liveInput",{answer:{}});
        await ask(2,{kind:"confirm",message:"지울까요?",value:""});
        await t.page.getByRole("button",{name:"확인"}).dblclick();
        await t.settle();
        assert.equal((await sent()).length,1);
        await ask(3,{kind:"prompt",message:"이름은?",value:""});
        const text = t.page.getByLabel("답");
        await text.fill("가게");
        await text.evaluate(e => e.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",isComposing:true,bubbles:true,cancelable:true})));
        assert.equal((await sent()).length,1);
        await text.press("Enter");
        await t.settle();
        assert.deepEqual((await sent()).slice(1),[{type:"answer",accept:true,text:"가게"}]);
    },
    async "a long name of what was picked in the app stays in a narrow panel"(t) {
        await t.page.setViewportSize({width:380,height:500});
        await begin(t);
        await t.answer((await t.open("liveOpen")).number,{view:"v"});
        await t.on("liveInput",{answer:{}});
        await t.answer((await t.open("liveRead")).number,{items:[{number:1,event:{type:"ready",kind:"web",width:1280,height:800,resize:true,inspect:true}}]});
        await t.page.getByRole("button",{name:"화면에서 고칠 곳 고르기"}).click();
        await t.page.locator(".live-screen canvas").click({position:{x:20,y:20}});
        await t.answer((await t.open("liveRead")).number,{items:[{number:2,event:{type:"spot",id:1,spot:{role:"button",name:"긴이름".repeat(60),address:"http://x"}}}]});
        await t.page.getByText("긴이름긴이름").waitFor();
        const right = await t.page.getByRole("button",{name:"보내기"}).evaluate(e => e.getBoundingClientRect().right);
        assert.ok(right <= 380,String(right));
    },
    async "after a question of the app is answered the keyboard goes to the app again"(t) {
        await begin(t);
        await open(t);
        await t.answer((await t.open("liveRead")).number,{items:[{number:2,event:{type:"question",question:{kind:"confirm",message:"정말요?",value:""}}}]});
        await t.page.getByRole("button",{name:"확인"}).press("Enter");
        await t.answer((await t.open("liveRead")).number,{items:[{number:3,event:{type:"question",question:null}}]});
        await t.settle();
        assert.equal(await t.page.locator(".live-keys").evaluate(e => e === document.activeElement),true);
    },
    async "what was said in the app is confirmed once, also when the user has left"(t) {
        const words = await begin(t);
        await words.fill("단추를 키워 줘");
        await words.press("Enter");
        const sent = await t.open("messageSend");
        await t.scope(at("b"));
        await t.settle();
        await t.answer(sent.number,{});
        await t.settle();
        assert.equal((await t.said()).length,1);
    },
    async "a container that is too old leads to the one of the session"(t) {
        const own = {...session("a"),refs:{runtime:"claude",cwdRef:"tree",environment:"docker",profile:"work"}};
        await t.state({projects:[{id:"p",name:"p",checkouts:[]}],sessions:[own]});
        await t.on("liveList",{answer:{screens:[],reason:"older"}});
        await t.panel("live",at("a"));
        await t.page.getByRole("button",{name:"실행 환경 열기"}).click();
        assert.deepEqual((await t.opened()).at(-1),["environments",{project:"p",checkout:"tree",profile:"work"}]);
    },
    async "the keyboard stays in the panel when an app is opened again or goes"(t) {
        await begin(t);
        await open(t);
        const where = () => t.page.evaluate(() => document.activeElement.className);
        await t.answer((await t.open("liveRead")).number,{items:[{number:2,event:{type:"ended",reason:"taken"}}]});
        await t.page.getByRole("button",{name:"다시 열기"}).press("Enter");
        assert.equal(await where(),"live-ground");
        await open(t);
        await t.page.getByLabel("고칠 점 말하기").focus();
        await t.on("liveList",{answer:{screens:[],reason:"ended"}});
        await t.tell("session.ended",{project:"p",session:"a"});
        await t.page.getByText("세션이 끝났습니다").waitFor();
        assert.equal(await where(),"live-nothing");
    },
    async "a long text that is pasted into the app keeps its emoji, and an app that ended asks for no place in it"(t) {
        await begin(t);
        await open(t);
        await t.on("liveInput",{answer:{}});
        const text = "가".repeat(3999) + "😀" + "나".repeat(10);
        await t.page.locator(".live-keys").evaluate((e,text) => { e.value = text; e.dispatchEvent(new InputEvent("input",{bubbles:true})); },text);
        await t.settle();
        const sent = (await t.calls("liveInput")).flatMap(c => c.params.requests).map(r => r.text);
        assert.equal(sent.join(""),text);
        assert.ok(sent.every(part => part.isWellFormed()),"no half of a letter");
        await t.page.getByRole("button",{name:"화면에서 고칠 곳 고르기"}).click();
        await t.answer((await t.open("liveRead")).number,{items:[{number:2,event:{type:"ended",reason:"page-closed"}}]});
        await t.page.getByRole("button",{name:"다시 열기"}).waitFor();
        assert.equal(await t.page.getByLabel("고칠 점 말하기").getAttribute("placeholder"),"AI에게 고칠 점 말하기");
    },
    async "session switch while pending keeps focus in panel, ended clears overlays and inert, offline auto-recovers, and Ctrl+V / pointercancel / 0x0 rect stay safe (Batch 10A)"(t) {
        await begin(t);
        await open(t);
        // 1) Ctrl+V releases Control before text; stray mouse pointercancel sends no release; 0x0 rect returns {0,0}.
        await t.on("liveInput",{answer:{}});
        await t.page.locator(".live-keys").evaluate(e => {
            e.focus();
            e.dispatchEvent(new KeyboardEvent("keydown",{key:"Control",code:"ControlLeft",ctrlKey:true,bubbles:true,cancelable:true}));
            e.dispatchEvent(new KeyboardEvent("keydown",{key:"v",code:"KeyV",ctrlKey:true,bubbles:true,cancelable:true}));
        });
        await t.settle();
        const inputs1 = (await t.calls("liveInput")).flatMap(c => c.params.requests);
        assert.deepEqual(inputs1.at(-1),{type:"key",down:false,key:"Control"},"Ctrl+V releases held Control");
        const beforeCancel = inputs1.length;
        await t.page.locator(".live-screen").evaluate(e => {
            e.dispatchEvent(new PointerEvent("pointercancel",{pointerType:"mouse",pointerId:99,button:0,bubbles:true}));
        });
        await t.settle();
        const inputs2 = (await t.calls("liveInput")).flatMap(c => c.params.requests);
        assert.equal(inputs2.length,beforeCancel,"stray mouse pointercancel without capture sends nothing");
        // Zero-sized canvas rect clamps to {0,0} (never NaN).
        await t.page.locator(".live-screen").evaluate(e => {
            const c = e.querySelector("canvas");
            const orig = c.getBoundingClientRect.bind(c);
            c.getBoundingClientRect = () => ({left:0,top:0,right:0,bottom:0,width:0,height:0,x:0,y:0,toJSON(){return {};}});
            e.dispatchEvent(new PointerEvent("pointermove",{pointerType:"mouse",pointerId:1,clientX:10,clientY:10,bubbles:true}));
            c.getBoundingClientRect = orig;
        });
        await t.settle();
        const lastMove = (await t.calls("liveInput")).flatMap(c => c.params.requests).at(-1);
        assert.deepEqual(lastMove,{type:"move",x:0,y:0});

        // 2) Screen ended while question dialog is open rests focus on .live-ground (never action button 다시 열기), clears mark/chip/ready, keeps surface.inert=true.
        await t.answer((await t.open("liveRead")).number,{items:[{number:2,event:{type:"question",question:{kind:"confirm",message:"계속?",value:""}}}]});
        await t.page.getByRole("button",{name:"확인"}).waitFor();
        await t.answer((await t.open("liveRead")).number,{items:[{number:3,event:{type:"ended",reason:"page-closed"}}]});
        await t.page.getByRole("button",{name:"다시 열기"}).waitFor();
        assert.equal(await t.page.evaluate(() => document.activeElement?.className),"live-ground");
        assert.equal(await t.page.locator(".live-screen").evaluate(e => e.inert),true);

        // 3) Offline failure overlay auto-recovers when connection comes back online.
        await t.online(false);
        await t.on("liveOpen",{failure:{code:"offline",kind:"outside",text:"연결 끊김"}});
        await t.page.getByRole("button",{name:"다시 열기"}).click();
        await t.page.getByText("앱 화면을 열지 못했습니다.").waitFor();
        await t.on("liveOpen",{held:true});
        await t.on("liveRead",{held:true});
        await t.online(true);
        await open(t);
        await t.page.locator(".live-screen.ready").waitFor({timeout:6000});

        // 4) Switching session while liveList is pending moves focus inside panel (not BODY).
        await t.page.getByLabel("고칠 점 말하기").focus();
        await t.on("liveList",{held:true});
        await t.scope(at("b"));
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement !== document.body && document.querySelector(".panel-body")?.contains(document.activeElement) !== false),true);
    },
    async "live restores focus to ground on screen swap during question and isolates messageSend busy/intent per session (Step 4 P4A-6 & P4A-8)"(t) {
        // P4A-6: Swapping screens while a question dialog button is focused rests focus on .live-ground (never BODY).
        await begin(t);
        await open(t);
        await t.answer((await t.open("liveRead")).number,{items:[{number:2,event:{type:"question",question:{kind:"confirm",message:"계속할까요?",value:""}}}]});
        const okBtn = t.page.getByRole("button",{name:"확인"});
        await okBtn.waitFor();
        await okBtn.focus();
        await t.on("liveList",{answer:{screens:[{id:"2",kind:"web",title:"둘째 앱",address:"http://y"}]}});
        await t.on("liveOpen",{held:true});
        await t.tell("session.changed",{project:"p",session:"a"});
        await t.open("liveOpen");
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement?.className),"live-ground","screen swap while question is focused must rest focus on .live-ground");

        // P4A-8: Pending messageSend in session a must not block sending in session b, and each session gets its own requestId.
        const words = t.page.getByLabel("고칠 점 말하기");
        const sendBtn = t.page.locator(".live-send");
        await t.on("messageSend",{held:true});
        await words.fill("세션 A 메시지");
        await words.press("Enter");
        const sentA = await t.open("messageSend");
        assert.equal(await sendBtn.getAttribute("aria-busy"),"true");
        await t.scope(at("b"));
        await t.settle();
        assert.notEqual(await sendBtn.getAttribute("aria-busy"),"true","session b must not inherit session a busy state");
        await words.fill("세션 B 메시지");
        await words.press("Enter");
        const sentB = await t.open("messageSend",1);
        assert.equal(sentB.params.session,"b");
        assert.notEqual(sentA.params.requestId,sentB.params.requestId,"separate sessions must use distinct requestIds");
    },
    async "live hydrates reopened draft, clears across panel reopen via dropIf, and restores focus to ground on finish()/look() (Step 4 P5A-1, P5A-2, P5A-3)"(t) {
        await begin(t);
        await open(t);
        const words = t.page.getByLabel("고칠 점 말하기");
        const sendBtn = t.page.locator(".live-send");
        await t.on("messageSend",{held:true});
        await words.fill("재열림 초안");
        await words.press("Enter");
        const sent = await t.open("messageSend");
        await t.close();

        // Reopen live panel on same session a with resize:true -> must hydrate "재열림 초안" immediately and enable send!
        const openResizable = async () => {
            await t.answer((await t.open("liveOpen")).number,{view:"v"});
            const read = await t.open("liveRead");
            await t.answer(read.number,{items:[{number:1,event:{type:"ready",kind:"web",width:1280,height:800,resize:true,inspect:false}}]});
            await t.settle();
        };
        await t.on("liveOpen",{held:true});
        await t.on("liveRead",{held:true});
        await t.panel("live",at("a"));
        await openResizable();
        assert.equal(await words.inputValue(),"재열림 초안","reopened live panel must hydrate existing draft");
        assert.equal(await sendBtn.getAttribute("aria-disabled"),null,"reopened send button must be enabled for hydrated draft");

        // Resolve original send -> dropIf clears unchanged draft and disables send!
        await t.answer(sent.number,{});
        await t.settle();
        assert.equal(await words.inputValue(),"","resolved send must clear unchanged hydrated draft across reopen");
        assert.equal(await sendBtn.getAttribute("aria-disabled"),"true","send button must disable after draft clears");

        // Focus size button (컴퓨터) -> screen ends (finish()) -> hides size controls and rests focus on .live-ground (NOT BODY)!
        const compBtn = t.page.getByRole("button",{name:"컴퓨터"});
        await compBtn.focus();
        await t.answer((await t.open("liveRead")).number,{items:[{number:2,event:{type:"ended",reason:"page-closed"}}]});
        await t.page.getByRole("button",{name:"다시 열기"}).waitFor();
        assert.equal(await t.page.evaluate(() => document.activeElement?.className),"live-ground","ending screen while size button focused must rest focus on .live-ground");

        // Reopen, focus .live-keys -> swap screen sc1 -> sc2 (look()) -> rests focus on .live-ground!
        await t.page.getByRole("button",{name:"다시 열기"}).click();
        await openResizable();
        await t.page.locator(".live-keys").focus();
        await t.on("liveList",{answer:{screens:[{id:"2",kind:"web",title:"둘째 앱",address:"http://y"}]}});
        await t.on("liveOpen",{held:true});
        await t.tell("session.changed",{project:"p",session:"a"});
        await t.open("liveOpen");
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement?.className),"live-ground","screen swap while .live-keys focused must rest focus on .live-ground");
    },
    async "late messageSend keeps edited input, caret, and follow-up spot intact, and size/dimension changes clear stale spot (Step 4 P6A app #2 & #3)"(t) {
        const png1x1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
        await begin(t);
        await t.answer((await t.open("liveOpen")).number,{view:"v"});
        await t.on("liveInput",{answer:{}});
        await t.answer((await t.open("liveRead")).number,{items:[{number:1,event:{type:"ready",kind:"web",width:1280,height:800,resize:true,inspect:true}}]});
        await t.settle();
        const words = t.page.getByLabel("고칠 점 말하기");
        const chip = t.page.locator(".live-chip");
        await t.on("messageSend",{held:true});
        await words.fill("첫째 수정");
        await words.press("Enter");
        const sent = await t.open("messageSend");
        // While messageSend is in flight, user starts editing a follow-up message and picks a new spot, then places caret in the middle!
        await words.fill("둘째 수정 중");
        await t.page.getByRole("button",{name:"화면에서 고칠 곳 고르기"}).click();
        await t.page.locator(".live-screen canvas").click({position:{x:25,y:25}});
        await t.answer((await t.open("liveRead")).number,{items:[{number:2,event:{type:"spot",id:1,spot:{role:"button",name:"결제 버튼",address:"http://x"}}}]});
        await chip.getByText("결제 버튼").waitFor();
        await words.evaluate(el => { el.focus(); el.setSelectionRange(2,2); });
        // Now earlier messageSend resolves -> must NOT wipe edited words, caret, or follow-up spot!
        await t.answer(sent.number,{});
        await t.settle();
        assert.equal(await words.inputValue(),"둘째 수정 중","late messageSend must not overwrite edited follow-up text");
        assert.equal(await words.evaluate(el => el.selectionStart),2,"late messageSend must preserve caret position");
        assert.equal(await chip.isVisible(),true,"late messageSend must not clear newly picked follow-up spot");

        // P6A app #3: Switching 컴퓨터 -> 휴대폰 clears stale spot immediately!
        await t.page.getByRole("button",{name:"휴대폰"}).click();
        await t.settle();
        assert.equal(await chip.isHidden(),true,"switching viewport preset must clear stale spot");

        // Pick another spot, then server sends a frame with different dimensions -> clears stale spot via resized callback!
        await t.page.getByRole("button",{name:"화면에서 고칠 곳 고르기"}).click();
        await t.page.locator(".live-screen canvas").click({position:{x:20,y:20}});
        await t.answer((await t.open("liveRead")).number,{items:[{number:3,event:{type:"spot",id:2,spot:{role:"link",name:"홈 링크",address:"http://x"}}}]});
        await chip.getByText("홈 링크").waitFor();
        await t.answer((await t.open("liveRead")).number,{items:[{number:4,picture:{x:0,y:0,width:1,height:1,screen:{width:800,height:600},mime:"image/png",data:png1x1}}]});
        await t.settle();
        assert.equal(await chip.isHidden(),true,"canvas dimension change must clear stale spot");
    },
    async "leaving or closing live panel suppresses persistent toasts from failing liveClose and aborted liveOpen/liveInput (Step 4 P7A app #1)"(t) {
        // 1) Active view -> hold liveInput, fail liveClose offline, close panel -> fail held liveInput -> 0 failures/toasts!
        await begin(t);
        await t.answer((await t.open("liveOpen")).number,{view:"v1"});
        await t.on("liveInput",{held:true});
        await t.on("liveClose",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.answer((await t.open("liveRead")).number,{items:[{number:1,event:{type:"ready",kind:"web",width:1280,height:800,resize:true,inspect:false}}]});
        await t.settle();
        await t.page.getByRole("button",{name:"휴대폰"}).click();
        const inReq = await t.open("liveInput");
        await t.close();
        await t.fail(inReq.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.settle();
        assert.equal((await t.failures()).length,0,"failing liveClose and aborted liveInput after close must not emit persistent failure toasts");
        assert.equal(await t.page.locator(".ui-toast").count(),0,"no toast should appear after closing live panel");

        // 2) Pending liveOpen -> hide/close panel -> fail liveOpen -> 0 failures/toasts!
        await t.on("liveOpen",{held:true});
        await begin(t);
        const openReq = await t.open("liveOpen");
        await t.visible(false);
        await t.fail(openReq.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.settle();
        assert.equal((await t.failures()).length,0,"aborted liveOpen after hiding panel must not emit persistent failure toast");

        // 3) Active visible panel -> failing liveOpen STILL surfaces inline failure normally!
        await t.visible(true);
        const openReq2 = await t.open("liveOpen");
        await t.fail(openReq2.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.page.getByText("앱 화면을 열지 못했습니다.").waitFor();
        assert.equal((await t.failures()).length,1,"genuine active liveOpen failure must still report");
    },
    async "removing failed screen from liveList dismisses offline error toast (Pass 9 live #3)"(t) {
        await t.online(false);
        await t.on("liveOpen",{failure:{code:"offline",kind:"outside",text:"연결 끊김"}});
        await begin(t);
        await t.page.getByText("앱 화면을 열지 못했습니다.").waitFor();
        assert.equal(await t.page.locator(".ui-toast").count(),1,"offline liveOpen failure mounts an error toast");
        // Screen disappears from liveList while offline -> must call clearFailed() and dismiss the stale toast!
        await t.on("liveList",{answer:{screens:[]}});
        await t.tell("session.changed",{project:"p",session:"a"});
        await t.page.getByText("AI가 브라우저나 리눅스 앱을 켜면 여기에서 같은 화면을 보고 직접 누를 수 있습니다.").waitFor();
        assert.equal(await t.page.locator(".ui-toast:not(.leaving)").count(),0,"removing failed screen from liveList must dismiss stale offline toast");
        await t.page.locator(".ui-toast").waitFor({state:"detached"});
    },
    async "Pass 10 live: focus ring uses inset outline, narrow chip fits, question does not steal composer focus, and screen switch resets pointing mode (Pass 10 live #1-#3)"(t) {
        await t.page.setViewportSize({width:320,height:520});
        const words = await begin(t);
        await t.answer((await t.open("liveOpen")).number,{view:"v"});
        await t.on("liveInput",{answer:{}});
        await t.answer((await t.open("liveRead")).number,{items:[{number:1,event:{type:"ready",kind:"web",width:1280,height:800,resize:true,inspect:true}}]});
        await t.settle();

        // live #1: focus rings use inset outline (not clipped box-shadow), and picked chip stays within 320px without overflowing send button!
        await t.page.locator(".live-keys").focus();
        const canvasRing = await t.page.locator(".live-screen canvas").evaluate(el => {
            const cs = getComputedStyle(el);
            return {outlineStyle:cs.outlineStyle,outlineOffset:cs.outlineOffset,boxShadow:cs.boxShadow};
        });
        assert.equal(canvasRing.outlineStyle,"solid","focused .live-screen canvas must use solid outline");
        assert.equal(canvasRing.outlineOffset,"-2px","focused .live-screen canvas outline must be inset -2px");
        assert.equal(canvasRing.boxShadow,"none","focused .live-screen canvas must not rely on clipped box-shadow");

        await words.focus();
        const writeRing = await t.page.locator(".live-write>div").evaluate(el => {
            const cs = getComputedStyle(el);
            return {outlineStyle:cs.outlineStyle,outlineOffset:cs.outlineOffset,boxShadow:cs.boxShadow};
        });
        assert.equal(writeRing.outlineStyle,"solid","focused .live-write>div must use solid outline");
        assert.equal(writeRing.outlineOffset,"-2px","focused .live-write>div outline must be inset -2px");

        // live #2: incoming app question while typing in composer MUST NOT steal focus!
        await t.answer((await t.open("liveRead")).number,{items:[{number:2,event:{type:"question",question:{kind:"confirm",message:"계속할까요?",value:""}}}]});
        await t.page.getByRole("button",{name:"확인"}).waitFor();
        assert.equal(await words.evaluate(el => el === document.activeElement),true,"incoming app question must not steal focus from words composer");
        await t.answer((await t.open("liveRead")).number,{items:[{number:3,event:{type:"question",question:null}}]});
        await t.settle();

        // live #1 + #3: pick a long spot at 320px width, verify send button stays inside viewport, then re-enable pointing and swap screens -> pointing resets!
        const pointBtn = t.page.getByRole("button",{name:"화면에서 고칠 곳 고르기"});
        await pointBtn.click();
        await t.page.locator(".live-screen canvas").click({position:{x:20,y:20}});
        await t.answer((await t.open("liveRead")).number,{items:[{number:4,event:{type:"spot",id:1,spot:{role:"button",name:"아주긴버튼이름".repeat(20),address:"http://x"}}}]});
        await t.page.locator(".live-chip").waitFor();
        const sendRight = await t.page.locator(".live-send").evaluate(el => el.getBoundingClientRect().right);
        assert.ok(sendRight <= 320.5,"narrow 320px .live-chip must shrink so send button stays within viewport: " + sendRight);

        await pointBtn.click();
        assert.equal(await pointBtn.getAttribute("aria-pressed"),"true");
        await t.on("liveList",{answer:{screens:[{id:"2",kind:"web",title:"둘째 앱",address:"http://y"}]}});
        await t.on("liveOpen",{held:true});
        await t.tell("session.changed",{project:"p",session:"a"});
        await t.open("liveOpen");
        await t.settle();
        assert.equal(await pointBtn.getAttribute("aria-pressed"),"false","switching screens via look() must reset pointing mode");
    },
    async "Pass 11 live: losing pointer capture releases held mouse button once using tracked button and coordinates (Pass 11 live #3)"(t) {
        await begin(t);
        await open(t);
        await t.on("liveInput",{answer:{}});
        const screen = t.page.locator(".live-screen");
        await screen.evaluate(el => {
            const r = el.querySelector("canvas").getBoundingClientRect();
            const x1 = r.left + 10, y1 = r.top + 10, x2 = r.left + 40, y2 = r.top + 30;
            el.dispatchEvent(new PointerEvent("pointerdown",{pointerType:"mouse",pointerId:7,button:2,clientX:x1,clientY:y1,bubbles:true,cancelable:true}));
            el.dispatchEvent(new PointerEvent("pointermove",{pointerType:"mouse",pointerId:7,button:-1,clientX:x2,clientY:y2,bubbles:true}));
            // Simulate capture loss (e.g. surface.inert = true or Alt+Tab) BEFORE pointerup (note button: -1 and clientX/Y: 0 on lostpointercapture):
            el.dispatchEvent(new PointerEvent("lostpointercapture",{pointerType:"mouse",pointerId:7,button:-1,clientX:0,clientY:0,bubbles:true}));
            // Subsequent pointerup / pointercancel must NOT double-release!
            el.dispatchEvent(new PointerEvent("pointerup",{pointerType:"mouse",pointerId:7,button:2,clientX:x2,clientY:y2,bubbles:true}));
        });
        await t.settle();
        const reqs = (await t.calls("liveInput")).flatMap(c => c.params.requests);
        const presses = reqs.filter(r => r.type === "press");
        const moves = reqs.filter(r => r.type === "move");
        const releases = reqs.filter(r => r.type === "release");
        assert.equal(presses.length,1);
        assert.equal(presses[0].button,"right");
        assert.equal(releases.length,1,"lostpointercapture must send release exactly once");
        assert.equal(releases[0].button,"right","release must preserve held right button");
        assert.deepEqual({x:releases[0].x,y:releases[0].y},{x:moves.at(-1).x,y:moves.at(-1).y},"release must use last tracked pointermove coordinates");
    },
    async "Pass 13 live: Shift+Escape exits focused .live-keys trap cleanly to .live-ground without forwarding Escape remotely (Pass 13 live #2)"(t) {
        await begin(t);
        await open(t);
        await t.on("liveInput",{answer:{}});
        const keys = t.page.locator(".live-keys");
        await keys.focus();
        assert.equal(await keys.evaluate(e => e === document.activeElement),true);
        const before = (await t.calls("liveInput")).flatMap(c => c.params.requests).length;
        await t.page.keyboard.press("Shift+Escape");
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement?.className),"live-ground","Shift+Escape must move focus out of .live-keys to .live-ground");
        const after = (await t.calls("liveInput")).flatMap(c => c.params.requests).slice(before);
        assert.equal(after.some(r => r.type === "key" && r.key === "Escape"),false,"Shift+Escape must not forward Escape key to remote app");
    },
    async "Pass 14 live: hiding chip on resized/say restores focus off BODY, and narrow .live-ended/.live-question do not overflow or clip (Pass 14 live #1, #5, #6)"(t) {
        const words = await begin(t);
        await open(t);
        await t.on("liveInput",{answer:{}});
        await t.on("messageSend",{held:true});
        // Pick a spot -> focus "고른 곳 지우기" -> resized frame hides chip and restores focus to .live-write (NOT BODY)!
        await t.page.getByRole("button",{name:"화면에서 고칠 곳 고르기"}).click();
        await t.page.locator(".live-screen canvas").click({position:{x:20,y:20}});
        const clearChip = t.page.getByRole("button",{name:"고른 곳 지우기"});
        await clearChip.waitFor();
        await clearChip.focus();
        const png = await t.page.evaluate(() => {
            const c = document.createElement("canvas");
            c.width = 4;
            c.height = 4;
            return c.toDataURL("image/png").split(",")[1];
        });
        await t.answer((await t.open("liveRead")).number,{items:[{number:2,picture:{x:0,y:0,width:4,height:4,screen:{width:800,height:600},mime:"image/png",data:png}}]});
        await clearChip.waitFor({state:"hidden"});
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","resized hiding chip must not drop focus to BODY");

        // Pick again -> submit say() -> while in flight focus "고른 곳 지우기" -> say() finishes -> focus rests off BODY!
        await t.page.getByRole("button",{name:"화면에서 고칠 곳 고르기"}).click();
        await t.page.locator(".live-screen canvas").click({position:{x:20,y:20}});
        await words.fill("고쳐 줘");
        await t.page.getByRole("button",{name:"보내기"}).click();
        const sent = await t.open("messageSend");
        await clearChip.focus();
        await t.answer(sent.number,{});
        await clearChip.waitFor({state:"hidden"});
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","say() hiding chip must not drop focus to BODY");

        // #5 & #6: narrow 240px viewport: .live-question has no horizontal overflow and .live-ended has padding/center/overflow-auto!
        await t.page.setViewportSize({width:240,height:340});
        await t.answer((await t.open("liveRead")).number,{items:[{number:3,event:{type:"question",question:{kind:"confirm",message:"매우긴질문내용".repeat(12),value:""}}}]});
        await t.page.locator(".live-question").waitFor({state:"visible"});
        const qOverflow = await t.page.locator(".live-question").evaluate(el => el.scrollWidth > el.clientWidth + 1);
        assert.equal(qOverflow,false,".live-question must not overflow horizontally at 240px");
        await t.answer((await t.open("liveRead")).number,{items:[{number:4,event:{type:"ended",reason:"page-undrawn"}}]});
        await t.page.locator(".live-ended").waitFor({state:"visible"});
        const endedStyle = await t.page.locator(".live-ended").evaluate(el => {
            const s = getComputedStyle(el);
            return {pad:parseFloat(s.paddingLeft),align:s.textAlign,overflow:s.overflowY};
        });
        assert.ok(endedStyle.pad >= 12,".live-ended must have horizontal padding");
        assert.equal(endedStyle.align,"center");
        assert.equal(endedStyle.overflow,"auto");
    },
    async "Pass 15 live: focus recovers from .live-ended and collapsing screens select, and 240px chip wraps without horizontal overflow (Pass 15 live #1-#3)"(t) {
        await t.on("liveList",{answer:{screens:[{id:"1",kind:"web",title:"첫째 앱",address:"http://a"},{id:"2",kind:"web",title:"둘째 앱",address:"http://b"}]}});
        await t.on("liveOpen",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.state({projects:[{id:"p",name:"가게",checkouts:[]}],sessions:[{id:"a",project:"p",title:"s",state:"running",source:"ccc",refs:{runtime:"claude"}}]});
        await t.panel("live",{project:"p",session:"a"});
        // #1: focus "다시 열기" inside .live-ended -> online auto-recovery moves focus to .live-ground (NOT BODY)!
        const againBtn = t.page.locator(".live-ended").getByRole("button",{name:"다시 열기"});
        await againBtn.waitFor();
        await againBtn.focus();
        await t.on("liveOpen",{held:true});
        await t.online(true);
        await againBtn.waitFor({state:"hidden"});
        assert.equal(await t.page.evaluate(() => document.activeElement?.className),"live-ground","auto-recovery hiding .live-ended must move focus to .live-ground, not BODY");
        const op = await t.open("liveOpen");
        await t.answer(op.number,{view:"v"});
        const rd = await t.open("liveRead");
        await t.answer(rd.number,{items:[{number:1,event:{type:"ready",kind:"web",width:800,height:600,resize:true,inspect:true}}]});
        await t.on("liveRead",{held:true});
        await t.on("liveInput",{answer:{}});

        // #2: 2 screens -> open screens select popover -> shrink to 1 screen -> popover closes & focus lands on .live-name (NOT BODY)!
        const screensBtn = t.page.locator(".live-bar .ui-select");
        await screensBtn.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        await t.on("liveList",{answer:{screens:[{id:"1",kind:"web",title:"첫째 앱",address:"http://a"}]}});
        await t.tell("session.changed",{project:"p",session:"a"});
        await screensBtn.waitFor({state:"hidden"});
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"hiding screens select must close popover");
        assert.match(await t.page.evaluate(() => document.activeElement?.className ?? ""),/live-name/,"hiding focused screens select must move focus to .live-name, not BODY");

        // #3: narrow 240px viewport with visible .live-chip wraps cleanly without horizontal overflow!
        await t.page.setViewportSize({width:240,height:420});
        await t.page.getByRole("button",{name:"화면에서 고칠 곳 고르기"}).click();
        await t.page.locator(".live-screen canvas").click({position:{x:20,y:20}});
        await t.page.locator(".live-chip").waitFor({state:"visible"});
        const boxInfo = await t.page.locator(".live-write>div").evaluate(el => {
            const send = el.querySelector(".live-send").getBoundingClientRect();
            return {overflow:el.scrollWidth > el.clientWidth + 1,sendRight:send.right};
        });
        assert.equal(boxInfo.overflow,false,"240px .live-write>div with .live-chip must wrap without horizontal overflow");
        assert.ok(boxInfo.sendRight <= 240.5,"240px .live-send must stay within viewport: " + boxInfo.sendRight);
        await t.page.setViewportSize({width:1280,height:800});
    },
    async "Pass 16 live: refused inspect resolves cleanly and long escaped spot metadata stays within 8192-char messageSend limit (Pass 16 live #1 & #2)"(t) {
        const words = await begin(t);
        await t.answer((await t.open("liveOpen")).number,{view:"v"});
        await t.on("liveInput",{answer:{}});
        await t.on("messageSend",{answer:{}});
        await t.answer((await t.open("liveRead")).number,{items:[{number:1,event:{type:"ready",kind:"web",width:1280,height:800,resize:true,inspect:true}}]});
        await t.settle();

        // #1: refused inspect removes & resolves id:1 so a late/replayed spot for id:1 does NOT mutate the chip!
        const pointBtn = t.page.getByRole("button",{name:"화면에서 고칠 곳 고르기"});
        await pointBtn.click();
        await t.page.locator(".live-screen canvas").click({position:{x:20,y:20}});
        await t.answer((await t.open("liveRead")).number,{items:[{number:2,event:{type:"refused",request:"inspect",id:1,reason:"busy"}}]});
        await t.settle();
        await t.answer((await t.open("liveRead")).number,{items:[{number:3,event:{type:"spot",id:1,spot:{role:"button",name:"늦은 점",address:"http://x"}}}]});
        await t.settle();
        assert.equal(await t.page.locator(".live-chip").innerText().then(s => s.includes("늦은 점")),false,"refused inspect must resolve and drop id:1 so a late spot for id:1 cannot mutate chip");

        // #2: spot with role surrogate straddling 59/60 + control-char-heavy name/address (>9600 uncapped with 6000 typed chars) stays <= 8192 and well-formed UTF-16!
        await pointBtn.click();
        await t.page.locator(".live-screen canvas").click({position:{x:30,y:30}});
        const roleEdge = "r".repeat(59) + "😀";
        const controlHeavy = "\u0000".repeat(300);
        const emojiAddr = "https://example.com/" + "a".repeat(279) + "😀";
        await t.answer((await t.open("liveRead")).number,{items:[{number:4,event:{type:"spot",id:2,spot:{role:roleEdge,name:controlHeavy,address:emojiAddr}}}]});
        await t.page.locator(".live-chip").waitFor({state:"visible"});
        await words.fill("고쳐".repeat(3000));
        await t.page.locator(".live-send").click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "messageSend"));
        const sentText = (await t.calls("messageSend")).at(-1).params.text;
        assert.ok(sentText.length <= 8192,`sent live message must stay <= 8192 chars, got ${sentText.length}`);
        assert.equal(sentText.isWellFormed(),true,"truncated role/name/address metadata must not split UTF-16 surrogate pairs");
    },
    async "Pass 17 live: hiding panel closes screens select popover and picked chip sets and clears tooltip (Pass 17 live #6 & #7)"(t) {
        await t.on("liveList",{answer:{screens:[{id:"1",kind:"web",title:"첫째 앱",address:"http://a"},{id:"2",kind:"web",title:"둘째 앱",address:"http://b"}]}});
        await t.on("liveOpen",{answer:{view:"v"}});
        await t.on("liveRead",{held:true});
        await t.on("liveInput",{answer:{}});
        await t.state({projects:[{id:"p",name:"가게",checkouts:[]}],sessions:[{id:"a",project:"p",title:"s",state:"running",source:"ccc",refs:{runtime:"claude"}}]});
        await t.panel("live",{project:"p",session:"a"});
        await t.answer((await t.open("liveRead")).number,{items:[{number:1,event:{type:"ready",kind:"web",width:800,height:600,resize:true,inspect:true}}]});
        await t.settle();

        // #7: picked chip with named spot sets data-tip to full label and clears data-tip when chip is cleared!
        await t.page.getByRole("button",{name:"화면에서 고칠 곳 고르기"}).click();
        await t.page.locator(".live-screen canvas").click({position:{x:20,y:20}});
        await t.answer((await t.open("liveRead")).number,{items:[{number:2,event:{type:"spot",id:1,spot:{role:"button",name:"아주긴버튼이름테스트",address:"http://a"}}}]});
        const chipSpan = t.page.locator(".live-chip > span");
        await chipSpan.waitFor({state:"visible"});
        const tipBefore = await chipSpan.getAttribute("data-tip");
        assert.ok(tipBefore && tipBefore.includes("아주긴버튼이름테스트"),"picked chip with name must set data-tip: " + tipBefore);
        await t.page.getByRole("button",{name:"고른 곳 지우기"}).click();
        await t.page.locator(".live-chip").waitFor({state:"hidden"});
        assert.equal(await chipSpan.getAttribute("data-tip"),null,"clearing picked chip must remove data-tip");

        // #6: open screens select popover -> setVisible(false) closes popover and resets aria-expanded=false!
        const screensBtn = t.page.locator(".live-bar .ui-select");
        await screensBtn.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        assert.equal(await screensBtn.getAttribute("aria-expanded"),"true");
        await t.visible(false);
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"setVisible(false) must close live screens select popover");
        assert.equal(await screensBtn.getAttribute("aria-expanded"),"false","setVisible(false) must reset live screens select aria-expanded");
    },
    async "Pass 18 live: screens popover closes on option change and setScope, and hiding live-write restores focus to ground (Pass 18 live #7-#9)"(t) {
        const s1 = {id:"1",kind:"web",title:"첫째 앱",address:"http://a"};
        const s2 = {id:"2",kind:"web",title:"둘째 앱",address:"http://b"};
        const s3 = {id:"3",kind:"web",title:"셋째 앱",address:"http://c"};
        await t.on("liveList",{answer:{screens:[s1,s2]}});
        await t.on("liveOpen",{answer:{view:"v"}});
        await t.on("liveRead",{held:true});
        await t.on("liveInput",{answer:{}});
        await t.state({
            projects:[{id:"p",name:"가게",checkouts:[]}],
            sessions:[
                {id:"a",project:"p",title:"에이전트 A",state:"running",source:"ccc",refs:{runtime:"claude"}},
                {id:"b",project:"p",title:"에이전트 B",state:"running",source:"ccc",refs:{runtime:"claude"}},
            ],
        });
        await t.panel("live",{project:"p",session:"a"});
        await t.answer((await t.open("liveRead")).number,{items:[{number:1,event:{type:"ready",kind:"web",width:800,height:600,resize:true,inspect:true}}]});
        await t.settle();

        // #8: open screens popover -> options change [s1,s2] -> [s1,s3] (still >=2) closes stale popover & returns focus to screens button!
        const screensBtn = t.page.locator(".live-bar .ui-select");
        await screensBtn.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        await t.on("liveList",{answer:{screens:[s1,s3]}});
        await t.tell("session.changed",{project:"p",session:"a"});
        await t.page.locator(".ui-menu:popover-open").waitFor({state:"hidden"});
        assert.equal(await screensBtn.getAttribute("aria-expanded"),"false","changing live screens options while open must close stale popover");
        assert.equal(await screensBtn.evaluate(el => el === document.activeElement),true,"closing stale screens popover must return focus to screens button");

        // #7: reopen screens popover -> setScope to session b closes popover and keeps focus off BODY!
        await screensBtn.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        await t.scope({project:"p",session:"b"});
        await t.page.locator(".ui-menu:popover-open").waitFor({state:"hidden"});
        assert.equal(await screensBtn.getAttribute("aria-expanded"),"false","setScope must close open screens popover");
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","setScope closing focused screens menu must keep focus off BODY");
        await t.answer((await t.open("liveRead")).number,{items:[{number:1,event:{type:"ready",kind:"web",width:800,height:600,resize:true,inspect:true}}]});
        await t.settle();

        // #9: focus composer in .live-write -> session becomes non-agent shell -> .live-write hides and focus lands on .live-ground (not BODY)!
        const words = t.page.locator(".live-write textarea");
        await words.focus();
        await t.state({
            projects:[{id:"p",name:"가게",checkouts:[]}],
            sessions:[
                {id:"a",project:"p",title:"에이전트 A",state:"running",source:"ccc",refs:{runtime:"claude"}},
                {id:"b",project:"p",title:"셸 B",state:"running",source:"ccc",refs:{runtime:"shell"}},
            ],
        });
        await t.on("liveList",{answer:{screens:[s1,{id:"3",kind:"web",title:"셋째 앱 갱신",address:"http://c"}]}});
        await t.tell("session.changed",{project:"p",session:"b"});
        await t.page.locator(".live-write").waitFor({state:"hidden"});
        assert.match(await t.page.evaluate(() => document.activeElement?.className ?? ""),/live-ground/,"hiding focused .live-write must move focus to .live-ground, not BODY");
    },
    async "Pass 19 live: setScope hiding .live-ended via wanted===shown branch rests focus on .live-ground instead of BODY (Pass 19 #1)"(t) {
        await t.on("liveList",{answer:{screens:[{id:"1",kind:"web",title:"첫째 앱",address:"http://a"}]}});
        await t.on("liveOpen",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.state({
            projects:[{id:"p",name:"가게",checkouts:[]}],
            sessions:[
                {id:"a",project:"p",title:"에이전트 A",state:"running",source:"ccc",refs:{runtime:"claude"}},
                {id:"b",project:"p",title:"에이전트 B",state:"running",source:"ccc",refs:{runtime:"claude"}},
            ],
        });
        await t.panel("live",{project:"p",session:"a"});
        const againBtn = t.page.locator(".live-ended").getByRole("button",{name:"다시 열기"});
        await againBtn.waitFor();
        await againBtn.focus();
        assert.equal(await againBtn.evaluate(el => el === document.activeElement),true);
        await t.on("liveList",{held:true});
        await t.scope({project:"p",session:"b"});
        await againBtn.waitFor({state:"hidden"});
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","setScope hiding focused .live-ended must keep focus off BODY");
        // Resolving liveList with empty screens renders .live-empty and keeps focus inside panel root (still off BODY)!
        await t.answer((await t.open("liveList")).number,{screens:[]});
        await t.settle();
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","empty liveList after setScope must keep focus off BODY");
    },
    async "Pass 20 live: pressing action button in .live-nothing defers screen arrival so click succeeds and hides with focus off BODY (Pass 20 #1 & #2)"(t) {
        await t.on("liveList",{answer:{screens:[],reason:"older"}});
        await t.on("liveOpen",{answer:{view:"v"}});
        await t.on("liveRead",{held:true});
        await t.state({
            projects:[{id:"p",name:"가게",checkouts:[]}],
            sessions:[{id:"a",project:"p",title:"에이전트 A",state:"running",source:"ccc",refs:{runtime:"claude"}}],
        });
        await t.panel("live",{project:"p",session:"a"});
        const openEnvBtn = t.page.locator(".live-nothing").getByRole("button",{name:"실행 환경 열기"});
        await openEnvBtn.waitFor();
        await openEnvBtn.focus();
        const box = await openEnvBtn.boundingBox();
        await t.page.mouse.move(box.x + box.width / 2,box.y + box.height / 2);
        await t.page.mouse.down();

        // Screen arrives mid-press -> .live-nothing must stay visible until pointerup so the click completes!
        await t.on("liveList",{answer:{screens:[{id:"1",kind:"web",title:"첫째 앱",address:"http://a"}]}});
        await t.tell("session.changed",{project:"p",session:"a"});
        await t.settle();
        assert.equal(await openEnvBtn.isVisible(),true,"mid-press screen arrival must defer hiding .live-nothing");
        await t.page.mouse.up();
        await t.settle();
        assert.equal((await t.opened()).at(-1)?.[0],"environments","completing press on 실행 환경 열기 must open environments");
        // After mouseup flushes the deferred screen, .live-nothing hides and focus moves off BODY!
        await t.page.locator(".live-nothing").waitFor({state:"hidden"});
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","hiding focused .live-nothing must recover focus off BODY");
    },
    async "Pass 21 live: question dialog releases held pointer/keys and .live flex layout avoids extra bottom gap (Pass 21 #2, #3)"(t) {
        await begin(t);
        await open(t);
        const layout = await t.page.locator(".live").evaluate(el => {
            const cs = getComputedStyle(el);
            const gcs = getComputedStyle(el.querySelector(".live-ground"));
            return {display:cs.display,dir:cs.flexDirection,groundFlexGrow:gcs.flexGrow};
        });
        assert.deepEqual(layout,{display:"flex",dir:"column",groundFlexGrow:"1"},".live must use column flex layout with flex:1 ground");

        // Hold pointer & key down on the live screen, then a browser question arrives -> liveInput must receive release + keyup!
        await t.on("liveInput",{answer:{}});
        await t.page.locator(".live-screen").evaluate(el => {
            el.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,cancelable:true,button:0,pointerId:1,pointerType:"mouse",clientX:20,clientY:20}));
            el.querySelector(".live-keys").dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,cancelable:true,key:"Shift",code:"ShiftLeft"}));
        });
        const read2 = await t.open("liveRead");
        await t.answer(read2.number,{items:[{number:2,event:{type:"question",question:{kind:"confirm",message:"계속할까요?",value:""}}}]});
        await t.page.locator(".live-question").getByText("계속할까요?").waitFor();
        await t.settle();
        const inputs = (await t.calls("liveInput")).flatMap(c => c.params.requests ?? []);
        assert.ok(inputs.some(i => i.type === "release" && i.button === "left"),"opening question dialog must send pointer release for held button");
        assert.ok(inputs.some(i => i.type === "key" && i.down === false && i.key === "Shift"),"opening question dialog must send keyup for held key");
    },
    async "Pass 22 live: offOnline refreshes offline liveList immediately, 1->2 screen transition moves focus from .live-name to select, and .live-ended has role=status (Pass 22 #1-#3)"(t) {
        const s1 = {id:"1",kind:"web",title:"첫째 앱",address:"http://a"};
        const s2 = {id:"2",kind:"web",title:"둘째 앱",address:"http://b"};
        await t.state({projects:[{id:"p",name:"가게",checkouts:[]}],sessions:[session("a")]});
        await t.on("liveList",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.on("liveOpen",{answer:{view:"v"}});
        await t.on("liveRead",{held:true});
        await t.panel("live",at("a"));
        await t.page.locator(".ui-notice").waitFor();

        // Live #2: Switching online immediately refreshes failed offline liveList without waiting 15s!
        await t.on("liveList",{answer:{screens:[s1,s2]}});
        await t.online(true);
        const screensBtn = t.page.locator(".live-bar .ui-select");
        await screensBtn.waitFor({state:"visible",timeout:3000});

        // Live #1: Shrink 2 -> 1 while screensBtn is focused (focus lands on .live-name), then grow 1 -> 2 -> focus moves to screensBtn (NOT BODY)!
        await screensBtn.focus();
        await t.on("liveList",{answer:{screens:[s1]}});
        await t.tell("session.changed",{project:"p",session:"a"});
        const onlyName = t.page.locator(".live-name");
        await onlyName.waitFor({state:"visible"});
        assert.equal(await onlyName.evaluate(el => el === document.activeElement),true,"shrinking 2->1 should rest focus on .live-name");

        await t.on("liveList",{answer:{screens:[s1,s2]}});
        await t.tell("session.changed",{project:"p",session:"a"});
        await screensBtn.waitFor({state:"visible"});
        assert.equal(await screensBtn.evaluate(el => el === document.activeElement),true,"growing 1->2 while .live-name has focus must move focus to screens select, not BODY");

        // Live #3: .live-ended carries role="status" and shows reason text on ended event!
        const read1 = await t.open("liveRead");
        await t.answer(read1.number,{items:[{number:1,event:{type:"ended",reason:"closed"}}]});
        const endedEl = t.page.locator(".live-ended");
        await endedEl.waitFor({state:"visible"});
        assert.equal(await endedEl.getAttribute("role"),"status",".live-ended overlay must have role=status");
    },
    async "Pass 23 live: ready applies canvas dimensions before first picture, !agent hides .live-foot dead space, and Escape dismisses .live-question (Pass 23 #1-#3)"(t) {
        const sh = {...session("sh"),refs:{runtime:"shell"}};
        await t.state({projects:[{id:"p",name:"가게",checkouts:[]}],sessions:[sh,session("ag")]});
        await t.on("liveList",{answer:{screens:[{id:"1",kind:"web",title:"앱",address:"http://x"}]}});
        await t.on("liveOpen",{answer:{view:"v"}});
        await t.on("liveRead",{held:true});
        await t.on("liveInput",{answer:{}});
        await t.panel("live",at("sh"));
        const read1 = await t.open("liveRead");

        // Live #1: ready with 390x844 applies immediately to canvas.width/height before any picture arrives!
        await t.answer(read1.number,{items:[{number:1,event:{type:"ready",kind:"web",width:390,height:844,resize:true,inspect:false}}]});
        await t.page.locator(".live-screen.ready").waitFor();
        const dims = await t.page.locator(".live-screen canvas").evaluate(c => ({w:c.width,h:c.height,shape:c.style.getPropertyValue("--shape")}));
        assert.deepEqual(dims,{w:390,h:844,shape:"390/844"},"ready dimensions must resize canvas before first picture");
        const box = await t.page.locator(".live-screen canvas").boundingBox();
        await t.page.mouse.click(box.x + box.width / 2,box.y + box.height / 2);
        await t.settle();
        const press = (await t.calls("liveInput")).flatMap(c => c.params.requests ?? []).find(r => r.type === "press");
        assert.ok(press && Math.abs(press.x - 195) <= 10 && Math.abs(press.y - 422) <= 15,"click center must map to ~195,422, got " + JSON.stringify(press));

        // Live #2: Non-agent shell session hides .live-foot so bottom dead space stays ~14px (not 24px)!
        const gapInfo = await t.page.evaluate(() => {
            const live = document.querySelector(".live").getBoundingClientRect();
            const ground = document.querySelector(".live-ground").getBoundingClientRect();
            const foot = document.querySelector(".live-foot");
            return {footHidden:foot.hidden,footDisplay:getComputedStyle(foot).display,bottomGap:Math.round(live.bottom - ground.bottom)};
        });
        assert.equal(gapInfo.footHidden,true,".live-foot must be hidden for non-agent session");
        assert.equal(gapInfo.footDisplay,"none");
        assert.ok(gapInfo.bottomGap <= 16,`!agent bottom padding must be ~14px, got ${gapInfo.bottomGap}px`);

        // Live #3: Escape inside .live-question cancels confirm/prompt (ignoring IME) and acknowledges alert!
        const read2 = await t.open("liveRead");
        await t.answer(read2.number,{items:[{number:2,event:{type:"question",question:{kind:"confirm",message:"닫을까요?",value:""}}}]});
        await t.page.locator(".live-question").getByText("닫을까요?").waitFor();
        await t.page.locator(".live-question button").first().focus();
        await t.page.keyboard.press("Escape");
        await t.settle();
        const ansConfirm = (await t.calls("liveInput")).flatMap(c => c.params.requests ?? []).filter(r => r.type === "answer");
        assert.equal(ansConfirm.length,1);
        assert.equal(ansConfirm[0].accept,false,"Escape on confirm must send accept:false");

        const read3 = await t.open("liveRead");
        await t.answer(read3.number,{items:[{number:3,event:{type:"question",question:{kind:"alert",message:"알림!",value:""}}}]});
        await t.page.locator(".live-question").getByText("알림!").waitFor();
        await t.page.locator(".live-question button").first().focus();
        await t.page.keyboard.press("Escape");
        await t.settle();
        const ansAll = (await t.calls("liveInput")).flatMap(c => c.params.requests ?? []).filter(r => r.type === "answer");
        assert.equal(ansAll.length,2);
        assert.equal(ansAll[1].accept,true,"Escape on alert must send accept:true");
    },
    async "Pass 24 live: losing agent runtime clears pointing crosshair and orphaned mark so clicks reach app (Pass 24 #1)"(t) {
        const ag = session("a");
        const sh = {...ag,refs:{runtime:"shell"}};
        await t.state({projects:[{id:"p",name:"가게",checkouts:[]}],sessions:[ag]});
        await t.on("liveList",{answer:{screens:[{id:"1",kind:"web",title:"앱",address:"http://x"}]}});
        await t.on("liveOpen",{answer:{view:"v"}});
        await t.on("liveRead",{held:true});
        await t.on("liveInspect",{held:true});
        await t.on("liveInput",{answer:{}});
        await t.panel("live",at("a"));
        const read1 = await t.open("liveRead");
        await t.answer(read1.number,{items:[{number:1,event:{type:"ready",kind:"web",width:400,height:300,resize:true,inspect:true}}]});
        await t.page.locator(".live-screen.ready").waitFor();

        const pointBtn = t.page.getByRole("button",{name:"화면에서 고칠 곳 고르기"});
        await pointBtn.click();
        await t.page.locator(".live-screen.pointing").waitFor();
        const box = await t.page.locator(".live-screen canvas").boundingBox();
        await t.page.mouse.click(box.x + box.width / 2,box.y + box.height / 2);
        await t.page.locator(".live-mark").waitFor({state:"visible"});
        await pointBtn.click();
        await t.page.locator(".live-screen.pointing").waitFor();

        // Session runtime changes to shell -> pointing crosshair and mark must clear so canvas clicks reach app!
        await t.state({projects:[{id:"p",name:"가게",checkouts:[]}],sessions:[sh]});
        await t.on("liveList",{answer:{screens:[{id:"1",kind:"web",title:"앱",address:"http://x"},{id:"2",kind:"web",title:"앱2",address:"http://y"}]}});
        await t.tell("session.changed",{project:"p",session:"a"});
        await t.page.locator(".live-write").waitFor({state:"hidden"});
        await t.settle();
        assert.equal(await t.page.locator(".live-screen.pointing").count(),0,".pointing class must clear when session ceases to be an agent");
        assert.equal(await t.page.locator(".live-mark").isVisible(),false,".live-mark must hide when session ceases to be an agent");
        const inputsBefore = (await t.calls("liveInput")).length;
        await t.page.mouse.click(box.x + box.width / 2,box.y + box.height / 2);
        await t.settle();
        assert.ok((await t.calls("liveInput")).length > inputsBefore,"clicking canvas after !agent must send liveInput instead of intercepting");
        assert.equal(await t.page.locator(".live-mark").isVisible(),false,"canvas click after !agent must not re-show .live-mark");
    },
    async "Pass 25 live: late messageSend keeps picked spot when user edited follow-up draft against same spot (Pass 25 #1)"(t) {
        await t.state({projects:[{id:"p",name:"가게",checkouts:[]}],sessions:[session("a")]});
        await t.on("liveList",{answer:{screens:[{id:"1",kind:"web",title:"앱",address:"http://x"}]}});
        await t.on("liveOpen",{answer:{view:"v"}});
        await t.on("liveRead",{held:true});
        await t.on("liveInput",{answer:{}});
        await t.on("messageSend",{held:true});
        await t.panel("live",at("a"));
        await t.answer((await t.open("liveRead")).number,{items:[{number:1,event:{type:"ready",kind:"web",width:400,height:300,resize:true,inspect:true}}]});
        await t.page.locator(".live-screen.ready").waitFor();

        await t.page.getByRole("button",{name:"화면에서 고칠 곳 고르기"}).click();
        const box = await t.page.locator(".live-screen canvas").boundingBox();
        await t.page.mouse.click(box.x + box.width / 2,box.y + box.height / 2);
        await t.page.locator(".live-chip").waitFor({state:"visible"});

        const words = t.page.locator(".live-write textarea");
        await words.fill("첫째 수정");
        await t.page.getByRole("button",{name:"보내기"}).click();
        const send1 = await t.open("messageSend");
        await words.fill("색도 바꿔 줘");
        await t.answer(send1.number,{});
        await t.settle();
        assert.equal(await words.inputValue(),"색도 바꿔 줘");
        assert.equal(await t.page.locator(".live-chip").isVisible(),true,"follow-up draft against same spot must keep .live-chip visible");
        assert.equal(await t.page.locator(".live-mark").isVisible(),true,"follow-up draft against same spot must keep .live-mark visible");
    },
};
