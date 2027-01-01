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
    async "the focus stays in the conversation when a question there is answered"(t) {
        const {news} = await begin(t,read([thread("a",{state:"waiting",runs:true,session:"s",asks:[{id:"q",tool:"Bash",about:{command:"ls"}}]})])), main = t.page.locator(".thread-main");
        await t.on("talkAnswer",{answer:null});
        await main.getByRole("button",{name:"허락",exact:true}).press("Enter");
        await news(read([thread("a",{runs:true,session:"s"})]));
        await main.getByRole("button",{name:"허락",exact:true}).waitFor({state:"detached"});
        assert.equal(await main.getByRole("log").evaluate(e => e === document.activeElement),true);
    },
    async "a conversation that is open elsewhere and could not be read does not ask for words"(t) {
        const {open,beside} = await begin(t,read([thread("b",{open:true})]));
        await t.on("threadTalk",{answer:{entries:[],readable:false}});
        await open("b");
        await beside.getByText("이 대화의 기록을 읽지 못했습니다.").waitFor();
        assert.equal(await beside.getByText("말을 보내면").count(),0);
    },
    async "the focus, an open menu and a click that has begun stay in the list while threads change"(t) {
        const {news} = await begin(t,read([thread("a"),thread("b")])), row = id => t.page.locator(`.thread-list .thread-row:has([data-thread="${id}"])`);
        const active = () => t.page.evaluate(() => document.activeElement.ariaLabel ?? document.activeElement.className), menu = t.page.locator(".thread-list .ui-menu:popover-open");
        const works = n => read([thread("b",{state:"working",runs:true,text:"일 " + n}),thread("a",{title:"이름 " + n})]);
        await row("a").getByRole("button",{name:/더보기/}).click();
        await news(works(1));
        assert.equal(await menu.isVisible(),true,"the menu is still open");
        await t.page.keyboard.press("Escape");
        await news(works(2));
        assert.equal(await active(),"이름 2 더보기");
        const {x,y,height} = await row("a").locator("[data-thread]").boundingBox();
        await t.page.mouse.move(x + 60,y + height / 2);
        await t.page.mouse.down();
        await news(works(3));
        await t.page.mouse.up();
        await t.page.locator(".thread-open strong",{hasText:"이름 3"}).waitFor();
        await t.page.getByRole("button",{name:"스레드 목록"}).click();
        assert.match(await active(),/^이름 3, /,"back in the list the thread has the focus that was open");
        await news(read([thread("a",{title:"끝",state:"done"}),thread("b")]));
        const done = t.page.locator('[data-action="done-threads"]');
        assert.equal(await t.page.evaluate(() => document.activeElement.className),"thread-list","the thread is folded away, and the group is another action");
        await done.press("Enter");
        assert.equal(await done.evaluate(e => e === document.activeElement),true);
        await row("a").waitFor();
    },
    async "the focus stays with a decision and with the settings of the main conversation while news come"(t) {
        const decision = id => ({id,topic:"주제 " + id,text:"내용",by:"a",at:1}), {news} = await begin(t,read([],{decisions:[decision("1"),decision("2")]}));
        const active = () => t.page.evaluate(() => document.activeElement.ariaLabel ?? document.activeElement.textContent);
        await t.page.getByRole("tab",{name:"결정 사항"}).click();
        await t.page.getByRole("button",{name:/주제 1/}).focus();
        await news(read([thread("a")],{decisions:[decision("3"),decision("1"),decision("2")]}));
        assert.equal(await active(),"‘주제 1’ 결정 지우기");
        await t.page.getByRole("tab",{name:"정보"}).click();
        const goesOn = t.page.getByRole("switch",{name:/스스로 이어서/});
        await t.on("threadRead",{answer:read([],{stopped:true})});
        await t.on("threadStop",{answer:null});
        await goesOn.press("Space");
        await t.settle();
        await t.page.waitForTimeout(300);
        assert.deepEqual(await goesOn.evaluate(e => [e.checked,e === document.activeElement]),[false,true]);
    },
    async "a long name of a project makes the empty field for words no higher"(t) {
        await t.page.setViewportSize({width:380,height:600});
        await t.state({projects:[{...project("p"),name:"아주 긴 이름의 프로젝트 ".repeat(8)}]});
        await t.on("threadRead",{answer:read([])});
        await t.on("environmentList",{answer:{effective:{profile:"default"}}});
        await t.threads("p");
        await t.settle();
        assert.ok(await t.page.locator(".thread-main").getByLabel("세션에 할 말").evaluate(e => e.getBoundingClientRect().height) < 50);
    },
    async "on a narrow screen the focus goes to the other side with the user"(t) {
        await t.page.setViewportSize({width:380,height:600});
        await begin(t,read([thread("a")]));
        const active = () => t.page.evaluate(() => document.activeElement.ariaLabel ?? document.activeElement.textContent);
        await t.page.getByRole("button",{name:/^스레드 1/}).press("Enter");
        assert.equal(await active(),"스레드");
        await t.page.keyboard.press("Enter");
        assert.equal(await active(),"스레드","a second Enter does not go back");
        await t.page.getByRole("button",{name:"메인 대화 보기"}).press("Enter");
        assert.equal(await t.page.evaluate(() => document.activeElement.role),"log");
    },
    async "the switch shows what is saved after an answer got lost, and nothing of another project"(t) {
        const {page} = await begin(t,read([])), goesOn = t.page.getByRole("switch",{name:/스스로 이어서/});
        await t.page.getByRole("tab",{name:"정보"}).click();
        await t.on("threadStop",{held:true});
        await goesOn.click();
        await t.on("threadRead",{answer:read([],{stopped:true})});
        await t.fail((await t.open("threadStop")).number,{code:"unconfirmed",kind:"unsure"});
        await t.page.waitForTimeout(300);
        await t.settle();
        assert.equal(await goesOn.isChecked(),false,"it was saved, only the answer got lost");
        assert.deepEqual(await t.named(),["‘스스로 이어서 일하기’:"],"the message stays, and says what it is about");
        await goesOn.click();
        const {number} = await t.open("threadStop");
        await page("q");
        await t.page.getByRole("tab",{name:"정보"}).click();
        await t.settle();
        assert.equal(await goesOn.isChecked(),false);
        await t.fail(number,{code:"refused"});
        await t.settle();
        assert.equal(await goesOn.isChecked(),false);
        assert.equal(await goesOn.getAttribute("aria-busy"),null);
    },
    async "all that is said while a container is not ready waits for one answer"(t) {
        await begin(t,read([]));
        const main = t.page.locator(".thread-main"), field = main.getByLabel("세션에 할 말"), here = main.getByRole("button",{name:"이 컴퓨터에서 실행"});
        await t.page.setViewportSize({width:390,height:400});
        await t.on("threadSay",{failure:{code:"engine-unavailable",text:"Docker가 꺼져 있습니다."}});
        await t.on("environmentReady",{answer:{ready:false,reason:"unavailable",code:"engine-unavailable"}});
        for (const text of ["하나","둘","셋"]) { await field.fill(text); await field.press("Enter"); await t.settle(); }
        await here.first().waitFor();
        assert.equal(await main.getByText("아직 보내지 않았습니다").count(),3);
        assert.equal(await here.count(),1);
        assert.equal(await field.evaluate(e => e.getBoundingClientRect().bottom <= innerHeight),true,"the place to write is in sight");
        await t.on("threadSay",{held:true});
        await here.press("Enter");
        await t.open("threadSay",2);
        assert.deepEqual((await t.calls("threadSay")).slice(-3).map(c => [c.params.text,c.params.here]),[["하나",true],["둘",true],["셋",true]]);
        assert.equal(await main.getByText("아직 보내지 않았습니다").count(),0);
        assert.equal(await t.page.evaluate(() => document.activeElement.role),"log");
    },
    async "the focus and a click stay with the folders of a project while they change"(t) {
        const folder = id => ({id,path:"/" + id,state:"ready"}), of = (name,...ids) => ({id:"p",name,checkouts:ids.map(folder)});
        await t.state({projects:[of("p","a","b")]});
        await t.on("threadRead",{answer:read([])});
        await t.project("p");
        await t.page.getByRole("tab",{name:"정보"}).click();
        const active = () => t.page.evaluate(() => document.activeElement.textContent), next = async project => { await t.state({projects:[project]}); await t.page.evaluate(() => { globalThis.t.changed(); }); await t.settle(); };
        const name = t.page.locator(".overview-head button");
        await name.focus();
        await next(of("새 이름","a","b"));
        assert.equal(await active(),"새 이름");
        const off = t.page.getByRole("button",{name:"연결 해제"});
        const {x,y,width,height} = await off.nth(1).boundingBox();
        await t.page.mouse.move(x + width / 2,y + height / 2);
        await t.page.mouse.down();
        await next(of("또 다른 이름","a","b"));
        await t.page.mouse.up();
        await t.settle();
        assert.deepEqual((await t.said()).filter(s => s.startsWith("?")),["? 연결을 해제할까요?"]);
        await name.getByText("또 다른 이름").waitFor();
        await off.nth(1).focus();
        await next(of("또 다른 이름","a"));
        assert.equal(await t.page.evaluate(() => document.activeElement.className),"thread-about");
    },
    async "words sent before threadRead answers go to the real Codex main conversation, and retries keep retry controls and the right tool"(t) {
        await t.state({projects:[project("p"),project("q")],options:{defaultTool:"claude",missing:[]}});
        await t.on("threadRead",{held:true});
        await t.on("threadSay",{held:true});
        await t.on("talkRead",{held:true});
        await t.on("environmentList",{answer:{effective:{profile:"default"}}});
        await t.threads("p");
        const main = t.page.locator(".thread-main"), field = main.getByLabel("세션에 할 말");
        // While threadRead has not answered yet, the tool picker is hidden so it cannot mislead with Claude.
        assert.equal(await main.locator(".ui-select").isVisible(),false);
        await field.fill("먼저 보낸 말");
        await field.press("Enter");
        await main.getByText("먼저 보낸 말").waitFor();
        await main.getByText("보내는 중").waitFor();
        // Nothing goes out to threadSay with a guessed Claude tool before threadRead answers.
        await t.settle();
        assert.equal((await t.calls("threadSay")).length,0);
        const firstRead = await t.open("threadRead");
        await t.on("threadRead",{answer:read([],{main:{talk:{id:"m",at:1,runtime:"codex",environment:"local",profile:"default",checkout:"cp"},tool:"codex",runs:false}})});
        await t.on("threadTalk",{held:true});
        await t.answer(firstRead.number,read([],{main:{talk:{id:"m",at:1,runtime:"codex",environment:"local",profile:"default",checkout:"cp"},tool:"codex",runs:false}}));
        const sent = await t.open("threadSay");
        assert.equal(sent.params.tool,"codex","sends the exact shown main tool");
        assert.equal(sent.params.main,"m");
        // If that send fails while conversation entries are still loading (!now), retry and delete buttons appear and retry still targets main "m" with the shown tool.
        await t.fail(sent.number,{code:"offline",kind:"outside",text:"연결이 끊겼습니다."});
        const retry = main.getByRole("button",{name:"다시 보내기"});
        await retry.waitFor();
        assert.equal(await main.getByRole("button",{name:"지우기"}).count(),1);
        await retry.click();
        const second = await t.open("threadSay");
        assert.equal(second.params.tool,"codex");
        assert.equal(second.params.main,"m");
    },
    async "after a main session exits before starting a conversation, this computer can still be chosen and conversation-unknown is explained"(t) {
        await begin(t,read([],{main:{session:"m0",tool:"claude",runs:false,empty:true}}));
        const main = t.page.locator(".thread-main"), field = main.getByLabel("세션에 할 말"), here = main.getByRole("button",{name:"이 컴퓨터에서 실행"});
        // Switching tool warns nothing when the earlier main session never had a conversation.
        await main.locator(".ui-select").click();
        await t.page.locator('.ui-menu[role="listbox"]:popover-open').getByRole("option",{name:"Codex"}).click();
        assert.equal(await main.getByText(/스레드로 남습니다/).isVisible(),false);
        await main.locator(".ui-select").click();
        await t.page.locator('.ui-menu[role="listbox"]:popover-open').getByRole("option",{name:"Claude"}).click();
        await t.on("threadSay",{failure:{code:"engine-unavailable",text:"Docker가 꺼져 있습니다."}});
        await t.on("environmentReady",{answer:{ready:false,reason:"unavailable",code:"engine-unavailable"}});
        await field.fill("다시 시작");
        await field.press("Enter");
        await here.waitFor();
        assert.equal(await here.isVisible(),true);
        await main.getByRole("button",{name:"보내지 않기"}).click();
        await t.on("threadSay",{failure:{code:"conversation-unknown",kind:"state",text:"Unknown"}});
        await field.fill("다른 말");
        await field.press("Enter");
        await main.getByText(/대화가 시작되기 전에 종료되어 이어갈 수 없습니다/).waitFor();
    },
    async "while thread history is still loading, stale ways buttons from an earlier thread do not stay"(t) {
        await t.state({projects:[project("p")],options:{defaultTool:"claude",missing:[]}});
        await t.on("threadRead",{answer:read([
            thread("open-other",{title:"다른 곳 열림",open:true,talk}),
            thread("asked-one",{title:"물어본 스레드",tool:"antigravity",asked:true,runs:true,talk}),
        ],{main:{talk:{id:"m",at:1,runtime:"claude",environment:"local",profile:"default",checkout:"cp"},tool:"claude",runs:false}})});
        await t.on("threadTalk",{held:true});
        await t.threads("p");
        const side = t.page.locator(".thread-side");
        await side.locator('[data-thread="open-other"]').click();
        await side.getByRole("button",{name:"사본으로 이어가기"}).waitFor();
        await side.locator(".thread-head").getByRole("button",{name:"스레드 목록"}).click();
        await side.locator('[data-thread="asked-one"]').click();
        await side.getByText("답을 기다리는 중입니다.").waitFor();
        assert.equal(await side.getByRole("button",{name:"사본으로 이어가기"}).count(),0);
    },
    async "thread head preserves back-button focus on updates and mainSettings keeps saved toggle when refresh fails"(t) {
        const {news,open} = await begin(t,read([thread("a",{title:"원래 이름"})]));
        await open("a");
        const headBack = t.page.locator(".thread-head").getByRole("button",{name:"스레드 목록"});
        await headBack.focus();
        await news(read([thread("a",{title:"바뀐 이름",state:"working",runs:true})]));
        await t.page.locator(".thread-head strong",{hasText:"바뀐 이름"}).waitFor();
        assert.equal(await headBack.evaluate(e => e === document.activeElement),true,"back button keeps focus across head updates");
        await headBack.click();
        await t.page.getByRole("tab",{name:"정보"}).click();
        const goesOn = t.page.getByRole("switch",{name:/스스로 이어서/});
        await t.on("threadStop",{answer:null});
        await t.on("threadRead",{failure:{code:"offline",kind:"outside"}});
        await goesOn.click();
        await t.settle();
        assert.equal(await goesOn.isChecked(),false,"saved toggle does not revert when follow-up threadRead fails");
    },
    async "empty exited thread stays listed under 이어갈 수 없음 with terminal guidance and enables delegated card (H1 & M2)"(t) {
        const running = thread("d1",{title:"위임 스레드",session:"d1",byMain:true,startedAs:"위임 스레드",runs:true});
        const empty = thread("d1",{title:"위임 스레드",session:"d1",byMain:true,startedAs:"위임 스레드",empty:true});
        await t.state({projects:[project("p")],sessions:[{id:"m",project:"p",source:"ccc",title:"메인 대화",state:"running",refs:{runtime:"claude"}},{id:"d1",project:"p",source:"ccc",title:"위임 스레드",state:"running",refs:{runtime:"claude"}}],options:{defaultTool:"claude",missing:[]}});
        await t.on("threadRead",{answer:read([running],{main:{session:"m",tool:"claude",runs:true}})});
        await t.on("talkRead",{held:true});
        await t.threads("p");
        const mainTalk = await t.open("talkRead");
        await t.answer(mainTalk.number,{state:"1",entries:[{id:"e1",at:1,kind:"step",tool:"mcp__ccc_agent__thread_start",about:"위임 스레드",state:"done"}],listens:true,busy:false,said:[],entered:[]});
        const side = t.page.locator(".thread-side"), card = t.page.locator(".thread-card");
        await card.waitFor();
        assert.match(await card.innerText(),/실행 중/);
        // Transition from running (state:"resting") to empty exited (still state:"resting"): card must re-render to 이어갈 수 없음.
        await t.state({projects:[project("p")],sessions:[{id:"m",project:"p",source:"ccc",title:"메인 대화",state:"running",refs:{runtime:"claude"}},{id:"d1",project:"p",source:"ccc",title:"위임 스레드",state:"exited",refs:{runtime:"claude"}}],options:{defaultTool:"claude",missing:[]}});
        await t.on("threadRead",{answer:read([empty],{main:{session:"m",tool:"claude",runs:true}})});
        await t.tell("thread.changed",{project:"p"});
        await t.page.waitForTimeout(300);
        await t.settle();
        await side.getByText("이어갈 수 없음").waitFor();
        assert.equal(await card.isDisabled(),false,"delegated empty thread card is clickable");
        assert.match(await card.innerText(),/이어갈 수 없음/);
        await card.click();
        const subTalk = await t.open("talkRead",1);
        await t.answer(subTalk.number,{state:"1",entries:[],listens:false,busy:false,said:[],entered:[]});
        await side.getByText("대화가 시작되기 전에 프로그램이 종료되어 여기서 이어갈 수 없습니다.").waitFor();
        await side.getByRole("button",{name:"터미널로 보기"}).waitFor();
    },
    async "retry follows updated main AI instead of stale first tool, and explicit tool choice clears after send (H3, H4, L1)"(t) {
        const claudeTalk = {id:"c1",at:1,runtime:"claude",environment:"local",profile:"default",checkout:"cp"};
        const codexTalk = {id:"c2",at:2,runtime:"codex",environment:"local",profile:"default",checkout:"cp"};
        await t.on("threadTalk",{answer:{entries:[entry("1","앞의 말")]}});
        const {news} = await begin(t,read([],{main:{talk:claudeTalk,tool:"claude",runs:false}}));
        const main = t.page.locator(".thread-main"), field = main.getByLabel("세션에 할 말");
        await t.on("threadSay",{held:true});
        // H4: sending on continuing main sends exact shown tool "claude" and passes `main: "c1"`.
        await field.fill("첫 말");
        await field.press("Enter");
        const first = await t.open("threadSay");
        assert.deepEqual([first.params.tool,first.params.main],["claude","c1"]);
        // Server rejects with main-changed after another window switched main to Codex c2.
        await t.on("threadRead",{answer:read([],{main:{talk:codexTalk,tool:"codex",runs:false}})});
        await t.fail(first.number,{code:"main-changed",kind:"state",text:"changed"});
        await main.getByText(/다른 창에서 메인 대화가 바뀌었습니다/).waitFor();
        await t.page.waitForFunction(() => document.querySelector(".thread-main .ui-select")?.value === "codex");
        // H3: clicking 다시 보내기 sends to updated Codex main "c2" with shown tool:"codex" (never stale "claude").
        await main.getByRole("button",{name:"다시 보내기"}).click();
        const retried = await t.open("threadSay");
        assert.deepEqual([retried.params.tool,retried.params.main],["codex","c2"]);
        await t.answer(retried.number,{session:"s-c2",project:"p"});
        // L1: explicitly pick Claude -> warning appears -> send with tool:"claude" -> choice clears once carried out!
        await main.locator(".ui-select").click();
        await t.page.locator('.ui-menu[role="listbox"]:popover-open').getByRole("option",{name:"Claude"}).click();
        await main.getByText(/Claude로 새 메인 대화가 시작됩니다/).waitFor();
        await field.fill("클로드로");
        await field.press("Enter");
        const switched = await t.open("threadSay");
        assert.deepEqual([switched.params.tool,switched.params.main],["claude","c2"]);
        const claudeNew = {id:"c3",at:3,runtime:"claude",environment:"local",profile:"default",checkout:"cp"};
        await t.on("threadRead",{answer:read([],{main:{talk:claudeNew,tool:"claude",runs:false}})});
        await t.answer(switched.number,{session:"s-c3",project:"p"});
        await t.settle();
        // Another window now switches main back to Codex c4 -> picker follows Codex without warning, and sending sends "codex"!
        const codexNew = {id:"c4",at:4,runtime:"codex",environment:"local",profile:"default",checkout:"cp"};
        await news(read([],{main:{talk:codexNew,tool:"codex",runs:false}}));
        assert.equal(await main.locator(".ui-select").evaluate(e => e.value),"codex");
        assert.equal(await main.getByText(/새 메인 대화가 시작됩니다/).isVisible(),false);
        await field.fill("다시 코덱스로");
        await field.press("Enter");
        const afterClear = await t.open("threadSay");
        assert.deepEqual([afterClear.params.tool,afterClear.params.main],["codex","c4"]);
        // Cold-eyes #1 & #3: if main-changed's refresh fails offline, retry does not replay stale c4; and lacksContainer with changed main fails fast without preparing a container.
        await t.on("threadRead",{failure:{code:"offline",kind:"outside",text:"연결이 끊겼습니다."}});
        await t.fail(afterClear.number,{code:"main-changed",kind:"state",text:"changed"});
        await main.getByRole("button",{name:"다시 보내기"}).waitFor();
        const claude5 = {id:"c5",at:5,runtime:"claude",environment:"docker",profile:"default",checkout:"cp"};
        await t.on("threadRead",{answer:read([],{main:{talk:claude5,tool:"claude",runs:false}})});
        await main.getByRole("button",{name:"다시 보내기"}).click();
        const afterOffline = await t.open("threadSay");
        assert.deepEqual([afterOffline.params.tool,afterOffline.params.main],["claude","c5"]);
        const codex6 = {id:"c6",at:6,runtime:"codex",environment:"docker",profile:"default",checkout:"cp"};
        await t.on("threadRead",{answer:read([],{main:{talk:codex6,tool:"codex",runs:false}})});
        await t.fail(afterOffline.number,{code:"environment-not-ready",kind:"outside",text:"준비되지 않았습니다."});
        await main.getByText(/다른 창에서 메인 대화가 바뀌었습니다/).waitFor();
        assert.equal(await t.page.locator(".thread-prepare").count(),0,"does not open container preparation after main changed");
    },
    async "refused mainSettings resets after visiting another project, and copy-continue skips container dialog after switching threads (M1 & L3)"(t) {
        const openElsewhere = thread("a",{open:true,runs:false,talk:{runtime:"claude",environment:"docker",profile:"default",checkout:"cp"}});
        const otherThread = thread("b",{runs:false});
        const {page,open,beside} = await begin(t,read([openElsewhere,otherThread],{stopped:false,most:3}));
        // M1: switch off auto-continue and change limit in 정보, go to another project before refusal arrives, then come back.
        await t.page.getByRole("tab",{name:"정보"}).click();
        const sw = t.page.getByLabel("스레드가 끝나면 스스로 이어서 일하기");
        const limit = t.page.locator(".thread-setting .ui-select");
        await sw.waitFor();
        assert.equal(await sw.isChecked(),true);
        assert.equal(await limit.evaluate(e => e.value),"3");
        await t.on("threadStop",{held:true});
        await t.on("threadLimit",{held:true});
        await sw.click();
        await limit.click();
        await t.page.locator('.ui-menu[role="listbox"]:popover-open').getByRole("option",{name:"5개"}).click();
        const stopCall = await t.open("threadStop");
        const limitCall = await t.open("threadLimit");
        await page("q");
        await t.fail(stopCall.number,{code:"offline",kind:"outside",text:"연결이 끊겼습니다."});
        await t.fail(limitCall.number,{code:"offline",kind:"outside",text:"연결이 끊겼습니다."});
        await t.settle();
        await page("p");
        await sw.waitFor();
        assert.equal(await sw.isChecked(),true,"refused toggle resets to saved true after returning to project");
        assert.equal(await limit.evaluate(e => e.value),"3","refused limit resets to saved 3 after returning to project");

        // L3: start 사본으로 이어가기 on thread a, open thread b before start fails with environment-not-ready -> no container dialog over thread b.
        await t.page.getByRole("tab",{name:"스레드"}).click();
        await t.on("threadTalk",{answer:{entries:[entry("1","대화")]}});
        await open("a");
        await t.on("sessionStart",{held:true});
        await beside.getByRole("button",{name:"사본으로 이어가기"}).click();
        const copyStart = await t.open("sessionStart");
        await beside.getByRole("button",{name:"스레드 목록"}).click();
        await open("b");
        await t.settle();
        await t.fail(copyStart.number,{code:"environment-not-ready",kind:"outside",text:"컨테이너가 준비되지 않았습니다."});
        await t.settle();
        assert.equal(await t.page.locator("dialog[open]").count(),0,"does not open container prepare dialog over another thread");
    },
    async "picker and sent tool stay unified across open-picker switch, empty Codex main, missing tool, and AI switch pending cleanup (R3 H1, R4 H1-H3, M2)"(t) {
        const claudeTalk = {id:"c1",at:1,runtime:"claude",environment:"local",profile:"default",checkout:"cp"};
        const codexTalk = {id:"c2",at:2,runtime:"codex",environment:"local",profile:"default",checkout:"cp"};
        await t.on("threadTalk",{answer:{entries:[entry("1","앞의 말")]}});
        const {news} = await begin(t,read([],{main:{talk:claudeTalk,tool:"claude",runs:false}}));
        const main = t.page.locator(".thread-main"), field = main.getByLabel("세션에 할 말"), picker = main.locator(".ui-select");
        await t.on("threadSay",{held:true});

        // R3 H1(a): picker open on Claude -> main switches to Codex -> Esc -> picker shows Codex AND sends Codex.
        await picker.click();
        await t.page.locator('.ui-menu[role="listbox"]:popover-open').waitFor();
        await news(read([],{main:{talk:codexTalk,tool:"codex",runs:false}}));
        await t.page.keyboard.press("Escape");
        assert.equal(await picker.evaluate(e => e.value),"codex");
        await field.fill("esc 말");
        await field.press("Enter");
        const r3a = await t.open("threadSay");
        assert.deepEqual([r3a.params.tool,r3a.params.main],["codex","c2"]);
        await t.fail(r3a.number,{code:"aborted",kind:"outside",text:""});
        await main.getByRole("button",{name:"지우기"}).click();

        // R3 H1(b): picker open on Codex -> main switches to Claude -> user clicks Codex in open list -> chooses Codex with warning and sends Codex!
        await picker.click();
        await t.page.locator('.ui-menu[role="listbox"]:popover-open').waitFor();
        await news(read([],{main:{talk:claudeTalk,tool:"claude",runs:false}}));
        await t.page.locator('.ui-menu[role="listbox"]:popover-open').getByRole("option",{name:"Codex"}).click();
        assert.equal(await picker.evaluate(e => e.value),"codex");
        await main.getByText(/Codex로 새 메인 대화가 시작됩니다/).waitFor();
        await field.fill("다시 코덱스");
        await field.press("Enter");
        const r3b = await t.open("threadSay");
        assert.deepEqual([r3b.params.tool,r3b.params.main],["codex","c1"]);
        // Answer r3b with empty Codex main so explicit place().tool clears cleanly before R4 H1!
        await t.on("threadRead",{answer:read([],{main:{session:"m-empty",tool:"codex",runs:false,empty:true}})});
        await t.answer(r3b.number,{session:"m-empty",project:"p"});
        await t.settle();

        // R4 H1: empty Codex main on Claude-default project (with NO explicit place().tool!) keeps picker on Codex and sends tool:"codex" on new words and retry.
        assert.equal(await picker.evaluate(e => e.value),"codex");
        await field.fill("빈 코덱스 다음 말");
        await field.press("Enter");
        const r4h1 = await t.open("threadSay");
        assert.deepEqual([r4h1.params.tool,r4h1.params.main],["codex",""]);
        await t.fail(r4h1.number,{code:"offline",kind:"outside",text:"끊김"});
        await main.getByRole("button",{name:"다시 보내기"}).click();
        const r4h1Retry = await t.open("threadSay");
        assert.deepEqual([r4h1Retry.params.tool,r4h1Retry.params.main],["codex",""]);
        await t.fail(r4h1Retry.number,{code:"aborted",kind:"outside",text:""});
        await main.getByRole("button",{name:"지우기"}).click();

        // R4 H3: options.missing=["codex"], no main -> choose Codex -> threadRead arrives -> picker stays Codex -> offline + retry STILL sends Codex (shown === sent), then clicking Claude switches back to Claude and sends Claude!
        await t.state({projects:[project("p")],options:{defaultTool:"claude",missing:["codex"]}});
        await news(read([],{main:undefined}));
        assert.equal(await picker.evaluate(e => e.value),"claude");
        await picker.click();
        await t.page.locator('.ui-menu[role="listbox"]:popover-open').getByRole("option",{name:"Codex"}).click();
        await news(read([],{main:undefined}));
        assert.equal(await picker.evaluate(e => e.value),"codex","missing chosen tool stays shown instead of jumping back to Claude");
        await field.fill("없는 코덱스");
        await field.press("Enter");
        const r4h3Codex = await t.open("threadSay");
        assert.deepEqual([r4h3Codex.params.tool,r4h3Codex.params.client],["codex","c"]);
        await t.fail(r4h3Codex.number,{code:"offline",kind:"outside",text:"끊김"});
        await main.getByRole("button",{name:"다시 보내기"}).click();
        const r4h3Retry = await t.open("threadSay");
        assert.equal(r4h3Retry.params.tool,"codex","retry keeps shown Codex after offline failure");
        await t.fail(r4h3Retry.number,{code:"aborted",kind:"outside",text:""});
        await main.getByRole("button",{name:"지우기"}).click();
        await picker.click();
        await t.page.locator('.ui-menu[role="listbox"]:popover-open').getByRole("option",{name:"Claude"}).click();
        assert.equal(await picker.evaluate(e => e.value),"claude");
        await field.fill("클로드로 보내기");
        await field.press("Enter");
        const r4h3 = await t.open("threadSay");
        assert.equal(r4h3.params.tool,"claude");
        await t.on("threadRead",{answer:read([],{main:undefined})});
        await t.answer(r4h3.number,{session:"s-c",project:"p"});
        await t.settle();

        // R4 H2 + M2: send to Codex session s1 with held talkRead (so follow(s1) has NOT pruned own yet), then switch to Claude session s2 -> syncMainRoom+prune drops Codex pending message ONLY once s1 confirms arrival!
        const s1 = {id:"s1",project:"p",source:"ccc",title:"메인 대화",state:"running",refs:{runtime:"codex"}};
        const s2 = {id:"s2",project:"p",source:"ccc",title:"메인 대화",state:"running",refs:{runtime:"claude"}};
        await t.state({projects:[project("p")],sessions:[s1],options:{defaultTool:"claude",missing:[]}});
        await t.on("talkRead",{held:true});
        await news(read([],{main:{session:"s1",conversation:"cv1",tool:"codex",runs:true}}));
        // Confirm earlier synthetic sends (m-empty, s-c) arrived so R4 H2 starts from a clean room.
        await t.page.waitForFunction(() => {
            const open = globalThis.t.calls.filter(c => c.action === "talkRead" && c.open && !c.gone);
            return open.some(c => c.params.session === "m-empty") && open.some(c => c.params.session === "s-c");
        });
        for (const r of (await t.calls("talkRead")).filter(c => c.open && !c.gone && c.params.session !== "s1")) {
            await t.answer(r.number,{state:"done",entries:[],listens:false,busy:false,said:[],entered:[r3b.params.requestId,r4h3.params.requestId]});
        }
        await t.settle();
        await field.fill("코덱스 질문");
        await field.press("Enter");
        const codexSend = await t.open("threadSay");
        assert.deepEqual([codexSend.params.tool,codexSend.params.main,codexSend.params.mainSession,codexSend.params.client],["codex","cv1","s1","c"]);
        await t.answer(codexSend.number,{session:"s1",project:"p"});
        await t.settle();
        // Switch main to Claude s2 while s1's talkRead is still held -> prune verifies s1 via talkRead and drops s1's pending message ONLY once s1 confirms arrival!
        await picker.click();
        await t.page.locator('.ui-menu[role="listbox"]:popover-open').getByRole("option",{name:"Claude"}).click();
        await field.fill("클로드 질문");
        await field.press("Enter");
        const claudeSend = await t.open("threadSay");
        assert.equal(claudeSend.params.tool,"claude");
        await t.state({projects:[project("p")],sessions:[s1,s2],options:{defaultTool:"claude",missing:[]}});
        await t.on("threadRead",{answer:read([],{main:{session:"s2",conversation:"cv2",tool:"claude",runs:true}})});
        await t.answer(claudeSend.number,{session:"s2",project:"p"});
        await t.page.waitForFunction(() => {
            const open = globalThis.t.calls.filter(c => c.action === "talkRead" && c.open && !c.gone);
            return open.some(c => c.params.session === "s1") && open.some(c => c.params.session === "s2");
        });
        const openReads = (await t.calls("talkRead")).filter(c => c.open && !c.gone);
        const s1Check = openReads.find(c => c.params.session === "s1");
        const s2Talk = openReads.find(c => c.params.session === "s2");
        await t.answer(s1Check.number,{state:"1",entries:[],listens:true,busy:false,said:[],entered:[codexSend.params.requestId]});
        const nowAt = Date.now() + 1000;
        await t.answer(s2Talk.number,{state:"2",entries:[{id:"u2",at:nowAt,kind:"user",text:"클로드 질문"},{id:"a2",at:nowAt + 1,kind:"answer",text:"클로드 답"}],listens:true,busy:false,said:[],entered:[claudeSend.params.requestId]});
        await main.getByText("클로드 답").waitFor();
        await t.settle();
        assert.equal(await main.getByText("코덱스 질문").count(),0,"arrived Codex message must not leak into new Claude main conversation");
        assert.equal(await main.getByText(/보내는 중|전달됐는지 확인하지 못했습니다/).count(),0);
    },
    async "gone main conversation offers 새 대화 시작 via threadReset and thread container preparation card renders inside the open thread including narrow windows (R4 M1 & M9)"(t) {
        await t.on("threadTalk",{answer:{entries:[entry("1","스레드 기록")]}});
        const thA = thread("a",{title:"스레드 A",talk:{runtime:"claude",environment:"docker",profile:"default",checkout:"cp"}});
        const thB = thread("b",{title:"스레드 B"});
        const mGone = {id:"m-gone",project:"p",title:"메인 대화",state:"exited",source:"ccc",refs:{runtime:"codex",environment:"local",profile:"default",cwdRef:"cp"}};
        const {page,open,beside} = await begin(t,read([thA,thB],{main:{session:"m-gone",conversation:"c-gone",tool:"codex",runs:false}}));
        await t.state({projects:[project("p"),project("q")],sessions:[mGone],options:{defaultTool:"claude",missing:[]}});
        await t.changed();
        const main = t.page.locator(".thread-main"), picker = main.locator(".ui-select"), field = main.getByLabel("세션에 할 말");
        // R4 M1: threadSay rejected with conversation-gone refreshes threadRead and surfaces gone guidance + 터미널로 보기 + 새 대화 시작.
        await t.on("threadSay",{held:true});
        await field.fill("죽은 메인에 말하기");
        await field.press("Enter");
        const goneCall = await t.open("threadSay");
        // Type an unsent draft before conversation-gone arrives so compose + picker stay visible alongside the gone banner.
        await field.fill("초안");
        await t.on("threadRead",{answer:read([thA,thB],{main:{session:"m-gone",conversation:"c-gone",tool:"codex",runs:false,gone:true}})});
        await t.fail(goneCall.number,{code:"conversation-gone",kind:"state",text:"없음"});
        const goneBanner = main.getByText("이 메인 대화의 기록 파일이 없어 이어갈 수 없습니다. 새 대화를 시작하세요.");
        await goneBanner.waitFor();
        await main.getByRole("button",{name:"터미널로 보기"}).click();
        assert.deepEqual((await t.opened()).at(-1),["select",{project:"p",session:"m-gone"}]);
        // Switching AI to Claude on a gone main unlocks compose WITHOUT showing the false "지금 대화는 스레드로 남습니다" warning.
        await picker.click();
        await t.page.locator('.ui-menu[role="listbox"]:popover-open').getByRole("option",{name:"Claude"}).click();
        await t.settle();
        assert.equal(await main.getByText(/지금 대화는 스레드로 남습니다/).count(),0,"gone main must not show false thread-stays warning");
        assert.equal(await goneBanner.isVisible(),false);
        // Switching back to Codex re-shows gone guidance; clicking 새 대화 시작 calls threadReset, preserves Codex, and unlocks compose.
        await picker.click();
        await t.page.locator('.ui-menu[role="listbox"]:popover-open').getByRole("option",{name:"Codex"}).click();
        await goneBanner.waitFor();
        await t.on("threadReset",{answer:null});
        await t.on("threadRead",{answer:read([thA,thB],{main:undefined})});
        await main.getByRole("button",{name:"새 대화 시작"}).click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "threadReset" && c.params.project === "p" && c.params.main === "c-gone"));
        await goneBanner.waitFor({state:"hidden"});
        await field.waitFor();
        assert.equal(await picker.evaluate(e => e.value),"codex");

        // R4 M9 + R5 M5: sending in open thread a with environment-not-ready renders .thread-prepare INSIDE .thread-open, marks row a as waiting, and relocates to .thread-main with clickable .thread-from when thread a is left!
        await t.on("threadSay",{failure:{code:"environment-not-ready",kind:"outside",text:"컨테이너가 준비되지 않았습니다."}});
        await t.on("environmentReady",{answer:{ready:false,reason:"unavailable",code:"engine-unavailable"}});
        await open("a");
        const threadField = beside.getByLabel("세션에 할 말");
        await threadField.fill("스레드에서 보낸 말");
        await threadField.press("Enter");
        const cardInThread = t.page.locator(".thread-open .thread-prepare");
        const cardInMain = t.page.locator(".thread-main .thread-prepare");
        await cardInThread.waitFor();
        assert.equal(await cardInMain.count(),0,"thread container card must stay in open thread while open");
        // Narrow viewport (700px): main is hidden, open thread card stays visible!
        await t.page.setViewportSize({width:700,height:800});
        assert.equal(await cardInThread.isVisible(),true,"thread container card stays visible on narrow window");
        // Wide viewport: leaving thread a to thread b moves card to .thread-main with clickable .thread-from naming 스레드 A, and row a shows waiting mark!
        await t.page.setViewportSize({width:1200,height:800});
        await t.page.locator(".thread-head").getByRole("button",{name:"스레드 목록"}).click();
        await t.page.locator('[data-thread="a"]').filter({hasText:"컨테이너 준비 필요"}).waitFor();
        await cardInMain.waitFor();
        assert.match(await cardInMain.locator(".thread-from").innerText(),/스레드 A/);
        await open("b");
        assert.equal(await cardInThread.count(),0);
        assert.equal(await cardInMain.isVisible(),true,"card stays visible in main while viewing thread b");
        // Clicking .thread-from reopens thread a and moves card back into .thread-open!
        await cardInMain.locator(".thread-from").click();
        await cardInThread.waitFor();
        assert.equal(await cardInMain.count(),0);
        // Switching to project q hides card everywhere; returning to p restores it inside open thread a.
        await page("q");
        assert.equal(await t.page.locator(".thread-prepare").isVisible(),false);
        await page("p");
        assert.equal(await cardInThread.isVisible(),true);
        // Dismissing with 보내지 않기 restores focus to .thread-open [role=log] when inside open thread, and to .thread-main [role=log] when relocated to main!
        await cardInThread.getByRole("button",{name:"보내지 않기"}).click();
        await cardInThread.waitFor({state:"detached"});
        assert.equal(await t.page.evaluate(() => document.activeElement?.closest(".thread-open") !== null && document.activeElement?.getAttribute("role") === "log"),true);
        // Re-trigger card in thread a, move back to list so card is in .thread-main, then dismiss -> focus rests in .thread-main [role=log]!
        await threadField.fill("두 번째 스레드 말");
        await threadField.press("Enter");
        await cardInThread.waitFor();
        await t.page.locator(".thread-head").getByRole("button",{name:"스레드 목록"}).click();
        await cardInMain.waitFor();
        await cardInMain.getByRole("button",{name:"보내지 않기"}).click();
        await cardInMain.waitFor({state:"detached"});
        assert.equal(await t.page.evaluate(() => document.activeElement?.closest(".thread-main") !== null && document.activeElement?.getAttribute("role") === "log"),true);
    },
    async "gone main keeps AI picker visible when empty (R5 L5) and thread picture comment reuses requestId and copy across unconfirmed retries (R5 L11)"(t) {
        const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=","base64").toString("base64");
        const mGone = {id:"m-gone",project:"p",title:"메인 대화",state:"exited",source:"ccc",refs:{runtime:"codex",environment:"local",profile:"default",cwdRef:"cp"}};
        const thA = thread("a",{title:"스레드 A",runs:true,session:"sa"});
        const sA = {id:"sa",project:"p",title:"스레드 A",state:"running",source:"ccc",refs:{runtime:"claude",environment:"local",profile:"default",cwdRef:"cp"}};
        const {news} = await begin(t,read([thA],{main:{session:"m-gone",conversation:"c-gone",tool:"codex",runs:false,gone:true}}));
        await t.state({projects:[project("p")],sessions:[mGone,sA],options:{defaultTool:"claude",missing:[]}});
        await t.changed();
        const main = t.page.locator(".thread-main"), picker = main.locator(".ui-select");
        // R5 L5: gone main with EMPTY field hides compose, shows .talk-closed, and STILL keeps 메인 대화의 AI picker visible!
        await main.getByText("이 메인 대화의 기록 파일이 없어 이어갈 수 없습니다. 새 대화를 시작하세요.").waitFor();
        assert.equal(await main.locator(".talk-compose").isVisible(),false);
        assert.equal(await picker.isVisible(),true,"AI picker must stay visible in .talk-closed when field is empty");
        // Switching picker to Claude unlocks compose and moves picker back into .talk-write!
        await picker.click();
        await t.page.locator('.ui-menu[role="listbox"]:popover-open').getByRole("option",{name:"Claude"}).click();
        await main.locator(".talk-compose").waitFor();
        assert.equal(await main.locator(".talk-write .ui-select").isVisible(),true);

        // R5 L11: picture shown from thread a in main -> comment fails unconfirmed -> retry sends SAME requestId & SAME text without re-uploading file!
        const sMain = {id:"sm",project:"p",title:"메인 대화",state:"running",source:"ccc",refs:{runtime:"claude",environment:"local",profile:"default",cwdRef:"cp"}};
        await t.state({projects:[project("p")],sessions:[sMain,sA],options:{defaultTool:"claude",missing:[]}});
        await t.on("talkPicture",{answer:{data:png}});
        await t.on("file",{answer:"=>({path:'/files/' + (globalThis.__u = (globalThis.__u || 0) + 1) + '/shot-marked.png'})"});
        await t.on("talkMark",{answer:{}});
        await news(read([thA],{main:{session:"sm",conversation:"cm",tool:"claude",runs:true}}));
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "talkRead" && c.params.session === "sm" && c.open && !c.gone));
        const smRead = (await t.calls("talkRead")).find(c => c.params.session === "sm" && c.open && !c.gone);
        await t.answer(smRead.number,{state:"1",entries:[{id:"e1",at:1,kind:"answer",text:"사진입니다"}],shown:[{id:"g1",at:2,by:"sa",files:[{id:"pic1",name:"shot.png"}]}],listens:true,busy:false,said:[],entered:[]});
        const thumb = main.locator(".talk-shown .talk-picture").first();
        await thumb.locator("img").waitFor();
        await thumb.click();
        await t.page.locator(".talk-area").press("Enter");
        const comment = t.page.getByLabel("1번 코멘트");
        await comment.fill("고쳐 줘");
        await t.on("threadSay",{failure:{code:"unconfirmed",kind:"unsure",text:"확인 필요"}});
        const sendBtn = t.page.locator(".talk-viewer").getByRole("button",{name:"보내기",exact:true});
        await sendBtn.click();
        await t.page.waitForFunction(() => globalThis.t.calls.filter(c => c.action === "threadSay").length === 1);
        // Retry with exact same text -> SAME requestId, SAME text, NO second file upload!
        await sendBtn.click();
        await t.page.waitForFunction(() => globalThis.t.calls.filter(c => c.action === "threadSay").length === 2);
        const says1 = await t.calls("threadSay");
        assert.ok(typeof says1[0].params.requestId === "string" && says1[0].params.requestId.length > 0,"requestId is generated");
        assert.equal(says1[1].params.requestId,says1[0].params.requestId,"unconfirmed retry reuses requestId");
        assert.equal(says1[1].params.text,says1[0].params.text,"unconfirmed retry reuses exact text & uploaded copy");
        assert.equal((await t.calls("file")).length,1,"no duplicate upload on retry");
        // Edit text -> NEW file upload and NEW requestId!
        await comment.fill("다른 수정");
        await t.on("threadSay",{answer:{session:"sa",project:"p"}});
        await sendBtn.click();
        await t.page.locator(".talk-viewer").waitFor({state:"detached"});
        const says2 = await t.calls("threadSay");
        assert.notEqual(says2[2].params.requestId,says2[0].params.requestId,"edited comment gets new requestId");
        assert.equal((await t.calls("file")).length,2,"edited comment uploads new marked copy");
    },
    async "unarrived main words stay with 다시 보내기 across same-conversation restart, AI switch, and other-window updates while arrived ones clear (R5 H1)"(t) {
        const s1 = {id:"s1",project:"p",source:"ccc",title:"메인 대화",state:"exited",refs:{runtime:"claude"}};
        const s2 = {id:"s2",project:"p",source:"ccc",title:"메인 대화",state:"running",refs:{runtime:"claude"}};
        const c1 = {id:"c1",project:"p",source:"ccc",title:"메인 대화",state:"running",refs:{runtime:"codex"}};
        const c2 = {id:"c2",project:"p",source:"ccc",title:"메인 대화",state:"running",refs:{runtime:"claude"}};
        const {news} = await begin(t,read([]));
        await t.state({projects:[project("p")],sessions:[s1],options:{defaultTool:"claude",missing:[]}});
        await news(read([],{main:{session:"s1",conversation:"cv1",tool:"claude",runs:false}}));
        const main = t.page.locator(".thread-main"), picker = main.locator(".ui-select"), field = main.getByLabel("세션에 할 말");
        await t.on("threadSay",{held:true});
        await t.on("talkUnsay",{answer:{taken:false}});
        await t.on("talkRead",{held:true});
        // Answer initial s1 talkRead from news() with empty entries.
        await t.answer((await t.open("talkRead")).number,{state:"e0",entries:[],listens:false,busy:false,said:[],entered:[]});

        // Scenario 1: s1 exits without taking "중요한 부탁 하나"; user writes "다른 부탁 둘" -> s2 answers it -> first words MUST stay with 다시 보내기!
        await field.fill("중요한 부탁 하나");
        await field.press("Enter");
        const firstSend = await t.open("threadSay");
        await t.on("threadRead",{answer:read([],{main:{session:"s1",conversation:"cv1",tool:"claude",runs:false}})});
        await t.answer(firstSend.number,{session:"s1",project:"p"});
        await t.settle();
        await main.getByText("답하기 전에 프로그램이 끝났습니다").waitFor();

        // User writes second message -> new session s2 resumes same conversation and answers.
        await field.fill("다른 부탁 둘");
        await field.press("Enter");
        const secondSend = await t.open("threadSay");
        await t.state({projects:[project("p")],sessions:[s1,s2],options:{defaultTool:"claude",missing:[]}});
        await t.on("threadRead",{answer:read([],{main:{session:"s2",conversation:"cv1",tool:"claude",runs:true}})});
        await t.answer(secondSend.number,{session:"s2",project:"p"});
        await t.page.waitForFunction(() => {
            const open = globalThis.t.calls.filter(c => c.action === "talkRead" && c.open && !c.gone);
            return open.some(c => c.params.session === "s1") && open.some(c => c.params.session === "s2");
        });
        const reads1 = (await t.calls("talkRead")).filter(c => c.open && !c.gone);
        for (const r of reads1.filter(c => c.params.session === "s1")) await t.answer(r.number,{state:"e1",entries:[],listens:false,busy:false,said:[],entered:[]});
        const now1 = Date.now() + 1000;
        for (const r of reads1.filter(c => c.params.session === "s2")) await t.answer(r.number,{state:"e2",entries:[{id:"u2",at:now1,kind:"user",text:"다른 부탁 둘"},{id:"a2",at:now1 + 1,kind:"answer",text:"둘째 응답"}],listens:true,busy:false,said:[],entered:[secondSend.params.requestId]});
        await main.getByText("둘째 응답").waitFor();
        await t.settle();
        assert.equal(await main.getByText("중요한 부탁 하나").count(),1,"unarrived words must stay when s2 resumes same conversation");
        assert.equal(await main.getByRole("button",{name:"다시 보내기"}).count(),1);
        // Clicking 까닭 보기 opens dead s1 in terminal (NOT s2!).
        await main.getByRole("button",{name:"까닭 보기"}).click();
        assert.deepEqual((await t.opened()).at(-1),["select",{project:"p",session:"s1"}]);
        // Clicking 다시 보내기 checks s1 (and carried s2) via talkRead, then sends "중요한 부탁 하나" to s2!
        await main.getByRole("button",{name:"다시 보내기"}).click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "talkRead" && c.open && !c.gone && c.params.session === "s1"));
        for (const r of (await t.calls("talkRead")).filter(c => c.open && !c.gone && c.params.session === "s1")) {
            await t.answer(r.number,{state:"e1",entries:[],listens:false,busy:false,said:[],entered:[]});
        }
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "talkRead" && c.open && !c.gone && c.params.session === "s2" && c.params.wait === 0));
        for (const r of (await t.calls("talkRead")).filter(c => c.open && !c.gone && c.params.session === "s2" && c.params.wait === 0)) {
            await t.answer(r.number,{state:"e2",entries:[{id:"u2",at:now1,kind:"user",text:"다른 부탁 둘"},{id:"a2",at:now1 + 1,kind:"answer",text:"둘째 응답"}],listens:true,busy:false,said:[],entered:[]});
        }
        const retrySend = await t.open("threadSay");
        assert.equal(retrySend.params.text,"중요한 부탁 하나");
        await t.answer(retrySend.number,{session:"s2",project:"p"});
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "talkRead" && c.open && !c.gone && c.params.session === "s2"));
        for (const r of (await t.calls("talkRead")).filter(c => c.open && !c.gone && c.params.session === "s2")) {
            await t.answer(r.number,{state:"e3",entries:[{id:"u2",at:now1,kind:"user",text:"다른 부탁 둘"},{id:"a2",at:now1 + 1,kind:"answer",text:"둘째 응답"},{id:"u3",at:now1 + 2,kind:"user",text:"중요한 부탁 하나"}],listens:true,busy:false,said:[],entered:[retrySend.params.requestId]});
        }
        await t.settle();
        assert.equal(await main.getByRole("button",{name:"다시 보내기"}).count(),0);

        // Scenario 3 + Scenario 4 + Cold-Eyes #2/#3: Codex c1 still running at trust prompt (unarrived), user switches to Claude c2:
        // (a) offline initial talkRead(c1) must redraw out of "보내는 중" into "전달됐는지 확인하지 못했습니다." + 다시 보내기 (Finding #2b)
        // (b) subsequent threadRead while c1 is running must NOT flicker 다시 보내기 back to "보내는 중" (Finding #2a)
        // (c) unlisted live session must NOT falsely claim "프로그램이 끝났습니다" when talkRead succeeded (Finding #3)
        await t.state({projects:[project("p")],sessions:[c1],options:{defaultTool:"claude",missing:[]}});
        await news(read([],{main:{session:"c1",conversation:"cv-codex",tool:"codex",runs:true}}));
        await field.fill("코덱스 신뢰 대기 말");
        await field.press("Enter");
        const codexAsk = await t.open("threadSay");
        await t.on("threadRead",{answer:read([],{main:{session:"c1",conversation:"cv-codex",tool:"codex",runs:true}})});
        await t.answer(codexAsk.number,{session:"c1",project:"p"});
        await t.settle();
        // Switch picker to Claude & send (c2 becomes main while c1 never took the message; c1 not in store yet to also verify Finding #3!).
        await picker.click();
        await t.page.locator('.ui-menu[role="listbox"]:popover-open').getByRole("option",{name:"Claude"}).click();
        await field.fill("클로드로 진행");
        await field.press("Enter");
        const claudeGo = await t.open("threadSay");
        await t.state({projects:[project("p")],sessions:[c2],options:{defaultTool:"claude",missing:[]}});
        await t.on("threadRead",{answer:read([],{main:{session:"c2",conversation:"cv-claude",tool:"claude",runs:true}})});
        await t.answer(claudeGo.number,{session:"c2",project:"p"});
        await t.page.waitForFunction(() => {
            const open = globalThis.t.calls.filter(c => c.action === "talkRead" && c.open && !c.gone);
            return open.some(c => c.params.session === "c1") && open.some(c => c.params.session === "c2");
        });
        const reads2 = (await t.calls("talkRead")).filter(c => c.open && !c.gone);
        // Fail initial c1 talkRead with offline -> must redraw out of "보내는 중" immediately!
        for (const r of reads2.filter(c => c.params.session === "c1")) await t.fail(r.number,{code:"offline",kind:"outside",text:"끊김"});
        const now2 = Date.now() + 2000;
        for (const r of reads2.filter(c => c.params.session === "c2")) await t.answer(r.number,{state:"c2-ok",entries:[{id:"cu1",at:now2,kind:"user",text:"클로드로 진행"},{id:"ca1",at:now2 + 1,kind:"answer",text:"클로드 응답"}],listens:true,busy:false,said:[],entered:[claudeGo.params.requestId]});
        await main.getByText("클로드 응답").waitFor();
        await t.settle();
        assert.equal(await main.getByText("코덱스 신뢰 대기 말").count(),1,"unarrived Codex words must stay after switching to Claude");
        await main.getByText("전달됐는지 확인하지 못했습니다.").waitFor();
        assert.equal(await main.getByText("답하기 전에 프로그램이 끝났습니다").count(),0,"unlisted live c1 must not falsely show program ended");
        assert.equal(await main.getByRole("button",{name:"다시 보내기"}).count(),1);
        // Background threadRead re-triggers talkRead(c1) while held -> 다시 보내기 must NOT flicker back to "보내는 중"!
        await news(read([],{turns:1,main:{session:"c2",conversation:"cv-claude",tool:"claude",runs:true}}));
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "talkRead" && c.open && !c.gone && c.params.session === "c1"));
        assert.equal(await main.getByRole("button",{name:"다시 보내기"}).count(),1,"background re-check must not hide 다시 보내기");
        // Succeed talkRead(c1) while c1 is still unlisted in store -> STILL must not claim program ended!
        for (const r of (await t.calls("talkRead")).filter(c => c.open && !c.gone && c.params.session === "c1")) {
            await t.answer(r.number,{state:"c1-live",entries:[],listens:true,busy:false,said:[],entered:[]});
        }
        await t.settle();
        assert.equal(await main.getByText("답하기 전에 프로그램이 끝났습니다").count(),0,"live c1 confirmed by talkRead must not show program ended");
        // Scenario 4: another window starts c3 while c1 exits -> unarrived Codex words STILL stay, show program-ended state, and 까닭 보기 opens c1 (NOT c3)!
        const c1Dead = {...c1,state:"exited"}, c3 = {id:"c3",project:"p",source:"ccc",title:"메인 대화",state:"running",refs:{runtime:"claude"}};
        await t.state({projects:[project("p")],sessions:[c1Dead,c3],options:{defaultTool:"claude",missing:[]}});
        await news(read([],{main:{session:"c3",conversation:"cv-claude",tool:"claude",runs:true}}));
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "talkRead" && c.open && !c.gone && c.params.session === "c1"));
        for (const r of (await t.calls("talkRead")).filter(c => c.open && !c.gone && c.params.session === "c1")) {
            await t.answer(r.number,{state:"c1-dead",entries:[],listens:false,busy:false,said:[],entered:[]});
        }
        await main.getByText("답하기 전에 프로그램이 끝났습니다").waitFor();
        assert.equal(await main.getByText("코덱스 신뢰 대기 말").count(),1,"other-window switch must not drop unarrived words");
        await main.getByRole("button",{name:"까닭 보기"}).click();
        assert.deepEqual((await t.opened()).at(-1),["select",{project:"p",session:"c1"}]);
    },
    async "said.carry(s1, s2) avoids duplicate bubbles, clears carried entered messages, and unsays from s2 (R5 H1 Cold-Eyes #1)"(t) {
        const s1 = {id:"s1",project:"p",source:"ccc",title:"메인 대화",state:"exited",refs:{runtime:"claude"}};
        const s2 = {id:"s2",project:"p",source:"ccc",title:"메인 대화",state:"running",refs:{runtime:"claude"}};
        const {news} = await begin(t,read([]));
        await t.state({projects:[project("p")],sessions:[s1],options:{defaultTool:"claude",missing:[]}});
        await news(read([],{main:{session:"s1",conversation:"cv1",tool:"claude",runs:false}}));
        await t.answer((await t.open("talkRead")).number,{state:"s1-0",entries:[],listens:false,busy:false,said:[],entered:[]});
        const main = t.page.locator(".thread-main"), field = main.getByLabel("세션에 할 말");
        await t.on("threadSay",{held:true});
        await t.on("talkUnsay",{answer:{taken:true}});

        // Send two messages on s1: mKept (carried as kept to s2) and mEntered (carried as entered to s2).
        await field.fill("보류된 말");
        await field.press("Enter");
        const mKept = await t.open("threadSay");
        await t.answer(mKept.number,{session:"s1",project:"p"});
        await field.fill("이미 들어간 말");
        await field.press("Enter");
        const mEntered = await t.open("threadSay");
        await t.answer(mEntered.number,{session:"s1",project:"p"});
        await t.settle();

        // s2 resumes s1: server's said.carry(s1, s2) moved mKept (kept) & mEntered (entered) to s2 and cleared s1!
        await t.state({projects:[project("p")],sessions:[s1,s2],options:{defaultTool:"claude",missing:[]}});
        await news(read([],{main:{session:"s2",conversation:"cv1",tool:"claude",runs:true}}));
        await t.page.waitForFunction(() => {
            const open = globalThis.t.calls.filter(c => c.action === "talkRead" && c.open && !c.gone);
            return open.some(c => c.params.session === "s1") && open.some(c => c.params.session === "s2");
        });
        const reads = (await t.calls("talkRead")).filter(c => c.open && !c.gone);
        for (const r of reads.filter(c => c.params.session === "s1")) {
            await t.answer(r.number,{state:"s1-gone",entries:[],listens:false,busy:false,said:[],entered:[]});
        }
        for (const r of reads.filter(c => c.params.session === "s2")) {
            await t.answer(r.number,{state:"s2-carried",entries:[],listens:true,busy:false,said:[{id:mKept.params.requestId,text:"보류된 말",at:Date.now(),reach:"kept"}],entered:[mEntered.params.requestId]});
        }
        await t.settle();
        // mEntered must be cleared (NOT stuck as dead!), and mKept must render ONCE as kept (NOT duplicated!).
        assert.equal(await main.getByText("이미 들어간 말").count(),0,"carried entered message must clear");
        assert.equal(await main.getByText("보류된 말").count(),1,"carried kept message must render exactly once without duplicate");
        await main.getByText("앞의 일이 끊겨 보내지 않았습니다.").waitFor();
        assert.equal(await main.getByText("답하기 전에 프로그램이 끝났습니다").count(),0);
        // Clicking 보내기 unsays mKept from s2 (NOT s1!) and sends it cleanly.
        await main.locator(".talk-log").getByRole("button",{name:"보내기",exact:true}).click();
        const resent = await t.open("threadSay");
        assert.equal(resent.params.text,"보류된 말");
        const unsays = await t.calls("talkUnsay");
        assert.equal(unsays.at(-1).params.session,"s2","must unsay carried message from s2, not s1");
    },
    async "threads keeps focus on hidden-compose open, preserves AskUserQuestion typing across updates, keeps prepare focus on resize, and wraps long decision topics (Step 4 A#12, A#13, A#17, A#19)"(t) {
        // A#12: Opening an elsewhere or gone thread (hidden compose) lands focus on .thread-open [role="log"], NOT BODY.
        const elsewhere = thread("e1",{open:true,runs:false,title:"외부 스레드"});
        const gone = thread("g1",{gone:true,title:"기록 없는 스레드"});
        const ask = {id:"ask-1",tool:"AskUserQuestion",about:{},choices:[{question:"어느 방식?",options:[{label:"직접",description:"직접 입력"}],many:false}]};
        const waitingThread = thread("w1",{state:"waiting",title:"질문 스레드",session:"sw1",text:"원래 문구",asks:[ask]});
        const decision = {id:"d1",topic:"A".repeat(120),text:"결정 본문",at:1};
        const {news,beside} = await begin(t,read([elsewhere,gone,waitingThread],{decisions:[decision]}));
        await t.on("threadTalk",{answer:{entries:[entry("1","기존 대화")]}});
        const rowE = t.page.locator('.thread-list [data-thread="e1"]');
        await rowE.focus();
        await t.page.keyboard.press("Enter");
        await beside.waitFor();
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement?.getAttribute("role")),"log","elsewhere thread must focus log, not BODY");
        await beside.getByRole("button",{name:"스레드 목록"}).click();
        const rowG = t.page.locator('.thread-list [data-thread="g1"]');
        await rowG.focus();
        await t.page.keyboard.press("Enter");
        await beside.waitFor();
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement?.getAttribute("role")),"log","gone thread must focus log, not BODY");
        await beside.getByRole("button",{name:"스레드 목록"}).click();

        // A#13: Typing in AskUserQuestion input inside .thread-asks survives text/why & title updates on the same ask.id; blur applies title; removing ask moves focus to main log.
        const askInput = t.page.locator(".thread-asks input").first();
        await askInput.waitFor();
        await askInput.focus();
        await askInput.fill("답변 입력 중");
        await t.page.evaluate(() => { window.__askInputBefore = document.activeElement; });
        await news(read([elsewhere,gone,{...waitingThread,title:"바뀐 제목",text:"바뀐 문구"}],{decisions:[decision]}));
        const keptInput = await t.page.evaluate(() => window.__askInputBefore === document.activeElement && document.activeElement?.value === "답변 입력 중");
        assert.equal(keptInput,true,"AskUserQuestion input must keep exact DOM node and value across updates on same ask.id");
        // Blur -> deferred title update flushes!
        await t.page.getByRole("tab",{name:"스레드"}).focus();
        await t.settle();
        await t.page.locator(".thread-asks").getByText("바뀐 제목").waitFor();
        // Focus back into askInput, then remove ask -> card detaches and focus lands on main log (not BODY).
        await t.page.locator(".thread-asks input").first().focus();
        await news(read([elsewhere,gone,{...waitingThread,state:"working",asks:[]}],{decisions:[decision]}));
        assert.equal(await t.page.locator(".thread-asks input").count(),0);
        assert.equal(await t.page.evaluate(() => document.activeElement?.closest(".thread-main") !== null),true,"removing active ask moves focus to main log");

        // A#19: Long unbroken decision topic wraps inside 360px side column without horizontal overflow.
        await t.page.getByRole("tab",{name:"결정 사항"}).click();
        const topicEl = t.page.locator(".thread-decision b").first();
        await topicEl.waitFor();
        const topicOverflow = await topicEl.evaluate(b => ({
            parent:b.parentElement.scrollWidth > b.parentElement.clientWidth + 1,
            rect:b.getBoundingClientRect().right > b.parentElement.getBoundingClientRect().right + 1,
        }));
        assert.deepEqual(topicOverflow,{parent:false,rect:false},"long unbroken decision topic must wrap inside container");

        // A#17: Thread prepare card keeps focus on "보내지 않기" when viewport resizes across 840px container breakpoint.
        await t.page.getByRole("tab",{name:"스레드"}).click();
        await t.page.locator('.thread-list [data-thread="w1"]').click();
        await t.on("threadSay",{failure:{code:"environment-not-ready",text:"준비되지 않았습니다."}});
        const besideField = beside.getByLabel("세션에 할 말");
        await besideField.fill("작업 시작");
        await besideField.press("Enter");
        const cancelPrep = t.page.getByRole("button",{name:"보내지 않기"}).first();
        await cancelPrep.waitFor();
        await cancelPrep.focus();
        await t.page.setViewportSize({width:700,height:800});
        await t.settle();
        assert.equal(await cancelPrep.evaluate(e => e === document.activeElement),true,"prepare button keeps focus when resizing below 840px");
        await t.page.setViewportSize({width:1200,height:800});
        await t.settle();
        assert.equal(await cancelPrep.evaluate(e => e === document.activeElement),true,"prepare button keeps focus when resizing back above 840px");
    },
    async "threads restores prepare focus when .thread-from hides, shows decisions loading, and preserves ask button focus on title refresh (Step 4 P2A-7, P2A-8, P2A-9)"(t) {
        // P2A-8: decisions tab shows loading state while threadRead is pending and stays empty (no noDecision) on error.
        await t.state({projects:[project("p")],sessions:[]});
        await t.on("threadRead",{held:true});
        await t.on("environmentList",{answer:{effective:{profile:"default"}}});
        await t.on("talkRead",{held:true});
        await t.threads("p");
        await t.page.getByRole("tab",{name:"결정 사항"}).click();
        await t.page.getByText("결정 사항을 불러오는 중").waitFor();
        assert.equal(await t.page.getByText(/대화에서 정한 것이 여기에 모입니다/).count(),0,"must not show empty copy while loading");
        const firstRead = await t.open("threadRead");
        await t.fail(firstRead.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.settle();
        assert.equal(await t.page.getByText(/대화에서 정한 것이 여기에 모입니다/).count(),0,"must not show empty copy on failure");

        // P2A-9: Bash ask card in .thread-asks preserves focus on 허락 button across background title/wordOf update.
        const bashAsk = {id:"ask-bash",tool:"Bash",about:{command:"ls -la"}};
        const waitingThread = thread("w1",{state:"waiting",title:"원래 스레드",session:"sw1",asks:[bashAsk]});
        await t.on("threadRead",{answer:read([waitingThread],{main:{session:"s1",conversation:"cv1",tool:"claude",runs:true}})});
        await t.tell("thread.changed",{project:"p"});
        await t.page.waitForTimeout(300);
        await t.settle();
        const allowBtn = t.page.locator(".thread-asks").getByRole("button",{name:"허락"});
        await allowBtn.waitFor();
        await allowBtn.focus();
        await t.page.evaluate(() => { window.__allowBefore = document.activeElement; });
        await t.on("threadRead",{answer:read([{...waitingThread,title:"바뀐 스레드 제목"}],{main:{session:"s1",conversation:"cv1",tool:"claude",runs:true}})});
        await t.tell("thread.changed",{project:"p"});
        await t.page.waitForTimeout(300);
        await t.settle();
        await t.page.locator(".thread-asks").getByText("바뀐 스레드 제목").waitFor();
        assert.equal(await t.page.evaluate(() => window.__allowBefore === document.activeElement),true,"허락 button must keep exact DOM node and focus on header-only update");

        // P2A-7: prepare card moved across 840px hides focused .thread-from and restores focus to prepare box (not BODY).
        await t.page.getByRole("tab",{name:"스레드"}).click();
        await t.on("threadTalk",{answer:{entries:[]}});
        await t.page.locator('.thread-list [data-thread="w1"]').click();
        await t.on("threadSay",{failure:{code:"environment-not-ready",text:"준비되지 않았습니다."}});
        const beside = t.page.locator(".thread-open");
        await beside.getByLabel("세션에 할 말").fill("준비 시작");
        await beside.getByLabel("세션에 할 말").press("Enter");
        await t.page.getByRole("button",{name:"보내지 않기"}).first().waitFor();
        // Resize narrow -> switch to main side -> card moves to main with visible .thread-from; focus .thread-from then widen to 1200px!
        await t.page.setViewportSize({width:700,height:800});
        await t.settle();
        await beside.getByRole("button",{name:"메인 대화 보기"}).click();
        const fromBtn = t.page.locator(".thread-main .thread-preparing .thread-from");
        await fromBtn.waitFor();
        await fromBtn.focus();
        await t.page.setViewportSize({width:1200,height:800});
        await t.settle();
        const afterWiden = await t.page.evaluate(() => ({tag:document.activeElement?.tagName,inPrep:!!document.activeElement?.closest(".thread-open .thread-preparing")}));
        assert.notEqual(afterWiden.tag,"BODY","hiding focused .thread-from on widen must not drop focus to BODY");
        assert.equal(afterWiden.inPrep,true,"focus lands inside moved prepare box in .thread-open");
    },
    async "prune flushes talkMark when verifying an unconfirmed shown-picture comment merged from an earlier session (Step 4 P2A-2)"(t) {
        const s1 = {id:"s1",project:"p",title:"s1",source:"ccc",state:"running",activity:{state:"idle"},createdAt:1,refs:{runtime:"claude",environment:"docker",cwdRef:"cp"}};
        const s2 = {id:"s2",project:"p",title:"s2",source:"ccc",state:"running",activity:{state:"idle"},createdAt:2,refs:{runtime:"codex",environment:"docker",cwdRef:"cp"}};
        const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
        await t.state({projects:[project("p")],sessions:[s1,s2],options:{defaultTool:"claude",missing:[]}});
        await t.on("environmentList",{answer:{effective:{profile:"default"}}});
        await t.on("talkPicture",{answer:{data:png}});
        await t.on("file",{answer:{path:"/files/1/m.png"}});
        await t.on("talkMark",{answer:{}});
        await t.on("talkRead",{held:true});
        await t.talk();
        await t.talkOf("p","s1");
        const s1Read = await t.open("talkRead");
        await t.answer(s1Read.number,{state:"s1-pic",entries:[entry("1","그림")],shown:[{id:"sh1",at:2,session:"s1",files:[{id:"f-prune",name:"shot.png",size:68}]}],listens:true,busy:false,said:[],entered:[]});
        await t.settle();
        await t.page.locator(".talk-picture").first().click();
        const viewer = t.page.locator("dialog.talk-viewer[open]");
        await viewer.waitFor();
        await viewer.locator(".talk-area").click();
        await viewer.locator(".talk-comments textarea").first().fill("여기 고쳐 주세요");
        await t.on("talkSay",{failure:{code:"unconfirmed",kind:"unsure",text:"확인 불가"}});
        await viewer.getByRole("button",{name:"보내기",exact:true}).click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "talkSay"));
        const sayCall = (await t.calls("talkSay")).at(-1);
        await t.settle();
        assert.equal((await t.calls("talkMark")).length,0,"talkMark not sent while talkSay unconfirmed");
        // Adopt s1 into project main conversation (stamps own.session = "s1"), then switch main to s2 so prune() verifies s1 via talkRead(wait:0) and flushes talkMark!
        await t.on("threadRead",{answer:read([],{main:{session:"s1",conversation:"cv1",tool:"claude",runs:true}})});
        await t.project("p");
        await t.settle();
        await t.on("threadRead",{answer:read([],{main:{session:"s2",conversation:"cv2",tool:"codex",runs:true}})});
        await t.tell("thread.changed",{project:"p"});
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "talkRead" && c.open && !c.gone && c.params.session === "s1" && c.params.wait === 0),undefined,{timeout:5000});
        const verifyCall = (await t.calls("talkRead")).find(c => c.open && !c.gone && c.params.session === "s1" && c.params.wait === 0);
        await t.answer(verifyCall.number,{state:"s1-done",entries:[],listens:false,busy:false,said:[],entered:[sayCall.params.requestId]});
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "talkMark" && c.params.file === "f-prune"),undefined,{timeout:5000});
    },
    async "empty and gone threads block 완료로 표시 in the thread menu (Step 4 P3A-14)"(t) {
        await begin(t,read([
            thread("t-empty",{title:"빈 스레드",empty:true}),
            thread("t-gone",{title:"사라진 스레드",gone:true}),
            thread("t-ok",{title:"정상 스레드"}),
        ]));
        for (const [title,blocked] of [["빈 스레드",true],["사라진 스레드",true],["정상 스레드",false]]) {
            await t.page.getByRole("button",{name:title + " 더보기"}).click();
            const menu = t.page.locator(".ui-menu:popover-open");
            await menu.waitFor();
            const done = menu.locator('[data-action="done"]');
            assert.equal((await done.getAttribute("aria-disabled")) === "true",blocked,title);
            await t.page.keyboard.press("Escape");
            await menu.waitFor({state:"hidden"});
        }
    },
    async "gone open thread restores focus from hidden headMore, external thread blocks archive, and unloaded thread reloads sessions first (Step 4 P4B-14 & P4B-15)"(t) {
        // P4B-14: When an open thread with a draft vanishes from threadRead while headMore has focus, headMore hides and focus rests on .thread-head (never BODY).
        const {news,open,beside} = await begin(t,read([thread("a",{title:"스레드 A"})]));
        await open("a");
        await beside.getByLabel("세션에 할 말").fill("남긴 초안");
        const headMore = t.page.locator('.thread-head [data-action="thread-more"]');
        await headMore.focus();
        await news(read([]));
        await headMore.waitFor({state:"hidden"});
        const focusAfterGone = await t.page.evaluate(() => ({tag:document.activeElement?.tagName,cls:document.activeElement?.className}));
        assert.notEqual(focusAfterGone.tag,"BODY","hiding focused headMore must not drop focus to BODY");
        assert.match(focusAfterGone.cls ?? "",/thread-head/);

        // P4B-15(a): Thread backed by an external session disables 보관 in the menu.
        const extSession = {id:"ext1",project:"p",source:"external",title:"외부 세션",state:"running",refs:{runtime:"claude"}};
        await t.state({projects:[project("p")],sessions:[extSession]});
        await t.page.locator(".thread-head").getByRole("button",{name:"스레드 목록"}).click();
        await news(read([thread("t-ext",{title:"외부 스레드",session:"ext1",talk:undefined,runs:true}),thread("t-unloaded",{title:"미로드 스레드",session:"u1",talk:undefined,runs:false})]));
        await t.page.getByRole("button",{name:"외부 스레드 더보기"}).click();
        const menu = t.page.locator(".ui-menu:popover-open");
        await menu.waitFor();
        assert.equal(await menu.locator('[data-action="archive"]').getAttribute("aria-disabled"),"true","external session thread must block archive");
        await t.page.keyboard.press("Escape");
        await menu.waitFor({state:"hidden"});

        // P4B-15(b): Thread whose session is still missing after store.loadSessions reports error and refreshes threadRead instead of silently doing nothing.
        const readsBefore = (await t.calls("threadRead")).length;
        await t.page.getByRole("button",{name:"미로드 스레드 더보기"}).click();
        await menu.waitFor();
        await menu.locator('[data-action="archive"]').click();
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "threadRead").length > n,readsBefore);
        assert.ok((await t.said()).some(s => s.includes("세션 정보를 찾을 수 없어 보관하지 못했습니다")),"missing session after reload must report error to user");
    },
    async "open non-running main blocks compose with re-check button while keeping AI picker accessible to switch tools (Step 4 P5B-7)"(t) {
        await begin(t,read([],{main:{conversation:"cv-open",tool:"claude",runs:false,open:true}}));
        const main = t.page.locator(".thread-main");
        await main.getByText(/다른 프로그램에서 열려 있는 메인 대화입니다/).waitFor();
        const recheck = main.getByRole("button",{name:"다시 확인"});
        await recheck.waitFor();
        const readsBefore = (await t.calls("threadRead")).length;
        await recheck.click();
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "threadRead").length > n,readsBefore);
        // AI picker stays visible so switching to Codex unlocks composer!
        const toolPicker = main.getByRole("combobox",{name:"메인 대화의 AI"});
        await toolPicker.waitFor();
        await toolPicker.click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"Codex"}).click();
        await main.getByLabel("세션에 할 말").waitFor();
        assert.equal(await main.getByLabel("세션에 할 말").isVisible(),true,"switching AI from open main unlocks composer");
    },
    async "R6 L9, L10, L11, L13: beside delegated cards, fixed thread placeholder, closing thread state/reopen, and unlisted card unclipped title"(t) {
        // L9 + L10: Former main conversation opened as a thread shows delegated thread_start cards (clicking navigates to child) and uses fixed placeholder "이 스레드에 말하기"!
        const former = thread("former-main",{title:"결제 오류를 찾아 줘",talk:{runtime:"claude",environment:"local",profile:"default",checkout:"c"}});
        const child = thread("child-1",{title:"장바구니 수정",byMain:true,startedAs:"장바구니 수정",state:"resting"});
        const {news,open,beside} = await begin(t,read([former,child]));
        await t.on("threadTalk",{answer:"=>asked.thread === 'former-main' ? {entries:[{id:'st1',at:1,kind:'step',tool:'mcp__ccc_agent__thread_start',about:'장바구니 수정',state:'done'}],more:false,readable:true} : {entries:[],more:false,readable:true}"});
        await open("former-main");
        // L10: fixed placeholder without appending particle to a sentence title:
        assert.equal(await beside.getByLabel("세션에 할 말").getAttribute("placeholder"),"이 스레드에 말하기");
        // L9: delegated card appears inside .thread-open and clicking opens child-1:
        const card = beside.locator(".thread-card",{hasText:"장바구니 수정"});
        await card.waitFor();
        await card.click();
        await t.page.locator(".thread-head").getByText("장바구니 수정").waitFor();

        // L11: Working thread marked closed && runs -> heading & list say "닫는 중", "멈추기" hidden, .talk-closed explains + offers "되살리기" without leaving threads view!
        const liveSession = {id:"s-work",project:"p",source:"ccc",title:"닫는 작업",state:"running",closed:Date.now(),refs:{runtime:"claude",environment:"local",profile:"default",cwdRef:"c"},activity:{state:"working",since:1}};
        await t.state({projects:[project("p")],sessions:[liveSession]});
        await t.changed();
        await t.on("talkRead",{held:true});
        await t.on("sessionReopen",{answer:{}});
        await news(read([thread("t-close",{title:"닫는 작업",session:"s-work",talk:undefined,state:"working",runs:true,closed:true})]));
        await t.page.locator(".thread-list h2",{hasText:"닫는 중"}).waitFor();
        await open("t-close");
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "talkRead" && c.open && c.params.session === "s-work"));
        const workTalk = (await t.calls("talkRead")).findLast(c => c.open && c.params.session === "s-work");
        await t.answer(workTalk.number,{state:"w1",entries:[{id:"u1",at:1,kind:"user",text:"일해 줘"}],listens:true,busy:true,said:[],entered:[]});
        await t.settle();
        await t.page.locator(".thread-head").getByText("닫는 중").waitFor();
        assert.equal(await beside.getByRole("button",{name:"멈추기"}).isVisible(),false,"closing thread must hide 멈추기");
        await beside.getByText(/닫는 중인 스레드입니다/).waitFor();
        const openedBefore = (await t.opened()).length;
        await beside.getByRole("button",{name:"되살리기",exact:true}).click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "sessionReopen"));
        assert.equal((await t.opened()).length,openedBefore,"reopening closing thread in-place must not navigate away via app.select");

        // L13: Unlisted thread_start card ("오래 일15", threads:[]) is disabled, says "시작함", and its title <b> is not clipped into the 18px icon column!
        const mainSession = {id:"s-main",project:"p",source:"ccc",title:"메인 대화",state:"running",refs:{runtime:"claude",environment:"local",profile:"default",cwdRef:"c"}};
        await t.state({projects:[project("p")],sessions:[mainSession]});
        await t.changed();
        await news(read([],{main:{session:"s-main",tool:"claude",runs:true}}));
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "talkRead" && c.open && c.params.session === "s-main"));
        const mainTalk = (await t.calls("talkRead")).findLast(c => c.open && c.params.session === "s-main");
        await t.answer(mainTalk.number,{state:"m1",entries:[{id:"st-unlisted",at:1,kind:"step",tool:"mcp__ccc_agent__thread_start",about:"오래 일15",state:"done"}],listens:true,busy:false,said:[],entered:[]});
        const unlistedCard = t.page.locator(".thread-main .thread-card",{hasText:"오래 일15"});
        await unlistedCard.waitFor();
        assert.equal(await unlistedCard.isDisabled(),true,"unlisted thread card must be disabled");
        assert.match(await unlistedCard.innerText(),/시작함/);
        const titleBox = await unlistedCard.locator("b").evaluate(el => ({scroll:el.scrollWidth,client:el.clientWidth,width:el.getBoundingClientRect().width}));
        assert.ok(titleBox.width > 30 && titleBox.scroll <= titleBox.client + 1,"unlisted card title must not be clipped into the icon column: " + JSON.stringify(titleBox));
    },
    async "switching projects with an open thread clears stale header and shows loading/error recovery (Step 4 P7B threads #1)"(t) {
        // #1: Project P has open thread tA, Project Q has open thread tB; switch P -> Q while threadRead is pending then fails -> retry restores tB!
        const tA = thread("tA",{title:"프로젝트 P 스레드",talk:{runtime:"claude",environment:"local",profile:"default",checkout:"c"}});
        const tB = thread("tB",{title:"프로젝트 Q 스레드",talk:{runtime:"claude",environment:"local",profile:"default",checkout:"c2"}});
        await t.state({
            projects:[project("p"),{...project("q"),name:"창고",checkouts:[{id:"c2",path:"/q",state:"ready"}]}],
            sessions:[],
            options:{defaultTool:"claude",missing:[],profiles:[{id:"default",name:"기본"}]},
        });
        await t.on("environmentList",{answer:{environments:[{id:"local",title:"이 컴퓨터",source:"local",prepares:false}],profiles:["default"],standard:{environment:"local",profile:"default"},project:null,effective:{environment:"local",profile:"default"}}});
        await t.on("threadTalk",{answer:{entries:[],more:false,readable:true}});
        await t.on("threadRead",{answer:"=>asked.project === 'q' ? " + JSON.stringify(read([tB])) + " : " + JSON.stringify(read([tA]))});
        await t.threads("p");
        await t.page.locator('[data-thread="tA"]').click();
        await t.page.locator(".thread-head").getByText("프로젝트 P 스레드").waitFor();
        await t.threads("q");
        await t.page.locator('[data-thread="tB"]').click();
        await t.page.locator(".thread-head").getByText("프로젝트 Q 스레드").waitFor();
        // Return to p so p's header is drawn, then hold threadRead and switch to q:
        await t.threads("p");
        await t.page.locator(".thread-head").getByText("프로젝트 P 스레드").waitFor();
        await t.page.locator('.thread-head [data-action="thread-more"]').focus();
        await t.on("threadRead",{held:true});
        await t.threads("q");
        const qRead = await t.open("threadRead");
        await t.settle();
        assert.equal(await t.page.locator(".thread-head").getByText("프로젝트 P 스레드").count(),0,"stale Project P header must clear immediately on switch");
        assert.equal(await t.page.locator('.thread-head [data-action="thread-more"]').isHidden(),true,"stale headMore must hide while target threadRead is pending");
        await t.page.locator(".thread-open").getByText("스레드를 불러오는 중").waitFor();
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","clearing focused headMore must not drop focus to BODY");
        // Now fail q's threadRead -> overview opens with failedPlace retry button!
        await t.on("threadRead",{answer:read([tB])});
        await t.fail(qRead.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.page.locator(".thread-overview").getByRole("button",{name:"다시 시도"}).waitFor();
        assert.equal(await t.page.locator(".thread-open").isHidden(),true,"failed threadRead must reveal overview with error notice");
        // Clicking 다시 시도 restores Project Q's open thread tB automatically!
        await t.page.locator(".thread-overview").getByRole("button",{name:"다시 시도"}).click();
        await t.page.locator(".thread-head").getByText("프로젝트 Q 스레드").waitFor();
    },
    async "unreadable resting main shows record error copy and updates when open elsewhere (Step 4 P7B threads #2)"(t) {
        // #2: Unreadable resting main conversation shows unreadable-record notice, and updates when main becomes open!
        await t.on("threadTalk",{answer:{entries:[],more:false,readable:false}});
        const {news} = await begin(t,read([],{main:{conversation:"cv-bad",talk:{id:"m-bad",runtime:"claude",environment:"local",profile:"default",checkout:"c",at:1},tool:"claude",runs:false}}));
        const main = t.page.locator(".thread-main");
        await main.getByText("이 대화의 기록을 읽지 못했습니다. 말을 보내면 그 도구에서 이어서 열립니다.").waitFor();
        assert.equal(await main.getByText(/할 일을 말하면 알맞은 스레드에 맡기고/).count(),0,"unreadable resting main must not show onboarding text");
        // Transition to open elsewhere -> empty copy updates in place via fixed put('empty') key!
        await news(read([],{main:{conversation:"cv-bad",talk:{id:"m-bad",runtime:"claude",environment:"local",profile:"default",checkout:"c",at:1},tool:"claude",runs:false,open:true}}));
        await main.getByText("이 대화의 기록을 읽지 못했습니다.",{exact:true}).waitFor();
        assert.equal(await main.getByText(/말을 보내면/).count(),0,"open unreadable main must omit invite-to-send suffix");
    },
    async "failed threadTalk on resting main and resting thread leaves spinner cleanly with inline 다시 불러오기 and recovers on click or visibility return (Pass 9 threads #1)"(t) {
        const th = thread("th-fail",{title:"실패 스레드",talk:{runtime:"claude",environment:"local",profile:"default",checkout:"c"}});
        await t.on("threadTalk",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        const {open,beside} = await begin(t,read([th],{main:{conversation:"cv-fail",talk:{id:"m-fail",runtime:"claude",environment:"local",profile:"default",checkout:"c",at:1},tool:"claude",runs:false}}));
        const main = t.page.locator(".thread-main");
        // Resting main: spinner leaves cleanly, inline failure copy + "다시 불러오기" appear!
        await main.getByText("이전 대화를 불러오지 못했습니다. 말을 보내면 그 도구에서 이어서 열립니다.").waitFor();
        assert.equal(await main.getByText("대화를 불러오는 중").count(),0,"failed resting main must not stay stuck on loading spinner");
        const mainRetry = main.getByRole("button",{name:"다시 불러오기"});
        await mainRetry.waitFor();
        await t.on("threadTalk",{answer:{entries:[entry("m1","복구된 메인 기록")],more:false,readable:true}});
        await mainRetry.click();
        await main.getByText("복구된 메인 기록").waitFor();

        // Resting thread: fail threadTalk -> leaves spinner, shows "다시 불러오기", and visibility toggle (false -> true) auto-retries and loads!
        await t.on("threadTalk",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await open("th-fail");
        await beside.getByText("이전 대화를 불러오지 못했습니다. 말을 보내면 그 도구에서 이어서 열립니다.").waitFor();
        assert.equal(await beside.getByText("대화를 불러오는 중").count(),0,"failed resting thread must not stay stuck on loading spinner");
        await beside.getByRole("button",{name:"다시 불러오기"}).waitFor();
        await t.on("threadTalk",{answer:{entries:[entry("t1","복구된 스레드 기록")],more:false,readable:true}});
        await t.visible(false);
        await t.visible(true);
        await beside.getByText("복구된 스레드 기록").waitFor();
    },
    async "Pass 10 threads: switching unrecorded running main session to resting conversation clears stale transcript immediately (Pass 10 threads #2)"(t) {
        const s1 = {id:"s1",project:"p",source:"ccc",title:"메인 대화",state:"running",refs:{runtime:"claude"}};
        await t.state({projects:[project("p")],sessions:[s1],options:{defaultTool:"claude",missing:[]}});
        const {news} = await begin(t,read([],{main:{session:"s1",tool:"claude",runs:true}}));
        const main = t.page.locator(".thread-main");
        const r1 = await t.open("talkRead");
        await t.answer(r1.number,{state:"s1-1",entries:[entry("e1","옛 세션 s1 응답")],listens:true,busy:false,said:[],entered:[]});
        await main.getByText("옛 세션 s1 응답").waitFor();

        // Main changes from running s1 (NO conversation ID) to resting conversation c2 -> MUST clear stale s1 transcript (NOT keep it as same conversation)!
        await t.on("threadTalk",{held:true});
        await news(read([],{main:{talk:{id:"c2",runtime:"claude",environment:"local",profile:"default",checkout:"c",at:2},tool:"claude",runs:false}}));
        const c2Talk = await t.open("threadTalk");
        await t.settle();
        assert.equal(await main.getByText("옛 세션 s1 응답").count(),0,"stale s1 transcript must clear immediately when replaced by resting c2");
        await t.answer(c2Talk.number,{entries:[entry("e2","새 휴면 대화 c2 응답")],more:false,readable:true});
        await main.getByText("새 휴면 대화 c2 응답").waitFor();
    },
    async "Pass 11 threads: omits 터미널로 보기 without CCC session and syncs closing group/menu immediately from store (Pass 11 threads #1 & #2)"(t) {
        const sClose = {id:"s-close",project:"p",source:"ccc",title:"닫힐 스레드",state:"running",refs:{runtime:"claude"}};
        const thUnlisted = thread("th-ext",{title:"세션 미목록 스레드",session:"s-unlisted",runs:true,state:"working"});
        const thRun = thread("th-run",{title:"닫힐 스레드",session:"s-close",runs:true,state:"working"});
        await t.state({projects:[project("p")],sessions:[sClose],options:{defaultTool:"claude",missing:[]}});
        await begin(t,read([thUnlisted,thRun]));

        // threads #1: th-ext has thread.session="s-unlisted" with sessionOf === undefined -> menu MUST NOT show dead "터미널로 보기"!
        await t.page.locator('.thread-row:has([data-thread="th-ext"]) [data-action="thread-more"]').click();
        const menu = t.page.locator(".ui-menu:popover-open");
        await menu.waitFor();
        assert.equal(await menu.getByRole("menuitem",{name:"터미널로 보기"}).count(),0,"must omit 터미널로 보기 when sessionOf(thread.session) is undefined");
        await t.page.keyboard.press("Escape");
        await menu.waitFor({state:"detached"});

        // threads #2: store marks s-close closed BEFORE threadRead refreshes -> row moves to "닫는 중" group AND "완료로 표시" is blocked with "닫는 중입니다."!
        await t.state({projects:[project("p")],sessions:[{...sClose,closed:Date.now()}],options:{defaultTool:"claude",missing:[]}});
        await t.changed();
        await t.page.locator(".thread-list h2",{hasText:"닫는 중"}).waitFor();
        const closingHeadingOk = await t.page.locator(".thread-list:not([hidden])").evaluate(el => {
            const kids = [...el.children];
            const hIdx = kids.findIndex(c => c.tagName === "H2" && c.textContent === "닫는 중");
            const rIdx = kids.findIndex(c => c.querySelector?.('[data-thread="th-run"]'));
            return hIdx >= 0 && rIdx > hIdx;
        });
        assert.equal(closingHeadingOk,true,"closing thread must immediately group under 닫는 중 heading before threadRead refreshes");
        await t.page.locator('.thread-row:has([data-thread="th-run"]) [data-action="thread-more"]').click();
        await menu.waitFor();
        const doneItem = menu.getByRole("menuitem",{name:"완료로 표시"});
        assert.equal(await doneItem.getAttribute("aria-disabled"),"true","완료로 표시 must be blocked while closing");
        assert.match(await doneItem.textContent(),/닫는 중입니다\./);
    },
    async "Pass 13 threads: elsewhere thread with state=waiting groups under 다른 곳에서 열림 without waiting dot or blocked 완료로 표시 (Pass 13 threads #1)"(t) {
        const thElse = thread("th-ew",{
            title:"외부 막힌 스레드",state:"waiting",runs:false,open:true,
            text:"허락을 기다립니다",why:"stuck",
            asks:[{id:"a1",tool:"Bash",about:{command:"ls"}}],
            words:{answer:"이전 답"},
        });
        await begin(t,read([thElse]));
        await t.page.locator(".thread-list h2",{hasText:"다른 곳에서 열림"}).waitFor();
        assert.equal(await t.page.locator(".thread-list h2",{hasText:"확인 필요"}).count(),0,"elsewhere thread must not group under 확인 필요");
        const rowEl = t.page.locator('.thread-row:has([data-thread="th-ew"])');
        assert.equal(await rowEl.locator(".dot.waiting").count(),0,"elsewhere thread must not render .dot.waiting");
        assert.equal(await rowEl.getByText("허락을 기다립니다").count(),0,"elsewhere thread must not display waiting text in row subtitle");
        await rowEl.locator('[data-action="thread-more"]').click();
        const menu = t.page.locator(".ui-menu:popover-open");
        await menu.waitFor();
        const doneItem = menu.getByRole("menuitem",{name:"완료로 표시"});
        assert.equal(await doneItem.getAttribute("aria-disabled"),null,"elsewhere thread must allow 완료로 표시");
    },
    async "Pass 15 threads: closing running main shows notice, reopen button, and AI picker; hidden-tab mainSettings keeps saved values (Pass 15 talk #2 & threads #2)"(t) {
        const sMain = {id:"s-main",project:"p",source:"ccc",title:"메인 대화",state:"running",closed:Date.now(),refs:{runtime:"claude"}};
        await t.state({projects:[project("p")],sessions:[sMain],options:{defaultTool:"claude",missing:[]}});
        await t.on("sessionReopen",{answer:{}});
        await begin(t,read([],{main:{session:"s-main",tool:"claude",runs:true}}));
        const closedBox = t.page.locator(".thread-main .talk-closed");
        await closedBox.waitFor({state:"visible"});
        assert.match(await closedBox.textContent() ?? "",/닫는 중인 메인 대화입니다/);
        assert.equal(await closedBox.locator(".ui-select").isVisible(),true,"closing main session must keep AI picker visible inside closed notice");
        const reopenBtn = closedBox.getByRole("button",{name:"되살리기"});
        await reopenBtn.click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "sessionReopen"));
        assert.equal((await t.opened()).some(([k]) => k === "select"),false,"되살리기 on closing main must reopen in place without app.select");

        // threads #2: in 정보 tab, change most & toggle goesOn while held -> setVisible(false) -> resolve writes -> setVisible(true) while threadRead held -> keeps saved values!
        await t.page.getByRole("tab",{name:"정보"}).click();
        const mostPicker = t.page.locator(".thread-about .ui-select");
        const goesOn = t.page.locator('.thread-about input[type="checkbox"]');
        await mostPicker.waitFor();
        await t.on("threadLimit",{held:true});
        await t.on("threadStop",{held:true});
        await mostPicker.click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"5개"}).click();
        const limCall = await t.open("threadLimit");
        await goesOn.click();
        const stopCall = await t.open("threadStop");
        await t.visible(false);
        await t.on("threadRead",{held:true});
        await t.answer(limCall.number,{});
        await t.answer(stopCall.number,{});
        await t.settle();
        await t.visible(true);
        const rCall = await t.open("threadRead");
        await t.settle();
        assert.equal(await mostPicker.textContent(),"5개","saved threadLimit must not revert after hidden-tab write");
        assert.equal(await goesOn.isChecked(),false,"saved threadStop must not revert after hidden-tab write");
        await t.answer(rCall.number,read([],{most:5,stopped:true,main:{session:"s-main",tool:"claude",runs:true}}));
    },
    async "Pass 16 threads: applyRead refreshes at.seen so hiding and returning after thread disappears keeps latest title (Pass 16 threads #3)"(t) {
        const th1 = thread("th-live",{title:"처음 제목",state:"resting",runs:false,session:"s-th1"});
        const {news,open,beside} = await begin(t,read([th1]));
        await open("th-live");
        await beside.getByLabel("세션에 할 말").fill("남긴 초안");
        await t.page.locator(".thread-head").getByText("처음 제목").waitFor();
        // Background threadRead updates thread title -> applyRead must refresh at.seen!
        await news(read([{...th1,title:"최신 바뀐 제목"}]));
        await t.page.locator(".thread-head").getByText("최신 바뀐 제목").waitFor();
        // Hide and show again when thread disappears from threadRead -> fallback uses refreshed at.seen!
        await t.visible(false);
        await t.on("threadRead",{answer:read([])});
        await t.visible(true);
        await t.settle();
        assert.match(await t.page.locator(".thread-head").textContent() ?? "",/최신 바뀐 제목/,"applyRead must refresh at.seen so vanished thread keeps latest title");
    },
    async "Pass 17 threads: terminalRow keeps metadata visible on hover, main without session/talk shows empty state, and cancelling copy preserves requestId (Pass 17 W3A)"(t) {
        const sh = {id:"sh-term",project:"p",source:"ccc",title:"작업 셸",state:"running",mode:"pty",refs:{runtime:"shell",environment:"local",cwdRef:"c"}};
        const thElse = thread("th-copy",{
            title:"외부 대화",state:"resting",runs:false,open:true,
            talk:{runtime:"claude",environment:"docker",profile:"default",checkout:"c"},
        });
        await t.state({projects:[project("p")],sessions:[sh],options:{defaultTool:"claude",missing:[]}});
        // #3: main has neither session nor talk -> must NOT get stuck on loading spinner!
        const {open,beside} = await begin(t,read([thElse],{main:{tool:"claude",runs:false}}));
        await t.page.locator(".thread-main .talk-first").waitFor({state:"visible"});
        assert.equal(await t.page.locator(".thread-main .ui-loading").count(),0,"main without session or talk must render empty state instead of spinner");

        // #1: terminalRow (no >.ui-button) keeps small/dot visible on focus/hover; normal threadRow (with >.ui-button) hides small on focus!
        const termRow = t.page.locator(".thread-row",{hasText:"작업 셸"});
        await termRow.waitFor();
        assert.equal(await termRow.locator("> .ui-button").count(),0,"terminalRow has no trailing menu button");
        await termRow.locator(".thread-main-button").focus();
        const termSmallVis = await termRow.locator(".thread-main-button > small:not(.thread-line)").first().evaluate(el => getComputedStyle(el).visibility);
        assert.equal(termSmallVis,"visible","terminalRow without menu button must keep right-side metadata visible on focus/hover");

        const normalRow = t.page.locator('.thread-row:has([data-thread="th-copy"])');
        await normalRow.locator(".thread-main-button").focus();
        const normalSmallVis = await normalRow.locator(".thread-main-button > small:not(.thread-line)").first().evaluate(el => getComputedStyle(el).visibility);
        assert.equal(normalSmallVis,"hidden","threadRow with menu button hides overlapping right-side metadata on focus/hover");

        // #2: waysOn preserves idempotency requestId when prepare dialog submit fails unconfirmed and user cancels (!made)!
        await t.on("threadTalk",{answer:{entries:[entry("1","기존 대화")]}});
        await open("th-copy");
        await t.on("environmentReady",{held:true});
        await t.on("sessionStart",{failure:{code:"environment-not-ready",kind:"state",text:"컨테이너가 준비되지 않았습니다."}});
        await beside.getByRole("button",{name:"사본으로 이어가기"}).click();
        const prepDlg = t.page.locator("dialog[open]");
        await prepDlg.waitFor();
        // Hold environmentReady while switching sessionStart to unconfirmed so openPrepared's begin:true submit hits unconfirmed!
        const readyCall = await t.open("environmentReady");
        await t.on("sessionStart",{failure:{code:"unconfirmed",kind:"unsure",text:"확인 중"}});
        await t.answer(readyCall.number,{ready:true});
        await t.page.waitForFunction(() => globalThis.t.calls.filter(c => c.action === "sessionStart").length === 2);
        const unconfirmedReqId = (await t.calls("sessionStart"))[1].params.requestId;
        assert.ok(unconfirmedReqId,"unconfirmed copy sessionStart must carry requestId");
        await prepDlg.getByRole("button",{name:"취소",exact:true}).click();
        await prepDlg.waitFor({state:"detached"});

        // Retrying 사본으로 이어가기 MUST reuse the exact same requestId preserved in copies map!
        await t.on("environmentReady",{answer:{ready:true}});
        await t.on("sessionStart",{answer:{id:"s-copied"}});
        await beside.getByRole("button",{name:"사본으로 이어가기"}).click();
        await t.page.waitForFunction(() => globalThis.t.calls.filter(c => c.action === "sessionStart").length === 3);
        const retryReqId = (await t.calls("sessionStart"))[2].params.requestId;
        assert.equal(retryReqId,unconfirmedReqId,"cancelling prepare dialog after unconfirmed copy must preserve requestId for retry");
    },
};
