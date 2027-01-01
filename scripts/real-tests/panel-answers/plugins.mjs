import { strict as assert } from "node:assert";

const content = (more = {}) => ({permissions:[],provides:[],domains:[],skills:["say"],servers:[],automations:[],needs:[],views:[],...more});
const none = {permissions:[],provides:[],domains:[],main:false,servers:false};
const version = (revision,more = {}) => ({revision,version:"1.0.0",at:1,approved:true,ran:true,added:none,...content(),...more});
const plugin = (more = {}) => ({id:"notes",name:"메모",description:"",follow:true,active:"a",state:"running",projects:["p0"],source:{type:"folder",path:"/w/notes"},versions:[version("a")],
    settings:[],contributions:[],output:"",inUse:0,omitted:[],doubtful:[],...more});
/** One that nobody has turned on yet. */
const fresh = (more = {}) => plugin({active:undefined,state:"review",projects:[],versions:[version("a",{approved:false,ran:false})],waiting:version("a",{approved:false,ran:false,files:[]}),...more});
const projects = [{id:"p0",name:"가게"},{id:"p1",name:"책"}];
const list = (plugins,more = {}) => ({shipped:[],builtin:[],plugins,projects,...more});
async function begin(t,first,scope = {}) {
    await t.on("pluginList",{answer:first});
    await t.panel("plugins",scope);
    await t.settle();
    const card = id => t.page.locator(`.plugin-card[data-id="${id}"]`);
    return {card,news:async next => { await t.on("pluginList",{answer:next}); await t.tell("plugin.changed"); await t.settle(); },
        /** Answers a request that waits, and what is read after it. */
        done:async (action,next) => { await t.on("pluginList",{answer:next}); await t.answer((await t.open(action)).number,next); await t.settle(); },
        focus:() => t.page.evaluate(() => { const e = document.activeElement; return e === document.body ? "" : e.name || e.textContent; })};
}

