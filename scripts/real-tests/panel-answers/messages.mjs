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
        assert.equal((await t.named())[0],"‘메시지’:");
    },
    async "what CCC wrote for the agent says why it is not in the language of the user"(t) {
        await begin(t);
        const message = (id,from,text) => ({id,from,to:"a",state:"received",at:1,text});
        await t.on("messageList",{answer:{...view("a"),messages:[message("1","ccc","The thread is done."),message("2","operator","안녕"),message("ended:3","ccc","It ended.")]}});
        await t.tell("message.changed",{project:"p"});
        const said = t.page.getByText("AI가 읽는 글이라 영어로 씁니다.");
        await said.waitFor();
        assert.equal(await said.count(),1);
    },
    async "a click on a child counts while the list changes, and the focus goes to no other action of it"(t) {
        const {turn} = await begin(t), child = (id,phase,title = id) => ({...session(id),title,agent:{phase,job:true}});
        const list = async next => { await t.state({sessions:[session("a"),next]}); await t.page.evaluate(() => { globalThis.t.changed(); }); await t.settle(); };
        await t.state({sessions:[session("a"),child("c","running")]});
        await t.on("messageList",{answer:{...view("a"),others:[{id:"c",receives:true,linked:false,relation:"child"}]}});
        await turn("b");
        await turn("a");
        await t.page.locator("summary",{hasText:"자식 세션"}).click();
        const open = t.page.getByRole("button",{name:"c 열기",exact:true}), {x,y,width,height} = await open.boundingBox();
        await t.page.mouse.move(x + width / 2,y + height / 2);
        await t.page.mouse.down();
        await list(child("c","running","다른 이름"));
        await t.page.mouse.up();
        await t.settle();
        assert.deepEqual((await t.opened()).at(-1),["select",{project:"p",session:"c"}]);
        await t.page.getByText("다른 이름").first().waitFor();
        await t.page.getByRole("button",{name:"다른 이름 취소",exact:true}).focus();
        await list(child("c","completed"));
        assert.equal(await t.page.evaluate(() => document.activeElement.className),"msgs-list");
    },
    async "keeps open peer dropdown intact on background updates and respects declined child cancel confirm (Batch 10A)"(t) {
        const {turn} = await begin(t);
        const child = {id:"c",project:"p",title:"자식",state:"running",source:"ccc",mode:"terminal",refs:{runtime:"claude"},agent:{phase:"running",job:true}};
        await t.state({sessions:[session("a"),session("b"),child]});
        await t.on("messageList",{answer:{...view("a"),others:[{id:"b",receives:true,linked:false},{id:"c",receives:true,linked:false,relation:"child"}]}});
        await turn("b");
        await turn("a");

        // 1) Open peer dropdown stays intact when message.changed arrives.
        await t.page.locator("summary",{hasText:"메시지 연결"}).click();
        const peer = t.page.getByRole("combobox",{name:"연결할 세션"});
        await peer.click();
        await t.page.getByRole("option",{name:"b"}).waitFor();
        await t.on("messageList",{answer:{...view("a"),others:[{id:"c",receives:true,linked:false,relation:"child"}]}});
        await t.tell("message.changed",{project:"p"});
        await t.settle();
        assert.equal(await t.page.getByRole("option",{name:"b"}).isVisible(),true,"open peer dropdown must stay intact");
        await t.page.keyboard.press("Escape");

        // 2) Declining child cancel confirm never sends delegateCancel.
        await t.agrees(false);
        await t.page.locator("summary",{hasText:"자식 세션"}).click();
        await t.page.getByRole("button",{name:"자식 취소",exact:true}).click();
        await t.settle();
        assert.equal((await t.calls("delegateCancel")).length,0);
    },
    async "project messages hides empty-talk notice while threadRead is loading or failed, and shows it once resolved empty (Step 4 P6A sessions #1)"(t) {
        await t.state({projects:[{id:"p",name:"p",checkouts:[]}],sessions:[]});
        await t.on("threadRead",{held:true});
        await t.panel("messages",{project:"p"});
        const req1 = await t.open("threadRead");
        await t.settle();
        assert.equal(await t.page.getByText("아직 열린 대화가 없습니다.").count(),0,"must not claim no open talk while threadRead is loading");
        await t.on("threadRead",{held:true});
        await t.fail(req1.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.settle();
        assert.equal(await t.page.getByText("아직 열린 대화가 없습니다.").count(),0,"must not claim no open talk when threadRead failed");
        await t.page.getByRole("button",{name:"다시 시도"}).click();
        const req2 = await t.open("threadRead");
        await t.answer(req2.number,{threads:[],turns:0,stopped:false,most:3,decisions:[]});
        await t.page.getByText("아직 열린 대화가 없습니다.").waitFor();
    },
    async "project overview messages act() stays inline without away toast and passes check on failure (Step 4 P7A sessions #1)"(t) {
        await t.state({projects:[{id:"p",name:"가게",checkouts:[]}],sessions:[session("a")]});
        await t.on("threadRead",{answer:{main:{session:"a"},threads:[],turns:0,stopped:false,most:3,decisions:[]}});
        await t.on("messageList",{answer:view("a")});
        await t.on("messageSend",{answer:{}});
        await t.panel("messages",{project:"p"});
        await t.settle();
        const box = t.page.getByLabel("보낼 메시지");
        await box.fill("개요에서 보낸 글");
        await t.page.getByRole("button",{name:"보내기"}).click();
        await t.settle();
        assert.equal((await t.said()).length,0,"sending on project overview while visible must not fire unsolicited away toast");

        await t.on("messageSend",{failure:{code:"unconfirmed",kind:"unsure",text:"확인 불가"}});
        await box.fill("실패 테스트");
        await t.page.getByRole("button",{name:"보내기"}).click();
        await t.settle();
        assert.equal((await t.named()).at(-1),"‘메시지’:","failure on project overview must stay in act() catch rather than createChange away toast");
    },
    async "peer resets across session switches with identical candidates and child/link buttons preserve aria-busy across redraws (Pass 9 sessions #1 & #3)"(t) {
        const {turn} = await begin(t);
        const child = (title = "자식") => ({...session("c"),title,agent:{phase:"running",job:true}});
        const doneChild = (title = "완료 자식") => ({...session("d"),title,agent:{phase:"completed",job:true}});
        await t.state({sessions:[session("a"),session("b"),session("x"),child(),doneChild()]});
        const listOf = id => ({
            ...view(id),
            others:[
                {id:"x",receives:true,linked:false},
                {id:"b",receives:true,linked:true},
                {id:"c",receives:true,linked:false,relation:"child"},
                {id:"d",receives:true,linked:false,relation:"child"},
            ],
        });
        await t.on("messageList",{answer:"=>(" + JSON.stringify(listOf("a")).replace('"id":"a"','"id":asked.session') + ")"});
        await turn("b");
        await turn("a");

        // sessions #1: select peer x on session a, switch to session b with identical candidates -> peer resets to "" and connect disables!
        await t.page.locator("summary",{hasText:"메시지 연결"}).click();
        const peer = t.page.getByRole("combobox",{name:"연결할 세션"});
        await peer.click();
        await t.page.getByRole("option",{name:"x"}).click();
        assert.equal(await peer.evaluate(e => e.value),"x");
        assert.equal(await t.page.getByRole("button",{name:"연결",exact:true}).getAttribute("aria-disabled"),null);
        await turn("b");
        assert.equal(await peer.evaluate(e => e.value),"","switching to session b with identical candidates must clear stale peer selection");
        assert.equal(await t.page.getByRole("button",{name:"연결",exact:true}).getAttribute("aria-disabled"),"true","connect button must be disabled after peer reset");
        await turn("a");

        // sessions #3: pending delegateResult keeps aria-busy ONLY on 결과 (not sibling 열기), isolates by session id across identical children, and pending messageLink unlink sets aria-busy on both 해제 and 취소!
        await t.page.locator("summary",{hasText:"자식 세션"}).click();
        await t.on("delegateResult",{held:true});
        const resultBtn = t.page.getByRole("button",{name:"완료 자식 결과",exact:true});
        await resultBtn.click();
        const resCall = await t.open("delegateResult");
        assert.equal(await resultBtn.getAttribute("aria-busy"),"true");
        assert.equal(await resultBtn.getAttribute("data-key"),"result:a:d");
        const doneOpenBtn = t.page.locator(".msgs-item",{hasText:"완료 자식"}).getByRole("button",{name:"완료 자식 열기",exact:true});
        assert.equal(await doneOpenBtn.getAttribute("aria-busy"),null,"sibling 열기 button must not inherit aria-busy from 결과");
        // Redraw children list by renaming child while delegateResult is in flight:
        await t.state({sessions:[session("a"),session("b"),session("x"),child("바뀐 자식"),doneChild("바뀐 완료 자식")]});
        await t.page.evaluate(() => { globalThis.t.changed(); });
        await t.settle();
        assert.equal(await t.page.getByRole("button",{name:"바뀐 완료 자식 결과",exact:true}).getAttribute("aria-busy"),"true","result button must keep aria-busy across children list redraw");
        assert.equal(await t.page.locator(".msgs-item",{hasText:"바뀐 완료 자식"}).getByRole("button",{name:"바뀐 완료 자식 열기",exact:true}).getAttribute("aria-busy"),null,"sibling 열기 button stays non-busy after redraw");
        // Switch to session b with identical children rows -> dedup key includes session id so session b's 결과 has fresh data-key and is NOT busy!
        await turn("b");
        assert.equal(await t.page.getByRole("button",{name:"바뀐 완료 자식 결과",exact:true}).getAttribute("data-key"),"result:b:d","switching sessions with identical children must re-render session-scoped data-key");
        assert.equal(await t.page.getByRole("button",{name:"바뀐 완료 자식 결과",exact:true}).getAttribute("aria-busy"),null,"session b's 결과 must not inherit session a's busy state");
        await turn("a");
        assert.equal(await t.page.getByRole("button",{name:"바뀐 완료 자식 결과",exact:true}).getAttribute("aria-busy"),"true");
        await t.answer(resCall.number,{result:"끝"});
        await t.settle();
        assert.equal(await t.page.getByRole("button",{name:"바뀐 완료 자식 결과",exact:true}).getAttribute("aria-busy"),null);

        await t.on("messageLink",{held:true});
        const unlinkBtn = t.page.getByRole("button",{name:"b 연결 해제",exact:true});
        const cancelBtn = t.page.getByRole("button",{name:"바뀐 자식 취소",exact:true});
        await unlinkBtn.click();
        const unlinkCall = await t.open("messageLink");
        assert.equal(await unlinkBtn.getAttribute("aria-busy"),"true","해제 button must show aria-busy while messageLink is pending");
        assert.equal(await cancelBtn.getAttribute("aria-busy"),"true","취소 button must also reflect working busy state");
        await t.answer(unlinkCall.number,{});
        await t.settle();
        assert.equal(await cancelBtn.getAttribute("aria-busy"),null);
    },
    async "Pass 12 messages: peer select flushes deferred options on Escape close, summaries include whitespace separator, and row actions carry distinct labels (Pass 12 sessions #1-#3)"(t) {
        const {turn} = await begin(t);
        const child = {id:"c",project:"p",title:"알파 자식",state:"running",source:"ccc",mode:"terminal",refs:{runtime:"claude"},agent:{phase:"running",job:true}};
        await t.state({sessions:[session("a"),session("b"),session("d"),child]});
        await t.on("messageList",{answer:{...view("a"),others:[{id:"b",receives:true,linked:false},{id:"c",receives:true,linked:false,relation:"child"}]}});
        await turn("b");
        await turn("a");

        // #3: summary AccName has whitespace separator between section name and note:
        const childSummary = await t.page.locator("summary",{hasText:"자식 세션"}).textContent();
        assert.match(childSummary,/^자식 세션 1개/,"summary text must separate title and note with a space");

        // #2: per-row action buttons have distinct aria-label naming target session:
        await t.page.locator("summary",{hasText:"자식 세션"}).click();
        await t.page.getByRole("button",{name:"알파 자식 열기",exact:true}).waitFor();
        await t.page.getByRole("button",{name:"알파 자식 취소",exact:true}).waitFor();

        // #1: open peer dropdown, receive message.changed adding "d" and removing "b", press Escape -> reopening immediately shows "d" (NOT stale "b")!
        await t.page.locator("summary",{hasText:"메시지 연결"}).click();
        const peer = t.page.getByRole("combobox",{name:"연결할 세션"});
        await peer.click();
        await t.page.getByRole("option",{name:"b"}).waitFor();
        const beforeList = (await t.calls("messageList")).length;
        await t.on("messageList",{answer:{...view("a"),others:[{id:"d",receives:true,linked:false},{id:"c",receives:true,linked:false,relation:"child"}]}});
        await t.tell("message.changed",{project:"p"});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "messageList" && !c.open).length > n,beforeList);
        await t.settle();
        assert.equal(await t.page.getByRole("option",{name:"b"}).isVisible(),true,"open dropdown stays intact during update");
        await t.page.keyboard.press("Escape");
        await t.page.locator(".ui-menu:popover-open").waitFor({state:"detached"});
        await t.settle();
        // Immediately reopen WITHOUT blurring peer -> onclose already flushed "d" and dropped "b"!
        await peer.click();
        await t.page.getByRole("option",{name:"d"}).waitFor();
        assert.equal(await t.page.getByRole("option",{name:"b"}).count(),0,"stale option b must be flushed on popover close");
    },
    async "Pass 13 messages: hiding compose, linkForm, permitForm, or panel closes open peer popover and restores focus instead of dropping to BODY (Pass 13 sessions #1 & #2)"(t) {
        const {turn} = await begin(t);
        await t.state({sessions:[session("a"),session("b")]});
        await t.on("messageList",{answer:{...view("a"),others:[{id:"b",receives:true,linked:false}]}});
        await turn("b");
        await turn("a");

        // 1) Open peer dropdown while focused inside it, then session stops receiving -> popover closes cleanly and focus does NOT drop to BODY!
        await t.page.locator("summary",{hasText:"메시지 연결"}).click();
        const peer = t.page.getByRole("combobox",{name:"연결할 세션"});
        await peer.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        await t.on("messageList",{answer:{...view("a"),session:{...view("a").session,receives:false},others:[{id:"b",receives:true,linked:false}]}});
        await t.tell("message.changed",{project:"p"});
        await t.page.locator(".ui-menu:popover-open").waitFor({state:"detached"});
        await t.settle();
        assert.equal(await t.page.locator('.msgs button.ui-select[aria-label="연결할 세션"]').getAttribute("aria-expanded"),"false","closing peer popover must reset aria-expanded");
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","hiding linkForm must not drop focus to BODY");

        // 2) Focus compose textarea, then session stops receiving -> focus rests on channel note (not BODY)!
        await t.on("messageList",{answer:{...view("a"),others:[{id:"b",receives:true,linked:false}]}});
        await t.tell("message.changed",{project:"p"});
        const box = t.page.getByLabel("보낼 메시지");
        await box.waitFor();
        await box.focus();
        await t.on("messageList",{answer:{...view("a"),session:{...view("a").session,receives:false},others:[{id:"b",receives:true,linked:false}]}});
        await t.tell("message.changed",{project:"p"});
        await box.waitFor({state:"hidden"});
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","hiding compose must not drop focus to BODY");

        // 3) Focus inside permitForm, then delegates turns false -> focus moves to permitNote (not BODY)!
        await t.page.locator("summary",{hasText:"만들기 권한"}).click();
        const allowBox = t.page.getByLabel("다른 세션을 만들 수 있음");
        await allowBox.waitFor();
        await allowBox.focus();
        await t.on("messageList",{answer:{...view("a"),session:{...view("a").session,delegates:false},others:[]}});
        await t.tell("message.changed",{project:"p"});
        await allowBox.waitFor({state:"hidden"});
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","hiding permitForm must not drop focus to BODY");

        // 4) Switch away from existing session so showBelow(noSession) hides content while focused inside it -> focus lands on noSession (not BODY)!
        await t.on("messageList",{answer:{...view("a"),others:[]}});
        await t.tell("message.changed",{project:"p"});
        await box.waitFor();
        await box.focus();
        await t.state({sessions:[]});
        await t.page.evaluate(() => { globalThis.t.changed(); });
        await t.settle();
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","showBelow(noSession) must not drop focus to BODY");
    },
    async "Pass 14 messages: delegatePermit keeps committed values when post-write messageList refresh fails (reduced:false and reduced:true) (Pass 14 messages #16)"(t) {
        await begin(t);
        await t.page.getByText("만들기 권한").click();
        const depth = t.page.getByLabel("아래로");
        await depth.fill("3");
        await t.on("delegatePermit",{answer:{reduced:false}});
        await t.on("messageList",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.page.getByRole("button",{name:"권한 저장"}).click();
        await t.settle();
        assert.equal(await depth.inputValue(),"3","reduced:false save must keep committed value via conversation.know even when post-write refresh fails");
        assert.equal(await t.dirty(),false);

        // Now test reduced:true + post-write messageList failure -> must NOT revert to stale pre-save value, then syncs clamped value once refresh succeeds!
        const count = t.page.getByLabel("동시에");
        await count.fill("7");
        await t.on("delegatePermit",{answer:{reduced:true}});
        await t.page.getByRole("button",{name:"권한 저장"}).click();
        await t.settle();
        assert.equal(await count.inputValue(),"7","reduced:true save must not snap back to stale pre-save value when refresh fails");
        assert.equal(await t.dirty(),false);
        await t.on("messageList",{answer:{...view("a"),session:{...view("a").session,create:{...create,depth:3,children:4}}}});
        await t.tell("delegate.changed",{project:"p"});
        await t.page.waitForFunction(() => document.querySelector('input[type="number"][max="8"]')?.value === "4");
    },
    async "Pass 15 messages: delegatePermit resolving reduced:true after panel dispose causes zero errors and zero stale announcements (Pass 15 messages #1)"(t) {
        await begin(t);
        await t.page.getByText("만들기 권한").click();
        await t.page.getByLabel("아래로").fill("3");
        await t.on("delegatePermit",{held:true});
        await t.page.getByRole("button",{name:"권한 저장"}).click();
        const call = await t.open("delegatePermit");
        const saidBefore = (await t.said()).length;
        await t.close();
        await t.answer(call.number,{reduced:true});
        await t.settle();
        // app.change intentionally reports 1 unseen completion notice (told=true); disposed panel must NOT emit a duplicate app.say or throw any error!
        assert.ok((await t.said()).length <= saidBefore + 1,"disposed panel must not emit duplicate app.say when delegatePermit resolves: " + JSON.stringify(await t.said()));
        assert.equal((await t.failures()).length,0,"disposed panel must produce zero errors when delegatePermit resolves");
    },
    async "Pass 17 messages: trims 8192-char message/task on send, closes all select popovers on hide, and makes .msgs-body keyboard focusable (Pass 17 messages #18, #20, #21)"(t) {
        const {message,send} = await begin(t);
        const child = {id:"c",project:"p",title:"완료 자식",state:"exited",source:"ccc",mode:"job",refs:{runtime:"codex"},agent:{phase:"completed",job:true}};
        await t.state({sessions:[session("a"),session("b"),child]});
        await t.on("messageList",{answer:{...view("a"),others:[{id:"c",receives:false,linked:false,relation:"child"}],messages:[{id:"m1",from:"operator",to:"a",state:"received",at:1,text:"메시지 본문"}]}});
        await t.on("delegateResult",{answer:{result:"자식 결과 본문"}});
        await t.tell("message.changed",{project:"p"});
        await t.settle();

        // #21: both message and child result .msgs-body elements carry tabIndex=0 and accept keyboard focus!
        await t.page.locator("summary",{hasText:"자식 세션"}).click();
        await t.page.getByRole("button",{name:"완료 자식 결과",exact:true}).click();
        await t.page.getByText("자식 결과 본문").waitFor();
        const bodyChecks = await t.page.locator(".msgs-body").evaluateAll(els => els.map(el => {
            el.focus();
            return {tabIndex:el.tabIndex,focused:document.activeElement === el};
        }));
        assert.deepEqual(bodyChecks,[{tabIndex:0,focused:true},{tabIndex:0,focused:true}],"all .msgs-body elements must have tabIndex=0 and accept keyboard focus");

        // #18: whitespace-padded 8192-char message & task send trimmed exact 8192 chars and clear textareas!
        const exactMax = "x".repeat(8192);
        await t.on("messageSend",{answer:{}});
        await t.on("delegateStart",{answer:{}});
        await message.fill("  " + exactMax + "\n");
        assert.equal(await send.getAttribute("aria-disabled"),null,"padded 8192-char message must be sendable");
        await send.click();
        await t.settle();
        assert.equal((await t.calls("messageSend")).at(-1).params.text,exactMax,"messageSend must send trimmed text");
        assert.equal(await message.inputValue(),"","message textarea must clear after sending padded text");

        const taskBox = t.page.getByLabel("자식 세션이 할 일");
        const startBtn = t.page.getByRole("button",{name:"자식 만들기",exact:true});
        await taskBox.fill("  " + exactMax + "  ");
        assert.equal(await startBtn.getAttribute("aria-disabled"),null,"padded 8192-char task must be sendable");
        await startBtn.click();
        await t.settle();
        assert.equal((await t.calls("delegateStart")).at(-1).params.task,exactMax,"delegateStart must send trimmed task");
        assert.equal(await taskBox.inputValue(),"","task textarea must clear after starting child with padded text");

        // #20: hiding panel closes open runtime select popover cleanly!
        const runtimeSelect = t.page.getByRole("combobox",{name:"도구"});
        await runtimeSelect.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        await t.visible(false);
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"hiding messages panel must close open runtime select popover");
        assert.equal(await runtimeSelect.getAttribute("aria-expanded"),"false","hiding messages panel must reset aria-expanded");
    },
};
