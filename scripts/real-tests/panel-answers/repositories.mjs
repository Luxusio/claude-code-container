import { strict as assert } from "node:assert";

const overview = {folders:[{checkout:"c",path:"/w/shop/web",name:"web",state:"ready",sessions:0,inside:"/w/shop"}],repositories:[],others:[]};
async function begin(t) {
    await t.on("repositoryList",{answer:overview});
    await t.on("repositoryProviders",{answer:{providers:[]}});
    await t.panel("repositories",{project:"p"});
    await t.settle();
    await t.page.getByRole("button",{name:"원격 저장소 추가"}).click();
    await t.page.getByLabel("저장소 주소").fill("https://host/a.git");
}

export const parts = {
    async "a folder that is connected from the list leaves the open form alone"(t) {
        await begin(t);
        await t.on("checkoutConnect",{answer:{}});
        await t.page.getByRole("button",{name:"저장소 폴더 연결"}).click();
        await t.settle();
        assert.equal(await t.page.getByLabel("저장소 주소").inputValue(),"https://host/a.git");
    },
    async "why a folder could not be connected from the list is said although a form is open"(t) {
        await begin(t);
        await t.on("checkoutConnect",{failure:{code:"folder-taken",kind:"input"}});
        await t.page.getByRole("button",{name:"저장소 폴더 연결"}).click();
        await t.page.getByText(/이미 다른 프로젝트에 연결된 폴더입니다/).waitFor();
    },
    async "going on without the remote takes the base that the button names, whatever is typed by then"(t) {
        await t.on("repositoryList",{answer:{folders:[],repositories:[{id:"r",kind:"managed",name:"shop",url:"https://host/a.git"}],others:[]}});
        await t.on("repositoryProviders",{answer:{providers:[]}});
        await t.panel("repositories",{project:"p"});
        await t.settle();
        await t.page.getByRole("button",{name:/작업 사본/}).first().click();
        const base = t.page.getByLabel("기준 브랜치 또는 커밋");
        await base.fill("main");
        await t.page.getByRole("button",{name:"만들기",exact:true}).click();
        const first = await t.open("repositoryFork");
        await t.fail(first.number,{code:"remote-unreachable",details:{known:{ref:"refs/remotes/origin/main",sha:"1".repeat(40)}}});
        const known = t.page.getByRole("button",{name:/마지막으로 받은/});
        await known.waitFor();
        await base.fill("other");
        await known.click();
        const {params} = await t.open("repositoryFork");
        assert.deepEqual([params.base,params.offline],["main",true]);
    },
    async "trying an address again takes the one that stands in the form by then"(t) {
        await begin(t);
        await t.page.getByRole("button",{name:"추가",exact:true}).click();
        await t.fail((await t.open("repositoryAdd")).number,{code:"remote-unreachable",kind:"outside"});
        await t.page.getByLabel("저장소 주소").fill("https://host/b.git");
        await t.page.getByRole("button",{name:"다시 시도"}).click();
        assert.equal((await t.open("repositoryAdd")).params.url,"https://host/b.git");
    },
    async "a path that leads nowhere is a mistake at its field, and no way back to this panel is offered"(t) {
        const missing = {failure:{code:"folder-missing",kind:"state"}};
        await t.on("repositoryList",{answer:{...overview,folders:[{...overview.folders[0],inside:undefined,state:"missing"}]}});
        await t.on("repositoryProviders",{answer:{providers:[]}});
        await t.on("checkoutConnect",missing);
        await t.on("repositoryRelink",missing);
        await t.panel("repositories",{project:"p"});
        for (const [form,label] of [["내 폴더 연결","폴더 경로"],["새 위치 연결","새 위치"]]) {
            await t.page.getByRole("button",{name:form}).click();
            const field = t.page.getByLabel(label);
            await field.fill("/nowhere");
            await field.press("Enter");
            await t.page.locator(".ui-field").filter({has:field}).getByText(/폴더를 찾을 수 없습니다. 경로를 확인하세요/).waitFor();
            assert.equal(await field.evaluate(e => e === document.activeElement),true);
            assert.equal(await t.page.locator(".repos-status").innerText(),"");
            await t.page.getByRole("button",{name:"취소"}).click();
        }
    },
    async "a missing folder that nobody typed is said without a way that leads to this panel"(t) {
        await begin(t);
        await t.on("checkoutConnect",{failure:{code:"folder-missing",kind:"state"}});
        await t.page.getByRole("button",{name:"저장소 폴더 연결"}).click();
        await t.page.locator(".repos-status").getByText(/폴더를 찾을 수 없습니다/).waitFor();
        assert.equal(await t.page.getByRole("button",{name:"저장소 열기"}).count(),0);
    },
    async "a copy that is being made is not called interrupted, and offers nothing until it is complete"(t) {
        const copy = {copy:"k",path:"/w/shop--a",branch:"a",state:"planned",missing:false};
        await t.on("repositoryList",{answer:{folders:[],repositories:[],others:[{...copy,making:true}]}});
        await t.on("repositoryProviders",{answer:{providers:[]}});
        await t.panel("repositories",{project:"p"});
        const row = t.page.locator(".repos-folder");
        await row.getByText("준비하는 중").waitFor();
        assert.equal(await row.getByRole("button").count(),0);
        await t.on("repositoryList",{answer:{folders:[],repositories:[],others:[copy]}});
        await t.tell("repository.changed",{project:"p"});
        await row.getByText("준비가 중단됨").waitFor();
        assert.equal(await row.getByRole("button").count(),3);
    },
    async "a folder that cannot be disconnected has one reason, not all there are"(t) {
        const folder = {path:"/w/a",state:"ready",sessions:1};
        await t.on("repositoryList",{answer:{folders:[{...folder,checkout:"a"},{...folder,checkout:"b",path:"/w/b"}],repositories:[],others:[]}});
        await t.on("repositoryProviders",{answer:{providers:[]}});
        await t.panel("repositories",{project:"p"});
        const said = async code => {
            await t.on("checkoutDisconnect",{failure:{code,kind:"state",text:"What the server says in English."}});
            await t.page.getByRole("button",{name:"연결 해제"}).first().click();
            return t.page.locator(".repos-status .ui-notice > p").innerText();
        };
        assert.equal(await said("in-use"),"이 폴더에서 실행 중인 세션을 먼저 종료하세요.");
        await t.page.getByRole("button",{name:"닫기"}).click();
        assert.match(await said("last-folder"),/마지막 폴더라/);
    },
    async "a long name without spaces stays in the panel"(t) {
        await t.page.setViewportSize({width:380,height:700});
        const name = "아주긴이름".repeat(20);
        await t.on("repositoryList",{answer:{folders:[{checkout:"c",path:"/w/" + name,state:"ready",sessions:0,repository:"r",branch:"feature-" + "x".repeat(90),changes:0}],repositories:[{id:"r",kind:"folder",name}],others:[]}});
        await t.on("repositoryProviders",{answer:{providers:[]}});
        await t.panel("repositories",{project:"p"});
        await t.page.getByRole("button",{name:"작업 사본 만들기"}).click();
        assert.deepEqual(await t.page.locator(".repos-body").evaluate(e => [...e.querySelectorAll("*")].filter(c => c.getBoundingClientRect().right > innerWidth).map(c => c.tagName + "." + c.className)),[]);
    },
    async "a folder that Git cannot read, or whose repository was moved, tells the way out"(t) {
        const folder = (checkout,more) => ({checkout,path:"/w/" + checkout,state:"ready",sessions:0,repository:"r",...more});
        await t.on("repositoryList",{answer:{folders:[folder("a",{unreadable:true}),folder("b",{links:"source-missing"}),folder("c",{links:"path-mismatch"})],
            repositories:[{id:"r",kind:"linked",name:"shop"}],others:[]}});
        await t.on("repositoryProviders",{answer:{providers:[]}});
        await t.panel("repositories",{project:"p"});
        await t.settle();
        const row = n => t.page.locator(".repos-folder").nth(n), git = n => row(n).getByRole("button",{name:"Git 열기"});
        assert.equal(await git(0).count(),1);
        await row(1).getByText(/원본 저장소 폴더에서 git worktree repair/).waitFor();
        await row(2).getByText(/이 폴더에서 git worktree repair/).waitFor();
        assert.equal(await git(1).count() + await git(2).count(),0);
    },
    async "the keyboard goes back to the same button of a list that was drawn anew, and never on to another action"(t) {
        const folder = changes => ({checkout:"c",path:"/w/shop",state:"ready",sessions:0,repository:"r",branch:"main",changes});
        const list = (changes,kind = "folder") => t.on("repositoryList",{answer:{folders:[folder(changes)],repositories:kind ? [{id:"r",kind,name:"shop"}] : [],others:[]}});
        const at = () => t.page.evaluate(() => { const e = document.activeElement; return e.matches("button,input") ? e.textContent || "input" : e.className || e.tagName; });
        const again = async (...now) => { await list(...now); await t.tell("repository.changed",{project:"p"}); await t.page.waitForTimeout(300); await t.settle(); };
        const copy = t.page.getByRole("button",{name:"작업 사본 만들기"}), cancel = t.page.getByRole("button",{name:"취소"});
        await list(0);
        await t.on("repositoryProviders",{answer:{providers:[]}});
        await t.panel("repositories",{project:"p"});
        await copy.press("Enter");
        await again(1);
        await cancel.press("Enter");
        assert.equal(await at(),"작업 사본 만들기");
        await copy.press("Enter");
        await again(2,"");
        await cancel.press("Enter");
        assert.equal(await at(),"repos-list");
        // A second Enter on a base that was offered must not make the copy.
        await again(0);
        await copy.press("Enter");
        const candidates = [{ref:"refs/heads/main",sha:"1".repeat(40)},{ref:"refs/remotes/origin/main",sha:"2".repeat(40)}];
        await t.on("repositoryFork",{failure:{code:"base-ambiguous",kind:"input",details:{candidates}}});
        await t.page.getByRole("button",{name:"만들기",exact:true}).click();
        await t.page.getByRole("button",{name:/11111111/}).press("Enter");
        assert.equal(await at(),"H3");
        // The button of a notice goes with it.
        await cancel.press("Enter");
        await t.on("repositoryClean",{answer:{}});
        await t.on("checkoutConnect",{failure:{code:"busy",kind:"state"}});
        await t.on("repositoryList",{answer:{folders:[{...folder(0),repository:undefined,inside:"/w"}],repositories:[],others:[]}});
        await t.tell("repository.changed",{project:"p"});
        await t.page.getByRole("button",{name:"저장소 폴더 연결"}).click();
        await t.page.locator(".repos-status").getByRole("button",{name:"닫기"}).press("Enter");
        assert.equal(await at(),"repos-list");
    },
    async "a button of the list that is held down while the list changes gets its click"(t) {
        const show = changes => t.on("repositoryList",{answer:{folders:[{checkout:"c",path:"/w/shop",state:"ready",sessions:0,repository:"r",branch:"main",changes}],repositories:[{id:"r",kind:"folder",name:"shop"}],others:[]}});
        await show(0);
        await t.on("repositoryProviders",{answer:{providers:[]}});
        await t.panel("repositories",{project:"p"});
        await t.settle();
        await t.page.getByRole("button",{name:"Git 열기"}).hover();
        await t.page.mouse.down();
        await show(3);
        await t.tell("repository.changed",{project:"p"});
        await t.page.waitForTimeout(400);
        await t.settle();
        await t.page.mouse.up();
        assert.deepEqual(await t.opened(),[["git",{project:"p",checkout:"c"}]]);
        await t.page.getByText("변경 3").waitFor();
    },
    async "who comes back to a project in which something still runs reads what that is"(t) {
        await begin(t);
        await t.page.getByRole("button",{name:"추가",exact:true}).click();
        const said = t.page.locator(".repos-status > p");
        const asked = await t.open("repositoryAdd");
        await t.scope({project:"q"});
        await t.settle();
        assert.equal(await said.textContent(),"");
        await t.scope({project:"p"});
        await t.settle();
        assert.match(await said.textContent(),/복제하는 중입니다/);
        await t.answer(asked.number,{name:"a"});
        await t.page.getByText("a 저장소를 추가했습니다.").waitFor();
    },
    async "renders Korean Git operation badges, tag labels, provider-row error notice, and keeps search visible on provider refresh failure (Batch 10A)"(t) {
        const folders = [
            {checkout:"c1",path:"/w/r1",state:"ready",sessions:0,repository:"r",branch:"main",changes:1,operation:"merge"},
            {checkout:"c2",path:"/w/r2",state:"ready",sessions:0,repository:"r",branch:"feat",changes:0,operation:"cherry-pick"},
        ];
        await t.on("repositoryList",{answer:{folders,repositories:[{id:"r",kind:"managed",name:"shop",url:"https://host/a.git"}],others:[]}});
        await t.on("repositoryProviders",{answer:{providers:[{id:"gh",title:"GitHub"}]}});
        await t.panel("repositories",{project:"p"});
        await t.settle();
        await t.page.getByText("병합 진행 중").waitFor();
        await t.page.getByText("체리픽 진행 중").waitFor();

        // Tag candidate in base-ambiguous shows "태그" (not "로컬").
        await t.page.getByRole("button",{name:"작업 사본 만들기"}).click();
        await t.on("repositoryFork",{failure:{code:"base-ambiguous",kind:"input",details:{candidates:[{ref:"refs/tags/v1.0",sha:"3".repeat(40)}]}}});
        await t.page.getByRole("button",{name:"만들기",exact:true}).click();
        await t.page.getByRole("button",{name:/v1\.0 33333333 태그/}).waitFor();
        await t.page.getByRole("button",{name:"취소"}).click();

        // Provider search failure in background while typing does not hide .repos-search; failed provider-row addRepository shows notice instead of URL field error.
        await t.page.getByRole("button",{name:"원격 저장소 추가"}).click();
        const searchBox = t.page.locator(".repos-search");
        await searchBox.waitFor();
        const nameInput = t.page.getByLabel("이름");
        await nameInput.focus();
        await nameInput.fill("shop");
        await t.on("repositoryProviders",{failure:{code:"offline",kind:"outside"}});
        await t.tell("repository.changed",{project:"p"});
        await t.settle();
        assert.equal(await searchBox.isVisible(),true,"background provider failure must not hide active search");

        await t.on("repositorySearch",{answer:{repositories:[{id:"1",name:"shop-api",cloneUrl:"https://host/shop-api.git"}]}});
        await t.page.getByRole("button",{name:"찾기",exact:true}).click();
        await t.on("repositoryAdd",{failure:{code:"url-invalid",kind:"input",text:"잘못된 주소"}});
        await t.page.getByRole("button",{name:/shop-api/}).click();
        await t.page.locator(".repos-status .ui-notice").waitFor();
        assert.equal(await t.page.locator(".ui-field").filter({has:t.page.getByLabel("저장소 주소")}).locator(".ui-error").count(),0);

        // Switching projects aborts an open confirm dialog (question AbortController).
        await t.page.getByRole("button",{name:"취소"}).click();
        await t.on("repositoryList",{answer:{folders:[{checkout:"c1",path:"/w/r1",state:"ready",sessions:0,repository:"r",copy:"cp1",branch:"main",changes:0}],repositories:[{id:"r",kind:"managed",name:"shop",url:"https://host/a.git"}],others:[]}});
        await t.tell("repository.changed",{project:"p"});
        await t.on("repositoryInspect",{answer:{path:"/w/r1",branch:"main",contents:"h",missing:false,objections:[],commits:[],unpushed:0,files:[],submoduleWork:[],users:[],unreadable:[],nested:[],ignored:[],ignoredCount:0,tags:[],unlocated:[]}});
        await t.page.getByRole("button",{name:"정리",exact:true}).click();
        await t.page.locator("dialog[open]").waitFor();
        await t.scope({project:"q"});
        await t.settle();
        assert.equal(await t.page.locator("dialog[open]").count(),0,"switching project must abort open confirm dialog");
        assert.equal((await t.calls("repositoryClean")).length,0,"aborted confirm must not send repositoryClean");
    },
    async "repository clean shows Korean wording for remains and environment-unknown objections on a fresh panel without raw codes (Step 4 D#13)"(t) {
        const folders = [{checkout:"c1",path:"/w/r1",state:"ready",sessions:0,repository:"r",copy:"cp1",branch:"main",changes:0}];
        await t.on("repositoryList",{answer:{folders,repositories:[{id:"r",kind:"managed",name:"shop",url:"https://host/a.git"}],others:[]}});
        await t.on("repositoryProviders",{answer:{providers:[]}});
        await t.panel("repositories",{project:"p"});
        await t.settle();
        await t.on("repositoryInspect",{answer:{
            path:"/w/r1",branch:"main",contents:"h",missing:false,
            objections:[
                {code:"remains",message:"정리가 중간에 끊겼습니다."},
                {code:"environment-unknown",message:"Docker did not reply."},
            ],
            commits:[],unpushed:0,files:[],submoduleWork:[],users:[],unreadable:[],nested:[],ignored:[],ignoredCount:0,tags:[],unlocated:[],
        }});
        await t.page.getByRole("button",{name:"정리",exact:true}).click();
        const notice = t.page.locator(".repos-status .ui-notice");
        await notice.waitFor();
        const text = await notice.innerText();
        assert.match(text,/정리가 중간에 끊겨/);
        assert.match(text,/Docker 컨테이너/);
        assert.doesNotMatch(text,/\(remains\)|\(environment-unknown\)/);
    },
    async "closing service select popover flushes deferred non-empty repositoryProviders while focus remains inside search (Step 4 P2C-14)"(t) {
        await t.on("repositoryList",{answer:{folders:[],repositories:[],others:[]}});
        await t.on("repositoryProviders",{answer:{providers:[{id:"gh",title:"GitHub"}]}});
        await t.panel("repositories",{project:"p"});
        await t.settle();
        await t.page.getByRole("button",{name:"저장소 추가"}).click();
        const service = t.page.locator(".repos-search .ui-select");
        await service.waitFor();
        await service.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        // While dropdown is open, repositoryProviders updates with a new non-empty list.
        const beforeCount = (await t.calls("repositoryProviders")).length;
        await t.on("repositoryProviders",{answer:{providers:[{id:"gh",title:"GitHub"},{id:"gl",title:"GitLab"}]}});
        await t.tell("repository.changed",{project:"p"});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "repositoryProviders").length > n,beforeCount);
        await t.settle();
        // Close dropdown with Escape (focus stays on service inside .repos-search!).
        await t.page.keyboard.press("Escape");
        await t.page.locator(".ui-menu:popover-open").waitFor({state:"hidden"});
        await t.settle();
        // Reopen dropdown -> GitLab MUST be present immediately!
        await service.click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"GitLab"}).waitFor();
    },
    async "locking during repositoryAdd disables provider search result rows with muted styling and aria-disabled (Step 4 P3C-11)"(t) {
        await t.on("repositoryList",{answer:{folders:[],repositories:[],others:[]}});
        await t.on("repositoryProviders",{answer:{providers:[{id:"gh",title:"GitHub"}]}});
        await t.on("repositorySearch",{answer:{repositories:[{id:"1",name:"repo-one",cloneUrl:"https://host/one.git"},{id:"2",name:"repo-two",cloneUrl:"https://host/two.git"}]}});
        await t.panel("repositories",{project:"p"});
        await t.settle();
        await t.page.getByRole("button",{name:"원격 저장소 추가"}).click();
        await t.page.getByRole("button",{name:"찾기",exact:true}).click();
        const rows = t.page.locator(".repos-search button.ui-row-main");
        await rows.nth(1).waitFor();
        await t.on("repositoryAdd",{held:true});
        await rows.nth(0).click();
        const req = await t.open("repositoryAdd");
        assert.equal(await rows.nth(0).getAttribute("aria-disabled"),"true");
        assert.equal(await rows.nth(1).getAttribute("aria-disabled"),"true");
        assert.match(await rows.nth(1).getAttribute("aria-description"),/앞선 작업이 끝나면/);
        assert.equal(await rows.nth(1).evaluate(el => getComputedStyle(el).cursor),"help");
        // Cold-Eyes R1: clicking a locked search row explains why via tooltip and sends no second repositoryAdd!
        await rows.nth(1).click({force:true});
        await t.page.locator(".ui-tip:popover-open").getByText(/앞선 작업이 끝나면/).waitFor();
        assert.equal((await t.calls("repositoryAdd")).length,1);
        await t.fail(req.number,{code:"offline",kind:"outside",text:"offline"});
        await t.settle();
        assert.equal(await rows.nth(1).getAttribute("aria-disabled"),null,"rows unlock after request ends");
    },
    async "repositoryFork keeps separate unconfirmed requestId per repository instead of overwriting (Step 4 P4D-20)"(t) {
        await t.on("repositoryList",{answer:{folders:[],repositories:[
            {id:"r1",kind:"managed",name:"repo-one",url:"https://host/one.git"},
            {id:"r2",kind:"managed",name:"repo-two",url:"https://host/two.git"},
        ],others:[]}});
        await t.on("repositoryProviders",{answer:{providers:[]}});
        await t.on("repositoryFork",{failure:{code:"unconfirmed",kind:"unsure"}});
        await t.panel("repositories",{project:"p"});
        await t.settle();
        const fork = async idx => {
            await t.page.getByRole("button",{name:"작업 사본 만들기"}).nth(idx).click();
            await t.page.getByLabel("기준 브랜치 또는 커밋").fill("main");
            await t.page.getByRole("button",{name:"만들기",exact:true}).click();
            await t.settle();
            await t.page.getByRole("button",{name:"취소"}).click();
            await t.settle();
        };
        await fork(0);
        await fork(1);
        await fork(0);
        const ids = (await t.calls("repositoryFork")).map(c => c.params.requestId);
        assert.equal(ids.length,3);
        assert.notEqual(ids[0],ids[1],"distinct repositories must get distinct requestIds");
        assert.equal(ids[2],ids[0],"retrying first repository must reuse its unconfirmed requestId");
    },
    async "slow clone on one project keeps Git 열기 navigable and leaves another project unlocked on switch (Step 4 P6C projects #3)"(t) {
        await t.on("repositoryList",{answer:"=>({folders:[{checkout:'c-' + asked.project,path:'/' + asked.project,state:'ready',repository:'r-' + asked.project,sessions:0}],repositories:[{id:'r-' + asked.project,kind:'managed',name:'repo-' + asked.project,url:'https://host/' + asked.project + '.git'}],others:[]})"});
        await t.on("repositoryProviders",{answer:{providers:[]}});
        await t.on("repositoryAdd",{held:true});
        await t.panel("repositories",{project:"pA"});
        await t.settle();
        await t.page.getByRole("button",{name:"원격 저장소 추가"}).click();
        await t.page.getByLabel("저장소 주소").fill("https://host/new.git");
        await t.page.getByRole("button",{name:"추가",exact:true}).click();
        const cloneReq = await t.open("repositoryAdd");
        // Pure navigation "Git 열기" stays unlocked even while Project A is cloning!
        const gitBtnA = t.page.getByRole("button",{name:"Git 열기"});
        assert.equal(await gitBtnA.getAttribute("aria-disabled"),null,"Git 열기 must remain unlocked while cloning");
        await gitBtnA.click();
        assert.deepEqual((await t.opened()).at(-1),["git",{project:"pA",checkout:"c-pA"}]);
        // Switch to Project B while Project A is still cloning -> B buttons AND shared addForm submit are unlocked!
        await t.scope({project:"pB"});
        await t.settle();
        assert.equal(await t.page.getByRole("button",{name:"원격 저장소 추가"}).getAttribute("aria-disabled"),null,"Project B actions must not be locked by Project A clone");
        assert.equal(await t.page.getByRole("button",{name:"내 폴더 연결"}).getAttribute("aria-disabled"),null);
        await t.page.getByRole("button",{name:"원격 저장소 추가"}).click();
        const addBtnB = t.page.getByRole("button",{name:"추가",exact:true});
        assert.equal(await addBtnB.getAttribute("aria-busy"),null,"shared addForm submit must not stay aria-busy after switching to Project B");
        await t.page.getByLabel("저장소 주소").fill("https://host/b.git");
        await addBtnB.click();
        const cloneReqB = await t.open("repositoryAdd",1);
        assert.equal(cloneReqB.params.project,"pB","Project B must be able to submit addForm while Project A clone is still in flight");
        // Resolving Project A while Project B is still cloning must NOT clear Project B's aria-busy!
        await t.answer(cloneReq.number,{name:"new"});
        await t.settle();
        assert.equal(await addBtnB.getAttribute("aria-busy"),"true","settling Project A must not clear Project B's active submit busy state");
        await t.answer(cloneReqB.number,{name:"b"});
        await t.settle();
    },
    async "Pass 12 repositories: closing addForm while search is focused flushes pending empty providers so reopen hides stale search (Pass 12 repositories #2)"(t) {
        await t.on("repositoryList",{answer:{folders:[],repositories:[],others:[]}});
        await t.on("repositoryProviders",{answer:{providers:[{id:"gh",title:"GitHub"}]}});
        await t.panel("repositories",{project:"p"});
        await t.settle();
        await t.page.getByRole("button",{name:"원격 저장소 추가"}).click();
        const searchInput = t.page.getByLabel("이름");
        await searchInput.waitFor();
        await searchInput.focus();
        // Background update removes all providers while focus is inside search -> deferred into pendingProviders = []!
        const beforeProv = (await t.calls("repositoryProviders")).length;
        await t.on("repositoryProviders",{answer:{providers:[]}});
        await t.tell("repository.changed",{project:"p"});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "repositoryProviders" && !c.open).length > n,beforeProv);
        await t.settle();
        assert.equal(await t.page.locator(".repos-search").isVisible(),true,"search stays visible while focused");

        // Switch project while search is focused (detaches search without focusout!) and fail next repositoryProviders -> reopen addForm MUST flush pendingProviders = [] and hide search!
        await t.on("repositoryProviders",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.scope({project:"q"});
        await t.settle();
        await t.page.getByRole("button",{name:"원격 저장소 추가"}).click();
        await t.settle();
        assert.equal(await t.page.locator(".repos-search").isHidden(),true,"reopening addForm after detached close must flush pendingProviders=[] and hide stale search");

        // Detaching addForm via setScope while service select popover is open must reset aria-expanded so reopened form receives provider updates immediately!
        const beforeProv2 = (await t.calls("repositoryProviders")).length;
        await t.on("repositoryProviders",{answer:{providers:[{id:"gh",title:"GitHub"}]}});
        await t.tell("repository.changed",{project:"q"});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "repositoryProviders" && !c.open).length > n,beforeProv2);
        await t.settle();
        const serviceCombo = t.page.locator(".repos-search .ui-select");
        await serviceCombo.waitFor();
        await serviceCombo.click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"GitHub"}).waitFor();
        await t.page.waitForFunction(() => document.querySelector(".repos-search .ui-select")?.getAttribute("aria-expanded") === "true");
        assert.equal(await serviceCombo.getAttribute("aria-expanded"),"true");
        await t.on("repositoryProviders",{answer:{providers:[{id:"gl",title:"GitLab"}]}});
        await t.scope({project:"p"});
        await t.settle();
        await t.page.getByRole("button",{name:"원격 저장소 추가"}).click();
        await t.settle();
        assert.equal(await serviceCombo.getAttribute("aria-expanded"),"false","detached close while service popover open must reset aria-expanded to false");
        await serviceCombo.click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"GitLab"}).waitFor();
    },
    async "Pass 14 repositories: left() tracks inFront when hidden-tab resolves after navigation away, and clearing list restores focus (Pass 14 repositories #21 & #22)"(t) {
        // #21: navigate away while visible (!document.hidden), then hide browser tab -> resolving repositoryInspect must NOT open confirm dialog over another panel!
        const copy = {copy:"k",path:"/w/shop--a",branch:"a",state:"ready",missing:false};
        await t.on("repositoryList",{answer:{folders:[{checkout:"c",path:"/w/shop/web",name:"web",state:"ready",sessions:0,inside:"/w/shop"}],repositories:[{id:"r",kind:"managed",name:"shop",url:"https://host/a.git"}],others:[copy]}});
        await t.on("repositoryProviders",{answer:{providers:[]}});
        await t.on("repositoryInspect",{held:true});
        await t.panel("repositories",{project:"p"});
        const cleanBtn = t.page.getByRole("button",{name:"정리",exact:true});
        await cleanBtn.waitFor();
        await cleanBtn.click();
        const inspect = await t.open("repositoryInspect");
        // Navigate away (inFront -> false), then browser tab hides:
        await t.visible(false);
        await t.page.evaluate(() => {
            Object.defineProperty(document,"hidden",{configurable:true,get:() => true});
            document.dispatchEvent(new Event("visibilitychange"));
        });
        await t.answer(inspect.number,{path:"/w/shop--a",branch:"a",missing:false,objections:[],commits:[],unpushed:0,files:[],submoduleWork:[],users:[],unreadable:[],nested:[],ignored:[],ignoredCount:0,tags:[],unlocated:[],contents:""});
        await t.settle();
        assert.equal(await t.page.locator("dialog[open]").count(),0,"navigated-away repositories panel must not open confirm dialog even when document.hidden=true");
        await t.page.evaluate(() => {
            delete document.hidden;
            document.dispatchEvent(new Event("visibilitychange"));
        });
        await t.visible(true);
        await t.settle();

        // #22: focus button inside .repos-list, then clear scope ({}) -> focus rests on .repos-list (NOT BODY)!
        const btnInList = t.page.locator(".repos-list button").first();
        await btnInList.waitFor();
        await btnInList.focus();
        await t.scope({});
        await t.settle();
        const active = await t.page.evaluate(() => ({tag:document.activeElement?.tagName,cls:document.activeElement?.className}));
        assert.notEqual(active.tag,"BODY","clearing .repos-list on scope change must not drop focus to BODY");
        assert.match(active.cls ?? "",/repos-list/);
    },
    async "Pass 16 repositories: leaving panel before repositoryInspect refuses preserves 변경 열기 action in background toast (Pass 16 repositories #1)"(t) {
        const folders = [
            {checkout:"c1",path:"/w/shop",state:"ready",sessions:0,repository:"r",branch:"main",changes:0},
            {checkout:"c2",path:"/w/shop--a",state:"ready",sessions:0,repository:"r",copy:"cp2",branch:"feat",changes:1},
        ];
        await t.on("repositoryList",{answer:{folders,repositories:[{id:"r",kind:"managed",name:"shop",url:"https://host/a.git"}],others:[]}});
        await t.on("repositoryProviders",{answer:{providers:[]}});
        await t.on("repositoryInspect",{held:true});
        await t.panel("repositories",{project:"p"});
        await t.page.getByRole("button",{name:"정리",exact:true}).click();
        const inspect = await t.open("repositoryInspect");
        await t.visible(false);
        await t.answer(inspect.number,{
            path:"/w/shop--a",branch:"feat",contents:"h",missing:false,
            objections:[{code:"dirty",message:"변경이 남아 있습니다."}],
            commits:[],unpushed:0,files:[{path:"a.ts",code:"M"}],submoduleWork:[],users:[],unreadable:[],nested:[],ignored:[],ignoredCount:0,tags:[],unlocated:[],
        });
        const openChangesBtn = t.page.locator(".ui-toast").getByRole("button",{name:"변경 열기"});
        await openChangesBtn.waitFor();
        await openChangesBtn.click();
        assert.deepEqual((await t.opened()).at(-1),["git",{project:"p",checkout:"c2"}]);
    },
    async "Pass 17 repositories: scope switch mid-press clears old project list immediately and hiding panel closes provider select (Pass 17 W3B)"(t) {
        const foldersP1 = [
            {checkout:"c1",path:"/w/shop",state:"ready",sessions:0,repository:"r",branch:"main",changes:0},
            {checkout:"c2",path:"/w/shop--a",state:"ready",sessions:0,repository:"r",copy:"cp2",branch:"feat",changes:0},
        ];
        await t.on("repositoryList",{answer:"=>asked.project==='p1'?{folders:" + JSON.stringify(foldersP1) + ",repositories:[{id:'r',kind:'managed',name:'shop',url:'https://host/a.git'}],others:[]}:{folders:[],repositories:[],others:[]}"});
        await t.on("repositoryProviders",{answer:{providers:[{id:"gh",title:"GitHub"},{id:"gl",title:"GitLab"}]}});
        await t.on("repositoryInspect",{held:true});
        await t.panel("repositories",{project:"p1"});

        // #6: hold pointer down on p1's 정리 button while switching to p2 (repositoryList held) -> old buttons clear immediately so mouse up fires 0 calls!
        const cleanBtn = t.page.getByRole("button",{name:"정리",exact:true});
        await cleanBtn.waitFor();
        const b = await cleanBtn.boundingBox();
        await t.page.mouse.move(b.x + b.width / 2,b.y + b.height / 2);
        await t.page.mouse.down();
        await t.on("repositoryList",{held:true});
        await t.scope({project:"p2"});
        assert.equal(await t.page.locator(".repos-list button").count(),0,"scope switch mid-press must immediately clear old project buttons");
        await t.page.mouse.up();
        await t.settle();
        assert.equal((await t.calls("repositoryInspect")).length,0,"releasing pointer after scope switch must not invoke old project action");

        // #7: open 원격 저장소 추가 form -> open service select -> setVisible(false) closes popover and resets aria-expanded!
        const listP2 = await t.open("repositoryList");
        await t.answer(listP2.number,{folders:[],repositories:[],others:[]});
        await t.page.getByRole("button",{name:"원격 저장소 추가"}).click();
        const svcSelect = t.page.locator(".repos-form .ui-select").first();
        await svcSelect.waitFor();
        await svcSelect.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        assert.equal(await svcSelect.getAttribute("aria-expanded"),"true");
        await t.visible(false);
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"setVisible(false) must close repositories service select popover");
        assert.equal(await svcSelect.getAttribute("aria-expanded"),"false","setVisible(false) must reset repositories service select aria-expanded=false");
    },
};
