import { strict as assert } from "node:assert";

const project = {id:"p",name:"가게",archived:false,checkouts:[{id:"c",path:"/w/shop",state:"ready"},{id:"d",path:"/w/shop-2",state:"missing"}]};
const earlier = refs => ({id:"s",project:"p",source:"ccc",title:"일",state:"exited",refs:{runtime:"claude",environment:"local",cwdRef:"c",...refs}});
const talk = (id,at,more = {}) => ({id,runtime:"codex",environment:"local",profile:"default",title:"대화 " + id,at,archived:true,...more});
const folders = talks => ({folders:[{path:"/w/shop",branch:"main",talks}],unplaced:0,incomplete:false});
async function begin(t) {
    await t.state({projects:[project],options:{defaultTool:"claude",missing:[],profiles:[{id:"default",name:"기본"}]}});
    await t.on("environmentList",{answer:{effective:{environment:"local",profile:"default"}}});
    await t.on("pluginContributed",{answer:{contributions:{runtimes:[],environments:[]}}});
}
const start = t => t.page.getByRole("button",{name:"시작",exact:true});

export const parts = {
    async "the tool of an earlier session that is gone is said, and nothing starts without a tool"(t) {
        await begin(t);
        await t.newSession("p",earlier({runtime:"kit/robot"}));
        await t.page.getByText(/kit\/robot 도구를 지금 쓸 수 없습니다/).waitFor();
        assert.equal(await start(t).getAttribute("aria-disabled"),"true");
        await t.page.getByRole("radio",{name:"Codex"}).check();
        await t.settle();
        assert.notEqual(await start(t).getAttribute("aria-disabled"),"true");
    },
    async "the folder of an earlier session that is gone is not replaced by another one"(t) {
        await begin(t);
        for (const cwdRef of ["d","gone"]) {
            await t.newSession("p",earlier({cwdRef}));
            const folder = t.page.getByRole("combobox",{name:"작업 사본"});
            await folder.waitFor();
            assert.match(await folder.textContent(),cwdRef === "d" ? /shop-2 \(폴더 없음\)/ : /이전 폴더 \(연결이 해제됨\)/);
            assert.equal(await start(t).getAttribute("aria-disabled"),"true");
            await folder.click();
            await t.page.getByRole("option",{name:"/w/shop",exact:true}).click();
            await t.settle();
            assert.notEqual(await start(t).getAttribute("aria-disabled"),"true");
            await t.page.getByRole("button",{name:"취소"}).click();
            await t.settle();
        }
    },
    async "two conversations are taken out of the archive one right after the other, and the focus goes on to no other"(t) {
        await begin(t);
        await t.on("conversationFolders",{answer:folders([talk("a",3),talk("b",2),talk("c",1)])});
        await t.on("conversationArchive",{held:true});
        await t.panel("archive",{});
        const back = () => t.page.getByRole("button",{name:"보관 해제"});
        await back().nth(0).focus();
        await t.page.keyboard.press("Enter");
        await back().nth(1).click();
        await back().nth(0).focus();
        await t.settle();
        const asked = await t.calls("conversationArchive");
        assert.deepEqual(asked.map(c => c.params.conversation),["a","b"]);
        await t.on("conversationFolders",{answer:folders([talk("b",2),talk("c",1)])});
        await t.answer(asked[0].number,{inTool:true});
        await t.page.waitForFunction(() => document.querySelectorAll('[data-key^="a:"]').length === 2);
        assert.equal(await t.page.evaluate(() => document.activeElement.className),"put-list");
    },
    async "a plugin that cannot start is not started again because its failure was noted"(t) {
        const plugin = more => ({plugins:[{id:"kit",state:"running",active:"1",...more}]});
        await t.on("pluginList",{answer:plugin({})});
        await t.on("pluginOpen",{failure:{code:"activation-failed",kind:"outside"}});
        await t.pluginView("kit",{project:"p"});
        await t.settle();
        const changed = async next => { await t.on("pluginList",{answer:plugin(next)}); await t.tell("plugin.changed",{data:{plugin:"kit"}}); await t.settle(); return (await t.calls("pluginOpen")).length; };
        assert.equal(await changed({problem:{code:"activation-failed",message:"x",at:1}}),1);
        // Failed pluginList during plugin.changed on a stopped plugin view must NOT trigger an extra pluginOpen.
        await t.on("pluginList",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.tell("plugin.changed",{data:{plugin:"kit"}});
        await t.settle();
        assert.equal((await t.calls("pluginOpen")).length,1,"failed pluginList must not retry stopped pluginOpen");
        assert.equal(await changed({problem:{code:"activation-failed",message:"x",at:1},active:"2"}),2,"another version is worth another try");
    },
    async "the menu key opens the menu of CCC alone"(t) {
        await t.row();
        const shown = await t.page.evaluate(async () => {
            const own = document.activeElement, all = {bubbles:true,cancelable:true};
            own.dispatchEvent(new KeyboardEvent("keydown",{...all,key:"ContextMenu"}));
            own.dispatchEvent(new KeyboardEvent("keyup",{...all,key:"ContextMenu"}));
            await new Promise(done => setTimeout(done,50));
            // As Windows does it, at the element that has the focus by then.
            const first = document.activeElement.dispatchEvent(new MouseEvent("contextmenu",all));
            await new Promise(done => setTimeout(done,200));
            return [first,document.body.dispatchEvent(new MouseEvent("contextmenu",all))];
        });
        assert.deepEqual(shown,[false,true]);
        await t.page.getByRole("menuitem",{name:"이름 바꾸기"}).waitFor();
    },
    async "a folder that was moved is connected as the same working copy"(t) {
        await begin(t);
        await t.on("folderBrowse",{answer:{path:"/w",entries:[]}});
        await t.on("repositoryRelink",{failure:{}});
        await t.relink("p","d");
        await t.page.getByLabel("폴더의 전체 경로").fill("/w/moved");
        await t.page.getByRole("button",{name:"moved 연결"}).click();
        await t.settle();
        assert.deepEqual((await t.calls("repositoryRelink")).map(c => c.params),[{project:"p",path:"/w/moved",checkout:"d"}]);
    },
    async "a folder that is not there is said once, and no longer after another path"(t) {
        await begin(t);
        await t.on("folderBrowse",{answer:{path:"/w",entries:[]}});
        await t.relink("p","d");
        const path = t.page.getByLabel("폴더의 전체 경로"), notices = t.page.locator("dialog .ui-notice");
        await t.settle();
        for (const action of ["folderBrowse","repositoryRelink"]) await t.on(action,{failure:{code:"folder-missing"}});
        await path.fill("/w/nowhere");
        await t.page.getByRole("button",{name:"nowhere 연결"}).click();
        await t.page.waitForTimeout(500);
        assert.deepEqual(await notices.count(),1);
        assert.match(await notices.innerText(),/이 경로에 폴더가 없습니다/);
        await t.on("folderBrowse",{answer:{path:"/w/moved",entries:[]}});
        await path.fill("/w/moved");
        await t.settle();
        assert.equal(await notices.count(),0);
        // A folder that can be read keeps the reason why it was refused.
        await t.on("repositoryRelink",{failure:{code:"folder-taken"}});
        await t.page.getByRole("button",{name:"moved 연결"}).click();
        await t.page.waitForTimeout(500);
        assert.match(await notices.innerText(),/다른 프로젝트에 연결된/);
    },
    async "a conversation that is on its way out of the archive stays busy when the list is drawn anew, and all of a project keep the focus"(t) {
        const all = Array.from({length:12},(_,i) => talk("t" + i,100 - i));
        await begin(t);
        await t.on("conversationFolders",{answer:{folders:[{path:"/w/shop",project:"p",checkout:"c",talks:all}],unplaced:0,incomplete:false}});
        await t.on("conversationArchive",{held:true});
        await t.panel("archive",{});
        await t.settle();
        const key = name => t.page.locator(`[data-key="${name}"]`);
        await key("a:t1").click();
        await key("o:p").focus();
        await t.page.keyboard.press("Enter");
        assert.equal(await t.page.evaluate(() => document.activeElement.dataset.group),"p");
        assert.equal(await key("a:t1").getAttribute("aria-busy"),"true");
        assert.equal(await key("a:t2").getAttribute("aria-busy"),null);
        await t.answer((await t.open("conversationArchive")).number,{inTool:true});
        await t.settle();
        assert.equal(await t.page.locator('[aria-busy="true"]').count(),0);
    },
    async "a plugin that could not start gets no other attempt from looking at it again, or before it was known"(t) {
        const plugin = more => ({plugins:[{id:"kit",state:"running",active:"1",...more}]});
        await t.on("pluginList",{held:true});
        await t.on("pluginOpen",{failure:{code:"activation-failed",kind:"outside"}});
        await t.pluginView("kit",{project:"p"});
        await t.tell("plugin.changed",{data:{plugin:"kit"}});
        await t.settle();
        while ((await t.calls("pluginList")).some(c => c.open)) { await t.answer((await t.open("pluginList")).number,plugin({})); await t.settle(); }
        await t.on("pluginList",{answer:plugin({})});
        await t.settle();
        const tries = async () => (await t.calls("pluginOpen")).length;
        assert.equal(await tries(),1);
        await t.visible(false);
        await t.visible(true);
        await t.settle();
        assert.equal(await tries(),1);
        await t.on("pluginList",{answer:plugin({active:"2"})});
        await t.visible(false);
        await t.visible(true);
        await t.settle();
        assert.equal(await tries(),2,"another version is worth another try");
    },
    async "a terminal that is resized while an earlier size is on its way gets the size of the end"(t) {
        await t.on("sessionRead",{answer:{data:"",cursor:0,gap:false,sizes:[],end:0,owner:true,lease:1,sequence:0,exited:false,state:"running",cols:80,rows:24}});
        await t.on("sessionResize",{held:true});
        await t.terminal("s");
        const first = await t.open("sessionResize");
        // No other answer of the terminal comes, as with a program that prints nothing.
        await t.on("sessionRead",{held:true});
        await t.page.setViewportSize({width:700,height:500});
        await t.settle();
        await t.answer(first.number,{});
        const last = await t.open("sessionResize");
        assert.ok(last.params.cols < first.params.cols,JSON.stringify([first.params,last.params]));
    },
    async "something archived is found while its name is still being written, also in the letters of a Mac"(t) {
        await begin(t);
        await t.on("conversationFolders",{answer:folders([talk("a",3,{title:"결제 서버".normalize("NFD")}),talk("b",2,{title:"창고"})])});
        await t.panel("archive",{});
        await t.page.getByRole("searchbox",{name:"보관한 대화 검색"}).fill("결제 섭");
        assert.equal(await t.page.locator('[data-key="a:a"]').count(),1);
        assert.equal(await t.page.locator('[data-key="a:b"]').count(),0);
    },
    async "the focus stays in the archive after the last conversation has left it"(t) {
        await begin(t);
        await t.on("conversationFolders",{answer:folders([talk("a",3)])});
        await t.on("conversationArchive",{held:true});
        await t.panel("archive",{});
        await t.page.getByRole("button",{name:"보관 해제"}).focus();
        await t.page.keyboard.press("Enter");
        const asked = await t.open("conversationArchive");
        await t.on("conversationFolders",{answer:folders([])});
        await t.answer(asked.number,{inTool:true});
        await t.page.getByText("보관한 대화가 없습니다.").waitFor();
        assert.equal(await t.page.evaluate(() => document.activeElement.closest(".panel-body") !== null),true);
    },
    async "a session that comes back out of the archive can be opened from the message about it"(t) {
        await begin(t);
        await t.state({sessions:[{...earlier({}),completed:true}]});
        await t.on("conversationFolders",{answer:folders([])});
        await t.on("sessionComplete",{answer:{}});
        await t.panel("archive",{});
        await t.page.getByRole("button",{name:"보관 해제"}).click();
        await t.page.locator(".ui-toast").getByRole("button",{name:"열기"}).click();
        assert.deepEqual(await t.said(),[]);
        assert.deepEqual(await t.opened(),[["select",{project:"p",session:"s"}]]);
    },
    async "a new project is not called a known one because the first answer about it was lost"(t) {
        await begin(t);
        const made = {...project,id:"n",name:"새 일"}, submit = t => t.page.locator("dialog button[type=submit]").click();
        await t.newProject();
        await t.page.getByRole("textbox",{name:"프로젝트 이름"}).fill("새 일");
        await t.on("projectCreate",{failure:{code:"unconfirmed",kind:"unsure"}});
        await submit(t);
        await t.page.locator("dialog .ui-notice").waitFor();
        await t.state({projects:[project,made]});
        await t.on("projectCreate",{answer:made});
        await submit(t);
        await t.page.locator("dialog").waitFor({state:"detached"});
        assert.deepEqual(await t.said(),[]);
        const ids = (await t.calls("projectCreate")).map(c => c.params.requestId);
        assert.equal(ids[0],ids[1]);
        // The same with a folder, and a folder that really was there is still told.
        await t.on("folderBrowse",{answer:{path:"/w",entries:[]}});
        await t.on("conversationFolders",{answer:folders([])});
        const withFolder = async () => {
            await t.newProject();
            await t.page.getByRole("button",{name:"추가",exact:true}).click();
            await t.page.getByLabel("폴더의 전체 경로").fill("/w/other");
            await t.page.getByRole("button",{name:"이 폴더 사용"}).click();
        };
        const other = {...project,id:"o",name:"other"};
        await withFolder();
        await t.on("projectOpen",{failure:{code:"unconfirmed",kind:"unsure"}});
        await submit(t);
        await t.page.locator("dialog .ui-notice").waitFor();
        await t.state({projects:[project,made,other]});
        await t.on("projectOpen",{answer:other});
        await submit(t);
        await t.page.locator("dialog").waitFor({state:"detached"});
        assert.deepEqual(await t.said(),[]);
        await withFolder();
        await submit(t);
        await t.page.locator("dialog").waitFor({state:"detached"});
        assert.match((await t.said()).join(),/이미 추가한 폴더/);
    },
    async "why a folder was refused for a new project goes with that folder"(t) {
        await begin(t);
        await t.on("folderBrowse",{answer:{path:"/w",entries:[]}});
        await t.on("conversationFolders",{answer:folders([])});
        await t.on("projectOpen",{failure:{code:"folder-missing"}});
        await t.newProject();
        await t.page.getByRole("button",{name:"추가",exact:true}).click();
        await t.page.getByLabel("폴더의 전체 경로").fill("/w/nowhere");
        await t.page.waitForFunction(() => !document.querySelector("[data-action=use-folder]").ariaDisabled);
        // The second Enter does not take the folder out again.
        await t.page.keyboard.press("Enter");
        await t.page.keyboard.press("Enter");
        await t.page.locator("dialog button[type=submit]").click();
        const notices = t.page.locator("dialog .ui-notice");
        await notices.waitFor();
        assert.equal(await t.page.getByRole("button",{name:"폴더 빼기"}).count(),1);
        await t.page.getByRole("textbox",{name:"프로젝트 이름"}).fill("다른 이름");
        assert.equal(await notices.count(),1);
        await t.page.getByRole("button",{name:"폴더 빼기"}).click();
        assert.equal(await notices.count(),0);
    },
    async "the buttons about the container keep their distance from the ones that start and cancel"(t) {
        await begin(t);
        await t.on("environmentList",{answer:{effective:{environment:"docker",profile:"default"}}});
        await t.on("environmentReady",{answer:{ready:false,reason:"unavailable",code:"engine-unavailable"}});
        await t.on("accountList",{answer:{accounts:[],logins:[],profiles:[]}});
        await t.newSession("p",earlier({environment:"docker",profile:"default"}));
        await t.page.locator(".further summary").click();
        await t.page.getByRole("combobox",{name:"실행 위치"}).click();
        await t.page.getByRole("option",{name:/^Docker/}).click();
        const check = await t.page.getByRole("button",{name:"다시 확인"}).boundingBox(), cancel = await t.page.getByRole("button",{name:"취소"}).boundingBox();
        assert.ok(cancel.y - check.y - check.height >= 8,JSON.stringify([check,cancel]));
    },
    async "a new session in Docker asks for no container while every folder of the project is missing, and says what to do"(t) {
        await begin(t);
        await t.state({projects:[{...project,checkouts:project.checkouts.map(c => ({...c,state:"missing"}))}]});
        await t.on("environmentList",{answer:{effective:{environment:"docker",profile:"default"}}});
        await t.on("accountList",{answer:{accounts:[],logins:[],profiles:[]}});
        await t.on("environmentReady",{failure:{code:"internal",kind:"defect"}});
        await t.newSession("p");
        const folder = t.page.getByRole("combobox",{name:"작업 사본"});
        await folder.waitFor();
        assert.match(await folder.textContent(),/shop \(폴더 없음\)/);
        await t.settle();
        assert.equal((await t.calls("environmentReady")).length,0);
        assert.doesNotMatch(await t.page.locator("dialog").innerText(),/내부 오류/);
        assert.match(await start(t).getAttribute("aria-description"),/새 위치를 연결하세요/);
    },
    async "after the last extra terminal was closed the keyboard rests on the words about it and on no other action"(t) {
        const shell = {id:"a",project:"p",source:"ccc",title:"터미널 a",state:"running",mode:"pty",parent:"s",refs:{runtime:"shell",environment:"local",cwdRef:"c"}};
        await t.on("sessionRead",{held:true});
        await t.on("sessionClose",{answer:{}});
        await t.state({projects:[project],sessions:[shell]});
        await t.panel("terminal",{project:"p",checkout:"c",session:"s"});
        const close = t.page.getByRole("button",{name:"닫기",exact:true});
        await close.focus();
        await t.state({sessions:[]});
        await t.changed();
        await close.waitFor({state:"hidden"});
        assert.match(await t.page.evaluate(() => document.activeElement.textContent),/^이 세션의 작업 폴더에서 터미널을 엽니다/);
    },
    async "a session that was removed leads to its project, and the keyboard rests there"(t) {
        await t.on("sessionRead",{held:true});
        await t.state({projects:[project],sessions:[earlier({runtime:"shell"})]});
        await t.middle({project:"p",session:"s"});
        await t.page.getByRole("button",{name:"같은 설정으로 새 세션"}).focus();
        await t.state({sessions:[]});
        await t.changed();
        await t.page.getByText(/목록에서 제거되었습니다/).waitFor();
        assert.match(await t.page.evaluate(() => document.activeElement.className),/session-info/);
        const open = await t.page.getByRole("button",{name:"프로젝트 열기"}).elementHandle();
        await open.focus();
        await t.changed();
        assert.ok(await open.evaluate(e => e === document.activeElement),"the list that is read again does not take the button away");
        await t.page.keyboard.press("Enter");
        assert.deepEqual(await t.opened(),[["select",{project:"p"}]]);
    },
    async "a missing session that finishes loading keeps focus off the action button, and hiding the bar keeps focus off body"(t) {
        await t.on("sessionRead",{held:true});
        await t.state({projects:[project],sessions:[],listed:"loading"});
        await t.middle({project:"p",session:"s"});
        await t.page.locator(".session-info").evaluate(e => { e.tabIndex = -1; e.focus(); });
        await t.state({listed:"read"});
        await t.changed();
        await t.page.getByRole("button",{name:"프로젝트 열기"}).waitFor();
        assert.match(await t.page.evaluate(() => document.activeElement.className),/session-info/);
        // When the bar hides while its button had focus, focus does not fall to body.
        await t.state({sessions:[earlier({runtime:"shell"})]});
        await t.changed();
        await t.page.getByRole("button",{name:"같은 설정으로 새 세션"}).focus();
        await t.state({sessions:[{...earlier({runtime:"shell"}),state:"running"}]});
        await t.changed();
        assert.notEqual(await t.page.evaluate(() => document.activeElement.tagName),"BODY");
    },
    async "a Docker fallback dialog does not open after the user has moved away"(t) {
        await t.on("sessionRead",{held:true});
        await t.on("sessionStart",{held:true});
        await t.on("environmentState",{held:true});
        await t.state({projects:[project],sessions:[{...earlier({environment:"docker",profile:"default"}),resumable:true}],view:{project:"p",session:"s"},visits:0});
        await t.middle({project:"p",session:"s"});
        // Bumping visits without leaving the view (e.g. toggling a tool panel) must still open the container dialog.
        await t.page.getByRole("button",{name:"대화 이어가기"}).click();
        const first = await t.open("sessionStart");
        await t.state({visits:1});
        await t.fail(first.number,{code:"engine-unavailable",kind:"outside",text:"Docker가 꺼져 있습니다."});
        await t.page.locator("dialog[open]").waitFor();
        await t.page.getByRole("button",{name:"취소"}).click();
        await t.page.locator("dialog").waitFor({state:"detached"});
        // Actually navigating to another view suppresses the container dialog.
        await t.page.getByRole("button",{name:"대화 이어가기"}).click();
        const second = await t.open("sessionStart");
        await t.state({view:{page:"home"},visits:2});
        await t.fail(second.number,{code:"engine-unavailable",kind:"outside",text:"Docker가 꺼져 있습니다."});
        await t.settle();
        assert.equal(await t.page.locator("dialog").count(),0);
    },
    async "createLoose opens dialog synchronously while projectLoose loads and drops late answer after cancel"(t) {
        await begin(t);
        await t.on("projectLoose",{held:true});
        await t.newLoose();
        // Dialog opens immediately with loading state and blocked Start button.
        await t.page.locator("dialog[open]").waitFor();
        assert.equal(await start(t).getAttribute("aria-disabled"),"true");
        const looseCall = await t.open("projectLoose");
        // Cancel before projectLoose resolves -> late resolution must not fetch environmentList or open another dialog.
        await t.page.getByRole("button",{name:"취소"}).click();
        await t.page.locator("dialog").waitFor({state:"detached"});
        await t.answer(looseCall.number,{id:"l1",name:"l1",archived:false,loose:true,checkouts:[{id:"lc1",path:"/tmp/l1",state:"ready"}]});
        await t.settle();
        assert.equal(await t.page.locator("dialog").count(),0);
        assert.equal((await t.calls("environmentList")).length,0);
    },
    async "createSession uses accurate Korean josa for shell and specific replaced checkout copy"(t) {
        await begin(t);
        await t.state({projects:[{id:"p",name:"가게",archived:false,checkouts:[{id:"r1",path:"/w/shop",state:"replaced"}]}],options:{defaultTool:"claude",missing:["shell"],profiles:[{id:"default",name:"기본"}]}});
        await t.newSession("p");
        const folder = t.page.getByRole("combobox",{name:"작업 사본"});
        await folder.waitFor();
        assert.match(await folder.textContent(),/다른 폴더로 바뀜/);
        assert.match(await start(t).getAttribute("aria-description"),/같은 경로에 다른 폴더가 있습니다/);
        await t.page.getByRole("radio",{name:"터미널"}).check();
        await t.page.getByText("터미널이 이 컴퓨터에 설치되어 있지 않습니다.").waitFor();
        await t.page.getByRole("button",{name:"취소"}).click();
    },
    async "extra shells keep separate selection per session and never morph 닫기 into 제거 under focus"(t) {
        const s1a = {id:"a1",project:"p",source:"ccc",title:"터미널 1",state:"running",mode:"pty",parent:"s1",refs:{runtime:"shell",environment:"local",cwdRef:"c"}};
        const s1b = {id:"a2",project:"p",source:"ccc",title:"터미널 2",state:"running",mode:"pty",parent:"s1",refs:{runtime:"shell",environment:"local",cwdRef:"c"}};
        const s2a = {id:"b1",project:"p",source:"ccc",title:"터미널 B",state:"running",mode:"pty",parent:"s2",refs:{runtime:"shell",environment:"local",cwdRef:"c"}};
        await t.on("sessionRead",{held:true});
        await t.state({projects:[project],sessions:[s1a,s1b,s2a]});
        await t.panel("terminal",{project:"p",checkout:"c",session:"s1"});
        // Pick s1a, switch to s2, switch back to s1 -> s1a stays selected.
        await t.page.locator('[data-session="a1"]').click();
        assert.equal(await t.page.locator('[data-session="a1"]').getAttribute("aria-pressed"),"true");
        await t.scope({project:"p",checkout:"c",session:"s2"});
        await t.scope({project:"p",checkout:"c",session:"s1"});
        assert.equal(await t.page.locator('[data-session="a1"]').getAttribute("aria-pressed"),"true");
        // Focus 닫기 while running, then transition a1 to archived/exited -> 닫기 hides, 제거 shows, focus rests off 제거!
        const closeBtn = t.page.locator('[data-action="close"]');
        await closeBtn.focus();
        await t.state({sessions:[{...s1a,state:"exited",mode:"pipe"},s1b,s2a]});
        await t.changed();
        await closeBtn.waitFor({state:"hidden"});
        await t.page.locator('[data-action="remove"]').waitFor();
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.dataset?.action),"remove");
    },
    async "extra shells tie 새 터미널 busy state per session and prevent double-Enter 닫기 from closing two shells (R2 L2 & L3)"(t) {
        const s1a = {id:"a1",project:"p",source:"ccc",title:"터미널 1",state:"running",mode:"pty",parent:"s1",refs:{runtime:"shell",environment:"local",cwdRef:"c"}};
        const s1b = {id:"a2",project:"p",source:"ccc",title:"터미널 2",state:"running",mode:"pty",parent:"s1",refs:{runtime:"shell",environment:"local",cwdRef:"c"}};
        const s2a = {id:"b1",project:"p",source:"ccc",title:"터미널 B",state:"running",mode:"pty",parent:"s2",refs:{runtime:"shell",environment:"local",cwdRef:"c"}};
        await t.on("sessionRead",{held:true});
        await t.on("sessionStart",{held:true});
        await t.on("sessionClose",{held:true});
        await t.state({projects:[project],sessions:[s1a,s1b,s2a]});
        await t.panel("terminal",{project:"p",checkout:"c",session:"s1"});

        // L3: Start 새 터미널 in s1 (held) -> switch to s2 -> 새 터미널 is NOT busy and sends a second sessionStart for s2!
        const addBtn = t.page.locator('[data-action="start"]');
        await addBtn.click();
        await t.open("sessionStart",0);
        assert.equal(await addBtn.getAttribute("aria-busy"),"true");
        await t.scope({project:"p",checkout:"c",session:"s2"});
        assert.notEqual(await addBtn.getAttribute("aria-busy"),"true");
        await addBtn.click();
        const secondStart = await t.open("sessionStart",1);
        assert.equal(secondStart.params.parent,"s2");

        // L2: Back in s1 with two shells (a1, a2), focus 닫기 and press Enter twice -> only ONE sessionClose, and focus moves off 닫기!
        await t.scope({project:"p",checkout:"c",session:"s1"});
        const closeBtn = t.page.locator('[data-action="close"]');
        await closeBtn.focus();
        await t.page.keyboard.press("Enter");
        const closeCall = await t.open("sessionClose");
        assert.equal(await closeBtn.getAttribute("aria-busy"),"true");
        await t.page.keyboard.press("Enter");
        await t.settle();
        assert.equal((await t.calls("sessionClose")).length,1,"second Enter while busy must not close another shell");
        await t.state({sessions:[s1a,s2a]});
        await t.answer(closeCall.number,{});
        await t.changed();
        await t.settle();
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.dataset?.action),"close","focus moves off 닫기 after close");
        assert.equal((await t.calls("sessionClose")).length,1);
    },
    async "askInstall opens the created terminal even when sessionInput fails with unconfirmed (R2 L1)"(t) {
        await t.state({projects:[project],options:{defaultTool:"claude",missing:["codex"],platform:"linux",profiles:[{id:"default",name:"기본"}]},view:{project:"p"},visits:0});
        await t.on("toolNpm",{answer:{npm:"path"}});
        await t.on("sessionStart",{answer:{id:"inst1",project:"p",title:"설치 셸",state:"running",source:"ccc",refs:{runtime:"shell",environment:"local",cwdRef:"c"}}});
        await t.on("sessionInput",{failure:{code:"unconfirmed",kind:"unsure",text:"마지막 입력이 전달되었는지 확인하는 중입니다."}});
        await t.askInstall("codex");
        await t.page.getByRole("button",{name:"설치 시작"}).click();
        await t.page.waitForFunction(() => globalThis.t.opened.some(([k,s]) => k === "select" && s.session === "inst1"));
        assert.equal((await t.calls("sessionStart")).length,1);
        await t.page.waitForFunction(() => globalThis.t.failures.length > 0);
        assert.ok((await t.named()).some(n => String(n).includes("설치 셸")),"failure names the opened install terminal");
    },
    async "createSession 이 컴퓨터에서 실행 focuses 변경 summary when details is closed (R2 L4)"(t) {
        await t.state({projects:[project],options:{defaultTool:"claude",missing:[],profiles:[{id:"default",name:"기본"}]}});
        await t.on("environmentList",{answer:{effective:{environment:"docker",profile:"default"}}});
        await t.on("pluginContributed",{answer:{contributions:{runtimes:[],environments:[]}}});
        await t.on("environmentReady",{answer:{ready:false,reason:"stopped"}});
        await t.on("environmentPrepare",{held:true});
        await t.newSession("p");
        await start(t).waitFor();
        assert.equal(await t.page.locator("details.further").evaluate(d => d.open),false);
        await start(t).click();
        const localBtn = t.page.getByRole("button",{name:"이 컴퓨터에서 실행"});
        await localBtn.waitFor();
        await localBtn.click();
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement?.tagName),"SUMMARY");
        await t.page.getByRole("button",{name:"취소"}).click();
    },
    async "delayed 새 터미널 adds tab silently when user switches tabs or types meanwhile, and still focuses when undisturbed (R5 M15)"(t) {
        const s1a = {id:"a1",project:"p",source:"ccc",title:"터미널 1",state:"running",mode:"pty",parent:"s1",refs:{runtime:"shell",environment:"local",cwdRef:"c"}};
        const s1b = {id:"a2",project:"p",source:"ccc",title:"터미널 2",state:"running",mode:"pty",parent:"s1",refs:{runtime:"shell",environment:"local",cwdRef:"c"}};
        const s1c = {id:"a3",project:"p",source:"ccc",title:"터미널 3",state:"running",mode:"pty",parent:"s1",refs:{runtime:"shell",environment:"local",cwdRef:"c"}};
        const s1d = {id:"a4",project:"p",source:"ccc",title:"터미널 4",state:"running",mode:"pty",parent:"s1",refs:{runtime:"shell",environment:"local",cwdRef:"c"}};
        await t.on("sessionRead",{held:true});
        await t.on("sessionStart",{held:true});
        await t.state({projects:[project],sessions:[s1a,s1b]});
        await t.panel("terminal",{project:"p",checkout:"c",session:"s1"});
        await t.settle();

        // 1) Click 새 터미널 (held), then switch tab to a1 and type into stage -> when a3 resolves, a1 stays active!
        const addBtn = t.page.locator('[data-action="start"]');
        await addBtn.click();
        const firstStart = await t.open("sessionStart",0);
        await t.page.locator('[data-session="a1"]').click();
        assert.equal(await t.page.locator('[data-session="a1"]').getAttribute("aria-pressed"),"true");
        await t.page.evaluate(() => {
            const stage = document.querySelector(".shells .term");
            stage?.dispatchEvent(new KeyboardEvent("keydown",{key:"a",bubbles:true}));
        });
        await t.state({sessions:[s1a,s1b,s1c]});
        await t.answer(firstStart.number,s1c);
        await t.changed();
        await t.page.locator('[data-session="a3"]').waitFor();
        await t.settle();
        assert.equal(await t.page.locator('[data-session="a1"]').getAttribute("aria-pressed"),"true","switched tab stays active when delayed shell arrives");
        assert.equal(await t.page.locator('[data-session="a3"]').getAttribute("aria-pressed"),"false","delayed shell does not steal selection");

        // 2) Normal undisturbed click on 새 터미널 still switches to the new shell a4!
        await addBtn.click();
        const secondStart = await t.open("sessionStart",0);
        await t.state({sessions:[s1a,s1b,s1c,s1d]});
        await t.answer(secondStart.number,s1d);
        await t.changed();
        await t.page.locator('[data-session="a4"]').waitFor();
        await t.settle();
        assert.equal(await t.page.locator('[data-session="a4"]').getAttribute("aria-pressed"),"true","undisturbed 새 터미널 still activates the new tab");
    },
    async "double-clicking 닫기 closes only one extra shell (R5 L16) and askInstall sends sessionInput before opening terminal (R5 L17)"(t) {
        const s1a = {id:"a1",project:"p",source:"ccc",title:"터미널 1",state:"running",mode:"pty",parent:"s1",refs:{runtime:"shell",environment:"local",cwdRef:"c"}};
        const s1b = {id:"a2",project:"p",source:"ccc",title:"터미널 2",state:"running",mode:"pty",parent:"s1",refs:{runtime:"shell",environment:"local",cwdRef:"c"}};
        const s1c = {id:"a3",project:"p",source:"ccc",title:"터미널 3",state:"running",mode:"pty",parent:"s1",refs:{runtime:"shell",environment:"local",cwdRef:"c"}};
        await t.on("sessionRead",{held:true});
        let list = [s1a,s1b,s1c];
        await t.on("sessionClose",{answer:"=>({})"});
        await t.state({projects:[project],sessions:list});
        await t.panel("terminal",{project:"p",checkout:"c",session:"s1"});
        await t.settle();
        const closeBtn = t.page.locator('[data-action="close"]');
        // L16: Mouse double-click on 닫기 with fast answer closes ONLY ONE shell!
        await closeBtn.dblclick();
        await t.settle();
        assert.equal((await t.calls("sessionClose")).length,1,"double-click must not close two shells");
        // Second rapid click 100ms later is also guarded by 350ms cooldown!
        await t.page.waitForTimeout(100);
        await closeBtn.click();
        await t.settle();
        assert.equal((await t.calls("sessionClose")).length,1,"rapid follow-up click within cooldown must not close second shell");
        // Clicking a tab resets cooldown so an intentional close succeeds!
        list = [s1a,s1b];
        await t.state({sessions:list});
        await t.changed();
        await t.page.locator('[data-session="a1"]').click();
        await closeBtn.click();
        await t.settle();
        assert.equal((await t.calls("sessionClose")).length,2,"clicking a tab resets cooldown for intentional close");

        // L17: askInstall sends sessionInput BEFORE calling app.select to open the terminal!
        await t.state({projects:[project],options:{defaultTool:"claude",missing:["codex"],platform:"linux",profiles:[{id:"default",name:"기본"}]},view:{project:"p"},visits:0});
        await t.on("toolNpm",{answer:{npm:"path"}});
        await t.on("sessionStart",{answer:{id:"inst2",project:"p",title:"설치 셸 2",state:"running",source:"ccc",refs:{runtime:"shell",environment:"local",cwdRef:"c"}}});
        await t.on("sessionInput",{held:true});
        await t.askInstall("codex");
        await t.page.getByRole("button",{name:"설치 시작"}).click();
        const inputCall = await t.open("sessionInput");
        await t.settle();
        assert.equal((await t.opened()).some(([k,s]) => k === "select" && s.session === "inst2"),false,"terminal must NOT open while sessionInput is still in flight");
        await t.answer(inputCall.number,{});
        await t.page.waitForFunction(() => globalThis.t.opened.some(([k,s]) => k === "select" && s.session === "inst2"));

        // L17 failure path: when sessionInput fails while stayed, finally STILL opens the terminal and reports the failure!
        await t.on("sessionStart",{answer:{id:"inst3",project:"p",title:"설치 셸 3",state:"running",source:"ccc",refs:{runtime:"shell",environment:"local",cwdRef:"c"}}});
        await t.on("sessionInput",{held:true});
        await t.askInstall("codex");
        await t.page.getByRole("button",{name:"설치 시작"}).click();
        const failInput = await t.open("sessionInput");
        await t.settle();
        assert.equal((await t.opened()).some(([k,s]) => k === "select" && s.session === "inst3"),false,"terminal waits for failing sessionInput too");
        await t.fail(failInput.number,{code:"offline",kind:"outside",text:"연결 끊김"});
        await t.page.waitForFunction(() => globalThis.t.opened.some(([k,s]) => k === "select" && s.session === "inst3"));
        await t.settle();
        assert.ok((await t.failures()).length > 0,"sessionInput failure is reported");

        // L17 navigate-away path: if user navigates away while sessionInput is in flight, finally does NOT yank them back!
        await t.on("sessionStart",{answer:{id:"inst4",project:"p",title:"설치 셸 4",state:"running",source:"ccc",refs:{runtime:"shell",environment:"local",cwdRef:"c"}}});
        await t.on("sessionInput",{held:true});
        await t.askInstall("codex");
        await t.page.getByRole("button",{name:"설치 시작"}).click();
        const awayInput = await t.open("sessionInput");
        await t.state({visits:1});
        await t.answer(awayInput.number,{});
        await t.settle();
        assert.equal((await t.opened()).some(([k,s]) => k === "select" && s.session === "inst4"),false,"must not yank user to install terminal after navigating away");
    },
    async "shells bar defers redraw while held, updates exitCode label, and moves focus to empty when last shell vanishes; narrow overview checkout wraps cleanly (Batch 10B)"(t) {
        // 1) Shells: exitCode update redraws tab label; holding a bar button defers redraw; removing last shell while stage focused moves focus to empty.
        const main = {id:"m1",project:"p",source:"ccc",title:"메인",state:"running",mode:"pty",refs:{runtime:"claude",environment:"local",cwdRef:"c"}};
        const sh1 = {id:"sh1",project:"p",parent:"m1",source:"ccc",title:"셸 1",state:"exited",exitCode:0,mode:"pty",refs:{runtime:"shell",environment:"local",cwdRef:"c"}};
        await t.on("sessionRead",{held:true});
        await t.state({projects:[project],sessions:[main,sh1]});
        await t.panel("terminal",{project:"p",checkout:"c",session:"m1"});
        await t.settle();
        const tab = t.page.locator('[data-session="sh1"]');
        assert.match(await tab.textContent(),/종료됨/);
        // Changing exitCode from 0 -> 1 updates tab label cleanly.
        await t.state({sessions:[main,{...sh1,exitCode:1}]});
        await t.changed();
        await t.settle();
        assert.match(await tab.textContent(),/종료됨 \(코드 1\)/);
        // Holding tab defers redraw until mouse.up().
        const box = await tab.boundingBox();
        await t.page.mouse.move(box.x + box.width / 2,box.y + box.height / 2);
        await t.page.mouse.down();
        await t.state({sessions:[main,{...sh1,title:"바뀐 셸",exitCode:1}]});
        await t.changed();
        await t.settle();
        assert.match(await tab.textContent(),/셸 1/,"held bar must defer redraw");
        await t.page.mouse.up();
        await t.settle();
        assert.match(await tab.textContent(),/바뀐 셸/);
        // Focusing terminal stage then removing last shell moves focus to empty notice (never BODY).
        await t.page.evaluate(() => {
            const stage = document.querySelector(".term .stage");
            if (stage) { stage.tabIndex = -1; stage.focus(); }
        });
        await t.state({sessions:[main]});
        await t.changed();
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement !== document.body && document.querySelector(".term")?.contains(document.activeElement) === true),true);

        // 2) work.ts: holding a work-strip button defers redraw until mouse.up() (pressing guard).
        const parentS = {id:"pm1",project:"p",source:"ccc",title:"부모",state:"running",mode:"pty",refs:{runtime:"claude",environment:"local",cwdRef:"c"}};
        const childPipe = {id:"cp1",project:"p",parent:"pm1",source:"ccc",origin:"agent",title:"하위 작업 1",state:"running",mode:"pipe",agent:{phase:"running"},refs:{runtime:"claude",environment:"local",cwdRef:"c"}};
        await t.state({projects:[project],sessions:[parentS,childPipe]});
        await t.middle({project:"p",session:"pm1"});
        await t.settle();
        const workToggle = t.page.locator(".work-strip button").first();
        await workToggle.click();
        const openChild = t.page.locator('.work-list [data-key="open:cp1"]');
        const ob = await openChild.boundingBox();
        await t.page.mouse.move(ob.x + ob.width / 2,ob.y + ob.height / 2);
        await t.page.mouse.down();
        await t.state({sessions:[parentS,{...childPipe,title:"바뀐 하위 작업"}]});
        await t.changed();
        await t.settle();
        assert.match(await t.page.locator(".work-list").textContent(),/하위 작업 1/,"held work-strip must defer redraw");
        await t.page.mouse.up();
        await t.settle();
        await t.page.locator(".work-list",{hasText:"바뀐 하위 작업"}).waitFor();
        assert.deepEqual((await t.opened()).at(-1),["select",{project:"p",session:"cp1"}]);

        // 3) Narrow viewport (380x500): project overview .checkout wraps without horizontal overflow.
        await t.page.setViewportSize({width:380,height:500});
        const longProject = {id:"p",name:"가게",archived:false,checkouts:[{id:"c",path:"/very/long/path/to/workspace/project-checkout-folder",state:"ready"},{id:"d",path:"/other/long/path/checkout-two",state:"ready"}]};
        await t.state({projects:[longProject],sessions:[]});
        await t.on("threadRead",{answer:{project:"p",main:null,threads:[]}});
        await t.project("p");
        const toSide = t.page.locator('[data-action="threads"]');
        if (await toSide.isVisible()) await toSide.click();
        await t.page.getByRole("tab",{name:"정보"}).click();
        await t.page.locator(".checkout").first().waitFor();
        const overflow = await t.page.locator(".overview").first().evaluate(e => e.scrollWidth > e.clientWidth + 1);
        assert.equal(overflow,false,"narrow checkout row must not overflow horizontally");
    },
    async "createSession drops stale unconfirmed toast and keeps install focus, sessionBar guards reopen under redraw, source ignores IME Enter, and work-result keeps focus (Step 4 B#9-B#13)"(t) {
        // B#9: unconfirmed sessionStart shown inline in createSession dialog must NOT fire a duplicate failure toast on Cancel.
        await begin(t);
        await t.on("sessionStart",{failure:{code:"unconfirmed",kind:"unsure",text:"확인 중"}});
        await t.newSession("p");
        await start(t).click();
        await t.page.locator("dialog .ui-notice").waitFor();
        await t.page.getByRole("button",{name:"취소"}).click();
        await t.page.locator("dialog").waitFor({state:"detached"});
        await t.settle();
        assert.equal((await t.failures()).length,0,"unconfirmed error already shown inline must not produce duplicate toast on close");

        // B#12: drawTools preserves focus on install button across tools.changed with same offered tool, and keeps focus in dialog when tool becomes installed.
        await t.state({projects:[project],options:{defaultTool:"claude",missing:["claude"],profiles:[{id:"default",name:"기본"}]}});
        await t.newSession("p");
        const installBtn = t.page.getByRole("button",{name:"Claude Code 설치"});
        await installBtn.waitFor();
        await installBtn.focus();
        await t.state({options:{defaultTool:"claude",missing:["claude","codex"],profiles:[{id:"default",name:"기본"}]}});
        await t.tell("tools.changed",{});
        await t.settle();
        assert.equal(await installBtn.evaluate(e => e === document.activeElement),true,"install button stays focused when offered tool does not change");
        await t.state({options:{defaultTool:"claude",missing:[],profiles:[{id:"default",name:"기본"}]}});
        await t.tell("tools.changed",{});
        await installBtn.waitFor({state:"detached"});
        await t.settle();
        assert.equal(await t.page.evaluate(() => !!document.activeElement?.closest("dialog")),true,"focus stays inside dialog when install button disappears");
        await t.page.getByRole("button",{name:"취소"}).click();
        await t.page.locator("dialog").waitFor({state:"detached"});

        // B#11: createProject folder picker ignores Korean IME Enter (keyCode 229) and commits on real Enter (keyCode 13).
        await t.on("folderBrowse",{answer:{path:"/w/shop",entries:[]}});
        await t.newProject();
        await t.page.locator('[data-action="add-folder"]').click();
        const pathInput = t.page.locator("dialog .source input").first();
        await pathInput.waitFor();
        await pathInput.fill("/w/shop");
        await pathInput.evaluate(el => el.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",keyCode:229,isComposing:false,bubbles:true,cancelable:true})));
        await t.settle();
        assert.equal(await t.page.locator('[data-action="use-folder"]').count(),1,"IME keyCode 229 Enter must keep folder picker open");
        await pathInput.evaluate(el => el.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",keyCode:13,isComposing:false,bubbles:true,cancelable:true})));
        await t.page.locator(".source-folder").waitFor();
        await t.page.getByRole("button",{name:"취소"}).click();
        await t.page.locator("dialog").waitFor({state:"detached"});

        // B#10: sessionBar defers redraw while held and keeps aria-busy across redraw without duplicate sessionReopen.
        const closing = {id:"cl1",project:"p",source:"ccc",title:"닫는 세션",state:"running",closed:Date.now(),mode:"pty",refs:{runtime:"claude",environment:"local",cwdRef:"c"}};
        await t.on("sessionRead",{held:true});
        await t.on("sessionReopen",{answer:{}});
        await t.state({projects:[project],sessions:[closing]});
        await t.middle({project:"p",session:"cl1"});
        const reopenBtn = t.page.locator('.bar [data-action="reopen"]');
        await reopenBtn.waitFor();
        const rb = await reopenBtn.boundingBox();
        await t.page.mouse.move(rb.x + rb.width / 2,rb.y + rb.height / 2);
        await t.page.mouse.down();
        await t.state({sessions:[{...closing,title:"바뀐 이름",activity:{state:"working",since:2}}]});
        await t.changed();
        await t.settle();
        await t.page.mouse.up();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "sessionReopen"));
        assert.equal((await t.calls("sessionReopen")).length,1,"held reopen click must fire despite intermediate updates");

        await t.on("sessionReopen",{held:true});
        await reopenBtn.click();
        const reopenCall = await t.open("sessionReopen");
        assert.equal(await reopenBtn.getAttribute("aria-busy"),"true");
        // Force sessionBar redraw by toggling resumable -> button must retain aria-busy and ignore duplicate click!
        await t.state({sessions:[{...closing,resumable:true}]});
        await t.changed();
        await t.settle();
        assert.equal(await reopenBtn.getAttribute("aria-busy"),"true","reopen button retains aria-busy across bar redraw");
        await reopenBtn.click();
        await t.settle();
        assert.equal((await t.calls("sessionReopen")).length,2,"second click while busy sends no duplicate sessionReopen");
        await t.answer(reopenCall.number,{});
        await t.settle();

        // B#13: .work-result retains focus across work-strip redraw via data-key="result:<id>".
        const parentS = {id:"pm2",project:"p",source:"ccc",title:"부모",state:"running",mode:"pty",refs:{runtime:"claude",environment:"local",cwdRef:"c"}};
        const doneChild = {id:"dc1",project:"p",parent:"pm2",source:"ccc",origin:"agent",title:"끝난 하위",state:"exited",exitCode:0,mode:"pipe",refs:{runtime:"claude",environment:"local",cwdRef:"c"}};
        await t.close();
        await t.on("delegateResult",{answer:{result:"결과 본문"}});
        await t.state({projects:[project],sessions:[parentS,doneChild]});
        await t.middle({project:"p",session:"pm2"});
        await t.page.locator(".work-strip button").first().click();
        const resultEl = t.page.locator('.work-list [data-key="result:dc1"]');
        await resultEl.waitFor();
        await resultEl.focus();
        await t.state({sessions:[parentS,{...doneChild,title:"이름 바뀐 하위"}]});
        await t.changed();
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement?.dataset?.key),"result:dc1",".work-result keeps focus across redraw");
    },
    async "reopening a closed extra shell via toast opens parent terminal panel instead of hijacking main session (Step 4 P3A-15)"(t) {
        const parentS = {id:"pm3",project:"p",source:"ccc",origin:"user",title:"부모 세션",state:"running",mode:"pty",refs:{runtime:"claude",environment:"local",cwdRef:"c"}};
        const extraSh = {id:"sh1",project:"p",source:"ccc",origin:"user",parent:"pm3",title:"터미널 1",state:"running",mode:"pty",refs:{runtime:"shell",environment:"local",cwdRef:"c",parent:"pm3",origin:"user"}};
        await t.on("sessionRead",{held:true});
        await t.on("sessionClose",{answer:{}});
        await t.on("sessionReopen",{answer:{}});
        await t.state({projects:[project],sessions:[parentS,extraSh]});
        await t.panel("terminal",{project:"p",checkout:"c",session:"pm3"});
        await t.page.getByRole("button",{name:"닫기",exact:true}).click();
        const reopenToastBtn = t.page.locator('.ui-toast [data-action="reopen"]');
        await reopenToastBtn.waitFor();
        await t.state({sessions:[parentS,{...extraSh,closed:Date.now()}]});
        await t.on("sessionList",{answer:{sessions:[parentS,extraSh]}});
        await t.state({sessions:[parentS,extraSh]});
        await reopenToastBtn.click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "sessionReopen"));
        await t.settle();
        assert.deepEqual(await t.opened(),[["terminal",{project:"p",session:"pm3"}]],"reopening extra shell must open parent terminal panel, never select shell as main session");
    },
    async "archive refreshes on conversation.archived and extra shells isolate tab pick guards per parent session (Step 4 P4A-12 & P4A-13)"(t) {
        // P4A-12: archive panel subscribes to conversation.archived and refreshes immediately.
        await begin(t);
        await t.on("conversationFolders",{answer:folders([talk("a",3)])});
        await t.panel("archive",{});
        await t.page.locator('[data-key="a:a"]').waitFor();
        await t.on("conversationFolders",{answer:folders([talk("a",3),talk("b",2)])});
        await t.tell("conversation.archived",{});
        await t.page.locator('[data-key="a:b"]').waitFor({timeout:3000});

        // P4A-13: clicking a shell tab in session s2 must NOT suppress auto-selecting a new shell started in s1.
        await t.close();
        const mk = (id,parent,title) => ({id,project:"p",source:"ccc",title,state:"running",mode:"pty",parent,refs:{runtime:"shell",environment:"local",cwdRef:"c"}});
        const a1 = mk("a1","s1","터미널 1"), a2 = mk("a2","s1","터미널 2"), a3 = mk("a3","s1","터미널 3");
        const b1 = mk("b1","s2","터미널 B1"), b2 = mk("b2","s2","터미널 B2");
        await t.on("sessionRead",{held:true});
        await t.on("sessionStart",{held:true});
        await t.state({projects:[project],sessions:[a1,a2,b1,b2]});
        await t.panel("terminal",{project:"p",checkout:"c",session:"s1"});
        await t.settle();
        await t.page.locator('[data-action="start"]').click();
        const started = await t.open("sessionStart");
        await t.scope({project:"p",checkout:"c",session:"s2"});
        await t.page.locator('[data-session="b1"]').click();
        assert.equal(await t.page.locator('[data-session="b1"]').getAttribute("aria-pressed"),"true");
        await t.scope({project:"p",checkout:"c",session:"s1"});
        // Focus back on toolbar button so stage focus from clicking b1 does not trigger inTerminal guard.
        await t.page.locator('[data-action="start"]').focus();
        await t.state({sessions:[a1,a2,a3,b1,b2]});
        await t.answer(started.number,a3);
        await t.changed();
        await t.page.locator('[data-session="a3"]').waitFor();
        await t.settle();
        assert.equal(await t.page.locator('[data-session="a3"]').getAttribute("aria-pressed"),"true","tab pick in s2 must not suppress new shell selection in s1");
    },
    async "extra shells restores focus to empty state when last shell exits while surface .note holds focus (Step 4 P5A-8)"(t) {
        const sh1 = {id:"sh-p5a8",project:"p",parent:"s1",source:"ccc",title:"터미널 1",state:"running",mode:"pty",refs:{runtime:"shell",environment:"local",cwdRef:"c"}};
        await t.on("sessionClaim",{failure:{code:"not-owner"}});
        await t.on("sessionRead",{answer:{screen:"$ ",offset:2,total:2,cols:80,rows:24,running:true,owner:false}});
        await t.state({projects:[project],sessions:[sh1]});
        await t.panel("terminal",{project:"p",checkout:"c",session:"s1"});
        const takeOverBtn = t.page.locator(".term .note button").first();
        await takeOverBtn.waitFor();
        await takeOverBtn.focus();
        // Last shell disappears -> note hides and focus must rest on .ui-empty (never BODY)!
        await t.state({projects:[project],sessions:[]});
        await t.changed();
        await t.page.locator(".ui-empty").waitFor();
        await t.settle();
        const active = await t.page.evaluate(() => ({tag:document.activeElement?.tagName,cls:document.activeElement?.className}));
        assert.notEqual(active.tag,"BODY","hiding focused .note when last shell disappears must not drop focus to BODY");
        assert.match(active.cls ?? "",/ui-empty/);
    },
    async "Pass 11 archive: open project select defers setOptions during background store updates and flushes after close/blur (Pass 11 sessions #4)"(t) {
        const p1 = {id:"p1",name:"가게",archived:false,checkouts:[{id:"c1",path:"/p1",state:"ready"}]};
        const p2 = {id:"p2",name:"창고",archived:false,checkouts:[{id:"c2",path:"/p2",state:"ready"}]};
        const s1 = {id:"s1",project:"p1",title:"가게 대화",state:"exited",completed:true,source:"ccc",refs:{runtime:"claude",cwdRef:"c1"}};
        const s2 = {id:"s2",project:"p2",title:"창고 대화",state:"exited",completed:true,source:"ccc",refs:{runtime:"claude",cwdRef:"c2"}};
        await t.state({projects:[p1,p2],sessions:[s1,s2]});
        await t.on("conversationFolders",{answer:{folders:[],incomplete:false}});
        await t.panel("archive",{});
        const picker = t.page.getByRole("combobox",{name:"프로젝트"});
        await picker.waitFor();
        await picker.click();
        await t.page.getByRole("option",{name:"가게"}).click();
        await t.page.locator('[data-key="s:s1"]').waitFor();

        // Reopen picker, then background store update unarchives s1 (removing p1 from archived groups):
        await picker.click();
        const menu = t.page.locator(".ui-menu:popover-open");
        await menu.waitFor();
        await t.state({projects:[p1,p2],sessions:[{...s1,completed:undefined},s2]});
        await t.changed();
        await t.settle();
        // Open popover & button label MUST NOT be mutated while open!
        assert.equal(await menu.isVisible(),true,"archive select popover stays open on background update");
        assert.equal(await picker.textContent(),"가게","archive select face must not reset while open");

        // Close popover and blur picker -> deferred setOptions flushes cleanly to "모든 프로젝트" and drops "가게"!
        await t.page.mouse.click(5,5);
        await menu.waitFor({state:"detached"});
        await t.page.getByRole("searchbox",{name:"보관한 대화 검색"}).focus();
        await t.settle();
        assert.equal(await picker.textContent(),"모든 프로젝트","deferred archive options flush on close/blur");
        await picker.click();
        assert.equal(await t.page.getByRole("option",{name:"가게"}).count(),0,"removed project option dropped after flush");
        await t.page.getByRole("option",{name:"창고"}).waitFor();
    },
    async "Pass 14 sessions: archive preserves focus on expanded group section across redraws and shells tabs has role=group (Pass 14 sessions #14 & #15)"(t) {
        const p1 = {id:"p1",name:"가게",archived:false,checkouts:[{id:"c1",path:"/p1",state:"ready"}]};
        const many = Array.from({length:12},(_,i) => ({id:`s${i}`,project:"p1",title:`대화 ${i}`,state:"exited",completed:true,source:"ccc",refs:{runtime:"claude",cwdRef:"c1"}}));
        await t.state({projects:[p1],sessions:many});
        await t.on("conversationFolders",{answer:{folders:[],incomplete:false}});
        await t.panel("archive",{});
        const moreBtn = t.page.locator('[data-key="o:p1"]');
        await moreBtn.waitFor();
        await moreBtn.focus();
        await moreBtn.click();
        await t.page.waitForFunction(() => document.activeElement?.getAttribute("data-group") === "p1");
        // Trigger background store redraw while focus rests on <section data-group="p1">:
        await t.state({projects:[p1],sessions:[...many,{id:"s7",project:"p1",title:"대화 7",state:"exited",completed:true,source:"ccc",refs:{runtime:"claude",cwdRef:"c1"}}]});
        await t.changed();
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement?.getAttribute("data-group")),"p1","archive redraw must keep focus on expanded group section, not BODY");
        await t.close();

        // #15: shells .tabs bar carries role="group" with aria-label="이 세션의 터미널"
        const parent = {id:"parent1",project:"p1",title:"메인",state:"running",source:"ccc",refs:{runtime:"claude"}};
        const child = {id:"child1",project:"p1",title:"터미널 1",state:"running",mode:"pty",parent:"parent1",source:"ccc",refs:{runtime:"shell",environment:"local",cwdRef:"c1"}};
        await t.state({projects:[p1],sessions:[parent,child]});
        await t.panel("terminal",{project:"p1",session:"parent1"});
        const tabsBar = t.page.locator(".tabs");
        await tabsBar.waitFor();
        assert.equal(await tabsBar.getAttribute("role"),"group","shells .tabs must carry role=group for aria-label");
        assert.equal(await tabsBar.getAttribute("aria-label"),"이 세션의 터미널");
    },
    async "Pass 15 sessions: shells clears wanted checkout after decided failure and archive silently closes open select when tools hide (Pass 15 sessions #1 & minor)"(t) {
        // #1: decided failure (folder-missing) on checkout c1 -> switching to c2 sends c2 on retry!
        const p1 = {id:"p1",name:"가게",archived:false,checkouts:[{id:"c1",path:"/p1/1",state:"ready"},{id:"c2",path:"/p1/2",state:"ready"}]};
        const parent = {id:"parent1",project:"p1",title:"메인",state:"running",source:"ccc",refs:{runtime:"claude",cwdRef:"c1"}};
        await t.state({projects:[p1],sessions:[parent]});
        await t.on("sessionStart",{failure:{code:"folder-missing",kind:"state",text:"폴더 없음"}});
        await t.panel("terminal",{project:"p1",checkout:"c1",session:"parent1"});
        const addBtn = t.page.locator('[data-action="start"]');
        await addBtn.waitFor();
        await addBtn.click();
        await t.page.waitForFunction(() => globalThis.t.calls.filter(c => c.action === "sessionStart").length === 1);
        assert.equal((await t.calls("sessionStart"))[0].params.checkout,"c1");

        await t.on("sessionStart",{answer:{session:{id:"sh-c2",project:"p1",parent:"parent1",title:"터미널",state:"running",mode:"pty",source:"ccc",refs:{runtime:"shell",environment:"local",cwdRef:"c2"}}}});
        await t.scope({project:"p1",checkout:"c2",session:"parent1"});
        await addBtn.click();
        await t.page.waitForFunction(() => globalThis.t.calls.filter(c => c.action === "sessionStart").length === 2);
        assert.equal((await t.calls("sessionStart"))[1].params.checkout,"c2","retry after decided error must send updated checkout c2");
        await t.close();

        // minor: archive silently closes open project select and resets aria-expanded when tools hide!
        const s1 = {id:"s1",project:"p1",title:"가게 대화",state:"exited",completed:true,source:"ccc",refs:{runtime:"claude",cwdRef:"c1"}};
        await t.state({projects:[p1],sessions:[s1]});
        await t.on("conversationFolders",{answer:{folders:[],incomplete:false}});
        await t.panel("archive",{});
        const picker = t.page.getByRole("combobox",{name:"프로젝트"});
        await picker.waitFor();
        await picker.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        await t.state({projects:[p1],sessions:[]});
        await t.changed();
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"hiding archive tools must close open project popover");
        assert.equal(await t.page.locator(".put-tools .ui-select").getAttribute("aria-expanded"),"false","hiding archive tools must reset aria-expanded=false synchronously");
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","hiding archive tools must not drop focus to BODY");
    },
    async "Pass 16 sessions: hidden/project-view work stops firing delegateResult (Pass 16 sessions #2)"(t) {
        // #2: open work panel on session pm1 with exited pipe child cp1 -> switch to project overview -> delegate.changed fires 0 new delegateResult RPCs!
        const p1 = {id:"p1",name:"가게",archived:false,checkouts:[{id:"c1",path:"/p1",state:"ready"}]};
        const pm1 = {id:"pm1",project:"p1",title:"부모",state:"running",mode:"pty",source:"ccc",refs:{runtime:"claude",environment:"local",cwdRef:"c1"}};
        const cp1 = {id:"cp1",project:"p1",parent:"pm1",origin:"agent",title:"하위",state:"exited",mode:"pipe",source:"ccc",refs:{runtime:"claude",environment:"local",cwdRef:"c1"}};
        await t.state({projects:[p1],sessions:[pm1,cp1]});
        await t.on("sessionRead",{held:true});
        await t.on("talkRead",{held:true});
        await t.on("threadRead",{answer:{project:"p1",main:null,threads:[],decisions:[],turns:0,stopped:false,most:3}});
        await t.on("delegateResult",{answer:{result:"완료 결과"}});
        await t.middle({project:"p1",session:"pm1"});
        await t.page.locator(".work-strip button").first().click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "delegateResult"));
        const callsBeforeProject = (await t.calls("delegateResult")).length;
        await t.scope({project:"p1"});
        await t.settle();
        await t.tell("delegate.changed",{project:"p1",session:"cp1"});
        await t.settle();
        assert.equal((await t.calls("delegateResult")).length,callsBeforeProject,"switching to project overview must clear work and stop delegateResult RPCs");
    },
    async "Pass 17 sessions: hiding archive panel silently closes open project select popover (Pass 17 sessions #5)"(t) {
        const p1 = {id:"p1",name:"가게",archived:false,checkouts:[{id:"c1",path:"/p1",state:"ready"}]};
        const p2 = {id:"p2",name:"창고",archived:false,checkouts:[{id:"c2",path:"/p2",state:"ready"}]};
        const s1 = {id:"s1",project:"p1",title:"가게 대화",state:"exited",completed:true,source:"ccc",refs:{runtime:"claude",cwdRef:"c1"}};
        const s2 = {id:"s2",project:"p2",title:"창고 대화",state:"exited",completed:true,source:"ccc",refs:{runtime:"claude",cwdRef:"c2"}};
        await t.state({projects:[p1,p2],sessions:[s1,s2]});
        await t.on("conversationFolders",{answer:{folders:[],incomplete:false}});
        await t.panel("archive",{});
        const picker = t.page.getByRole("combobox",{name:"프로젝트"});
        await picker.waitFor();
        await picker.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        assert.equal(await picker.getAttribute("aria-expanded"),"true");
        await t.visible(false);
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"setVisible(false) must close open archive project select popover");
        assert.equal(await picker.getAttribute("aria-expanded"),"false","setVisible(false) must reset archive picker aria-expanded=false");
    },
};