export const parts = {
    async "choosing the projects of a plugin keeps the list open, where it is, and the focus"(t) {
        const many = Array.from({length:40},(_,i) => ({id:"p" + i,name:"프로젝트 " + i})), own = (projects) => list([plugin({projects})],{projects:many});
        const {card,done,focus} = await begin(t,own(["p0"])), open = () => card("notes").locator("details[open]").count(), scrolled = () => card("notes").locator(".plugin-projects").evaluate(e => e.scrollTop);
        await t.on("pluginProjects",{held:true});
        await card("notes").getByText("프로젝트 1개에서 사용").click();
        const last = card("notes").locator('[name="project/p39"]');
        await last.focus();
        const before = await scrolled();
        assert(before > 100,"the list scrolls");
        await t.page.keyboard.press("Space");
        await t.settle();
        assert.deepEqual([await focus(),await open(),await scrolled()],["project/p39",1,before]);
        // While it is saved another press changes nothing.
        await t.page.keyboard.press("Space");
        assert.equal((await t.calls("pluginProjects")).length,1);
        await done("pluginProjects",own(["p0","p39"]));
        assert.deepEqual([await focus(),await last.isChecked(),await open(),await scrolled()],["project/p39",true,1,before]);
        // The label is another one then.
        await card("notes").locator('[name="project/all"]').focus();
        await t.page.keyboard.press("Space");
        await done("pluginProjects",own("all"));
        assert.deepEqual([await focus(),await open()],["project/all",1]);
        await t.page.keyboard.press("Space");
        await done("pluginProjects",own([]));
        assert.deepEqual([await focus(),await open()],["project/all",1]);
    },
    async "the focus stays with a plugin when the pressed button is gone, and with the panel when the plugin is"(t) {
        const {card,done,focus} = await begin(t,list([plugin()]));
        for (const action of ["pluginEnable","pluginRemove","pluginApprove"]) await t.on(action,{held:true});
        await card("notes").getByRole("button",{name:"끄기"}).focus();
        await t.page.keyboard.press("Enter");
        await done("pluginEnable",list([plugin({state:"disabled"})]));
        assert.equal(await focus(),"켜기");
        await t.page.keyboard.press("Enter");
        await done("pluginEnable",list([fresh()]));
        await card("notes").locator('[name="project/p1"]').check();
        await card("notes").getByRole("button",{name:"확인하고 켜기"}).focus();
        await t.page.keyboard.press("Enter");
        await done("pluginApprove",list([plugin()]));
        assert.equal(await focus(),"메모");
        await card("notes").getByRole("button",{name:"제거"}).focus();
        await t.page.keyboard.press("Enter");
        await done("pluginRemove",list([]));
        // On the list: a second Enter must not open the question for a new plugin.
        assert.equal(await t.page.evaluate(() => document.activeElement.className),"plugin-list");
        await t.page.keyboard.press("Enter");
        assert.equal(await t.page.locator("dialog[open]").count(),0);
    },
    async "news about a plugin neither closes a list that is open nor takes the click of a press"(t) {
        const own = more => list([plugin({settings:[{key:"kind",title:"종류",type:"choice",choices:["전체","배달"],value:"전체"}],...more})]);
        const {card,news,focus} = await begin(t,own()), title = () => card("notes").locator("h3").innerText(), choice = card("notes").locator(".ui-select");
        await t.on("pluginEnable",{held:true});
        await choice.click();
        await news(own({name:"메모 2"}));
        await t.page.locator(".ui-menu:popover-open").getByText("배달",{exact:true}).click();
        await t.settle();
        assert.deepEqual([await title(),await choice.evaluate(e => e.value),await focus()],["메모 2","배달","notes/kind"]);
        await card("notes").getByRole("button",{name:"끄기"}).hover();
        await t.page.mouse.down();
        await news(own({name:"메모 3",description:"다음 줄"}));
        await t.page.mouse.up();
        await t.settle();
        assert.equal((await t.calls("pluginEnable")).length,1);
        assert.equal(await title(),"메모 3");
    },
    async "the projects chosen for a plugin are not chosen for its next installation"(t) {
        const {card,news} = await begin(t,list([fresh()]));
        await card("notes").locator('[name="project/all"]').check();
        await news(list([]));
        await news(list([fresh()]));
        assert.equal(await card("notes").locator('[name="project/all"]').isChecked(),false);
        assert.equal(await card("notes").locator('[name="project/p1"]').count(),1);
    },
    async "a project that is gone is not counted"(t) {
        const {card} = await begin(t,list([plugin({projects:["old"]})]));
        await card("notes").getByText("사용하는 프로젝트 없음").waitFor();
    },
    async "a plugin without a version has no gaps in its words"(t) {
        const nameless = more => version("a",{version:"",...more}), waiting = version("b",{version:"",from:"",base:"a",files:[],approved:false,ran:false});
        const {card,news} = await begin(t,list([plugin({versions:[nameless(),version("b",{version:""})],waiting})])), text = () => card("notes").innerText();
        assert.match(await text(),/^내용만 바뀜$/m);
        assert.match(await text(),/지금 버전을 계속 사용합니다/);
        await card("notes").getByText("버전 2개").click();
        assert.match(await text(),/번호 없는 버전 \(사용 중\)/);
        await news(list([plugin({versions:[nameless()],waiting:{...waiting,version:"2.0.0"}})]));
        assert.match(await text(),/버전 번호 없음 → 2\.0\.0/);
    },
    async "a source that could not be read is not called a failed start"(t) {
        const problem = {code:"git-failed",message:"저장소를 읽지 못했습니다.",at:1};
        const {card,news} = await begin(t,list([plugin({state:"disabled",problem})])), title = () => card("notes").locator(".plugin-problem strong").first().innerText();
        assert.equal(await title(),"새 버전을 불러오지 못했습니다");
        await news(list([plugin({follow:false,problem})]));
        assert.equal(await title(),"새 버전을 불러오지 못해 지금 버전을 계속 사용합니다");
        await news(list([plugin({state:"failed",problem:{...problem,revision:"a"}})]));
        assert.equal(await title(),"실행하지 못했습니다");
        // Something went wrong while it ran, and then the user turned it off.
        await news(list([plugin({state:"disabled",problem:{...problem,revision:"a"}})]));
        assert.equal(await title(),"문제가 있었습니다");
    },
    async "what is wrong in the files of a plugin is no entry of the user"(t) {
        const {card} = await begin(t,list([fresh()]));
        await t.on("pluginApprove",{held:true});
        await card("notes").locator('[name="project/p1"]').click();
        await card("notes").getByRole("button",{name:"확인하고 켜기"}).click();
        await t.fail((await t.open("pluginApprove")).number,{code:"invalid",kind:"input",text:"steps add: execute 함수가 필요합니다."});
        await t.settle();
        assert.deepEqual(await t.failures(),["steps add: execute 함수가 필요합니다. 플러그인을 고친 뒤 다시 시도하세요."]);
    },
    async "an empty package file is refused before it is sent"(t) {
        await begin(t,list([]));
        await t.page.getByRole("button",{name:"플러그인 추가"}).click();
        const dialog = t.page.locator("dialog[open]");
        await dialog.getByRole("tab",{name:"파일"}).click();
        await dialog.locator("input[type=file]").setInputFiles({name:"a.cccplugin",mimeType:"text/plain",buffer:Buffer.from("")});
        assert.match(await dialog.getByRole("button",{name:"추가",exact:true}).getAttribute("aria-description"),/빈 파일/);
    },
    async "a view that the plugin made wrong does not ask the user to correct an entry"(t) {
        await t.on("pluginList",{answer:list([plugin()])});
        await t.on("pluginOpen",{held:true});
        await t.pluginView("notes",{project:"p0"});
        await t.fail((await t.open("pluginOpen")).number,{code:"manifest-invalid",kind:"input",text:"화면을 여는 도구는 readOnlyHint여야 합니다: open"});
        await t.settle();
        assert.equal(await t.page.locator(".panel-failed strong").first().innerText(),"플러그인 화면을 열지 못했습니다");
        assert.doesNotMatch(await t.page.locator(".panel-failed").innerText(),/입력/);
        await t.page.getByRole("button",{name:"플러그인 설정 열기"}).click();
        assert.equal((await t.opened()).at(-1)[0],"plugins");
    },
    async "a view whose server does not start leads to the plugin"(t) {
        await t.on("pluginList",{answer:list([plugin()])});
        await t.on("pluginOpen",{held:true});
        await t.pluginView("notes",{project:"p0"});
        await t.fail((await t.open("pluginOpen")).number,{code:"crashed",kind:"outside",text:"플러그인 서버가 종료되었습니다."});
        await t.page.getByRole("button",{name:"플러그인 설정 열기"}).click();
        assert.equal((await t.opened()).at(-1)[0],"plugins");
    },
    async "switching projects while pluginOpen is in flight keeps a loading state and shows only the new project"(t) {
        await t.on("pluginList",{answer:list([plugin()])});
        await t.on("pluginOpen",{held:true});
        await t.pluginView("notes",{project:"p0"});
        const first = await t.open("pluginOpen",0);
        await t.scope({project:"p1"});
        await t.settle();
        assert.equal(await t.page.locator(".ui-loading").count(),1,"keeps loading indicator while waiting for superseded open");
        await t.answer(first.number,{html:"<p>p0</p>",tool:{name:"open"},result:{},state:[],reading:[],revision:"1",title:"화면",address:"http://localhost/p0"});
        await t.settle();
        const second = await t.open("pluginOpen",0);
        assert.equal(second.params.project,"p1");
        assert.equal(await t.page.locator("iframe").count(),0,"old project iframe must not mount");
        await t.answer(second.number,{html:"<p>p1</p>",tool:{name:"open"},result:{},state:[],reading:[],revision:"1",title:"화면",address:"http://localhost/p1"});
        await t.page.locator('iframe[src="http://localhost/p1"]').waitFor();
    },
    async "a polling view still updates to revision 2 after plugin-replaced, and unconfirmed pluginChange keeps polling pluginOutcome after project switch (M4 & L5)"(t) {
        const v1Html = `<!doctype html><script>
            window.addEventListener("message", e => {
                if (e.data?.method === "ui/notifications/sandbox-resource-ready") {
                    window.parent.postMessage({jsonrpc:"2.0",method:"ui/notifications/initialized"}, "*");
                    setInterval(() => window.parent.postMessage({jsonrpc:"2.0",id:1,method:"resources/read",params:{uri:"u"}}, "*"), 400);
                }
            });
            window.parent.postMessage({jsonrpc:"2.0",method:"ui/notifications/sandbox-proxy-ready"}, "*");
        </script>`;
        const v2Html = `<!doctype html><script>
            window.addEventListener("message", e => {
                if (e.data?.method === "ui/notifications/sandbox-resource-ready") {
                    window.parent.postMessage({jsonrpc:"2.0",method:"ui/notifications/initialized"}, "*");
                    window.parent.postMessage({jsonrpc:"2.0",id:2,method:"tools/call",params:{name:"mutate",arguments:{}}}, "*");
                } else if (e.data?.method === "ui/resource-teardown") {
                    window.parent.postMessage({jsonrpc:"2.0",id:e.data.id,result:{}}, "*");
                }
            });
            window.parent.postMessage({jsonrpc:"2.0",method:"ui/notifications/sandbox-proxy-ready"}, "*");
        </script>`;
        await t.page.route("http://localhost/v1", route => route.fulfill({contentType:"text/html",body:v1Html}));
        await t.page.route("http://localhost/v2", route => route.fulfill({contentType:"text/html",body:v2Html}));
        await t.on("pluginList",{answer:list([plugin()])});
        await t.on("pluginRead",{answer:{contents:[]}});
        await t.on("pluginOpen",{answer:{html:"<p>v1</p>",tool:{name:"open"},result:{},state:[],reading:[],revision:"1",title:"화면",address:"http://localhost/v1"}});
        await t.pluginView("notes",{project:"p0"});
        await t.page.locator('iframe[src="http://localhost/v1"]').waitFor();
        // Wait for v1 to start polling resources/read, then hold pluginOpen while multiple plugin-replaced errors arrive (R4 L3).
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "pluginRead"));
        await t.on("pluginChange",{held:true});
        await t.on("pluginOutcome",{held:true});
        await t.on("pluginOpen",{held:true});
        await t.on("pluginRead",{failure:{code:"plugin-replaced",kind:"state",text:"replaced"}});
        const v2Open = await t.open("pluginOpen",0);
        // Wait for at least 2 more plugin-replaced reads from v1 while pluginOpen is still in flight.
        const readsNow = (await t.calls("pluginRead")).length;
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "pluginRead").length >= n + 2,readsNow);
        const opensBeforeAnswer = (await t.calls("pluginOpen")).length;
        await t.answer(v2Open.number,{html:"<p>v2</p>",tool:{name:"open"},result:{},state:[],reading:[],revision:"2",title:"화면",address:"http://localhost/v2"});
        // M4 & R4 L3: despite repeated plugin-replaced while pluginOpen was slow and during the 1.5s farewell, v2 mounts without looping pluginOpen!
        await t.page.locator('iframe[src="http://localhost/v2"]').waitFor({timeout:4000});
        assert.equal((await t.calls("pluginOpen")).length,opensBeforeAnswer,"slow pluginOpen must not discard v2 and loop on old view's plugin-replaced");

        // L5: v2 sends pluginChange -> unconfirmed -> pluginOutcome offline -> switch project -> pluginOutcome still polls and reports cancelled.
        const change = await t.open("pluginChange");
        await t.fail(change.number,{code:"unconfirmed",kind:"unsure",text:"확인 필요"});
        const firstOutcome = await t.open("pluginOutcome",0);
        await t.on("pluginOpen",{held:true});
        await t.scope({project:"p1"});
        await t.open("pluginOpen",0);
        await t.fail(firstOutcome.number,{code:"offline",kind:"outside",text:"offline"});
        const secondOutcome = await t.open("pluginOutcome",0);
        await t.fail(secondOutcome.number,{code:"cancelled",kind:"state",text:"취소되었습니다."});
        await t.page.waitForFunction(() => globalThis.t.failures.some(s => s.includes("취소되었습니다")));

        // Also when pluginOutcome resolves (processed, result lost) after switching away: reports the real message, never CCC 내부 오류.
        const p1Open = await t.open("pluginOpen",0);
        await t.answer(p1Open.number,{html:"<p>v2</p>",tool:{name:"open"},result:{},state:[],reading:[],revision:"2",title:"화면",address:"http://localhost/v2"});
        const change2 = await t.open("pluginChange",0);
        await t.fail(change2.number,{code:"unconfirmed",kind:"unsure",text:"확인 필요"});
        const outcome2 = await t.open("pluginOutcome",0);
        await t.scope({project:"p0"});
        await t.open("pluginOpen",0);
        await t.answer(outcome2.number,{done:true});
        await t.page.waitForFunction(() => globalThis.t.failures.some(s => s.includes("플러그인이 요청을 처리했지만 결과를 받지 못했습니다")));
        assert.equal((await t.failures()).some(s => s.includes("화면에서 오류가 났습니다")),false,"must not report a defect");
    },
    async "plugins guards secret forget race, non-finite numbers, English error localization, double-pack, upload rules, initial add wait, selection preservation, and narrow layout (Batch 9)"(t) {
        // 1) Clicking 플러그인 추가 while initial pluginList is held waits and shows CCC 제공 tab + SDK kit.
        await t.on("pluginList",{held:true});
        await t.panel("plugins",{});
        const initialList = await t.open("pluginList");
        await t.page.getByRole("button",{name:"플러그인 추가"}).click();
        await t.answer(initialList.number,list([plugin({
            settings:[{key:"tok",title:"토큰",type:"secret",saved:true},{key:"port",title:"포트",type:"number",value:80}],
            versions:[version("a")],
        })],{kit:"/sdk/kit",shipped:[{id:"slack",title:"슬랙 연동",description:"슬랙",path:"/p/slack"}]}));
        const addDlg = t.page.locator("dialog[open]");
        await addDlg.waitFor();
        await addDlg.getByRole("tab",{name:"CCC 제공"}).waitFor();
        await addDlg.getByRole("tab",{name:"파일"}).click();
        // Filename > 200 chars refused before upload!
        await addDlg.locator("input[type=file]").setInputFiles({name:"x".repeat(201) + ".cccplugin",mimeType:"text/plain",buffer:Buffer.from("{}")});
        assert.match(await addDlg.getByRole("button",{name:"추가",exact:true}).getAttribute("aria-description"),/200자/);
        // Korean 40k-char file splits into 2 UTF-8 byte-bounded chunks <= 90000 bytes!
        await t.on("pluginUpload",{answer:{received:1}});
        await t.on("pluginInstallFile",{answer:list([plugin()])});
        await addDlg.locator("input[type=file]").setInputFiles({name:"ko.cccplugin",mimeType:"text/plain",buffer:Buffer.from("가".repeat(40000))});
        await addDlg.getByRole("button",{name:"추가",exact:true}).click();
        await t.settle();
        const uploads = await t.calls("pluginUpload");
        assert.equal(uploads.length,2,"40k Korean chars split into 2 UTF-8 chunks");
        assert.ok(uploads.every(u => Buffer.byteLength(u.params.data,"utf8") <= 90000));
        await t.close();

        // 2) Secret forget preserves new draft typed in flight; non-finite number 1e999 rejected; double-click 파일로 저장 sends pluginFiles once; narrow secret button marginTop 0px; review pluginTitle!
        const secPlugin = plugin({
            settings:[{key:"tok",title:"토큰",type:"secret",saved:true},{key:"port",title:"포트",type:"number",value:80}],
            waiting:version("b",{approved:false,ran:false,files:[],needs:[{plugin:"slack"}]}),
        });
        const {card,news} = await begin(t,list([secPlugin],{shipped:[{id:"slack",title:"슬랙 연동",description:"슬랙",path:"/p/slack"}]}));
        await card("notes").getByText("자동화에 함께 필요한 플러그인: 슬랙 연동").waitFor();
        // Non-finite number refused before sending pluginSettings.
        await card("notes").locator('input[name="notes/port"]').fill("1e999");
        await card("notes").getByRole("button",{name:"설정 저장"}).click();
        await card("notes").getByText("입력할 수 있는 숫자를 입력하세요.").waitFor();
        assert.equal((await t.calls("pluginSettings")).length,0);
        await card("notes").locator('input[name="notes/port"]').fill("80");
        // Forget secret while user types a new secret in flight -> new draft survives!
        await t.on("pluginSettings",{held:true});
        await card("notes").getByRole("button",{name:"지우기"}).click();
        const forgetReq = await t.open("pluginSettings");
        await card("notes").locator('input[name="notes/tok"]').fill("new-secret");
        await t.on("pluginList",{answer:list([plugin({settings:[{key:"tok",title:"토큰",type:"secret",saved:false},{key:"port",title:"포트",type:"number",value:80}]})])});
        await t.answer(forgetReq.number,list([plugin({settings:[{key:"tok",title:"토큰",type:"secret",saved:false},{key:"port",title:"포트",type:"number",value:80}]})]));
        await t.settle();
        assert.equal(await card("notes").locator('input[name="notes/tok"]').inputValue(),"new-secret","draft typed while forgetting must survive");
        await card("notes").locator('input[name="notes/tok"]').blur();
        // English error.original on pluginApprove localized to Korean.
        await news(list([fresh()]));
        await t.on("pluginApprove",{failure:{code:"invalid",kind:"input",text:"Invalid manifest field"}});
        await card("notes").locator('[name="project/p1"]').click();
        await card("notes").getByRole("button",{name:"확인하고 켜기"}).click();
        await t.settle();
        assert.match((await t.failures()).at(-1),/[가-힣]/,"English error.original localized to Korean");
        assert.equal((await t.failures()).at(-1).includes("Invalid manifest field"),false);
        // Double-click 파일로 저장 sends pluginFiles only once.
        await news(list([plugin()]));
        await card("notes").getByText("버전 1개").click();
        await t.on("pluginFiles",{held:true});
        const packBtn = card("notes").getByRole("button",{name:"파일로 저장"});
        await packBtn.click();
        await packBtn.click();
        await t.settle();
        assert.equal((await t.calls("pluginFiles")).length,1);
        await t.answer((await t.open("pluginFiles")).number,{files:[{path:"plugin.json",size:10,doubtful:false}]});
        await t.page.locator("dialog[open]").waitFor();
        await t.page.keyboard.press("Escape");
        // Narrow container (<=320px at 340px viewport): .plugin-secret>.ui-button stacks with marginTop 0px; desktop keeps 23px.
        await news(list([plugin({settings:[{key:"tok",title:"토큰",type:"secret",saved:true}]})]));
        await t.page.setViewportSize({width:340,height:600});
        await t.settle();
        assert.equal(await card("notes").locator(".plugin-secret>.ui-button").evaluate(el => getComputedStyle(el).marginTop),"0px");
        await t.page.setViewportSize({width:1024,height:700});
        await t.settle();
        assert.equal(await card("notes").locator(".plugin-secret>.ui-button").evaluate(el => getComputedStyle(el).marginTop),"23px");
        // Background plugin.changed while text is selected in setting input defers until blur and preserves selection; Enter submits immediately.
        await news(list([plugin({settings:[{key:"label",title:"라벨",type:"text",value:"hello"}]})]));
        const lbl = card("notes").locator('input[name="notes/label"]');
        await lbl.focus();
        await lbl.evaluate(el => el.setSelectionRange(1,4));
        await news(list([plugin({name:"메모 변경됨",settings:[{key:"label",title:"라벨",type:"text",value:"hello"}]})]));
        assert.equal(await card("notes").locator("h3").innerText(),"메모","background refresh deferred while text input focused");
        const sel = await lbl.evaluate(el => ({active:document.activeElement === el,start:el.selectionStart,end:el.selectionEnd}));
        assert.deepEqual(sel,{active:true,start:1,end:4},"focus and text selection preserved across deferred background refresh");
        await lbl.blur();
        await t.settle();
        assert.equal(await card("notes").locator("h3").innerText(),"메모 변경됨","deferred refresh applied on blur");
        await t.on("pluginSettings",{answer:list([plugin({name:"메모 변경됨",settings:[{key:"label",title:"라벨",type:"text",value:"updated"}]})])});
        await lbl.fill("updated");
        await lbl.press("Enter");
        await t.settle();
        assert.equal((await t.calls("pluginSettings")).at(-1)?.params?.values?.label,"updated","Enter inside setting input submits pluginSettings immediately");
    },
    async "number setting badInput and inline validation error survive background plugin.changed redraws while rest of card updates immediately (Step 4 P2C-15 & P7C plugins #3)"(t) {
        const numList = (name = "메모") => list([plugin({name,settings:[{key:"port",title:"포트",type:"number",value:8080}]})]);
        const {card,news} = await begin(t,numList("메모"));
        const portInput = card("notes").locator('input[name="notes/port"]');
        await portInput.waitFor();
        await portInput.evaluate(el => { el.dataset.samePort = "1"; });
        await portInput.focus();
        await portInput.fill("");
        await t.page.keyboard.type("1e");
        // Focus moves off input onto 저장 button when clicking 설정 저장:
        await card("notes").getByRole("button",{name:"설정 저장"}).click();
        await card("notes").getByText("입력할 수 있는 숫자를 입력하세요.").waitFor();
        // Emit background plugin.changed renaming plugin -> card updates heading immediately while preserving exact portInput DOM node, badInput, and inline error!
        await news(numList("메모 2"));
        await t.page.waitForFunction(() => document.querySelector('.plugin-card[data-id="notes"] h3')?.textContent === "메모 2");
        assert.equal(await card("notes").locator('input[data-same-port="1"]').count(),1,"exact portInput DOM node must be reused across redraw");
        assert.equal(await portInput.evaluate(el => el.validity.badInput),true,"badInput must survive background plugin.changed");
        assert.equal(await card("notes").getByText("입력할 수 있는 숫자를 입력하세요.").count(),1,"inline validation error must survive background plugin.changed");
        // Rebound oninput clears inline error and lets user save once fixed to a valid number!
        await portInput.focus();
        await portInput.fill("80");
        await t.settle();
        assert.equal(await card("notes").getByText("입력할 수 있는 숫자를 입력하세요.").count(),0,"rebound oninput must clear inline validation error");
        await t.on("pluginSettings",{answer:list([plugin({name:"메모 2",settings:[{key:"port",title:"포트",type:"number",value:80}]})])});
        await card("notes").getByRole("button",{name:"설정 저장"}).click();
        await t.settle();
        assert.equal((await t.calls("pluginSettings")).at(-1)?.params?.values?.port,80,"rebound oninput must keep draft wired for saving");
    },
    async "toggling another plugin and its follow-up refresh update sibling card immediately while preserving badInput number field (Step 4 P3C-12 & P7C plugins #3)"(t) {
        const pair = (nameA, stateB) => list([
            plugin({id:"notes",name:nameA,settings:[{key:"port",title:"포트",type:"number",value:8080}]}),
            plugin({id:"other",name:"다른 플러그인",state:stateB}),
        ]);
        const {card} = await begin(t,pair("메모","running"));
        const portInput = card("notes").locator('input[name="notes/port"]');
        await portInput.waitFor();
        await portInput.evaluate(el => { el.dataset.samePort = "1"; });
        await portInput.focus();
        await portInput.fill("");
        await t.page.keyboard.type("1e");
        assert.equal(await portInput.evaluate(el => el.validity.badInput),true);
        // Toggle sibling plugin "other" while server also returns updated name for "notes":
        await t.on("pluginEnable",{answer:pair("메모 변경됨","disabled")});
        await t.on("pluginList",{answer:pair("메모 변경됨","disabled")});
        await card("other").getByRole("button",{name:"끄기"}).click();
        await card("other").getByRole("button",{name:"켜기"}).waitFor();
        await t.page.waitForFunction(() => document.querySelector('.plugin-card[data-id="notes"] h3')?.textContent === "메모 변경됨");
        assert.equal(await card("notes").locator('input[data-same-port="1"]').count(),1,"exact portInput DOM node must survive sibling toggle + refresh");
        assert.equal(await portInput.evaluate(el => el.validity.badInput),true,"badInput on sibling card must survive act() + follow-up refresh(true)");
        await portInput.focus();
        await portInput.fill("8080");
        await t.settle();
        assert.equal(await card("notes").getByRole("button",{name:"설정 저장"}).getAttribute("aria-disabled"),"true","restoring original value via rebound oninput resets save button");
    },
    async "plugins prunes archived projects from review selection and updates same-card actions immediately while preserving badInput number input (Step 4 P4D-22, P4D-23 & P7C plugins #3)"(t) {
        // P4D-22: Archived/removed project is pruned from wanted selection before pluginApprove.
        const {card,news} = await begin(t,list([fresh()]));
        await card("notes").locator('[name="project/p1"]').check();
        await news(list([fresh()],{projects:[{id:"p0",name:"가게"}]}));
        await card("notes").locator('[name="project/p0"]').check();
        await t.on("pluginApprove",{answer:list([plugin({projects:["p0"]})],{projects:[{id:"p0",name:"가게"}]})});
        await card("notes").getByRole("button",{name:"확인하고 켜기"}).click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "pluginApprove"));
        assert.deepEqual((await t.calls("pluginApprove")).at(-1).params.projects,["p0"],"removed project p1 must be pruned before approve");

        // P4D-23 & P7C plugins #3: Same-card enable/disable and secret 지우기 update immediately while exact badInput number input stays intact!
        const withNum = (state = "running", secretSaved = true) => list([plugin({state,settings:[
            {key:"port",title:"포트",type:"number",value:8080},
            {key:"token",title:"토큰",type:"secret",saved:secretSaved},
        ]})]);
        await news(withNum("running",true));
        const portInput = card("notes").locator('input[name="notes/port"]');
        await portInput.evaluate(el => { el.dataset.samePort = "1"; });
        await portInput.focus();
        await portInput.fill("");
        await t.page.keyboard.type("1e");
        assert.equal(await portInput.evaluate(el => el.validity.badInput),true);
        await t.on("pluginEnable",{held:true});
        await card("notes").getByRole("button",{name:"끄기"}).click();
        const enableCall = await t.open("pluginEnable");
        assert.equal(await card("notes").locator('[data-acts="switch"]').getAttribute("aria-busy"),"true","same-card action sets aria-busy while preserving badInput");
        assert.equal(await card("notes").locator('input[data-same-port="1"]').count(),1,"portInput DOM node preserved on action start");
        assert.equal(await portInput.evaluate(el => el.validity.badInput),true,"badInput survives same-card action start");
        await t.on("pluginList",{answer:withNum("disabled",true)});
        await t.answer(enableCall.number,withNum("disabled",true));
        await card("notes").getByRole("button",{name:"켜기"}).waitFor();
        assert.equal(await card("notes").locator('[data-acts="switch"]').getAttribute("aria-busy"),null,"same-card action clears aria-busy on completion");
        assert.equal(await card("notes").locator('input[data-same-port="1"]').count(),1,"portInput DOM node preserved after completion");
        assert.equal(await portInput.evaluate(el => el.validity.badInput),true,"badInput survives same-card action completion");
        // Clicking 지우기 on saved secret clears the 지우기 button immediately without freezing or losing portInput!
        await t.on("pluginSettings",{answer:withNum("disabled",false)});
        await t.on("pluginList",{answer:withNum("disabled",false)});
        await card("notes").getByRole("button",{name:"지우기"}).click();
        await card("notes").getByRole("button",{name:"지우기"}).waitFor({state:"detached"});
        assert.equal(await card("notes").locator('input[data-same-port="1"]').count(),1,"portInput DOM node preserved after secret clear");
        assert.equal(await portInput.evaluate(el => el.validity.badInput),true,"badInput survives secret clear");
    },
    async "plugins updates default project pre-selection when cached panel reopens under a new project scope (Step 4 P5C-11)"(t) {
        await t.on("pluginList",{answer:list([fresh()])});
        await t.panel("plugins",{project:"p0"});
        const cardEl = t.page.locator('.plugin-card[data-id="notes"]');
        await cardEl.waitFor();
        assert.equal(await cardEl.locator('[name="project/p0"]').isChecked(),true);
        assert.equal(await cardEl.locator('[name="project/p1"]').isChecked(),false);

        // Hide and reopen with scope {project: "p1"} -> default pre-selection must switch from p0 to p1!
        await t.visible(false);
        await t.scope({project:"p1"});
        await t.visible(true);
        await t.settle();
        assert.equal(await cardEl.locator('[name="project/p0"]').isChecked(),false,"old default p0 must clear on scope switch");
        assert.equal(await cardEl.locator('[name="project/p1"]').isChecked(),true,"new scope p1 must pre-select on reopen");
    },
    async "pluginView stops outcome polling on dispose and avoids spurious pluginOpen after failed initial pluginList (Pass 9 plugins #1 & #2)"(t) {
        // plugins #2: initial pluginList fails + pluginOpen fails crashed -> plugin.changed succeeds recording baseline version WITHOUT extra pluginOpen!
        await t.on("pluginList",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.on("pluginOpen",{failure:{code:"crashed",kind:"state",text:"중단됨"}});
        await t.pluginView("notes",{project:"p0"});
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "pluginOpen"));
        await t.settle();
        const opensAfterCrash = (await t.calls("pluginOpen")).length;
        await t.on("pluginList",{answer:list([plugin({versions:[version("v1")],problem:{code:"crashed",message:"중단됨",at:1,revision:"a"}})])});
        await t.tell("plugin.changed",{});
        await t.settle();
        assert.equal((await t.calls("pluginOpen")).length,opensAfterCrash,"crash plugin.changed after failed initial pluginList must record baseline without burning pluginOpen");
        // Subsequent upgrade clears problem (and updates active version) -> recovers cleanly without getting trapped!
        await t.on("pluginList",{answer:list([plugin({active:"v2",versions:[version("v2")]})])});
        await t.on("pluginOpen",{answer:{html:"<p>v2</p>",tool:{name:"open"},result:{},state:[],reading:[],revision:"v2",title:"화면",address:"http://localhost/p9-v2"}});
        await t.tell("plugin.changed",{});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "pluginOpen").length > n,opensAfterCrash);
        await t.close();

        // plugins #1: disposing pluginView during offline pluginOutcome polling stops further pluginOutcome calls immediately!
        const mutHtml = `<!doctype html><script>
            window.addEventListener("message", e => {
                if (e.data?.method === "ui/notifications/sandbox-resource-ready") {
                    window.parent.postMessage({jsonrpc:"2.0",method:"ui/notifications/initialized"}, "*");
                    window.parent.postMessage({jsonrpc:"2.0",id:2,method:"tools/call",params:{name:"mutate",arguments:{}}}, "*");
                }
            });
            window.parent.postMessage({jsonrpc:"2.0",method:"ui/notifications/sandbox-proxy-ready"}, "*");
        </script>`;
        await t.page.route("http://localhost/p9-v1", route => route.fulfill({contentType:"text/html",body:mutHtml}));
        await t.on("pluginList",{answer:list([plugin()])});
        await t.on("pluginRead",{answer:{}});
        await t.on("pluginChange",{held:true});
        await t.on("pluginOutcome",{held:true});
        await t.on("pluginOpen",{answer:{html:"<p>v1</p>",tool:{name:"open"},result:{},state:[],reading:[],revision:"1",title:"화면",address:"http://localhost/p9-v1"}});
        await t.pluginView("notes",{project:"p0"});
        await t.page.locator('iframe[src="http://localhost/p9-v1"]').waitFor();
        const ch = await t.open("pluginChange");
        await t.fail(ch.number,{code:"unconfirmed",kind:"unsure",text:"확인 필요"});
        const out1 = await t.open("pluginOutcome");
        await t.fail(out1.number,{code:"offline",kind:"outside",text:"offline"});
        const outcomesBeforeDispose = (await t.calls("pluginOutcome")).length;
        await t.close();
        await t.page.waitForTimeout(800);
        assert.equal((await t.calls("pluginOutcome")).length,outcomesBeforeDispose,"disposing pluginView must abort outcome polling immediately");
    },
    async "Pass 10 plugins: hiding pluginView during pluginList reload does not consume new version so showing again opens v2 (Pass 10 plugins #1)"(t) {
        await t.on("pluginList",{answer:list([plugin({versions:[version("1.0.0")]})])});
        await t.on("pluginOpen",{failure:{code:"crashed",kind:"state",text:"중단됨"}});
        await t.pluginView("notes",{project:"p0"});
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "pluginOpen"));
        await t.settle();
        const opensBefore = (await t.calls("pluginOpen")).length;

        // plugin.changed triggers pluginList(2.0.0), hide BEFORE it resolves, then resolve, then re-show -> MUST call pluginOpen for 2.0.0!
        await t.on("pluginList",{held:true});
        await t.tell("plugin.changed",{});
        const listCall = await t.open("pluginList");
        await t.visible(false);
        await t.on("pluginList",{answer:list([plugin({versions:[version("2.0.0")]})])});
        await t.on("pluginOpen",{answer:{html:"<p>v2</p>",tool:{name:"open"},result:{},state:[],reading:[],revision:"2",title:"화면",address:"http://localhost/p10-v2"}});
        await t.answer(listCall.number,list([plugin({versions:[version("2.0.0")]})]));
        await t.settle();
        assert.equal((await t.calls("pluginOpen")).length,opensBefore,"hidden pluginView must not open while hidden");
        await t.visible(true);
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "pluginOpen").length > n,opensBefore);
    },
    async "Pass 12 plugins: narrow 320px version history row wraps action buttons without crushing version title (Pass 12 plugins #2)"(t) {
        await t.page.setViewportSize({width:320,height:700});
        await t.on("projectList",{answer:{projects:[{id:"p0",name:"가게"}]}});
        await t.on("pluginList",{answer:list([plugin({
            active:"v200",
            versions:[
                version("v200",{version:"2.0.0"}),
                version("v150",{version:"1.5.0-long-release-tag",ran:true}),
            ],
        })])});
        await t.panel("plugins",{});
        const cardEl = t.page.locator('.plugin-card[data-id="notes"]');
        await cardEl.waitFor();
        await cardEl.locator("summary",{hasText:"버전 2개"}).click();
        const priorRow = cardEl.locator(".ui-row",{hasText:"1.5.0-long-release-tag"});
        await priorRow.waitFor();
        const metrics = await priorRow.evaluate(el => {
            const main = el.querySelector(".ui-row-main").getBoundingClientRect();
            const btn = el.querySelector("button").getBoundingClientRect();
            return {mainWidth:main.width,mainBottom:main.bottom,btnTop:btn.top,overflow:el.scrollWidth > el.clientWidth + 1};
        });
        assert.equal(metrics.overflow,false,"320px version history row must not overflow horizontally");
        assert.ok(metrics.mainWidth >= 200,"320px version title must keep full row width instead of being crushed: " + JSON.stringify(metrics));
        assert.ok(metrics.btnTop >= metrics.mainBottom - 2,"action buttons must wrap cleanly below title on 320px viewport");
    },
    async "Pass 13 plugins: retrying failed refresh hides unread notice and restores focus to plugin-list instead of BODY (Pass 13 plugins #1)"(t) {
        await t.on("projectList",{answer:{projects:[{id:"p0",name:"가게"}]}});
        await t.on("pluginList",{answer:list([plugin()])});
        await t.panel("plugins",{});
        await t.page.locator('.plugin-card[data-id="notes"]').waitFor();

        // Trigger refresh failure -> unread notice with "다시 시도" appears:
        await t.on("pluginList",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.tell("plugin.changed",{});
        const retryBtn = t.page.locator(".plugins .ui-notice").getByRole("button",{name:"다시 시도"});
        await retryBtn.waitFor();
        await retryBtn.focus();

        // Retry succeeds -> hides unread notice and rests focus on .plugin-list (NOT BODY)!
        await t.on("pluginList",{answer:list([plugin()])});
        await retryBtn.click();
        await retryBtn.waitFor({state:"detached"});
        const focused = await t.page.evaluate(() => ({tag:document.activeElement?.tagName,cls:document.activeElement?.className}));
        assert.notEqual(focused.tag,"BODY","hiding focused unread notice on refresh recovery must not drop focus to BODY");
        assert.match(focused.cls ?? "",/plugin-list/);
    },
    async "Pass 14 plugins: repeated refresh failure keeps focus on retry button and waiting dependency title refreshes on plugin.changed (Pass 14 plugins #18 & #19)"(t) {
        // #18: repeated initial cardList failure AND subsequent unread failure keep focus on "다시 시도" (never BODY)!
        await t.on("projectList",{answer:{projects:[{id:"p0",name:"가게"}]}});
        await t.on("pluginList",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.panel("plugins",{});
        const retryInit = t.page.locator(".plugin-list .ui-notice").getByRole("button",{name:"다시 시도"});
        await retryInit.waitFor();
        await retryInit.focus();
        await retryInit.click();
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement?.textContent?.trim()),"다시 시도","repeated initial refresh failure must restore focus to retry button");

        // #19: review card with waiting.needs updates resolved dependency plugin title when dependency plugin arrives!
        const waiter = fresh({
            id:"app",name:"앱",versions:[],
            waiting:version("r1",{approved:false,ran:false,files:[],needs:[{plugin:"dep"}]}),
        });
        await t.on("pluginList",{answer:list([waiter])});
        await retryInit.click();
        const appCard = t.page.locator('.plugin-card[data-id="app"]');
        await appCard.waitFor();
        await appCard.getByText(/\bdep\b/).waitFor();
        // Now install "dep" with friendly name "의존 플러그인" -> waiter card MUST re-render with "의존 플러그인"!
        await t.on("pluginList",{answer:list([waiter,plugin({id:"dep",name:"의존 플러그인"})])});
        await t.tell("plugin.changed",{});
        await appCard.getByText("의존 플러그인").waitFor();

        // Repeated unread notice failure keeps focus on retry button too:
        await t.on("pluginList",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.tell("plugin.changed",{});
        const retryUnread = t.page.locator(".plugins .ui-notice").getByRole("button",{name:"다시 시도"});
        await retryUnread.waitFor();
        await retryUnread.focus();
        await retryUnread.click();
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement?.textContent?.trim()),"다시 시도","repeated unread refresh failure must keep focus on retry button");
    },
    async "Pass 15 plugins: plugin.changed during initial load reloads v2 when initial pluginList failed, without crash-looping on crashed (Pass 15 plugins #1)"(t) {
        // Case 1: initial pluginList rejects (version=undefined) while pluginOpen(v1) is held -> plugin.changed delivers healthy v2 -> reloads v2 instead of sticking on v1!
        await t.on("pluginList",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.on("pluginOpen",{held:true});
        await t.pluginView("notes",{project:"p0"});
        const open1 = await t.open("pluginOpen");
        await t.on("pluginList",{answer:list([plugin({active:"v2",versions:[version("v2",{version:"2.0.0"})]})])});
        await t.tell("plugin.changed",{});
        await t.settle();
        await t.answer(open1.number,{revision:"v1",address:"http://localhost/v1",html:"<p>v1</p>",tool:{name:"open"},result:{},state:[],reading:[],title:"화면"});
        const open2 = await t.open("pluginOpen");
        assert.ok(open2.number > open1.number,"plugin.changed arriving while initial pluginOpen is in flight must trigger reload for v2");
        await t.answer(open2.number,{revision:"v2",address:"http://localhost/v2",html:"<p>v2</p>",tool:{name:"open"},result:{},state:[],reading:[],title:"화면"});
        await t.settle();
        await t.close();

        // Case 2: initial pluginList fails while pluginOpen is held -> plugin.changed reports crashed -> must NOT trigger a second pluginOpen loop!
        await t.on("pluginList",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.on("pluginOpen",{held:true});
        await t.pluginView("notes",{project:"p0"});
        const crashOpen = await t.open("pluginOpen");
        const callsBefore = (await t.calls("pluginOpen")).length;
        await t.on("pluginList",{answer:list([plugin({active:"v1",problem:{code:"activation-failed",text:"실패"},versions:[version("v1",{version:"1.0.0"})]})])});
        await t.tell("plugin.changed",{});
        await t.settle();
        await t.fail(crashOpen.number,{code:"activation-failed",kind:"state",text:"실패"});
        await t.settle();
        assert.equal((await t.calls("pluginOpen")).length,callsBefore,"crashed plugin.changed during initial load must not trigger a crash loop");
    },
    async "Pass 17 plugins: targeted update survives composition without clobbering focused sibling, hidden pack/refresh/view stay quiet, boolean description links via aria-describedby, and outputs/files are keyboard focusable (Pass 17 plugins #11, #12, #14-#17)"(t) {
        const two = (stateA = "running", nameB = "베타") => list([
            plugin({id:"alpha",name:"알파",state:stateA,output:"출력 내용"}),
            plugin({
                id:"beta",name:nameB,
                settings:[
                    {key:"flag",title:"켜기",type:"boolean",value:false,description:"불리언 설명입니다"},
                    {key:"label",title:"라벨",type:"text",value:"초기"},
                ],
                problem:{code:"crashed",message:"실패",at:1,output:"실패 출력"},
                waiting:version("b",{approved:false,ran:false,files:[{path:"index.js",change:"added",doubtful:false}]}),
            }),
        ]);
        const {card} = await begin(t,two());

        // #16: boolean setting checkbox aria-describedby links to description <p>.
        const descText = await card("beta").locator('input[name="beta/flag"]').evaluate(el => {
            const id = el.getAttribute("aria-describedby");
            return id ? document.getElementById(id)?.textContent ?? null : null;
        });
        assert.equal(descText,"불리언 설명입니다","boolean setting checkbox must link description via aria-describedby");

        // #17: .plugin-output <pre> and .plugin-files <ul> carry tabIndex=0.
        await card("alpha").getByText("출력",{exact:true}).click();
        assert.equal(await card("alpha").locator("pre.plugin-output").evaluate(el => el.tabIndex),0,"plugin-output must have tabIndex=0");
        await card("beta").getByText("실패한 버전의 출력").click();
        assert.equal(await card("beta").locator("pre.plugin-output").evaluate(el => el.tabIndex),0,"problem plugin-output must have tabIndex=0");
        await card("beta").getByText(/개발자용 정보와 파일/).click();
        assert.equal(await card("beta").locator("ul.plugin-files").evaluate(el => el.tabIndex),0,"plugin-files must have tabIndex=0");

        // #11: compositionend after targeted act() on alpha updates alpha without clobbering focused beta input!
        const betaInput = card("beta").locator('input[name="beta/label"]');
        await betaInput.evaluate(el => { el.dataset.sameNode = "1"; });
        await betaInput.focus();
        await betaInput.evaluate(el => el.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true,data:"ㅎ"})));
        await t.on("pluginEnable",{held:true});
        await t.on("pluginList",{answer:two("disabled","베타 바뀜")});
        await card("alpha").getByRole("button",{name:"끄기"}).evaluate(b => b.click());
        const en = await t.open("pluginEnable");
        await t.answer(en.number,two("disabled","베타 바뀜"));
        await t.settle();
        await betaInput.evaluate(el => el.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true,data:"한"})));
        await t.settle();
        assert.equal(await card("alpha").getByRole("button",{name:"켜기"}).count(),1,"targeted alpha update must apply on compositionend");
        assert.equal(await card("beta").locator("h3").innerText(),"베타","focused sibling beta must remain protected until blur");
        assert.equal(await card("beta").locator('input[data-same-node="1"]').count(),1,"focused beta input DOM node must stay intact");
        await betaInput.blur();
        await t.page.waitForFunction(() => document.querySelector('.plugin-card[data-id="beta"] h3')?.textContent === "베타 바뀜");

        // #12 & #15: hiding panel while pluginFiles and pluginList are held suppresses modal & error notice!
        await card("alpha").getByText("버전 1개").click();
        await t.on("pluginFiles",{held:true});
        await card("alpha").getByRole("button",{name:"파일로 저장"}).click();
        const filesReq = await t.open("pluginFiles");
        await t.on("pluginList",{held:true});
        await t.tell("plugin.changed",{});
        const listReq = await t.open("pluginList");
        await t.visible(false);
        await t.answer(filesReq.number,{files:[{path:"plugin.json",size:10,doubtful:false}]});
        await t.fail(listReq.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.settle();
        assert.equal(await t.page.locator("dialog[open]").count(),0,"hidden plugins panel must not open pack modal");
        assert.equal(await t.page.locator(".plugins > div:not(.plugin-bar):not(.plugin-list) .ui-notice").count(),0,"hidden plugins panel must not render stale refresh failure notice");
        await t.close();

        // #14: hiding pluginView while pluginOpen is held suppresses hidden failure UI and retries cleanly on re-show!
        await t.on("pluginList",{answer:list([plugin()])});
        await t.on("pluginOpen",{held:true});
        await t.pluginView("notes",{project:"p0"});
        const openReq = await t.open("pluginOpen");
        await t.visible(false);
        await t.fail(openReq.number,{code:"crashed",kind:"state",text:"중단됨"});
        await t.settle();
        assert.equal(await t.page.locator(".panel-failed").count(),0,"hidden pluginView must not render error notice");
        await t.on("pluginOpen",{answer:{revision:"v1",address:"http://localhost/p17-v1",html:"<p>ok</p>",tool:{name:"open"},result:{},state:[],reading:[],title:"화면"}});
        await t.visible(true);
        await t.page.locator('iframe[src="http://localhost/p17-v1"]').waitFor();
    },
    async "Pass 19 plugins: removing a choice option prunes stale choice draft so saving an unrelated setting succeeds cleanly (Pass 19 #8)"(t) {
        const withChoices = (choices, labelVal = "old") => list([plugin({
            id:"notes",name:"메모",
            settings:[
                {key:"mode",title:"모드",type:"choice",choices,value:"alpha"},
                {key:"label",title:"라벨",type:"text",value:labelVal},
            ],
        })]);
        const {card,news} = await begin(t,withChoices(["alpha","beta"]));
        await card("notes").locator('[name="notes/mode"]').click();
        await t.page.locator(".ui-menu:popover-open").getByRole("option",{name:"beta",exact:true}).click();
        const labelInput = card("notes").locator('input[name="notes/label"]');
        await labelInput.fill("fresh");
        await labelInput.blur();

        // Update plugin removing "beta" from choices -> choice picker returns to valid "alpha" and saving sends ONLY {label: "fresh"}!
        await news(withChoices(["alpha","gamma"]));
        assert.equal(await card("notes").locator('[name="notes/mode"]').innerText(),"alpha","pruned choice draft must show current valid choice alpha instead of 선택");
        await t.on("pluginSettings",{answer:withChoices(["alpha","gamma"],"fresh")});
        await card("notes").getByRole("button",{name:"설정 저장"}).click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "pluginSettings"));
        assert.deepEqual((await t.calls("pluginSettings")).at(-1)?.params?.values,{label:"fresh"},"saving unrelated setting must not transmit removed stale choice draft");
    },
    async "Pass 20 plugins: pluginView suppresses extra pluginOpen when initial running snapshot flips to failed on crash, then reloads on enable (Pass 20 #9)"(t) {
        await t.on("pluginList",{answer:list([plugin({id:"notes",state:"running",active:"v1",versions:[version("v1",{version:"1.0.0"})]})])});
        await t.on("pluginOpen",{held:true});
        await t.pluginView("notes",{project:"p0"});
        const open1 = await t.open("pluginOpen");
        await t.settle();
        const callsAfterInitial = (await t.calls("pluginOpen")).length;

        // Server transitions state running -> failed with same config/active and emits plugin.changed!
        await t.on("pluginList",{answer:list([plugin({id:"notes",state:"failed",active:"v1",problem:{code:"crashed",revision:"v1",text:"중단됨"},versions:[version("v1",{version:"1.0.0"})]})])});
        await t.fail(open1.number,{code:"crashed",kind:"state",text:"중단됨"});
        await t.tell("plugin.changed",{plugin:"notes"});
        await t.settle();
        assert.equal((await t.calls("pluginOpen")).length,callsAfterInitial,"running -> failed crash transition must not trigger an extra pluginOpen");

        // User re-enables plugin (failed -> running) -> MUST reload and mount iframe!
        await t.on("pluginList",{answer:list([plugin({id:"notes",state:"running",active:"v1",versions:[version("v1",{version:"1.0.0"})]})])});
        await t.on("pluginOpen",{answer:{revision:"v1",address:"http://localhost/p20-ok",html:"<p>ok</p>",tool:{name:"open"},result:{},state:[],reading:[],title:"메모"}});
        await t.tell("plugin.changed",{plugin:"notes"});
        await t.page.locator('iframe[src="http://localhost/p20-ok"]').waitFor();
        assert.equal((await t.calls("pluginOpen")).length,callsAfterInitial + 1,"failed -> running enable must trigger pluginOpen");
    },
    async "Pass 21 plugins: unapproved waiting update and review-state crash do not trigger extra pluginOpen, and retry preserves focus (Pass 21 #17, #18, #19)"(t) {
        await t.on("pluginList",{answer:list([plugin({id:"notes",state:"running",active:"v1",versions:[version("v1",{version:"1.0.0"})]})])});
        await t.on("pluginOpen",{failure:{code:"crashed",kind:"outside",text:"중단됨"}});
        await t.pluginView("notes",{project:"p0"});
        const retryBtn = t.page.locator(".panel-failed").getByRole("button",{name:"다시 시도"});
        await retryBtn.waitFor();
        const afterFirst = (await t.calls("pluginOpen")).length;

        // #19: Focusing and activating 다시 시도 must keep focus inside panel-failed (not drop to BODY)!
        await retryBtn.focus();
        await t.page.keyboard.press("Enter");
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "pluginOpen").length > n,afterFirst);
        await t.settle();
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","retrying failed pluginView must not drop focus to BODY");
        const afterRetry = (await t.calls("pluginOpen")).length;

        // #17 & #18: plugin.changed adds unapproved waiting update + review state + crash problem on v1 -> must NOT call pluginOpen!
        await t.on("pluginList",{answer:list([plugin({
            id:"notes",state:"review",active:"v1",follow:false,omitted:[".env"],doubtful:["key.pem"],
            waiting:version("v2",{version:"2.0.0",approved:false,ran:false,files:[]}),
            versions:[version("v1",{version:"1.0.0"}),version("v2",{version:"2.0.0",approved:false,ran:false})],
            problem:{code:"crashed",revision:"v1",message:"중단됨",at:1},
        })])});
        await t.tell("plugin.changed",{plugin:"notes"});
        await t.settle();
        assert.equal((await t.calls("pluginOpen")).length,afterRetry,"unapproved waiting/review crash must not burn pluginOpen attempts");
    },
    async "Pass 22 plugins: card redraw preserves focus & scrollTop on .plugin-output, and pluginView refuses localhost. loopback & reports real error when hidden (Pass 22 #1, #3, #4)"(t) {
        // Plugins #4: Focus pre.plugin-output, scroll, update output via plugin.changed -> focus & scrollTop stay on new pre.plugin-output!
        const outLines = Array.from({length:40},(_,i) => "출력 줄 " + (i + 1)).join("\n");
        await t.on("pluginList",{answer:list([plugin({id:"notes",state:"running",active:"v1",output:outLines,versions:[version("v1",{version:"1.0.0"})]})])});
        await t.on("projectList",{answer:{projects:[{id:"p1",name:"가게"}]}});
        await t.panel("plugins",{});
        const card = t.page.locator(".plugin-card",{hasText:"메모"});
        await card.locator("summary",{hasText:"출력"}).click();
        const out1 = card.locator("pre.plugin-output");
        await out1.waitFor();
        await out1.focus();
        await out1.evaluate(el => { el.scrollTop = 36; el.dataset.oldOut = "1"; });
        await t.on("pluginList",{answer:list([plugin({id:"notes",state:"running",active:"v1",output:outLines + "\n추가 줄",versions:[version("v1",{version:"1.0.0"})]})])});
        await t.tell("plugin.changed",{plugin:"notes"});
        await t.page.waitForFunction(() => document.querySelector("pre.plugin-output")?.textContent?.includes("추가 줄"));
        const focusInfo = await t.page.evaluate(() => ({
            isOutput:document.activeElement?.classList.contains("plugin-output") ?? false,
            scrollTop:document.activeElement?.scrollTop ?? -1,
        }));
        assert.equal(focusInfo.isOutput,true,"card redraw must keep focus on .plugin-output instead of moving to <h3>");
        assert.ok(focusInfo.scrollTop >= 30,"card redraw must preserve .plugin-output scrollTop, got " + focusInfo.scrollTop);

        // Plugins #1 & #3: pluginView refuses trailing-dot http://localhost.:3000/ and sends real error (not "취소했습니다.") on hidden-panel pluginChange rejection!
        await t.close();
        await t.on("pluginList",{answer:list([plugin({id:"notes",state:"running",active:"v1",versions:[version("v1",{version:"1.0.0"})]})])});
        await t.on("pluginOpen",{answer:{revision:"v1",address:"http://localhost/p22-view",html:"<p>ok</p>",tool:{name:"open"},result:{},state:[],reading:[],title:"메모"}});
        await t.on("pluginChange",{held:true});
        await t.pluginView("notes",{project:"p1"});
        await t.page.locator('iframe[src="http://localhost/p22-view"]').waitFor();
        await t.page.waitForFunction(() => {
            const f = document.querySelector("iframe");
            return Boolean(f?.contentWindow && f.contentDocument?.readyState === "complete");
        });
        await t.page.evaluate(() => {
            const iframe = document.querySelector("iframe");
            window.__p22Msgs = [];
            iframe.contentWindow.postMessage = msg => { window.__p22Msgs.push(msg); };
            const origin = new URL(iframe.src).origin;
            window.dispatchEvent(new MessageEvent("message",{source:iframe.contentWindow,origin,data:{jsonrpc:"2.0",method:"ui/notifications/sandbox-proxy-ready"}}));
            window.dispatchEvent(new MessageEvent("message",{source:iframe.contentWindow,origin,data:{jsonrpc:"2.0",id:11,method:"ui/open-link",params:{url:"http://localhost.:3000/"}}}));
            window.dispatchEvent(new MessageEvent("message",{source:iframe.contentWindow,origin,data:{jsonrpc:"2.0",id:12,method:"tools/call",params:{name:"save",arguments:{}}}}));
        });
        const changeCall = await t.open("pluginChange");
        await t.visible(false);
        await t.fail(changeCall.number,{code:"busy",kind:"outside",text:"지금은 할 수 없습니다."});
        await t.page.waitForFunction(() => window.__p22Msgs.some(m => m.id === 12));
        const msgs = await t.page.evaluate(() => window.__p22Msgs);
        const m11 = msgs.find(m => m.id === 11);
        const m12 = msgs.find(m => m.id === 12);
        assert.equal(m11?.error?.message,"작업 컴퓨터에서만 열립니다.","trailing-dot localhost. must be rejected as loopback");
        assert.ok(m12?.error?.message && m12.error.message !== "취소했습니다.","hidden-panel failed pluginChange must not be reported as 취소했습니다.: " + m12?.error?.message);
    },
    async "Pass 23 plugins: view recovers from crash after hidden off->on, resources/read validates uri as -32602, and hidden pluginFiles failure stays quiet (Pass 23 #1-#3)"(t) {
        // Plugins #1: Crashed view (while state stays running) recovers on setVisible(true) when plugin is healthy again, without looping when still crashed!
        await t.on("pluginList",{answer:list([plugin({id:"notes",state:"running",active:"v1",versions:[version("v1",{version:"1.0.0"})]})])});
        await t.on("pluginOpen",{failure:{code:"crashed",kind:"outside",text:"플러그인 충돌"}});
        await t.pluginView("notes",{project:"p1"});
        await t.page.locator(".panel-failed").waitFor();
        await t.visible(false);
        await t.settle();

        // Still crashed in pluginList -> re-showing must NOT burn pluginOpen attempts!
        const opensBefore = (await t.calls("pluginOpen")).length;
        await t.on("pluginList",{answer:list([plugin({id:"notes",state:"running",active:"v1",problem:{code:"crashed",revision:"v1"},versions:[version("v1",{version:"1.0.0"})]})])});
        await t.visible(true);
        await t.settle();
        assert.equal((await t.calls("pluginOpen")).length,opensBefore,"re-showing while plugin is still crashed must not retry pluginOpen");

        // Turned off and back on while hidden -> now healthy (problem: undefined) -> re-showing MUST reload and mount iframe!
        await t.visible(false);
        await t.on("pluginList",{answer:list([plugin({id:"notes",state:"running",active:"v1",versions:[version("v1",{version:"1.0.0"})]})])});
        await t.on("pluginOpen",{answer:{revision:"v1",address:"http://localhost/p23-view",html:"<p>ok</p>",tool:{name:"open"},result:{},state:[],reading:[],title:"메모"}});
        await t.visible(true);
        await t.page.locator('iframe[src="http://localhost/p23-view"]').waitFor();

        // Plugins #3: resources/read with invalid uri returns -32602 without calling pluginRead!
        await t.page.waitForFunction(() => {
            const f = document.querySelector("iframe");
            return Boolean(f?.contentWindow && f.contentDocument?.readyState === "complete");
        });
        await t.on("pluginRead",{answer:{contents:[]}});
        await t.page.evaluate(() => {
            const iframe = document.querySelector("iframe");
            window.__p23Msgs = [];
            iframe.contentWindow.postMessage = msg => { window.__p23Msgs.push(msg); };
            const origin = new URL(iframe.src).origin;
            window.dispatchEvent(new MessageEvent("message",{source:iframe.contentWindow,origin,data:{jsonrpc:"2.0",method:"ui/notifications/sandbox-proxy-ready"}}));
            window.dispatchEvent(new MessageEvent("message",{source:iframe.contentWindow,origin,data:{jsonrpc:"2.0",id:21,method:"resources/read",params:{}}}));
            window.dispatchEvent(new MessageEvent("message",{source:iframe.contentWindow,origin,data:{jsonrpc:"2.0",id:22,method:"resources/read",params:{uri:123}}}));
            window.dispatchEvent(new MessageEvent("message",{source:iframe.contentWindow,origin,data:{jsonrpc:"2.0",id:23,method:"resources/read",params:{uri:""}}}));
            window.dispatchEvent(new MessageEvent("message",{source:iframe.contentWindow,origin,data:{jsonrpc:"2.0",id:24,method:"resources/read",params:{uri:"a".repeat(1001)}}}));
            window.dispatchEvent(new MessageEvent("message",{source:iframe.contentWindow,origin,data:{jsonrpc:"2.0",id:25,method:"resources/read",params:{uri:"ccc://ok"}}}));
        });
        await t.page.waitForFunction(() => window.__p23Msgs.length >= 5);
        const msgs = await t.page.evaluate(() => window.__p23Msgs);
        for (const id of [21,22,23,24]) {
            const m = msgs.find(x => x.id === id);
            assert.equal(m?.error?.code,-32602,`resources/read id=${id} must return -32602`);
            assert.equal(m?.error?.message,"리소스 주소를 확인하세요.");
        }
        assert.equal((await t.calls("pluginRead")).length,1,"only valid uri must invoke pluginRead");
        assert.equal((await t.calls("pluginRead"))[0].params.uri,"ccc://ok");

        // Plugins #2: Failed pluginFiles while plugins panel is hidden must NOT pop context-less toast!
        await t.close();
        await t.on("pluginList",{answer:list([plugin({id:"notes",state:"running",active:"v1",versions:[version("v1",{version:"1.0.0"})]})])});
        await t.on("projectList",{answer:{projects:[{id:"p1",name:"가게"}]}});
        await t.on("pluginFiles",{held:true});
        await t.panel("plugins",{});
        const card = t.page.locator(".plugin-card",{hasText:"메모"});
        await card.locator("summary",{hasText:"버전"}).click();
        await card.getByRole("button",{name:"파일로 저장"}).click();
        const pf1 = await t.open("pluginFiles");
        const failsBefore = (await t.failures()).length;
        await t.visible(false);
        await t.fail(pf1.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.settle();
        assert.equal((await t.failures()).length,failsBefore,"hidden pluginFiles failure must not pop global toast");
        await t.visible(true);
        await t.on("pluginFiles",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await card.getByRole("button",{name:"파일로 저장"}).click();
        await t.page.waitForFunction(n => globalThis.t.failures.length > n,failsBefore);
    },
};
