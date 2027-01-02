import { strict as assert } from "node:assert";

const list = {environments:[{id:"docker",title:"Docker",source:"ccc",prepares:true},{id:"local",title:"local",source:"ccc",prepares:false}],profiles:["default"],
    standard:{environment:"docker"},project:null,effective:{environment:"docker",profile:"default"}};
const state = (operation,container = {state:"stopped",id:"c",kept:false}) => ({container,sessions:[],mise:null,newSocket:false,operation});
async function begin(t) {
    await t.on("projectList",{answer:{projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/p",state:"ready"}]}]}});
    await t.on("environmentList",{answer:list});
    await t.on("environmentLeft",{answer:{containers:[]}});
    await t.on("environmentState",{answer:state(null)});
    await t.panel("environments",{project:"p"});
    await t.settle();
    const ids = async () => (await t.calls("environmentPrepare")).map(c => c.params.requestId);
    return {ids,press:async () => { await t.page.getByRole("button",{name:"시작",exact:true}).click(); await t.settle(); },
        found:async operation => { await t.on("environmentState",{answer:state(operation)}); await t.tell("environment.changed",{project:"p"}); await t.page.waitForTimeout(300); await t.settle(); }};
}

export const parts = {
    async "a preparation whose answer was lost keeps its id until it has ended"(t) {
        const {ids,press,found} = await begin(t);
        await t.on("environmentPrepare",{failure:{code:"unconfirmed",kind:"unsure"}});
        await press();
        await press();
        const [first,second] = await ids();
        assert.equal(first,second);
        await found({id:"earlier",action:"prepare",state:"done",phase:"setup",at:1});
        await press();
        assert.equal((await ids())[2],first,"the end of another one says nothing");
        await found({id:first,action:"prepare",state:"failed",phase:"setup",at:1,code:"prepare-failed"});
        await press();
        assert.notEqual((await ids())[3],first);
    },
    async "a refusal about Docker stands in the open question, and nothing is said twice"(t) {
        await begin(t);
        const box = t.page.getByRole("switch"), asked = t.page.locator("dialog[open]");
        await t.on("environmentSocket",{failure:{code:"busy",kind:"state"}});
        await box.click();
        await asked.getByRole("button",{name:"켜기"}).click();
        await t.settle();
        assert.equal(await asked.locator(".ui-notice").count(),1);
        assert.deepEqual(await t.failures(),[]);
        await t.on("environmentSocket",{answer:{}});
        await asked.getByRole("button",{name:"켜기"}).click();
        await t.settle();
        assert.equal(await asked.count(),0);
        assert.deepEqual(await t.said(),[]);
    },
    async "the button of a container that is held down or was pressed is not lost when something else is read"(t) {
        await begin(t);
        const folder = path => ({path}), show = async (folders,container) => { await t.on("environmentState",{answer:{...state(null,container),folders}});
            await t.tell("environment.changed",{project:"p"}); await t.page.waitForTimeout(400); await t.settle(); };
        const at = () => t.page.evaluate(() => document.activeElement.dataset.key ?? document.activeElement.tagName), close = n => t.page.getByRole("button",{name:"거두기",exact:true}).nth(n);
        await show([folder("/a"),folder("/b")]);
        await close(1).focus();
        await show([folder("/a"),folder("/b"),folder("/c")]);
        assert.equal(await at(),'folder-{"project":"p","profile":"default"}-/b');
        await show([folder("/a"),folder("/c")]);
        assert.equal(await at(),"status");
        await close(1).hover();
        await t.page.mouse.down();
        await show([folder("/a"),folder("/c"),folder("/d")]);
        await t.on("environmentFolderClose",{answer:{}});
        await t.page.mouse.up();
        await t.settle();
        assert.deepEqual((await t.calls("environmentFolderClose")).map(c => c.params.path),["/c"]);
        assert.equal(await close(2).count(),1);
    },
    async "a folder that was disconnected elsewhere gives way to the first one of the project"(t) {
        const folders = [{id:"c",path:"/p",state:"ready"},{id:"d",path:"/copy",state:"ready"}];
        const connected = some => t.on("projectList",{answer:{projects:[{id:"p",name:"가게",checkouts:some}]}});
        await connected(folders);
        await t.on("environmentList",{answer:list});
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.on("environmentState",{answer:state(null)});
        await t.panel("environments",{project:"p",checkout:"d"});
        await t.settle();
        assert.equal((await t.calls("environmentState")).at(-1).params.checkout,"d");
        await connected(folders.slice(0,1));
        await t.tell("project.changed",{project:"p"});
        await t.page.waitForTimeout(400);
        await t.settle();
        assert.equal((await t.calls("environmentState")).at(-1).params.checkout,undefined);
    },
    async "nobody is asked to end a container that is gone, and an open question never asks for nothing"(t) {
        await begin(t);
        const running = {state:"running",id:"c".repeat(64),kept:true}, gone = {container:{state:"none"},sessions:[]}, asked = t.page.locator("dialog[open]");
        const stop = t.page.locator('[data-key="stop"]');
        await t.on("environmentState",{answer:state(null,running)});
        await t.tell("environment.changed",{project:"p"});
        await stop.waitFor();
        await t.on("environmentReview",{answer:{container:running,sessions:[]}});
        await stop.click();
        await t.on("environmentReview",{answer:gone});
        await t.on("environmentStop",{failure:{code:"changed",kind:"state"}});
        for (let n = 1; n < 3; n++) {
            await asked.getByRole("button",{name:"중지"}).click();
            await t.settle();
            assert.deepEqual((await t.calls("environmentStop")).map(c => c.params.container),Array(n).fill(running.id));
        }
        await asked.getByRole("button",{name:"취소"}).click();
        await t.settle();
        await t.on("environmentState",{answer:state(null,{state:"none"})});
        await stop.click();
        await t.page.getByText("컨테이너 없음").waitFor();
        assert.equal(await asked.count(),0);
    },
    async "picking another project updates history.state via replaceState so browser Back restores it (R5 M14)"(t) {
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/p",state:"ready"}]},{id:"q",name:"창고",checkouts:[{id:"d",path:"/q",state:"ready"}]}]}});
        await t.on("environmentList",{answer:list});
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.on("environmentState",{answer:state(null)});
        await t.panel("environments",{project:"p"});
        await t.settle();
        const picker = t.page.getByRole("combobox",{name:"프로젝트",exact:true});
        await picker.click();
        await t.page.getByRole("option",{name:"창고"}).click();
        await t.settle();
        assert.deepEqual(await t.page.evaluate(() => history.state),{scope:{project:"q"}});
    },
    async "scope change mid-press redraws immediately, socket/folder failures are handled, switching projects preserves new Docker switch, left-check/stop keys differ, and stop dialog closes when container gone (Batch 10A)"(t) {
        const two = [{id:"p",name:"가게",checkouts:[{id:"c",path:"/p",state:"ready"}]},{id:"q",name:"창고",checkouts:[{id:"d",path:"/q",state:"ready"}]}];
        const running = {state:"running",id:"c".repeat(64),kept:true};
        await t.on("projectList",{answer:{projects:two}});
        await t.on("environmentList",{answer:list});
        await t.on("environmentLeft",{answer:{containers:[{name:"left-1",path:"/gone",profile:"default",container:{state:"unverified"},sessions:[],operation:null}]}});
        await t.on("environmentState",{answer:"=>asked.project==='p'?{container:" + JSON.stringify(running) + ",sessions:[],mise:null,newSocket:true,socketAlways:false,folders:[{path:'/extra'}],operation:null}:{container:{state:'none'},sessions:[],mise:null,newSocket:true,socketAlways:false,folders:[],operation:null}"});
        await t.panel("environments",{project:"p"});
        await t.settle();

        // 1) Folder close error & allowSocket(false) error are caught cleanly (zero unhandled rejection).
        await t.on("environmentFolderClose",{failure:{code:"busy",kind:"state"}});
        await t.page.getByRole("button",{name:"거두기",exact:true}).click();
        await t.settle();
        assert.equal((await t.failures()).length,1);
        await t.on("environmentSocket",{failure:{code:"busy",kind:"state"}});
        const sock = t.page.getByRole("switch");
        await sock.click();
        await t.settle();
        assert.equal((await t.failures()).length,2);
        assert.equal(await sock.isChecked(),true);

        // 2) Left-over container transitioning unverified -> running must not transfer focus from "다시 확인" to "중지".
        const checkBtn = t.page.locator('[data-key="left-check-left-1"]');
        await checkBtn.focus();
        await t.on("environmentLeft",{answer:{containers:[{name:"left-1",path:"/gone",profile:"default",container:running,sessions:[],operation:null}]}});
        await t.tell("environment.changed",{project:"p"});
        await t.page.locator('[data-key="left-stop-left-1"]').waitFor();
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.dataset.key),"left-stop-left-1");

        // 3) Open stop dialog closes when environment.changed reports container gone.
        await t.on("environmentReview",{answer:{container:running,sessions:[{key:"s1",tool:"my-plugin/tool",from:"page",conversation:"kept"}]}});
        await t.page.locator('[data-key="stop"]').click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        assert.match(await dlg.innerText(),/플러그인/);
        assert.doesNotMatch(await dlg.innerText(),/my-plugin\/tool/);
        await t.on("environmentState",{answer:state(null,{state:"none"})});
        await t.tell("environment.changed",{project:"p"});
        await dlg.waitFor({state:"detached"});

        // 4) Switching projects while allowSocket(true) confirm dialog is open does NOT flip new project's Docker switch OFF.
        await t.on("environmentState",{answer:"=>asked.project==='p'?{container:" + JSON.stringify(running) + ",sessions:[],mise:null,newSocket:false,socketAlways:false,folders:[],operation:null}:{container:{state:'none'},sessions:[],mise:null,newSocket:true,socketAlways:false,folders:[],operation:null}"});
        await t.tell("environment.changed",{project:"p"});
        await t.settle();
        assert.equal(await sock.isChecked(),false);
        await sock.click();
        await dlg.waitFor();
        await t.scope({project:"q"});
        await dlg.waitFor({state:"detached"});
        await t.settle();
        assert.equal(await sock.isChecked(),true,"aborted dialog for p must not turn off q's Docker switch");

        // 5) Scope change while "중지" is held down redraws immediately so stale button cannot stop wrong project.
        await t.scope({project:"p"});
        await t.settle();
        const stopBtn = t.page.locator('[data-key="stop"]');
        const box = await stopBtn.boundingBox();
        await t.page.mouse.move(box.x + box.width / 2,box.y + box.height / 2);
        await t.page.mouse.down();
        await t.scope({project:"q"});
        await t.settle();
        await t.page.mouse.up();
        await t.settle();
        assert.equal(await stopBtn.isVisible(),false);
        assert.equal((await t.calls("environmentReview")).filter(c => c.params.project === "q").length,0);
    },
    async "environments refreshes on environment.chosen, resyncs Docker switch after cancelled dialog on same project, and updates problem notice on socket/message changes (Step 4 D#12, D#14, D#15)"(t) {
        const running = {state:"running",id:"c".repeat(64),kept:true,socket:true};
        const base = {container:running,sessions:[],mise:null,newSocket:false,socketAlways:false,folders:[],operation:null};
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/p",state:"ready"}]}]}});
        await t.on("environmentList",{answer:list});
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.on("environmentState",{answer:base});
        await t.panel("environments",{project:"p"});
        await t.settle();
        const sock = t.page.getByRole("switch");
        assert.equal(await sock.isChecked(),false);

        // D#12: environment.chosen refreshes environmentState (newSocket & opened folders).
        await t.on("environmentState",{answer:{...base,newSocket:true,folders:[{path:"/shared"}]}});
        await t.tell("environment.chosen",{project:"p"});
        await t.page.getByText("/shared").waitFor();
        assert.equal(await sock.isChecked(),true,"environment.chosen must refresh Docker switch");

        // D#14: cancelling allowSocket(true) dialog while server state changed to newSocket:true, socketAlways:true resyncs switch on SAME project!
        await t.on("environmentState",{answer:{...base,newSocket:false,socketAlways:false}});
        await t.tell("environment.changed",{project:"p"});
        await t.page.waitForFunction(() => !document.querySelector('.environments input[role="switch"]')?.checked);
        await sock.click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        await t.on("environmentState",{answer:{...base,newSocket:true,socketAlways:true}});
        await t.tell("environment.changed",{project:"p"});
        await t.settle();
        await dlg.getByRole("button",{name:"취소"}).click();
        await dlg.waitFor({state:"detached"});
        await t.settle();
        assert.equal(await sock.isChecked(),true,"switch must resync to checked=true after cancelled dialog on same project");
        assert.equal(await sock.isDisabled(),true,"switch must resync to disabled=true after cancelled dialog on same project");

        // D#15: problem notice updates when newSocket flips (un-suppressing replace-needed) and when operation.message changes.
        const op1 = {id:"op1",action:"prepare",state:"failed",phase:"setup",code:"replace-needed",message:"첫 메시지"};
        await t.on("environmentState",{answer:{container:{state:"stopped",id:"c".repeat(64),socket:true},sessions:[],mise:null,newSocket:false,socketAlways:false,folders:[],operation:op1}});
        await t.tell("environment.changed",{project:"p"});
        await t.settle();
        assert.equal(await t.page.getByRole("button",{name:"교체 내용 확인"}).count(),0,"suppressed while refused(state) is true");
        await t.on("environmentState",{answer:{container:{state:"stopped",id:"c".repeat(64),socket:true},sessions:[],mise:null,newSocket:true,socketAlways:false,folders:[],operation:op1}});
        await t.tell("environment.changed",{project:"p"});
        await t.page.getByRole("button",{name:"교체 내용 확인"}).waitFor();
        await t.on("environmentState",{answer:{container:{state:"stopped",id:"c".repeat(64),socket:true},sessions:[],mise:null,newSocket:true,socketAlways:false,folders:[],operation:{...op1,message:"바뀐 메시지"}}});
        await t.tell("environment.changed",{project:"p"});
        await t.page.getByText(/바뀐 메시지/).waitFor();

        // P2C-13: keep ("세션이 끝나도 계속 실행") is hidden while running container holds disallowed Docker socket, and appears when newSocket becomes true.
        const keepBtn = t.page.locator('[data-key="keep"]');
        await t.on("environmentState",{answer:{container:{state:"running",id:"c".repeat(64),kept:false,socket:true},sessions:[],mise:null,newSocket:false,socketAlways:false,folders:[],operation:null}});
        await t.tell("environment.changed",{project:"p"});
        await t.settle();
        assert.equal(await keepBtn.isVisible(),false,"keep button must be hidden when container holds disallowed Docker socket");
        await t.on("environmentState",{answer:{container:{state:"running",id:"c".repeat(64),kept:false,socket:true},sessions:[],mise:null,newSocket:true,socketAlways:false,folders:[],operation:null}});
        await t.tell("environment.changed",{project:"p"});
        await keepBtn.waitFor({state:"visible"});
    },
    async "environments renders leftover stop failures, isolates prepare requestId per target, and notifies off-container stop completion (Step 4 P4D-17, P4D-20, P4D-21)"(t) {
        const two = [{id:"p",name:"가게",checkouts:[{id:"c",path:"/p",state:"ready"}]},{id:"q",name:"창고",checkouts:[{id:"d",path:"/q",state:"ready"}]}];
        const running = {state:"running",id:"c".repeat(64),kept:true};
        await t.on("projectList",{answer:{projects:two}});
        await t.on("environmentList",{answer:list});
        await t.on("environmentLeft",{answer:{containers:[{name:"left-fail",path:"/gone",profile:"default",container:running,sessions:[],operation:{id:"op-l",action:"stop",state:"failed",phase:"stop",code:"stop-failed",message:"busy"}}]}});
        await t.on("environmentState",{answer:state(null,{state:"stopped",id:"c",kept:false})});
        await t.panel("environments",{project:"p"});
        await t.settle();

        // P4D-17: Failed leftover stop operation renders notice below leftover row.
        await t.page.getByText(/지난 중지 작업을 끝내지 못했습니다/).waitFor();

        // P4D-20: Unconfirmed environmentPrepare keeps requestId per project target without colliding across projects.
        await t.on("environmentPrepare",{failure:{code:"unconfirmed",kind:"unsure"}});
        await t.page.getByRole("button",{name:"시작",exact:true}).click();
        await t.settle();
        await t.scope({project:"q"});
        await t.settle();
        await t.page.getByRole("button",{name:"시작",exact:true}).click();
        await t.settle();
        await t.scope({project:"p"});
        await t.settle();
        await t.page.getByRole("button",{name:"시작",exact:true}).click();
        await t.settle();
        const prepIds = (await t.calls("environmentPrepare")).map(c => c.params.requestId);
        assert.equal(prepIds.length,3);
        assert.notEqual(prepIds[0],prepIds[1],"distinct projects must get distinct prepare requestIds");
        assert.equal(prepIds[2],prepIds[0],"retrying same project must reuse its unconfirmed requestId");

        // P4D-21: Switching to another container while environmentStop is in flight announces completion via toast.
        await t.on("environmentState",{answer:state(null,running)});
        await t.tell("environment.changed",{project:"p"});
        const stopBtn = t.page.locator('[data-key="stop"]');
        await stopBtn.waitFor();
        await t.on("environmentReview",{answer:{container:running,sessions:[]}});
        await t.on("environmentStop",{held:true});
        await stopBtn.click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        await dlg.getByRole("button",{name:"중지",exact:true}).click();
        const stopCall = await t.open("environmentStop");
        await t.scope({project:"q"});
        await t.settle();
        await t.answer(stopCall.number,{});
        await t.settle();
        assert.ok((await t.said()).some(s => s.includes("중지를 시작했습니다")),"off-container stop completion must be announced");
    },
    async "switching projects while Docker toggle off is pending clears busy state on target project without triggering extra reload (Step 4 P6C projects #1)"(t) {
        await t.on("projectList",{answer:{projects:[
            {id:"p",name:"가게",checkouts:[{id:"c",path:"/p",state:"ready"}]},
            {id:"q",name:"창고",checkouts:[{id:"d",path:"/q",state:"ready"}]},
        ]}});
        await t.on("environmentList",{answer:list});
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.on("environmentState",{answer:"=>({container:{state:'running',id:'c'.repeat(64),kept:true},sessions:[],mise:null,newSocket:asked.project === 'p',socketAlways:false,operation:null})"});
        await t.on("environmentSocket",{held:true});
        await t.panel("environments",{project:"p"});
        await t.settle();
        const sw = t.page.getByRole("switch",{name:"컨테이너에서 Docker 사용"});
        assert.equal(await sw.isChecked(),true);
        await sw.click();
        const sock = await t.open("environmentSocket");
        assert.equal(await sw.getAttribute("aria-busy"),"true");
        await t.scope({project:"q"});
        await t.settle();
        assert.equal(await sw.getAttribute("aria-busy"),null,"target project Docker switch must not inherit busy state");
        assert.equal(await sw.isChecked(),false);
        const qReadsBefore = (await t.calls("environmentState")).filter(c => c.params.project === "q").length;
        await t.answer(sock.number,{allowed:false});
        await t.settle();
        assert.equal((await t.calls("environmentState")).filter(c => c.params.project === "q").length,qReadsBefore,"old project socket settling must not trigger extra target reload");
    },
    async "environments scopes action busy state and folder close reloads per target and aborts review on scope switch (Step 4 P7C projects #1 & #2)"(t) {
        const running = {state:"running",id:"c".repeat(64),kept:true};
        await t.on("projectList",{answer:{projects:[
            {id:"p",name:"가게",checkouts:[{id:"c",path:"/p",state:"ready"}]},
            {id:"q",name:"창고",checkouts:[{id:"d",path:"/q",state:"ready"}]},
        ]}});
        await t.on("environmentList",{answer:list});
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.on("environmentState",{answer:"=>({container:asked.project === 'p' ? {state:'stopped',id:'c',kept:false} : {state:'stopped',id:'d',kept:false},sessions:[],mise:null,newSocket:false,socketAlways:false,folders:[{path:'/shared'}],operation:null})"});
        await t.on("environmentPrepare",{held:true});
        await t.panel("environments",{project:"p"});
        await t.settle();

        // projects #1a: clicking 시작 on project p sets busy on p, switching to q clears busy immediately, returning to p restores busy!
        const startBtn = t.page.locator('[data-key="prepare"]');
        await startBtn.click();
        const prepCall = await t.open("environmentPrepare");
        assert.equal(await startBtn.getAttribute("aria-busy"),"true");
        await t.scope({project:"q"});
        await t.settle();
        assert.equal(await startBtn.getAttribute("aria-busy"),null,"target project q must not inherit project p prepare busy state");
        await t.scope({project:"p"});
        await t.settle();
        assert.equal(await startBtn.getAttribute("aria-busy"),"true","returning to project p restores its in-flight prepare busy state");
        await t.answer(prepCall.number,{});
        await t.settle();
        assert.equal(await startBtn.getAttribute("aria-busy"),null);

        // projects #1b: clicking 중지 starts environmentReview with AbortSignal -> switching to q aborts p's review and clears busy!
        await t.on("environmentState",{answer:{container:running,sessions:[],mise:null,newSocket:false,socketAlways:false,folders:[{path:"/shared"}],operation:null}});
        await t.tell("environment.changed",{project:"p"});
        const stopBtn = t.page.locator('[data-key="stop"]');
        await stopBtn.waitFor();
        await t.on("environmentReview",{held:true});
        await stopBtn.click();
        const revCall = await t.open("environmentReview");
        assert.equal(await stopBtn.getAttribute("aria-busy"),"true");
        await t.scope({project:"q"});
        await t.settle();
        assert.equal((await t.calls("environmentReview")).find(c => c.number === revCall.number)?.gone,true,"scope switch must abort in-flight environmentReview");
        assert.equal(await stopBtn.getAttribute("aria-busy"),null,"target project q must not inherit stop busy state");

        // projects #2: switching to q during environmentFolderClose for p avoids cross-project folder key collision and extra q reload.
        await t.scope({project:"p"});
        await t.settle();
        const closeP = t.page.locator('[data-key=\'folder-{"project":"p","profile":"default"}-/shared\']');
        await closeP.waitFor();
        await t.on("environmentFolderClose",{held:true});
        await closeP.click();
        const closeCall = await t.open("environmentFolderClose");
        await t.scope({project:"q"});
        await t.settle();
        const closeQ = t.page.locator('[data-key=\'folder-{"project":"q","profile":"default"}-/shared\']');
        await closeQ.waitFor();
        assert.equal(await closeQ.getAttribute("aria-busy"),null,"project q folder button with same path must have distinct key and not inherit p's busy");
        const qReadsBefore = (await t.calls("environmentState")).filter(c => c.params.project === "q").length;
        await t.answer(closeCall.number,{});
        await t.settle();
        assert.equal((await t.calls("environmentState")).filter(c => c.params.project === "q").length,qReadsBefore,"old project folder close settling must not trigger extra q reload");
    },
    async "slow post-completion environmentState refresh is never aborted by 1s progress polling (Step 4 P8C projects #1)"(t) {
        const runningOp = {id:"op-slow",action:"prepare",state:"running",phase:"build"};
        const doneOp = {id:"op-slow",action:"prepare",state:"done",phase:"done"};
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/p",state:"ready"}]}]}});
        await t.on("environmentList",{answer:list});
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.on("environmentState",{answer:{container:{state:"stopped",id:"c",kept:false},sessions:[],mise:null,newSocket:false,socketAlways:false,folders:[],operation:runningOp}});
        await t.on("environmentOperation",{held:true});
        await t.panel("environments",{project:"p"});
        const firstOp = await t.open("environmentOperation");
        // Hold the post-completion environmentState refresh for > 2.2s (longer than two 1s progress ticks!):
        await t.on("environmentState",{held:true});
        await t.on("environmentOperation",{answer:{operation:doneOp}});
        await t.answer(firstOp.number,{operation:doneOp});
        const slowRefresh = await t.open("environmentState");
        await t.page.waitForTimeout(2300);
        const stateCalls = (await t.calls("environmentState")).filter(c => c.number >= slowRefresh.number);
        assert.equal(stateCalls.length,1,"1s progress polls must not spawn/abort duplicate post-completion environmentState refreshes");
        assert.equal(stateCalls[0].gone,false,"slow post-completion environmentState must remain un-aborted");
        await t.answer(slowRefresh.number,{container:{state:"running",id:"c",kept:false},sessions:[],mise:null,newSocket:false,socketAlways:false,folders:[],operation:null});
        await t.page.locator('[data-key="stop"]').waitFor();
    },
    async "environments clears stuck loading status on error, re-enables socket switch after project switch, guards in-panel repair handoff, and cleans stale checkout history (Pass 9 projects #1-#4)"(t) {
        // projects #2: initial environmentState failure updates status text to "확인하지 못했습니다." instead of stuck "확인하는 중입니다."!
        await t.on("projectList",{answer:{projects:[
            {id:"p",name:"가게",checkouts:[{id:"c1",path:"/p",state:"ready"},{id:"c2",path:"/p2",state:"ready"}]},
            {id:"q",name:"창고",checkouts:[{id:"d1",path:"/q",state:"ready"}]},
        ]}});
        await t.on("environmentList",{answer:list});
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.on("environmentState",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.panel("environments",{project:"p",checkout:"c2"});
        await t.page.getByText("확인하지 못했습니다.").waitFor();
        assert.equal(await t.page.getByText("확인하는 중입니다.").count(),0,"failed environmentState must not leave status stuck on 확인하는 중입니다.");

        // projects #4: disconnecting checkout c2 updates history.state via replaceState so stale checkout is removed!
        await t.page.evaluate(() => { history.replaceState({scope:{project:"p",checkout:"c2"}},""); });
        await t.on("environmentState",{answer:{container:{state:"running",id:"c1",kept:false},sessions:[],mise:null,newSocket:true,socketAlways:false,folders:[],operation:null}});
        await t.on("projectList",{answer:{projects:[
            {id:"p",name:"가게",checkouts:[{id:"c1",path:"/p",state:"ready"}]},
            {id:"q",name:"창고",checkouts:[{id:"d1",path:"/q",state:"ready"}]},
        ]}});
        await t.tell("project.changed",{});
        await t.page.waitForFunction(() => history.state?.scope?.checkout === undefined);

        // projects #1: toggling Docker socket off with held environmentSocket -> switch p -> q -> p -> fail -> switch re-enables immediately!
        const socketSwitch = t.page.getByRole("switch",{name:/컨테이너에서 Docker 사용/});
        await socketSwitch.waitFor();
        await t.on("environmentSocket",{held:true});
        await socketSwitch.click();
        const sockCall = await t.open("environmentSocket");
        assert.equal(await socketSwitch.getAttribute("aria-busy"),"true");
        await t.scope({project:"q"});
        await t.settle();
        await t.scope({project:"p"});
        await t.settle();
        assert.equal(await socketSwitch.isDisabled(),true);
        await t.fail(sockCall.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.settle();
        assert.equal(await socketSwitch.isDisabled(),false,"socket switch must re-enable after environmentSocket settles even when state did not change");

        // projects #3: in-panel project switch to q keeps repair handoff for q, and switching back to p mid-flight prevents hijacking via app.select!
        await t.on("environmentState",{answer:{container:{state:"unavailable",reason:"engine-unavailable"},sessions:[],mise:null,newSocket:false,socketAlways:false,folders:[],operation:null}});
        await t.page.getByRole("combobox",{name:"프로젝트",exact:true}).click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"창고"}).click();
        const repairBtn = t.page.getByRole("button",{name:"Docker 문제를 AI에게 맡기기"});
        await repairBtn.waitFor();
        await t.on("environmentRepair",{answer:{session:"s-rep-q"}});
        const selBefore1 = (await t.opened()).filter(o => o[0] === "select").length;
        await repairBtn.click();
        await t.page.waitForFunction(n => globalThis.t.opened.filter(o => o[0] === "select").length > n,selBefore1);
        assert.deepEqual((await t.opened()).filter(o => o[0] === "select").at(-1),["select",{project:"q",session:"s-rep-q"}]);

        await t.on("environmentRepair",{held:true});
        const selBefore2 = (await t.opened()).filter(o => o[0] === "select").length;
        await repairBtn.click();
        const repCall = await t.open("environmentRepair");
        await t.page.getByRole("combobox",{name:"프로젝트",exact:true}).click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"가게"}).click();
        await t.answer(repCall.number,{session:"s-rep-late"});
        await t.settle();
        assert.equal((await t.opened()).filter(o => o[0] === "select").length,selBefore2,"switching project in-panel while repair is in flight must not hijack navigation");
    },
    async "Pass 10 environments: leaving-folder stop button mirrors operation block and project fallback syncs history.state.scope (Pass 10 projects #1 & #2)"(t) {
        await t.on("projectList",{answer:{projects:[
            {id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1",state:"ready"}]},
            {id:"p2",name:"창고",checkouts:[{id:"c2",path:"/p2",state:"ready"}]},
        ]}});
        await t.on("environmentList",{answer:list});
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.on("environmentState",{answer:{
            container:{state:"running",id:"ct1",kept:false},sessions:[],mise:null,newSocket:false,socketAlways:false,
            folders:[{path:"/extra",readonly:false,leaving:true}],
            operation:{id:"op-1",action:"prepare",state:"running",phase:"build"},
        }});
        await t.on("environmentOperation",{held:true});
        await t.page.evaluate(() => { history.replaceState({scope:{project:"p1",checkout:"c1"}},""); });
        await t.panel("environments",{project:"p1",checkout:"c1"});

        // projects #1: leaving folder "컨테이너 중지" button must be disabled while operation is running!
        const folderStop = t.page.getByRole("button",{name:"컨테이너 중지"});
        await folderStop.waitFor();
        assert.equal(await folderStop.getAttribute("aria-disabled"),"true","leaving-folder 컨테이너 중지 must mirror main stopBlocked while operation runs");

        // projects #2: removing active project p1 falls back to p2 and updates history.state.scope via syncScope!
        await t.on("environmentState",{answer:{container:{state:"running",id:"ct2",kept:false},sessions:[],mise:null,newSocket:false,socketAlways:false,folders:[],operation:null}});
        await t.on("projectList",{answer:{projects:[{id:"p2",name:"창고",checkouts:[{id:"c2",path:"/p2",state:"ready"}]}]}});
        await t.tell("project.changed",{});
        await t.page.waitForFunction(() => history.state?.scope?.project === "p2" && history.state?.scope?.checkout === undefined);
    },
    async "Pass 11 environments: repairs() allows concurrent projects and start() uses default folder path when checkout is undefined (Pass 11 projects #1 & #2)"(t) {
        const two = [
            {id:"p1",name:"가게",checkouts:[{id:"c1",path:"/work/shop-a",state:"ready"}]},
            {id:"p2",name:"창고",checkouts:[{id:"c2",path:"/work/shop-b",state:"ready"}]},
        ];
        await t.on("projectList",{answer:{projects:two}});
        await t.on("environmentList",{answer:list});
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.on("environmentState",{answer:{container:{state:"unavailable",reason:"engine-unavailable"},sessions:[],mise:null,newSocket:false,socketAlways:false,folders:[],operation:null}});
        await t.panel("environments",{project:"p1"});
        const repairBtn = t.page.getByRole("button",{name:"Docker 문제를 AI에게 맡기기"});
        await repairBtn.waitFor();

        // projects #1: start repair on p1 (held), switch to p2, click repair on p2 -> MUST send second environmentRepair for p2 with distinct requestId!
        await t.on("environmentRepair",{held:true});
        await repairBtn.click();
        const rep1 = await t.open("environmentRepair",0);
        assert.equal(rep1.params.project,"p1");
        await t.scope({project:"p2"});
        await t.settle();
        await repairBtn.click();
        const rep2 = await t.open("environmentRepair",1);
        assert.equal(rep2.params.project,"p2");
        assert.notEqual(rep1.params.requestId,rep2.params.requestId,"separate projects must have isolated repair intents");
        await t.answer(rep1.number,{session:"s-r1"});
        await t.answer(rep2.number,{session:"s-r2"});
        await t.settle();

        // projects #2: start() with default checkout (undefined) uses folders[0].path ("/work/shop-a") in off-container notification, NOT "프로젝트 폴더"!
        await t.on("environmentState",{answer:state(null,{state:"stopped",id:"ct1",kept:false})});
        await t.scope({project:"p1"});
        await t.settle();
        await t.on("environmentPrepare",{held:true});
        await t.page.getByRole("button",{name:"시작",exact:true}).click();
        const prep = await t.open("environmentPrepare");
        await t.scope({project:"p2"});
        await t.settle();
        await t.answer(prep.number,{});
        await t.settle();
        assert.ok((await t.said()).some(s => String(s).includes("/work/shop-a")),"start() with default checkout must include first checkout path in notification");
        assert.equal((await t.said()).some(s => String(s).includes("프로젝트 폴더")),false,"start() must not fall back to generic 프로젝트 폴더 when project has checkouts");
    },
    async "Pass 12 environments: deferred select updates flush immediately via onclose on Escape without needing focusout (Pass 12 environments #1)"(t) {
        const twoProjs = [{id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1",state:"ready"}]}];
        await t.on("projectList",{answer:{projects:twoProjs}});
        await t.on("environmentList",{answer:{...list,profiles:["default","work"],standard:{environment:"docker",profile:"default"},effective:{environment:"docker",profile:"default"}}});
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.on("environmentState",{answer:state(null,{state:"stopped",id:"ct1",kept:false})});
        await t.panel("environments",{project:"p1"});
        const picker = t.page.locator('[data-key="standard-profile"]');
        await picker.waitFor();
        await picker.click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"work"}).waitFor();
        // Background update adds profile "qa" while picker popover is open -> deferred in `due`:
        const beforeList = (await t.calls("environmentList")).length;
        await t.on("environmentList",{answer:{...list,profiles:["default","work","qa"],standard:{environment:"docker",profile:"default"},effective:{environment:"docker",profile:"default"}}});
        await t.tell("environment.chosen",{});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "environmentList" && !c.open).length > n,beforeList);
        await t.settle();
        // Press Escape (focus returns to picker itself, NO focusout!) -> onclose MUST flush `due` so reopening shows "qa"!
        await t.page.keyboard.press("Escape");
        await t.page.locator(".ui-menu:popover-open").waitFor({state:"detached"});
        await t.settle();
        await picker.click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"qa"}).waitFor();
    },
    async "Pass 13 environments: inherited missing standard profile keeps project picker visible, orphaned look() failure aborts stop, and start() notifies with full checkout target (Pass 13 environments #1-#3)"(t) {
        // environments #1: project overrides environment:"docker" (own=true) inheriting deleted standard profile "gone-prof" -> own-profile picker stays visible!
        const twoFolders = [{id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1/main",state:"ready"},{id:"c2",path:"/p1/feat",state:"ready"}]}];
        await t.on("projectList",{answer:{projects:twoFolders}});
        await t.on("environmentList",{answer:{
            ...list,
            profiles:["default"],
            standard:{environment:"docker",profile:"gone-prof"},
            project:{environment:"docker"},
            effective:{environment:"docker",profile:"gone-prof"},
        }});
        await t.on("environmentLeft",{answer:{containers:[{name:"ccc-left-1",path:"/old/path",profile:"default",container:{state:"running",id:"ct-l1",kept:false},sessions:[],operation:null}]}});
        await t.on("environmentState",{answer:state(null,{state:"stopped",id:"ct1",kept:false})});
        await t.panel("environments",{project:"p1",checkout:"c2"});
        const ownProf = t.page.locator('[data-key="own-profile"]');
        await ownProf.waitFor({state:"visible"});
        assert.match(await ownProf.textContent() ?? "",/gone-prof.*사용할 수 없음/,"inherited deleted standard profile must keep own-profile select visible");

        // environments #2: orphaned container stop hitting `changed` when environmentLeft refresh fails must NOT overwrite dialog from stale remaining.value()!
        await t.page.locator('[data-key="left-stop-ccc-left-1"]').click();
        const stopDlg = t.page.locator("dialog[open]");
        await stopDlg.waitFor();
        // Background update populates remaining.value() with an active session s1 while dialog still holds original sessions: []
        await t.on("environmentLeft",{answer:{containers:[{name:"ccc-left-1",path:"/old/path",profile:"default",container:{state:"running",id:"ct-l1",kept:false},sessions:[{key:"s1",title:"캐시된 세션",from:"page",conversation:"kept"}],operation:null}]}});
        await t.tell("environment.changed",{});
        await t.settle();
        // Now environmentLeft fails offline AND environmentStopLeft rejects with `changed` -> look() must return undefined (NOT stale cached s1)!
        await t.on("environmentLeft",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.on("environmentStopLeft",{failure:{code:"changed",kind:"state",text:"상태가 바뀌었습니다."}});
        await stopDlg.getByRole("button",{name:"중지",exact:true}).click();
        await t.settle();
        assert.equal(await stopDlg.getByText("캐시된 세션").count(),0,"orphaned look() refresh failure must not redraw confirm dialog from stale remaining.value()");
        await t.page.keyboard.press("Escape");
        await stopDlg.waitFor({state:"detached"});

        // environments #3: start() on checkout c2 completing while viewing another checkout passes full `of: at` (including checkout:"c2")!
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.on("environmentPrepare",{held:true});
        await t.page.getByRole("button",{name:"시작",exact:true}).click();
        const prep = await t.open("environmentPrepare");
        assert.equal(prep.params.checkout,"c2");
        await t.scope({project:"p1",checkout:"c1"});
        await t.settle();
        await t.answer(prep.number,{});
        await t.settle();
        const notices = await t.said();
        assert.ok(notices.some(s => String(s).includes("/p1/feat") && String(s).includes("gone-prof") && String(s).includes("시작했습니다.")),"start() off-screen completion must announce exact checkout and profile: " + JSON.stringify(notices));
    },
    async "Pass 14 environments: Docker repair button preserves aria-busy across project round-trip and isolates per target (Pass 14 environments #20)"(t) {
        const projects = [
            {id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1",state:"ready"}]},
            {id:"p2",name:"창고",checkouts:[{id:"c2",path:"/p2",state:"ready"}]},
        ];
        await t.on("projectList",{answer:{projects}});
        await t.on("environmentList",{answer:list});
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.on("environmentState",{answer:state(null,{state:"unavailable",reason:"engine-unavailable"})});
        await t.on("environmentRepair",{held:true});
        await t.panel("environments",{project:"p1",checkout:"c1"});
        const repairBtn = t.page.getByRole("button",{name:"Docker 문제를 AI에게 맡기기"});
        await repairBtn.waitFor();
        await repairBtn.click();
        const call1 = await t.open("environmentRepair");
        assert.equal(call1.params.project,"p1");
        assert.equal(await repairBtn.getAttribute("aria-busy"),"true");

        // Switch p1 -> p2 -> p1 while p1 repair is in flight: p2 is idle, returning to p1 restores aria-busy="true"!
        await t.scope({project:"p2",checkout:"c2"});
        await t.settle();
        assert.equal(await repairBtn.getAttribute("aria-busy"),null,"p2 repair button must stay idle while p1 repair runs");
        await t.scope({project:"p1",checkout:"c1"});
        await t.settle();
        assert.equal(await repairBtn.getAttribute("aria-busy"),"true","p1 repair button must restore aria-busy=true after scope round-trip");
        await repairBtn.click();
        assert.equal((await t.calls("environmentRepair")).length,1,"busy p1 repair button must reject duplicate click");
        // Cold-Eyes [P14A-2]: toggling repairBusy updates the repair button in place without destroying the .ui-notice or dropping focus on 다시 시도!
        const engineNotice = t.page.locator(".ui-notice").filter({has:repairBtn});
        const retryEngineBtn = engineNotice.getByRole("button",{name:"다시 시도"});
        await retryEngineBtn.focus();
        await engineNotice.evaluate(el => { window.__p14EngineNotice = el; });
        await t.answer(call1.number,{session:"s-rep"});
        await t.page.waitForFunction(() => !document.querySelector('[data-key^="repair:p1"]')?.hasAttribute("aria-busy"));
        const kept = await engineNotice.evaluate(el => ({
            sameNotice:el === window.__p14EngineNotice,
            activeText:document.activeElement?.textContent?.trim(),
        }));
        assert.equal(kept.sameNotice,true,"finishing repair must update repair button in place without recreating role=status engine notice");
        assert.equal(kept.activeText,"다시 시도","finishing repair must preserve focus on 다시 시도 inside engine notice");
    },
    async "Pass 15 environments: implicit-vs-explicit first checkout shares busy/repair, socketBusy spans profiles on same folder, and socket waits for load before unlocking (Pass 15 env #1-#3)"(t) {
        const projects = [
            {id:"p",name:"가게",checkouts:[{id:"c1",path:"/p/1",state:"ready"},{id:"c2",path:"/p/2",state:"ready"}]},
            {id:"q",name:"창고",checkouts:[{id:"q1",path:"/q/1",state:"ready"}]},
        ];
        await t.on("projectList",{answer:{projects}});
        await t.on("environmentList",{answer:{...list,profiles:["default","work"]}});
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.on("environmentState",{answer:{...state(null,{state:"stopped",id:"ct1",kept:false}),newSocket:true}});
        await t.on("environmentPrepare",{held:true});
        await t.panel("environments",{project:"p"});
        const prepBtn = t.page.locator('[data-key="prepare"]');
        await prepBtn.waitFor();
        await prepBtn.click();
        const prepCall = await t.open("environmentPrepare");
        assert.equal(await prepBtn.getAttribute("aria-busy"),"true");
        // Switch c1(implicit) -> c2 -> c1(explicit) via checkout picker:
        const folderPicker = t.page.locator('[data-key="checkout"]');
        await folderPicker.click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:/\/p\/2|2/}).click();
        await t.settle();
        assert.equal(await prepBtn.getAttribute("aria-busy"),null,"c2 must stay idle while c1 prepares");
        await folderPicker.click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:/\/p\/1|1/}).click();
        await t.settle();
        assert.equal(await prepBtn.getAttribute("aria-busy"),"true","explicit c1 must restore aria-busy started under implicit checkout");
        await t.answer(prepCall.number,{});
        await t.settle();

        // #2 & #3: toggle Docker OFF on (p, c1, default) -> switch profile to "work" stays disabled -> return to default, hold environmentState -> resolve environmentSocket -> stays disabled until load completes!
        await t.on("environmentSocket",{held:true});
        const dockerSwitch = t.page.locator('.env-access input[type="checkbox"]');
        await dockerSwitch.click();
        const sockCall = await t.open("environmentSocket");
        const profPicker = t.page.locator('[data-key="profile"]');
        await profPicker.click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"work"}).click();
        await t.settle();
        assert.equal(await dockerSwitch.isDisabled(),true,"socketBusy must span profiles of the same checkout folder");
        await profPicker.click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"기본"}).click();
        await t.settle();
        await t.on("environmentState",{held:true});
        await t.answer(sockCall.number,{});
        const reloadCall = await t.open("environmentState");
        await t.settle();
        assert.equal(await dockerSwitch.isDisabled(),true,"socket switch must remain disabled while post-write environmentState is in flight");
        await t.answer(reloadCall.number,{...state(null,{state:"stopped",id:"ct1",kept:false}),newSocket:false});
        await t.page.waitForFunction(() => !document.querySelector('.env-access input[type="checkbox"]')?.disabled);
        assert.equal(await dockerSwitch.isChecked(),false);
    },
    async "Pass 16 environments: open checkout select defers hiding folderField and hidden tab after leaving panel still announces completion (Pass 16 env #1 & #2)"(t) {
        const twoCheckouts = [{id:"p",name:"가게",checkouts:[{id:"c1",path:"/p/1",state:"ready"},{id:"c2",path:"/p/2",state:"ready"}]}];
        await t.on("projectList",{answer:{projects:twoCheckouts}});
        await t.on("environmentList",{answer:list});
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.on("environmentState",{answer:state(null,{state:"stopped",id:"ct1",kept:false})});
        await t.panel("environments",{project:"p"});
        const picker = t.page.locator('[data-key="checkout"]');
        await picker.waitFor();
        await picker.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();

        // #2: drop to 1 checkout while checkout popover is open -> folderField stays visible until popover closes!
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게",checkouts:[{id:"c1",path:"/p/1",state:"ready"}]}]}});
        await t.tell("project.changed",{project:"p"});
        await t.page.waitForTimeout(380);
        assert.equal(await picker.isVisible(),true,"open checkout select must not hide its container mid-interaction");
        await t.page.keyboard.press("Escape");
        await picker.waitFor({state:"hidden"});
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","closing checkout select and hiding folderField must not drop focus to BODY");

        // #1: start prepare -> leave panel while tab visible -> hide browser tab -> resolve prepare -> off-screen toast IS announced!
        await t.on("environmentPrepare",{held:true});
        await t.page.locator('[data-key="prepare"]').click();
        const prep = await t.open("environmentPrepare");
        await t.visible(false);
        await t.page.evaluate(() => {
            Object.defineProperty(document,"hidden",{configurable:true,get:() => true});
            document.dispatchEvent(new Event("visibilitychange"));
        });
        await t.answer(prep.number,{});
        await t.settle();
        assert.ok((await t.said()).some(s => String(s).includes("시작했습니다")),"leaving panel then hiding browser tab must treat panel as off-screen and announce completion");
        await t.page.evaluate(() => {
            delete document.hidden;
            document.dispatchEvent(new Event("visibilitychange"));
        });
    },
    async "Pass 17 environments: openedFolder keeps busy across implicit/explicit checkout switch and hiding panel closes open selects (Pass 17 W3B)"(t) {
        const projects = [{id:"p",name:"가게",checkouts:[{id:"c1",path:"/p/1",state:"ready"},{id:"c2",path:"/p/2",state:"ready"}]}];
        const withFolder = {...state(null,{state:"running",id:"ct1",kept:false}),folders:[{path:"/extra/data"}]};
        await t.on("projectList",{answer:{projects}});
        await t.on("environmentList",{answer:list});
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.on("environmentState",{answer:withFolder});
        await t.on("environmentFolderClose",{held:true});
        await t.panel("environments",{project:"p"});

        // #4: start folder close on implicit c1 -> switch c1 -> c2 -> explicit c1 -> still aria-busy and ignores duplicate clicks!
        const closeBtn = () => t.page.locator('.env-opened button',{hasText:"거두기"});
        await closeBtn().waitFor();
        await closeBtn().click();
        const closeCall = await t.open("environmentFolderClose");
        assert.equal(await closeBtn().getAttribute("aria-busy"),"true");
        const folderPicker = t.page.locator('[data-key="checkout"]');
        await folderPicker.click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:/\/p\/2|2/}).click();
        await t.settle();
        assert.equal(await closeBtn().getAttribute("aria-busy"),null,"c2 folder close button must stay idle while c1 closes");
        await folderPicker.click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:/\/p\/1|1/}).click();
        await t.settle();
        assert.equal(await closeBtn().getAttribute("aria-busy"),"true","explicit c1 must restore folder close aria-busy started under implicit c1");
        await closeBtn().click({force:true});
        await t.settle();
        assert.equal((await t.calls("environmentFolderClose")).length,1,"clicking busy folder close must not fire duplicate environmentFolderClose");
        await t.on("environmentState",{answer:{...state(null,{state:"running",id:"ct1",kept:false}),folders:[]}});
        await t.answer(closeCall.number,{});
        await closeBtn().waitFor({state:"detached"});

        // #5: open checkout select popover -> setVisible(false) closes popover and resets aria-expanded!
        await folderPicker.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        assert.equal(await folderPicker.getAttribute("aria-expanded"),"true");
        await t.visible(false);
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"setVisible(false) must close open environments select popover");
        assert.equal(await folderPicker.getAttribute("aria-expanded"),"false","setVisible(false) must reset environments select aria-expanded=false");
    },
    async "Pass 18 environments: disconnecting implicit first checkout closes Docker socket confirm and environmentSocket pins resolved checkout (Pass 18 #24)"(t) {
        const projects = [{id:"p",name:"가게",checkouts:[{id:"c1",path:"/p/1",state:"ready"},{id:"c2",path:"/p/2",state:"ready"}]}];
        await t.on("projectList",{answer:{projects}});
        await t.on("environmentList",{answer:list});
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.on("environmentState",{answer:state(null,{state:"running",id:"ct1",kept:false})});
        await t.on("environmentSocket",{answer:{}});
        await t.panel("environments",{project:"p"});

        // Open Docker socket confirm on implicit first checkout c1 -> disconnect c1 leaving only c2 -> confirm dialog must close immediately!
        const dockerSwitch = t.page.getByRole("switch",{name:"컨테이너에서 Docker 사용"});
        await dockerSwitch.waitFor();
        await dockerSwitch.click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게",checkouts:[{id:"c2",path:"/p/2",state:"ready"}]}]}});
        await t.tell("project.changed",{project:"p"});
        await dlg.waitFor({state:"detached"});

        // Now confirm enabling Docker socket on implicit c2 -> environmentSocket must pin checkout:"c2"!
        await dockerSwitch.click();
        await dlg.waitFor();
        await dlg.getByRole("button",{name:"켜기",exact:true}).click();
        await dlg.waitFor({state:"detached"});
        const sockCall = (await t.calls("environmentSocket")).at(-1);
        assert.equal(sockCall?.params?.checkout,"c2","environmentSocket must pin the resolved checkout ID even when checkout is implicit");
    },
    async "Pass 19 environments: implicit checkout pins canonical checkout in prepare/review/folderClose and move() closes open select with focus recovery (Pass 19 #5 & #6)"(t) {
        const projects = [
            {id:"p",name:"가게",checkouts:[{id:"c1",path:"/p/1",state:"ready"},{id:"c2",path:"/p/2",state:"ready"}]},
            {id:"q",name:"창고",checkouts:[{id:"q1",path:"/q/1",state:"ready"}]},
        ];
        await t.on("projectList",{answer:{projects}});
        await t.on("environmentList",{answer:list});
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.on("environmentState",{answer:{...state(null,{state:"stopped",id:"ct1",kept:false}),folders:[{path:"/shared",readonly:false,leaving:false}]}});
        await t.on("environmentPrepare",{answer:{}});
        await t.on("environmentFolderClose",{answer:{}});
        await t.on("environmentReview",{answer:{container:{id:""},sessions:[],operations:[]}});
        await t.panel("environments",{project:"p"});

        // #5: implicit checkout -> prepare, folderClose, and review ALL pin checkout:"c1" while folder data-key preserves implicit scopeKey!
        await t.page.locator('[data-key="prepare"]').click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "environmentPrepare"));
        assert.equal((await t.calls("environmentPrepare")).at(-1)?.params?.checkout,"c1","environmentPrepare must pin canonical checkout c1");

        const closeFolderBtn = t.page.locator('[data-key=\'folder-{"project":"p","profile":"default"}-/shared\']');
        await closeFolderBtn.click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "environmentFolderClose"));
        assert.equal((await t.calls("environmentFolderClose")).at(-1)?.params?.checkout,"c1","environmentFolderClose must pin canonical checkout c1");

        await t.on("environmentState",{answer:{...state(null,{state:"running",id:"ct1",kept:false}),folders:[]}});
        await t.tell("environment.changed",{});
        await t.page.locator('[data-key="stop"]').waitFor();
        await t.page.locator('[data-key="stop"]').click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "environmentReview"));
        assert.equal((await t.calls("environmentReview")).at(-1)?.params?.checkout,"c1","environmentReview must pin canonical checkout c1");

        // #6: open checkout select popover -> setScope to 1-checkout project q -> closes popover and recovers focus off BODY!
        const picker = t.page.locator('[data-key="checkout"]');
        await picker.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        await t.scope({project:"q"});
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"setScope (move()) must close open select popover");
        assert.equal(await picker.getAttribute("aria-expanded"),"false");
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","closing focused checkout select on project switch must keep focus off BODY");
    },
    async "Pass 20 environments: removing implicit c1 refreshes state for c2 and does not bleed folder close aria-busy from c1 to c2 (Pass 20 #7 & #8)"(t) {
        const projects = [{id:"p",name:"가게",checkouts:[{id:"c1",path:"/p/1",state:"ready"},{id:"c2",path:"/p/2",state:"ready"}]}];
        await t.on("projectList",{answer:{projects}});
        await t.on("environmentList",{answer:list});
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.on("environmentState",{answer:{...state(null,{state:"running",id:"ct-c1",kept:false}),folders:[{path:"/shared",readonly:false,leaving:false}]}});
        await t.on("environmentFolderClose",{held:true});
        await t.panel("environments",{project:"p"});

        const closeBtn = t.page.locator('[data-key=\'folder-{"project":"p","profile":"default"}-/shared\']');
        await closeBtn.waitFor();
        await closeBtn.click();
        const closeC1 = await t.open("environmentFolderClose");
        assert.equal(closeC1.params.checkout,"c1");
        assert.equal(await closeBtn.getAttribute("aria-busy"),"true");

        // Remove c1 leaving only c2 -> states reader MUST re-read for c2 (sending implicit checkout:undefined), and c2's /shared button must NOT bleed aria-busy!
        const statesBefore = (await t.calls("environmentState")).length;
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게",checkouts:[{id:"c2",path:"/p/2",state:"ready"}]}]}});
        await t.on("environmentState",{answer:{...state(null,{state:"stopped",id:"ct-c2",kept:false}),folders:[{path:"/shared",readonly:false,leaving:false}]}});
        await t.tell("project.changed",{project:"p"});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "environmentState").length > n,statesBefore);
        await t.settle();
        assert.equal((await t.calls("environmentState")).at(-1)?.params?.checkout,undefined,"implicit checkout fallback keeps environmentState params.checkout undefined");
        assert.equal(await closeBtn.getAttribute("aria-busy"),null,"c2 folder close button must not inherit aria-busy from c1");
        await t.on("environmentFolderClose",{answer:{}});
        await closeBtn.click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "environmentFolderClose" && c.params?.checkout === "c2"));
        await t.answer(closeC1.number,{});
    },
    async "Pass 21 environments: left-container stop dialog stays open when environment.changed fires mid-submit so error shows in dialog (Pass 21 #13)"(t) {
        const left = {name:"left-p21",path:"/gone/p21",profile:"default",container:{state:"running",id:"lc-p21",kept:false},sessions:[],operation:null};
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/p",state:"ready"}]}]}});
        await t.on("environmentList",{answer:list});
        await t.on("environmentState",{answer:state(null)});
        await t.on("environmentLeft",{answer:{containers:[left]}});
        await t.on("environmentStopLeft",{held:true});
        await t.panel("environments",{project:"p"});
        await t.settle();

        await t.page.locator('[data-key="left-stop-left-p21"]').click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        await dlg.getByRole("button",{name:"중지",exact:true}).click();
        const stopCall = await t.open("environmentStopLeft");

        // While submit is in flight, environment.changed reports left-p21 stopped -> dialog must NOT silently dismiss!
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.tell("environment.changed",{});
        await t.settle();
        assert.equal(await dlg.isVisible(),true,"environment.changed mid-submit must not prematurely abort open confirmEnd dialog");

        await t.fail(stopCall.number,{code:"busy",kind:"outside",text:"중지할 수 없습니다."});
        await dlg.locator(".ui-notice").waitFor();
        assert.equal(await dlg.isVisible(),true,"submit error must remain visible inside the dialog");
    },
    async "Pass 22 environments: stop ignores stopped review, folderBusy shares across profiles, choice error preserves details, and leftDue survives scope move (Pass 22 #1-#4)"(t) {
        const multiList = {...list,profiles:["default","work"],standard:{environment:"docker",profile:"default"},project:{environment:"docker",profile:"default"},effective:{environment:"docker",profile:"default"}};
        await t.on("projectList",{answer:{projects:[{id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1",state:"ready"}]},{id:"p2",name:"창고",checkouts:[{id:"c2",path:"/p2",state:"ready"}]}]}});
        await t.on("environmentList",{answer:multiList});
        await t.on("environmentState",{answer:{...state(null,{state:"running",id:"ct-run",kept:false}),folders:[{path:"/shared",readonly:false,leaving:false}]}});
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.on("environmentReview",{answer:{container:{state:"stopped",id:"ct-stopped"},sessions:[]}});
        await t.panel("environments",{project:"p1"});
        await t.settle();

        // Env #1: Clicking 중지 when environmentReview returns stopped container must NOT open stop dialog!
        await t.page.locator('[data-key="stop"]').click();
        await t.settle();
        assert.equal(await t.page.locator("dialog[open]").count(),0,"stop review returning stopped container must not open stop dialog");

        // Env #4: Failed environmentChoose preserves open <details> in notes!
        const moreDetails = t.page.locator("details",{hasText:"자세히"}).first();
        await moreDetails.locator("summary").click();
        assert.equal(await moreDetails.evaluate(d => d.open),true);
        await t.on("environmentChoose",{failure:{code:"busy",kind:"outside",text:"실패"}});
        await t.page.locator('[data-key="standard-environment"]').click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"이 컴퓨터"}).click();
        await t.settle();
        assert.equal(await moreDetails.evaluate(d => d.open),true,"failed environmentChoose must not collapse open <details>");

        // Env #3: folderBusy stays aria-busy=true after switching profile on the same checkout!
        await t.on("environmentFolderClose",{held:true});
        const closeBtn = t.page.locator('.env-opened button',{hasText:"거두기"});
        await closeBtn.click();
        const closeCall = await t.open("environmentFolderClose");
        assert.equal(await closeBtn.getAttribute("aria-busy"),"true");
        await t.page.locator('[data-key="profile"]').click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"work"}).click();
        await t.settle();
        assert.equal(await closeBtn.getAttribute("aria-busy"),"true","folder close button must stay busy across profile switch on same checkout");
        await t.answer(closeCall.number,{});
        await t.settle();

        // Env #2: Deferred left-container update survives scope move during held pointerdown and renders on pointerup!
        const box = await t.page.locator(".environments").boundingBox();
        await t.page.mouse.move(box.x + 10,box.y + 10);
        await t.page.mouse.down();
        await t.on("environmentLeft",{answer:{containers:[{name:"left-p22",path:"/gone/p22",profile:"default",container:{state:"running",id:"lc-p22",kept:false},sessions:[],operation:null}]}});
        await t.tell("environment.changed",{});
        await t.settle();
        assert.equal(await t.page.getByText("/gone/p22").count(),0,"held pointerdown must defer drawLeft");
        await t.scope({project:"p2"});
        await t.settle();
        await t.page.mouse.up();
        await t.page.getByText("/gone/p22").waitFor();
    },
    async "Pass 23 environments: allowSocket cancels refresh on project switch, aborted confirm dialogs recover focus off BODY, and pickProfile ignores deleted option (Pass 23 #1-#3)"(t) {
        const multiList = {...list,profiles:["default","work"],standard:{environment:"docker",profile:"default"},project:{environment:"docker",profile:"default"},effective:{environment:"docker",profile:"default"}};
        await t.on("projectList",{answer:{projects:[{id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1",state:"ready"}]},{id:"p2",name:"창고",checkouts:[{id:"c2",path:"/p2",state:"ready"}]}]}});
        await t.on("environmentList",{answer:multiList});
        await t.on("environmentState",{answer:{...state(null,{state:"running",id:"ct-run",kept:false}),newSocket:false}});
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.on("environmentSocket",{answer:{}});
        await t.panel("environments",{project:"p1"});
        await t.settle();

        // Env #1: Confirm allowSocket(true) on p1 while post-dialog environmentState & environmentLeft are held -> switch to p2 -> p2 switch clears aria-busy and reflects p2's newSocket=false!
        const dockerSwitch = t.page.getByRole("switch",{name:"컨테이너에서 Docker 사용"});
        await dockerSwitch.click();
        const sockDlg = t.page.locator("dialog[open]");
        await sockDlg.waitFor();
        await t.on("environmentState",{held:true});
        await t.on("environmentLeft",{held:true});
        await sockDlg.getByRole("button",{name:"켜기",exact:true}).click();
        await sockDlg.waitFor({state:"detached"});
        const heldP1State = await t.open("environmentState");
        await t.on("environmentState",{answer:{...state(null,{state:"running",id:"ct-p2",kept:false}),newSocket:false}});
        await t.scope({project:"p2"});
        await t.page.waitForFunction(() => {
            const sw = document.querySelector('input[type="checkbox"][role="switch"]');
            return sw && sw.getAttribute("aria-busy") !== "true" && !sw.checked;
        });
        assert.equal(await dockerSwitch.getAttribute("aria-busy"),null,"switching project mid-allowSocket refresh must clear aria-busy");
        assert.equal(await dockerSwitch.isChecked(),false,"p2 switch must reflect p2 newSocket=false, not p1 stale true");
        await t.answer(heldP1State.number,{...state(null,{state:"running",id:"ct-run",kept:false}),newSocket:true});
        await t.on("environmentLeft",{answer:{containers:[]}});

        // Env #2: Open stop confirm dialog on p2, then environment.changed hides stop button (state="none") -> dialog closes and focus recovers off BODY!
        await t.on("environmentReview",{answer:{container:{state:"running",id:"ct-p2"},sessions:[]}});
        await t.page.locator('[data-key="stop"]').click();
        const stopDlg = t.page.locator("dialog[open]");
        await stopDlg.waitFor();
        await t.on("environmentState",{answer:{...state(null,{state:"none",id:null,kept:false}),newSocket:false}});
        await t.tell("environment.changed",{});
        await stopDlg.waitFor({state:"detached"});
        await t.settle();
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","aborted stop dialog must recover focus off BODY when opener hides");

        // Env #3: Open pickProfile popover with ["default","work"], delete "work" remotely, click stale "work" -> no environmentState(profile:"work") sent!
        const profBtn = t.page.locator('[data-key="profile"]');
        await profBtn.click();
        const menu = t.page.locator(".ui-menu:popover-open");
        await menu.waitFor();
        await t.on("environmentList",{answer:{...multiList,profiles:["default"]}});
        await t.tell("environment.chosen",{});
        await t.settle();
        const stateCallsBefore = (await t.calls("environmentState")).filter(c => c.params?.profile === "work").length;
        await menu.getByRole("option",{name:"work"}).click();
        await t.settle();
        const stateCallsAfter = (await t.calls("environmentState")).filter(c => c.params?.profile === "work").length;
        assert.equal(stateCallsAfter,stateCallsBefore,"clicking stale deleted profile in deferred popover must not query environmentState for deleted profile");
    },
    async "Pass 24 environments: choiceRow ignores deleted options in deferred popovers and allowSocket keeps confirmed switch state when refresh fails (Pass 24 #1-#2)"(t) {
        const multiList = {...list,profiles:["default","work"],standard:{environment:"docker",profile:"default"},project:{environment:"docker",profile:"default"},effective:{environment:"docker",profile:"default"}};
        await t.on("projectList",{answer:{projects:[{id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1",state:"ready"}]}]}});
        await t.on("environmentList",{answer:multiList});
        await t.on("environmentState",{answer:{...state(null,{state:"running",id:"ct-run",kept:false}),newSocket:false}});
        await t.on("environmentLeft",{answer:{containers:[]}});
        await t.on("environmentSocket",{answer:{allowed:true}});
        await t.panel("environments",{project:"p1"});
        await t.settle();

        const refreshList = async answer => {
            const before = (await t.calls("environmentList")).length;
            await t.on("environmentList",{answer});
            await t.tell("environment.chosen",{});
            await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "environmentList").length > n,before);
            await t.settle();
        };
        // Env #1: Open standard-environment popover, remove "local" remotely, click stale "이 컴퓨터" -> ZERO environmentChoose sent!
        const stdEnv = t.page.locator('[data-key="standard-environment"]');
        await stdEnv.click();
        const menu1 = t.page.locator(".ui-menu:popover-open");
        await menu1.waitFor();
        await refreshList({...multiList,environments:multiList.environments.filter(e => e.id !== "local"),profiles:["default"]});
        await menu1.getByRole("option",{name:"이 컴퓨터"}).click();
        await t.settle();
        assert.equal((await t.calls("environmentChoose")).length,0,"deleted environment option in deferred popover must not call environmentChoose");

        // Same for own-profile: open with ["default","work"], delete "work", click stale "work" -> ZERO environmentChoose sent!
        await refreshList(multiList);
        const ownProf = t.page.locator('[data-key="own-profile"]');
        await ownProf.click();
        const menu2 = t.page.locator(".ui-menu:popover-open");
        await menu2.waitFor();
        await refreshList({...multiList,profiles:["default"]});
        await menu2.getByRole("option",{name:"work"}).click();
        await t.settle();
        assert.equal((await t.calls("environmentChoose")).length,0,"deleted profile option in deferred own-profile popover must not call environmentChoose");

        // Env #2: environmentSocket succeeds (ON then OFF) while follow-up environmentState fails offline -> switch MUST keep confirmed state!
        await t.on("environmentState",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        const dockerSwitch = t.page.getByRole("switch",{name:"컨테이너에서 Docker 사용"});
        await dockerSwitch.click();
        const sockDlg = t.page.locator("dialog[open]");
        await sockDlg.waitFor();
        await sockDlg.getByRole("button",{name:"켜기",exact:true}).click();
        await sockDlg.waitFor({state:"detached"});
        await t.settle();
        assert.equal(await dockerSwitch.isChecked(),true,"Docker switch must stay checked when environmentSocket succeeds but follow-up refresh fails");
        assert.ok((await t.page.locator(".ui-notice").count()) >= 1,"read-error notice must remain visible");

        await t.on("environmentSocket",{answer:{allowed:false}});
        await dockerSwitch.click();
        await t.settle();
        assert.equal(await dockerSwitch.isChecked(),false,"Docker switch must stay unchecked when turn-off succeeds but follow-up refresh fails");
    },
    async "Pass 25 environments: aborted allowSocket(true) and leftRow stop still emit global failure toast instead of dropping errors (Pass 25 #1-#2)"(t) {
        const multiList = {...list,profiles:["default","work"],standard:{environment:"docker",profile:"default"},project:null,effective:{environment:"docker",profile:"default"}};
        await t.on("projectList",{answer:{projects:[{id:"p1",name:"가게",checkouts:[{id:"c1",path:"/p1",state:"ready"}]},{id:"p2",name:"창고",checkouts:[{id:"c2",path:"/p2",state:"ready"}]}]}});
        await t.on("environmentList",{answer:multiList});
        await t.on("environmentState",{answer:{...state(null,{state:"running",id:"ct-run",kept:false}),newSocket:false}});
        await t.on("environmentLeft",{answer:{containers:[{name:"left-p25",path:"/gone/p25",profile:"default",container:{state:"running",id:"lc-p25",kept:false},sessions:[],operation:null}]}});
        await t.panel("environments",{project:"p1"});
        await t.settle();

        // Env #1: allowSocket(true) held -> profile changes mid-submit -> failure must emit global toast!
        await t.on("environmentSocket",{held:true});
        await t.page.getByRole("switch",{name:"컨테이너에서 Docker 사용"}).click();
        const sockDlg = t.page.locator("dialog[open]");
        await sockDlg.waitFor();
        await sockDlg.getByRole("button",{name:"켜기",exact:true}).click();
        const sockCall = await t.open("environmentSocket");
        const listBefore = (await t.calls("environmentList")).length;
        await t.on("environmentList",{answer:{...multiList,standard:{environment:"docker",profile:"work"},effective:{environment:"docker",profile:"work"}}});
        await t.tell("environment.chosen",{});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "environmentList").length > n,listBefore);
        await t.settle();
        const failsBeforeSock = (await t.failures()).length;
        await t.fail(sockCall.number,{code:"unconfirmed",kind:"unsure",text:"확인 안 됨"});
        await t.page.waitForFunction(n => globalThis.t.failures.length > n,failsBeforeSock);
        await sockDlg.waitFor({state:"detached"});

        // Env #2: leftRow stop held -> setScope moves to p2 mid-submit -> failure must emit global toast!
        await t.on("environmentStopLeft",{held:true});
        await t.page.locator('[data-key="left-stop-left-p25"]').click();
        const leftDlg = t.page.locator("dialog[open]");
        await leftDlg.waitFor();
        await leftDlg.getByRole("button",{name:"중지",exact:true}).click();
        const leftCall = await t.open("environmentStopLeft");
        await t.scope({project:"p2"});
        await t.settle();
        const failsBeforeLeft = (await t.failures()).length;
        await t.fail(leftCall.number,{code:"busy",kind:"state",text:"작업 중"});
        await t.page.waitForFunction(n => globalThis.t.failures.length > n,failsBeforeLeft);
        await leftDlg.waitFor({state:"detached"});
    },
};
