import { strict as assert } from "node:assert";

const projects = [{id:"p",name:"옮긴 폴더",checkouts:[{id:"pc",state:"missing"}]},{id:"q",name:"가게",checkouts:[{id:"qc",state:"ready"}]}];
const login = (source,more = {}) => ({runtime:"claude",source,stable:true,connected:false,email:"me@example.com",...more});
const profile = (name,accounts = []) => ({name,accounts,separate:false,connected:[]});
/** New sessions of this user run on this computer or in Docker. */
async function begin(t,list,environment) {
    await t.on("projectList",{answer:{projects}});
    await t.on("settingsRead",{answer:{}});
    await t.on("environmentList",{answer:{effective:{environment,profile:"default"}}});
    await t.on("accountList",{answer:list});
    await t.on("accountPreview",{answer:{stamp:"1",effects:[]}});
    await t.on("accountApply",{answer:{}});
    await t.on("sessionStart",{answer:{id:"s"}});
    await t.on("environmentReady",{answer:{ready:true}});
    await t.panel("accounts",{});
    await t.settle();
}

export const parts = {
    async "an account signs in again in its own profile, wherever new sessions run, and in a folder that is there"(t) {
        const account = {id:"a",runtime:"claude",alias:"회사",places:["work"],blocked:{reason:"login"}};
        await begin(t,{real:[{key:"k",runtime:"claude",account:"a",places:["work"],identified:true}],accounts:[account],logins:[],profiles:[profile("default"),profile("work",["a"])]},"local");
        await t.page.getByRole("button",{name:"로그인",exact:true}).click();
        await t.page.getByRole("button",{name:"열기",exact:true}).click();
        const {params:{project,environment,profile:at,signIn}} = await t.page.waitForFunction(() => globalThis.t.calls.find(c => c.action === "sessionStart")).then(h => h.jsonValue());
        assert.deepEqual({project,environment,at,signIn},{project:"q",environment:"docker",at:"work",signIn:true});
    },
    async "an account whose login could not be opened is added with the profile that was made for it"(t) {
        const list = {real:[{key:"k",runtime:"claude",email:"me@example.com",places:["default"],identified:true}],accounts:[],logins:[login("default")],profiles:[profile("default")]};
        await begin(t,list,"docker");
        await t.on("sessionStart",{failure:{}});
        await t.page.getByRole("button",{name:"계정 추가"}).click();
        const go = t.page.getByRole("button",{name:"로그인 화면 열기"});
        await go.waitFor();
        await t.on("accountList",{answer:{...list,profiles:[...list.profiles,profile("claude-2")]}});
        await go.click();
        await t.page.getByText("지금은 할 수 없습니다").waitFor();
        await t.on("sessionStart",{answer:{id:"s"}});
        await go.click();
        await go.waitFor({state:"hidden"});
        assert.deepEqual((await t.calls("accountApply")).map(c => c.params.change),[{kind:"create",profile:"claude-2"}]);
        assert.deepEqual((await t.calls("sessionStart")).map(c => [c.params.project,c.params.profile]),[["q","claude-2"],["q","claude-2"]]);
    },
    async "a second account gets the container of its new profile prepared before its login opens"(t) {
        const list = {real:[{key:"k",runtime:"claude",email:"me@example.com",places:["default"],identified:true}],accounts:[],logins:[login("default")],profiles:[profile("default")]};
        await begin(t,list,"docker");
        await t.on("environmentReady",{answer:{ready:false,reason:"none"}});
        await t.on("environmentPrepare",{answer:{operation:"o"}});
        await t.on("environmentOperation",{answer:{operation:{id:"o",action:"prepare",state:"running",phase:"image"}}});
        await t.page.getByRole("button",{name:"계정 추가"}).click();
        await t.page.getByRole("button",{name:"로그인 화면 열기"}).click();
        await t.page.getByText("컨테이너를 준비하는 중입니다.").waitFor();
        assert.equal((await t.calls("sessionStart")).length,0);
        await t.on("environmentReady",{answer:{ready:true}});
        await t.on("environmentOperation",{answer:{operation:{id:"o",action:"prepare",state:"done",phase:"image"}}});
        await t.page.getByRole("button",{name:"로그인 화면 열기"}).waitFor({state:"hidden"});
        const {project,checkout,profile:at} = (await t.calls("environmentPrepare"))[0].params;
        assert.deepEqual({project,checkout,at},{project:"q",checkout:"qc",at:"claude-2"});
        assert.deepEqual((await t.calls("sessionStart")).map(c => c.params.profile),["claude-2"]);
    },
    async "an account that is signed out keeps its profile, and a container that can't be prepared says so in the dialog"(t) {
        const account = {id:"a",runtime:"claude",alias:"회사",places:["claude-2"],blocked:{reason:"login"}};
        await begin(t,{real:[],accounts:[account],logins:[login("default")],profiles:[profile("default"),profile("claude-2",["a"])]},"docker");
        await t.on("environmentReady",{answer:{ready:false,reason:"unavailable",code:"engine-unavailable"}});
        await t.page.getByRole("button",{name:"계정 추가"}).click();
        await t.page.getByText(/프로필 claude-3에 따로 저장합니다/).waitFor();
        const go = t.page.getByRole("button",{name:"로그인 화면 열기"});
        await go.click();
        await t.page.getByRole("button",{name:"이 컴퓨터에서 실행"}).click();
        assert.match(await t.page.evaluate(() => document.activeElement.textContent),/^Claude를 이 컴퓨터에서 엽니다/,"what happens now has the focus, no other button");
        await go.click();
        await go.waitFor({state:"hidden"});
        assert.deepEqual(await t.calls("accountApply"),[],"unavailable Docker must not create an orphan claude-3 profile");
        assert.deepEqual((await t.calls("sessionStart")).map(c => c.params.environment),["local"]);
    },
    async "a profile without a login offers to sign in to it"(t) {
        await begin(t,{real:[],accounts:[],logins:[login("default")],profiles:[profile("default"),profile("work")]},"local");
        await t.page.getByText("고급",{exact:true}).click();
        await t.page.getByRole("button",{name:"work 프로필 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"Codex 로그인"}).click();
        await t.page.getByRole("button",{name:"열기",exact:true}).click();
        const {params:{environment,profile:at,runtime,signIn}} = await t.page.waitForFunction(() => globalThis.t.calls.find(c => c.action === "sessionStart")).then(h => h.jsonValue());
        assert.deepEqual({environment,at,runtime,signIn},{environment:"docker",at:"work",runtime:"codex",signIn:true});
    },
    async "an account that only one of its profiles refuses says which, and can sign in again there"(t) {
        const account = {id:"a",runtime:"claude",alias:"회사",places:["default","work"]};
        await begin(t,{real:[{key:"a",runtime:"claude",account:"a",places:["default"],identified:true}],accounts:[account],logins:[login("default",{connected:true})],
            profiles:[profile("default",["a"]),{...profile("work",["a"]),blocked:{claude:{reason:"login"}}}]},"docker");
        await t.page.getByText("프로필 work에서는 쓸 수 없습니다: 로그인 필요.").waitFor();
        await t.page.getByText("고급",{exact:true}).click();
        assert.equal(await t.page.locator('[data-card="p:default"] .ui-badge').count(),0);
        await t.page.locator('[data-card="p:work"] .ui-badge',{hasText:"로그인 필요"}).waitFor();
        await t.page.getByRole("button",{name:"work 프로필 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"Claude 로그인"}).waitFor();
    },
    async "after an account was disconnected its card has the focus, and the same login keeps its name"(t) {
        const account = {id:"a",runtime:"claude",alias:"회사",places:["work"]}, list = {real:[],accounts:[account],logins:[login("work",{connected:true})],profiles:[profile("work",["a"])]};
        await begin(t,list,"docker");
        await t.on("accountPreview",{answer:{stamp:"1",effects:[{fact:"same-login",values:["회사"]}]}});
        await t.page.getByText("고급",{exact:true}).click();
        // As with the styles of the page: a closed dialog fades out, and its button keeps the focus until the next picture.
        await t.page.evaluate(() => { Element.prototype.getAnimations = () => [{finished:new Promise(done => setTimeout(done,200))}]; });
        await t.page.getByRole("button",{name:"회사 메뉴",exact:true}).click();
        await t.page.getByRole("menuitem",{name:"연결 해제"}).click();
        await t.page.getByText("이미 연결한 회사와 같은 로그인입니다. 하나로 합치고 이름은 회사 그대로 둡니다.").waitFor();
        await t.on("accountList",{answer:{...list,accounts:[],logins:[login("work")],profiles:[profile("work")]}});
        await t.page.locator("dialog[open]").getByRole("button",{name:"연결 해제"}).click();
        await t.page.locator("dialog[open]").waitFor({state:"detached"});
        // Never a neighbour, which would do something else with a second Enter.
        await t.page.waitForFunction(() => document.activeElement?.dataset.card === "p:work");
    },
    async "the list of AI tools is drawn anew, and the focus stays at the tool that was changed"(t) {
        const tool = (name, more) => ({tool:name,looked:[],found:{file:"/bin/" + name,args:[],path:"/bin/" + name,source:"path",version:"1.0.0"},...more});
        const list = source => ({answer:{tools:[tool("claude"),tool("codex",{found:{file:"/own/codex",args:[],path:"/own/codex",source}})]}});
        await t.on("toolList",list("chosen"));
        await t.on("toolChoose",{answer:{tools:[]}});
        await t.panel("tools",{});
        await t.page.getByRole("button",{name:"자동으로 찾기"}).focus();
        await t.on("toolList",list("path"));
        await t.page.keyboard.press("Enter");
        await t.page.getByRole("button",{name:"자동으로 찾기"}).waitFor({state:"detached"});
        await t.page.waitForFunction(() => document.activeElement?.dataset.tool === "codex" && document.activeElement.localName === "div");
    },
    async "an account can be added once the list is known, not before"(t) {
        const list = {real:[{key:"k",runtime:"claude",email:"me@example.com",places:["default"],identified:true}],accounts:[],logins:[login("default")],profiles:[profile("default")]};
        await begin(t,{},"docker");
        await t.on("accountList",{failure:{}});
        await t.panel("accounts",{});
        await t.page.getByRole("button",{name:"다시 읽기"}).waitFor();
        assert.equal(await t.page.getByRole("button",{name:"계정 추가"}).count(),0);
        await t.on("accountList",{answer:list});
        await t.page.getByRole("button",{name:"다시 읽기"}).click();
        await t.page.getByRole("button",{name:"계정 추가"}).waitFor();
    },
    async "a tool that is missing for the sign-in can be installed from the dialog that says so"(t) {
        await begin(t,{real:[],accounts:[],logins:[],profiles:[profile("default")]},"local");
        await t.on("sessionStart",{failure:{code:"runtime-missing",details:{tool:"claude"}}});
        await t.page.getByRole("button",{name:"계정 추가"}).last().click();
        await t.page.getByRole("button",{name:"로그인 화면 열기"}).click();
        await t.page.getByRole("button",{name:"Claude Code 설치"}).click();
        const [panel,{tool}] = await t.page.evaluate(() => globalThis.t.opened.at(-1));
        assert.deepEqual([panel,tool],["install","claude"]);
        assert.equal(await t.page.locator("dialog[open]").count(),0);
    },
    async "a sentence below an account leaves its name and its usage their width"(t) {
        const reset = Date.now() + 3600_000, usage = {state:"ready",windows:[{label:"5시간",remaining:0,reset}]};
        await t.page.setViewportSize({width:1000,height:700});
        const real = (id, email) => ({key:id,runtime:"claude",account:id,email,places:["default"],identified:true,usage}), one = (id, more) => ({id,runtime:"claude",alias:"회사",places:["default"],...more});
        await begin(t,{real:[real("a","a@example.com"),real("b","b@example.com")],accounts:[one("a",{blocked:{reason:"limit",retryAt:reset}}),one("b")],logins:[],profiles:[]},"docker");
        const widths = await t.page.locator(".account-row").evaluateAll(rows => rows.map(r => [...r.querySelectorAll(".account-who,.account-left")].map(e => Math.round(e.getBoundingClientRect().width))));
        assert.deepEqual(widths[0],widths[1]);
    },
    async "a list that comes while a button is held down waits for the end of the press"(t) {
        const account = {id:"a",runtime:"claude",alias:"회사",places:["work"],blocked:{reason:"login"}}, real = {key:"k",runtime:"claude",account:"a",places:["work"],identified:true};
        const list = {real:[real],accounts:[account],logins:[],profiles:[profile("work",["a"])]};
        await begin(t,list,"docker");
        const tools = version => ({answer:{tools:[{tool:"claude",looked:[],found:{file:"/bin/claude",args:[],path:"/bin/claude",source:"path",version}}]}});
        const press = async (name, late) => {
            const {x,y,width,height} = await t.page.getByRole("button",{name,exact:true}).boundingBox();
            await t.page.mouse.move(x + width / 2,y + height / 2);
            await t.page.mouse.down();
            await late();
            await t.settle();
            await t.page.waitForTimeout(400);
            await t.page.mouse.up();
        };
        await press("로그인",async () => {
            await t.on("accountList",{answer:{...list,real:[{...real,email:"me@example.com"}]}});
            await t.tell("account.changed");
        });
        await t.page.locator("dialog[open]").getByText("Claude 로그인").waitFor();
        await t.page.getByText("me@example.com",{exact:true}).waitFor();
        await t.page.keyboard.press("Escape");
        await t.page.locator("dialog[open]").waitFor({state:"detached"});
        await t.on("toolList",tools("1.0.0"));
        await t.panel("tools",{});
        await press("Claude 파일 고르기",async () => {
            await t.on("toolList",tools("1.0.1"));
            await t.tell("tools.changed");
        });
        await t.page.locator("dialog[open]").getByText("Claude 파일 고르기").waitFor();
        await t.page.getByText("Claude 1.0.1").waitFor();
    },
    async "a limit that was reset goes from the page without a word of the server"(t) {
        await t.page.clock.install();
        const usage = {state:"ready",windows:[{label:"5시간",remaining:0,reset:Date.now() + 1000}]}, account = {id:"a",runtime:"claude",alias:"회사",places:["work"]};
        const list = {real:[{key:"k",runtime:"claude",account:"a",places:["work"],identified:true,usage}],accounts:[{...account,blocked:{reason:"limit"}}],logins:[],profiles:[profile("work",["a"])]};
        await begin(t,list,"docker");
        await t.page.getByText("한도 도달").waitFor();
        await t.on("accountList",{answer:{...list,real:[{...list.real[0],usage:{state:"waiting",windows:[]}}],accounts:[account]}});
        await t.page.clock.runFor(61_000);
        await t.page.getByText("한도 도달").waitFor({state:"detached",timeout:3000});
    },
    async "the page of the server leaves the focus on no other button when the one in use goes away"(t) {
        const session = (id, title) => ({id,project:"p",projectName:"가게",title}), now = Date.now();
        const state = more => ({answer:{id:"one",release:"1.0.0",startedAt:now,now,pid:1,node:"24",system:"linux",owner:{state:"running",release:"1.0.0",protocol:1},sessions:[],ended:0,login:"unsupported",...more}});
        const at = () => t.page.evaluate(() => [document.activeElement.localName,document.activeElement.textContent.slice(0,6)]);
        await t.on("systemState",state({sessions:[session("a","첫째"),session("b","둘째")]}));
        await t.panel("system",{});
        await t.page.getByRole("button",{name:"첫째"}).focus();
        const next = async more => {
            await t.on("systemState",state(more));
            await t.tell("system.update");
            await t.page.waitForTimeout(500);
            return at();
        };
        assert.equal((await next({sessions:[session("a","이름"),session("b","둘째")]}))[0],"button","the same entry with a new name");
        assert.deepEqual(await next({sessions:[session("b","둘째")]}),["section","CCC 서버"]);
        await t.page.getByRole("button",{name:"다시 시작",exact:true}).focus();
        assert.deepEqual(await next({update:{version:"1.1.0"}}),["section","CCC 서버"]);
        await t.page.getByRole("button",{name:"다시 시작해서 적용"}).focus();
        assert.deepEqual(await next({}),["section","CCC 서버"]);
    },
    async "an account that could not be added says why, and the button waits for what it needs"(t) {
        const list = {real:[{key:"k",runtime:"claude",email:"me@example.com",places:["default"],identified:true}],accounts:[],logins:[login("default")],profiles:[profile("default")]};
        await begin(t,list,"docker");
        const add = t.page.getByRole("button",{name:"계정 추가"});
        await t.on("projectList",{failure:{code:"offline",kind:"outside",text:"연결이 끊겼습니다."}});
        await add.click();
        await t.page.waitForFunction(() => globalThis.t.failures.length === 1);
        await t.on("projectList",{held:true});
        await add.click();
        assert.equal(await add.getAttribute("aria-busy"),"true");
        await t.answer((await t.open("projectList")).number,{projects});
        await t.page.getByRole("button",{name:"로그인 화면 열기"}).waitFor();
        assert.equal(await add.getAttribute("aria-busy"),null);
    },
    async "a restart that never reached the server is not waited for"(t) {
        const now = Date.now(), gone = {failure:{code:"offline",kind:"outside",text:"연결이 끊겼습니다."}};
        await t.on("systemState",{answer:{id:"one",release:"1.0.0",startedAt:now,now,pid:1,node:"24",system:"linux",owner:{state:"absent"},sessions:[],ended:0,login:"unsupported"}});
        await t.panel("system",{});
        await t.on("systemState",gone);
        await t.on("systemRestart",gone);
        await t.page.getByRole("button",{name:"다시 시작",exact:true}).click();
        await t.page.getByRole("button",{name:"다시 읽기"}).or(t.page.getByRole("button",{name:"다시 시도"})).waitFor();
        assert.equal(await t.page.getByText("다시 시작하는 중입니다.").count(),0);
        assert.equal(await t.page.locator(".sys-panel .ui-notice").count(),1);
    },
    async "an account whose profile is signed in as somebody else says which profile"(t) {
        const account = {id:"a",runtime:"claude",alias:"회사",places:["work"],blocked:{reason:"changed"}};
        await begin(t,{real:[{key:"k",runtime:"claude",account:"a",places:[],identified:true}],accounts:[account],logins:[],profiles:[profile("default"),profile("work",["a"])]},"docker");
        await t.page.getByText("프로필 work에는 지금 다른 Claude 계정이 로그인되어 있습니다.").waitFor();
    },
    async "an account mismatch names the profile whose Claude login changed, never undefined"(t) {
        const account = {id:"a",runtime:"claude",alias:"회사",places:["default","work"],blocked:{reason:"changed"}};
        const work = {...profile("work",["a"]),blocked:{claude:{reason:"changed"}}};
        await begin(t,{real:[{key:"k",runtime:"claude",account:"a",places:["default","work"],identified:true}],accounts:[account],logins:[],profiles:[profile("default",["a"]),work]},"docker");
        await t.page.getByText("프로필 work에는 지금 다른 Claude 계정이 로그인되어 있습니다.").waitFor();
        const macOnly = {id:"b",runtime:"claude",alias:"맥",places:["mac"],blocked:{reason:"changed"}};
        await begin(t,{real:[{key:"m",runtime:"claude",account:"b",places:["mac"],identified:true}],accounts:[macOnly],logins:[],profiles:[]},"docker");
        assert.doesNotMatch(await t.page.locator(".account-row").innerText(),/undefined/);
    },
    async "re-signing a working or rate-limited Claude account uses a non-changed profile, never a changed one (H6)"(t) {
        const workChanged = {...profile("work",["a"]),blocked:{claude:{reason:"changed"}}};
        const working = {id:"a",runtime:"claude",alias:"회사",places:["work","default"]};
        await begin(t,{real:[{key:"k",runtime:"claude",account:"a",places:["work","default"],identified:true}],accounts:[working],logins:[login("default",{connected:true})],profiles:[profile("default",["a"]),workChanged]},"docker");
        await t.page.getByRole("button",{name:"회사 계정 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"다시 로그인"}).click();
        await t.page.getByRole("button",{name:"열기",exact:true}).click();
        const first = await t.page.waitForFunction(() => globalThis.t.calls.find(c => c.action === "sessionStart")).then(h => h.jsonValue());
        assert.equal(first.params.profile,"default","must sign into working default profile, not changed work profile");

        const limited = {id:"b",runtime:"claude",alias:"한도",places:["work","default"],blocked:{reason:"limit"}};
        const workChanged2 = {...profile("work",["b"]),blocked:{claude:{reason:"changed"}}};
        await begin(t,{real:[{key:"k2",runtime:"claude",account:"b",places:["work","default"],identified:true}],accounts:[limited],logins:[login("default",{connected:true})],profiles:[profile("default",["b"]),workChanged2]},"docker");
        await t.page.getByRole("button",{name:"한도 계정 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"다시 로그인"}).click();
        await t.page.getByRole("button",{name:"열기",exact:true}).click();
        const second = await t.page.waitForFunction(() => globalThis.t.calls.filter(c => c.action === "sessionStart")[1]).then(h => h.jsonValue());
        assert.equal(second.params.profile,"default","limited account must also avoid changed profile");
    },
    async "an account signed out in one profile and replaced in another still offers signing in to the non-changed profile (R4 L4)"(t) {
        const workChanged = {...profile("work",["a"]),blocked:{claude:{reason:"changed"}}};
        const defLogin = {...profile("default",["a"]),blocked:{claude:{reason:"login"}}};
        const account = {id:"a",runtime:"claude",alias:"혼합",places:["work","default"],blocked:{reason:"changed"}};
        await begin(t,{real:[{key:"k",runtime:"claude",account:"a",places:["work","default"],identified:true}],accounts:[account],logins:[],profiles:[defLogin,workChanged]},"docker");
        await t.page.getByRole("button",{name:"로그인",exact:true}).click();
        await t.page.getByRole("button",{name:"열기",exact:true}).click();
        const first = await t.page.waitForFunction(() => globalThis.t.calls.find(c => c.action === "sessionStart")).then(h => h.jsonValue());
        assert.equal(first.params.profile,"default","primary login button must sign into non-changed default profile");

        // When ONLY a changed profile exists, still offers 새 프로필에 로그인 and no 다시 로그인 menu item.
        const onlyChanged = {id:"b",runtime:"claude",alias:"단독",places:["work"],blocked:{reason:"changed"}};
        const workOnly = {...profile("work",["b"]),blocked:{claude:{reason:"changed"}}};
        await begin(t,{real:[{key:"k2",runtime:"claude",account:"b",places:["work"],identified:true}],accounts:[onlyChanged],logins:[],profiles:[workOnly]},"docker");
        await t.page.getByRole("button",{name:"새 프로필에 로그인"}).waitFor();
        await t.page.getByRole("button",{name:"단독 계정 메뉴"}).click();
        assert.equal(await t.page.getByRole("menuitem",{name:"다시 로그인"}).count(),0);
    },
    async "add() stops on unsure accountApply, unstable login shows accurate blocked text, removing last account restores focus off hidden adding, checkedAt renders, system defers state.id clear while held, and tools aborts form on dispose (Batch 10A)"(t) {
        // 1) add() stops before sessionStart when accountApply fails with unsure.
        const list1 = {real:[{key:"k",runtime:"claude",email:"me@example.com",places:["default"],identified:true,usage:{state:"ready",windows:[{label:"5시간",remaining:80}],checkedAt:Date.now() - 60_000}}],
            accounts:[],logins:[login("default",{stable:false,connected:false})],profiles:[profile("default")]};
        await begin(t,list1,"docker");
        // checkedAt renders in account row.
        await t.page.locator(".account-left").getByText(/확인/).waitFor();
        // Unstable login gives accurate blocked reason on "계정 연결".
        await t.page.getByText("고급",{exact:true}).click();
        assert.match(await t.page.locator('[data-key="connect:default"]').getAttribute("aria-description") ?? "",/아직 확인되지 않았습니다/);

        await t.on("accountApply",{failure:{code:"unconfirmed",kind:"unsure"}});
        await t.page.getByRole("button",{name:"계정 추가"}).click();
        await t.page.getByRole("button",{name:"로그인 화면 열기"}).click();
        await t.settle();
        assert.equal((await t.calls("sessionStart")).length,0,"must not call sessionStart after unsure accountApply");

        // 2) Removing last account while adding button has focus moves focus to .acct-list (not BODY).
        const addBtn = t.page.locator('[data-key="add"]');
        await addBtn.focus();
        await t.on("accountList",{answer:{real:[],accounts:[],logins:[],profiles:[profile("default")]}});
        await t.tell("account.changed");
        await t.page.getByText("아직 로그인한 계정이 없습니다.").waitFor();
        assert.equal(await t.page.evaluate(() => document.activeElement?.className),"acct-list");

        // 3) System: new state.id while .sys-wrong button is held waits until mouse.up(); login switch disabled while busy.
        const now = Date.now();
        const sysState = (id,more = {}) => ({answer:{id,release:"1.0.0",startedAt:now,now,pid:1,node:"24",system:"linux",owner:{state:"running",release:"1.0.0",protocol:1},sessions:[],ended:0,login:"off",...more}});
        await t.on("systemState",sysState("s1"));
        await t.panel("system",{});
        await t.on("systemLogin",{held:true});
        const loginSwitch = t.page.getByRole("switch");
        await loginSwitch.click();
        assert.equal(await loginSwitch.getAttribute("aria-busy"),"true","login switch must be aria-busy while its own systemLogin runs");
        assert.equal(await loginSwitch.getAttribute("aria-disabled"),null,"login switch must not mark itself aria-disabled while running its own request");
        const loginCall = await t.open("systemLogin");
        await t.fail(loginCall.number,{code:"busy",kind:"state",text:"바쁨"});
        const closeNotice = t.page.locator(".sys-wrong").getByRole("button",{name:"닫기"});
        await closeNotice.waitFor();
        const box = await closeNotice.boundingBox();
        await t.page.mouse.move(box.x + box.width / 2,box.y + box.height / 2);
        await t.page.mouse.down();
        await t.on("systemState",sysState("s2"));
        await t.tell("system.update");
        await t.settle();
        assert.equal(await closeNotice.count(),1,"notice must not vanish while held down");
        await t.page.mouse.up();
        await t.settle();
        assert.equal(await t.page.locator(".sys-wrong .ui-notice").count(),0,"notice clears after press ends");

        // 4) Tools: hiding panel aborts open "파일 고르기" form dialog.
        await t.on("toolList",{answer:{tools:[{tool:"claude",looked:[],found:{file:"/bin/claude",args:[],path:"/bin/claude",source:"path",version:"1.0.0"}}]}});
        await t.panel("tools",{});
        await t.page.getByRole("button",{name:"Claude 파일 고르기"}).click();
        await t.page.locator("dialog[open]").waitFor();
        await t.visible(false);
        await t.page.locator("dialog[open]").waitFor({state:"detached"});
    },
    async "system unchanged-server notice renders working 다시 시도 and accounts shows inline Korean rule on invalid-name (Step 4 D#9 & D#10)"(t) {
        // D#9: system panel "서버가 바뀌지 않았습니다" renders retry button (retryable: true) and clicking it restarts again.
        const now = Date.now();
        await t.on("systemState",{answer:{id:"s1",release:"1.0.0",startedAt:now,now,pid:1,node:"24",system:"linux",owner:{state:"running",release:"1.0.0",protocol:1},sessions:[],ended:0,login:"off"}});
        await t.on("systemRestart",{answer:{}});
        await t.panel("system",{});
        await t.agrees(true);
        await t.page.evaluate(() => {
            const origNow = Date.now.bind(Date);
            let calls = 0;
            window.__restoreNow = () => { Date.now = origNow; };
            Date.now = () => origNow() + (++calls > 2 ? 45_000 : 0);
        });
        await t.page.getByRole("button",{name:"다시 시작",exact:true}).click();
        const retryBtn = t.page.locator(".sys-wrong").getByRole("button",{name:"다시 시도"});
        await retryBtn.waitFor({timeout:3000});
        await t.page.getByText("서버가 바뀌지 않았습니다").waitFor();
        assert.equal((await t.calls("systemRestart")).length,1);
        await t.page.evaluate(() => { window.__restoreNow?.(); });
        await t.on("systemRestart",{held:true});
        await retryBtn.click();
        await t.open("systemRestart");
        assert.equal((await t.calls("systemRestart")).length,2,"clicking 다시 시도 must invoke restart() again");

        // D#10: accounts create profile with invalid-name shows inline Korean field error mentioning 예약어/점으로.
        await begin(t,{real:[],accounts:[],logins:[],profiles:[profile("default")]},"docker");
        await t.page.getByText("고급",{exact:true}).click();
        await t.page.getByRole("button",{name:"프로필 만들기"}).click();
        await t.on("accountPreview",{failure:{code:"invalid-name",kind:"input",text:"Use up to 64 lowercase letters"}});
        const nameInput = t.page.locator("dialog[open] input").first();
        await nameInput.fill("con");
        await t.page.locator("dialog[open]").getByRole("button",{name:"계속",exact:true}).click();
        await t.page.locator("dialog[open] .ui-problem").getByText(/예약어/).waitFor();
    },
    async "logged-out and changed connected accounts omit stale usage meters and first-answer placeholder while rate-limited keeps meters (Step 4 P2C-8)"(t) {
        const aLogin = {id:"a1",runtime:"claude",alias:"만료계정",places:["default"],blocked:{reason:"login"}};
        const aChanged = {id:"a2",runtime:"codex",alias:"바뀐계정",places:["work"],blocked:{reason:"changed"}};
        const aLimit = {id:"a3",runtime:"claude",alias:"한도계정",places:["other"],blocked:{reason:"limit"}};
        await begin(t,{
            real:[
                {key:"a1",runtime:"claude",account:"a1",places:["default"],identified:true,usage:{state:"ready",windows:[{label:"5시간",remaining:55}]}},
                {key:"a2",runtime:"codex",account:"a2",places:["work"],identified:true,usage:{state:"waiting",windows:[]}},
                {key:"a3",runtime:"claude",account:"a3",places:["other"],identified:true,usage:{state:"ready",windows:[{label:"5시간",remaining:0}]}},
            ],
            accounts:[aLogin,aChanged,aLimit],
            logins:[],
            profiles:[profile("default",["a1"]),profile("work",["a2"]),profile("other",["a3"])],
        },"docker");
        const rowOf = name => t.page.locator(".account-row",{hasText:name});
        await rowOf("만료계정").waitFor();
        assert.equal(await rowOf("만료계정").locator(".ui-meter").count(),0,"logged-out account must hide stale usage meter");
        assert.equal(await rowOf("만료계정").getByText("첫 답 뒤에 표시").count(),0);
        assert.equal(await rowOf("바뀐계정").locator(".ui-meter").count(),0);
        assert.equal(await rowOf("바뀐계정").getByText("첫 답 뒤에 표시").count(),0,"changed account must hide 첫 답 뒤에 표시");
        assert.equal(await rowOf("한도계정").locator(".ui-meter").count(),1,"rate-limited account must keep usage meter");
    },
    async "rate-limited account names refused profiles, prefers login-blocked profile for re-sign, and system panel aborts restart poll on hide (Step 4 P4D-7, P4D-16)"(t) {
        // P4D-7: Rate-limited account with a login-blocked profile names the refused profile and targets it for 다시 로그인.
        const limLogin = {id:"a1",runtime:"claude",alias:"한도로그인",places:["default","work"],blocked:{reason:"limit"}};
        const workLogin = {...profile("work",["a1"]),blocked:{claude:{reason:"login"}}};
        await begin(t,{
            real:[{key:"k1",runtime:"claude",account:"a1",places:["default","work"],identified:true}],
            accounts:[limLogin],logins:[login("default",{connected:true})],
            profiles:[profile("default",["a1"]),workLogin],
        },"docker");
        await t.page.getByText("프로필 work에서는 쓸 수 없습니다: 로그인 필요.").waitFor();
        await t.page.getByRole("button",{name:"한도로그인 계정 메뉴"}).click();
        await t.page.getByRole("menuitem",{name:"다시 로그인"}).click();
        await t.page.getByRole("button",{name:"열기",exact:true}).click();
        const loginCall = await t.page.waitForFunction(() => globalThis.t.calls.find(c => c.action === "sessionStart")).then(h => h.jsonValue());
        assert.equal(loginCall.params.profile,"work","rate-limited account must prefer login-blocked profile over working profile");

        // P4D-16: System panel aborts in-flight restart polling when hidden so no background systemState loop keeps running.
        await t.close();
        const now = Date.now();
        await t.on("systemState",{answer:{id:"s1",release:"1.0.0",startedAt:now,now,pid:1,node:"24",system:"linux",owner:{state:"running",release:"1.0.0",protocol:1},sessions:[],ended:0,login:"off"}});
        await t.on("systemRestart",{answer:{}});
        await t.panel("system",{});
        await t.agrees(true);
        await t.page.getByRole("button",{name:"다시 시작",exact:true}).click();
        await t.page.getByText("다시 시작하는 중입니다.").waitFor();
        await t.visible(false);
        await t.settle();
        const countAfterHide = (await t.calls("systemState")).length;
        await t.page.waitForTimeout(1000);
        assert.equal((await t.calls("systemState")).length,countAfterHide,"restart polling must stop once system panel is hidden");
    },
    async "tools panel sends toolChoose via app.change so leaving panel mid-flight finishes cleanly without abort error (Step 4 P5C-8)"(t) {
        await t.on("toolList",{answer:{tools:[{tool:"claude",looked:[{source:"chosen",where:"/custom/claude"}],found:{file:"/custom/claude",args:[],path:"/custom/claude",source:"chosen",version:"1.0.0"}}]}});
        await t.on("toolChoose",{held:true});
        await t.panel("tools",{});
        const autoBtn = t.page.getByRole("button",{name:"자동으로 찾기"});
        await autoBtn.waitFor();
        const failuresBefore = (await t.failures()).length;
        await autoBtn.click();
        const chooseCall = await t.open("toolChoose");
        // Close panel while toolChoose is in flight -> request must NOT abort and must settle with completion toast!
        await t.close();
        await t.settle();
        assert.equal((await t.calls("toolChoose")).at(-1).gone,false,"toolChoose through app.change must not abort when tools panel closes");
        await t.answer(chooseCall.number,{});
        await t.settle();
        assert.equal((await t.failures()).length,failuresBefore,"toolChoose through app.change must survive leaving tools panel without error");
        assert.ok((await t.said()).some(s => s.includes("자동으로 찾도록 바꿨습니다")),"closing tools panel mid-flight must still report completion toast");
    },
    async "add-account dialog disables service picker during submission, and narrow accounts list stacks usage via container query (Step 4 P7C accounts #1 & #2)"(t) {
        // accounts #1: changing service picker is disabled while 로그인 화면 열기 submission is in flight.
        const limAccount = {id:"a1",runtime:"claude",alias:"회사계정",places:["default"],usage:{fiveHour:{used:45,resetsAt:Date.now() + 3600000}}};
        const list = {
            real:[{key:"k1",runtime:"claude",account:"a1",email:"me@example.com",places:["default"],identified:true}],
            accounts:[limAccount],
            logins:[login("default",{connected:true})],
            profiles:[profile("default",["a1"])],
        };
        await begin(t,list,"docker");
        await t.on("accountApply",{held:true});
        await t.page.getByRole("button",{name:"계정 추가"}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        const serviceBtn = dlg.getByRole("combobox",{name:"서비스"});
        assert.equal(await serviceBtn.isDisabled(),false);
        await dlg.getByRole("button",{name:"로그인 화면 열기"}).click();
        const applyCall = await t.open("accountApply");
        assert.equal(await serviceBtn.isDisabled(),true,"service select must be disabled while add-account submit is in flight");
        await t.answer(applyCall.number,{});
        await dlg.waitFor({state:"detached"});

        // accounts #2: constraining .acct-list to 500px inside a wide 1280px viewport stacks .account-left onto row 2 via @container (max-width:580px).
        await t.page.setViewportSize({width:1280,height:800});
        await t.page.evaluate(() => {
            const listEl = document.querySelector(".acct-list");
            if (listEl) listEl.style.width = "500px";
        });
        await t.settle();
        const layout = await t.page.evaluate(() => {
            const listEl = document.querySelector(".acct-list");
            const leftEl = document.querySelector(".account-left");
            return {
                containerType:listEl ? getComputedStyle(listEl).containerType : "",
                gridRowStart:leftEl ? getComputedStyle(leftEl).gridRowStart : "",
            };
        });
        assert.equal(layout.containerType,"inline-size",".acct-list must declare container-type: inline-size");
        assert.equal(layout.gridRowStart,"2",".account-left must stack onto grid row 2 when .acct-list container is <= 580px even on 1280px viewport");
    },
    async "새 프로필에 로그인 skips default even when default has no login for the chosen service (Step 4 P8C accounts #1)"(t) {
        const account = {id:"a1",runtime:"claude",alias:"회사",places:["work"],blocked:{reason:"changed"}};
        const work = {...profile("work",["a1"]),blocked:{claude:{reason:"changed"}}};
        const list = {
            real:[{key:"k1",runtime:"claude",account:"a1",email:"me@example.com",places:["work"],identified:true}],
            accounts:[account],
            logins:[],
            profiles:[profile("default"),work],
        };
        await begin(t,list,"docker");
        await t.page.getByRole("button",{name:"새 프로필에 로그인"}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        // default has NO Claude login, yet 새 프로필에 로그인 (apart=true) MUST pick claude-2, NOT default!
        await dlg.getByText(/프로필 claude-2에 따로 저장합니다/).waitFor();
        await dlg.getByRole("button",{name:"로그인 화면 열기"}).click();
        await dlg.waitFor({state:"detached"});
        const applied = await t.calls("accountApply");
        const started = await t.calls("sessionStart");
        assert.ok(applied.some(c => c.params.change?.kind === "create" && c.params.change?.profile === "claude-2"),"must create isolated profile claude-2");
        assert.equal(started.at(-1)?.params?.profile,"claude-2","must start login session in isolated profile claude-2, never default");
    },
    async "narrow accounts stacks actions without overlap, settings.changed updates warningPercent, and system keeps login focus, retry busy, and hidden-tab poll (Pass 9 system #1-#3 & accounts #4-#5)"(t) {
        // accounts #4 & #5:
        const account = {id:"a1",runtime:"claude",alias:"회사계정",places:["work"],blocked:{reason:"changed"}};
        const account2 = {id:"a2",runtime:"codex",alias:"개인계정",places:["default"]};
        const work = {...profile("work",["a1"]),blocked:{claude:{reason:"changed"}}};
        const list = {
            real:[
                {key:"k1",runtime:"claude",account:"a1",email:"me@example.com",places:["work"],identified:true},
                {key:"k2",runtime:"codex",account:"a2",email:"me2@example.com",places:["default"],identified:true,usage:{state:"ready",windows:[{label:"5시간",remaining:25,reset:Date.now() + 3600000}]}},
            ],
            accounts:[account,account2],
            logins:[],
            profiles:[profile("default",["a2"]),work],
        };
        await t.on("settingsRead",{answer:{usage:{warningPercent:20}}});
        await begin(t,list,"docker");
        // accounts #4: narrow <=400px .acct-list stacks .account-actions onto its own row with ZERO overlap with badge!
        await t.page.evaluate(() => {
            const el = document.querySelector(".acct-list");
            if (el) el.style.width = "360px";
        });
        await t.settle();
        const rects = await t.page.evaluate(() => {
            const badge = document.querySelector(".account-row .ui-badge")?.getBoundingClientRect();
            const btn = document.querySelector(".account-actions button")?.getBoundingClientRect();
            return {badge,btn};
        });
        assert.ok(rects.badge && rects.btn,"badge and action button both present");
        const overlaps = !(rects.badge.right <= rects.btn.left + 1 || rects.btn.right <= rects.badge.left + 1 || rects.badge.bottom <= rects.btn.top + 1 || rects.btn.bottom <= rects.badge.top + 1);
        assert.equal(overlaps,false,"badge and action button must not overlap at 360px container: " + JSON.stringify(rects));

        // accounts #5: settings.changed refreshes settingsRead and updates warningPercent (25% left becomes low at warningPercent=30)!
        assert.equal(await t.page.locator(".usage-window.low").count(),0);
        await t.on("settingsRead",{answer:{usage:{warningPercent:30}}});
        await t.tell("settings.changed",{});
        await t.page.locator(".usage-window.low").waitFor();

        // system #2: clicking login toggle keeps focus on <input role="switch"> while isDisabled() === true!
        const now = Date.now();
        await t.on("systemState",{answer:{id:"s1",release:"1.0.0",startedAt:now,now,pid:1,node:"24",system:"linux",owner:{state:"running",release:"1.0.0",protocol:1},sessions:[],ended:0,login:"off"}});
        await t.panel("system",{});
        await t.on("systemLogin",{held:true});
        const loginSwitch = t.page.getByRole("switch");
        await loginSwitch.focus();
        await loginSwitch.click();
        const loginCall = await t.open("systemLogin");
        assert.equal(await loginSwitch.getAttribute("aria-busy"),"true","login switch exposes aria-busy=true while its own systemLogin runs");
        assert.equal(await loginSwitch.getAttribute("aria-disabled"),null,"login switch does not set aria-disabled=true on its own request");
        assert.equal(await loginSwitch.evaluate(el => el === document.activeElement),true,"focus must stay on login switch (never blur/jump to section)");
        // Clicking busy login switch must be blocked without flipping checked or sending a second systemLogin:
        assert.equal(await loginSwitch.isChecked(),true,"first click optimistically toggled login switch to on");
        await loginSwitch.click({force:true});
        await t.settle();
        assert.equal(await loginSwitch.isChecked(),true,"busy login switch must not flip checked on click");
        assert.equal((await t.calls("systemLogin")).length,1,"busy login switch must not send a second systemLogin");
        await t.answer(loginCall.number,{login:"on"});
        await t.settle();

        // system #3: clicking "다시 시도" after unchanged-server timeout marks "다시 시작" aria-disabled="true" while retry is in flight!
        await t.on("systemRestart",{answer:{}});
        await t.agrees(true);
        await t.page.evaluate(() => {
            const origNow = Date.now.bind(Date);
            let calls = 0;
            window.__restoreNowP9 = () => { Date.now = origNow; };
            Date.now = () => origNow() + (++calls > 2 ? 45_000 : 0);
        });
        await t.page.getByRole("button",{name:"다시 시작",exact:true}).click();
        const retryBtn = t.page.locator(".sys-wrong").getByRole("button",{name:"다시 시도"});
        await retryBtn.waitFor({timeout:3000});
        await t.page.evaluate(() => { window.__restoreNowP9?.(); });
        await t.on("systemRestart",{held:true});
        await retryBtn.click();
        const retryCall = await t.open("systemRestart");
        assert.equal(await t.page.getByRole("button",{name:"다시 시작",exact:true}).getAttribute("aria-disabled"),"true","retry must block plain 다시 시작 button while in flight");
        // Pass 14 system #19 (supersedes Pass 9 system #1): hiding the browser tab (document.hidden = true + visible(false)) pauses restart polling without losing inFront, and unhiding resumes polling to land completion!
        const statesBeforeHide = (await t.calls("systemState")).length;
        await t.on("systemState",{answer:{id:"s2",release:"1.0.0",startedAt:now,now,pid:2,node:"24",system:"linux",owner:{state:"running",release:"1.0.0",protocol:1},sessions:[],ended:0,login:"on"}});
        await t.page.evaluate(() => {
            Object.defineProperty(document,"hidden",{configurable:true,get:() => true});
            document.dispatchEvent(new Event("visibilitychange"));
        });
        await t.visible(false);
        await t.answer(retryCall.number,{});
        await t.page.waitForTimeout(700);
        assert.equal((await t.calls("systemState")).length,statesBeforeHide,"hidden browser tab must pause systemState polling during restart");
        await t.page.getByText("다시 시작하는 중입니다.").waitFor();
        await t.visible(true);
        await t.page.evaluate(() => {
            delete document.hidden;
            document.dispatchEvent(new Event("visibilitychange"));
        });
        await t.page.getByText("서버를 다시 시작했습니다.").waitFor({timeout:4000});
    },
    async "Pass 10+11 system: systemLogin persists via server.know without self-disabling, and restart blocks login toggle with hover/focus/click tooltip (Pass 10+11 system)"(t) {
        const now = Date.now();
        await t.on("systemState",{answer:{id:"s1",release:"1.0.0",startedAt:now,now,pid:1,node:"24",system:"linux",owner:{state:"running",release:"1.0.0",protocol:1},sessions:[],ended:0,login:"off"}});
        await t.panel("system",{});
        await t.on("systemLogin",{held:true});
        const loginSwitch = t.page.getByRole("switch");
        await loginSwitch.click();
        const call = await t.open("systemLogin");
        // Pass 11 system #2: running its own systemLogin keeps aria-busy=true without aria-disabled/aria-description or misleading waiting tip!
        assert.equal(await loginSwitch.getAttribute("aria-busy"),"true");
        assert.equal(await loginSwitch.getAttribute("aria-disabled"),null);
        assert.equal(await loginSwitch.getAttribute("aria-description"),null);
        await loginSwitch.click({force:true});
        assert.equal(await t.page.locator(".ui-tip:popover-open").count(),0,"own systemLogin must not show 앞선 작업 waiting tip");
        // Pass 10 system #1: follow-up systemState fails -> server.know keeps {login:"on"} so switch stays checked!
        await t.on("systemState",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.answer(call.number,{login:"on"});
        await t.page.waitForFunction(() => document.querySelector('input[role="switch"]')?.getAttribute("aria-busy") === null);
        assert.equal(await loginSwitch.isChecked(),true,"committed systemLogin must stay checked even if follow-up systemState fails");

        // Pass 11 system #2: while another action (systemRestart) runs, login switch sets aria-disabled + aria-description and shows tooltip on hover, focus-visible, and click!
        await t.on("systemState",{answer:{id:"s1",release:"1.0.0",startedAt:now,now,pid:1,node:"24",system:"linux",owner:{state:"running",release:"1.0.0",protocol:1},sessions:[],ended:0,login:"on"}});
        await t.on("systemRestart",{held:true});
        await t.agrees(true);
        await t.page.getByRole("button",{name:"다시 시작",exact:true}).click();
        const restartCall = await t.open("systemRestart");
        assert.equal(await loginSwitch.getAttribute("aria-disabled"),"true");
        assert.match(await loginSwitch.getAttribute("aria-description") ?? "",/앞선 작업이 끝나면/);
        // Hover shows tooltip:
        await t.page.mouse.move(0,0);
        await t.page.locator(".sys-panel .ui-toggle").hover();
        await t.page.locator(".ui-tip:popover-open").getByText(/앞선 작업이 끝나면/).waitFor();
        await t.page.mouse.move(0,0);
        await t.page.locator(".ui-tip:popover-open").waitFor({state:"detached"});
        // Keyboard focus-visible shows tooltip:
        await loginSwitch.focus();
        await t.page.keyboard.press("Shift+Tab");
        await t.page.keyboard.press("Tab");
        await t.page.locator(".ui-tip:popover-open").getByText(/앞선 작업이 끝나면/).waitFor();
        await t.page.keyboard.press("Escape");
        await t.page.locator(".ui-tip:popover-open").waitFor({state:"detached"});
        // Click shows tooltip and clears on settle:
        await loginSwitch.click({force:true});
        await t.page.locator(".ui-tip:popover-open").getByText(/앞선 작업이 끝나면/).waitFor();
        await t.fail(restartCall.number,{code:"busy",kind:"state",text:"바쁨"});
        await t.page.waitForFunction(() => document.querySelector('input[role="switch"]')?.getAttribute("aria-disabled") === null);
        assert.equal(await loginSwitch.getAttribute("aria-description"),null,"aria-description must clear once restart settles");
        assert.equal(await t.page.locator(".ui-tip:popover-open").count(),0,"busy tooltip must hide once restart settles");
    },
    async "Pass 11 accounts: empty .acct-list hides during load/error and unavailable Docker add-account rechecks cleanly without orphan profile (Pass 11 accounts #1 & #3)"(t) {
        // accounts #1: while initial accountList is held (empty .acct-list), .acct-list has display:none (no hollow border strip)!
        await t.on("projectList",{answer:{projects}});
        await t.on("settingsRead",{answer:{}});
        await t.on("environmentList",{answer:{effective:{environment:"docker",profile:"default"}}});
        await t.on("accountList",{held:true});
        await t.panel("accounts",{});
        const firstList = await t.open("accountList");
        assert.equal(await t.page.locator(".acct-list").evaluate(el => getComputedStyle(el).display),"none",".acct-list:empty must be display:none while loading");
        await t.fail(firstList.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.settle();
        assert.equal(await t.page.locator(".acct-list").evaluate(el => getComputedStyle(el).display),"none",".acct-list:empty must stay display:none on initial failure");

        // accounts #3: unavailable Docker probes default without calling accountApply, recovers on 다시 확인, then creates claude-2 and starts login!
        const list = {real:[{key:"k",runtime:"claude",email:"me@example.com",places:["default"],identified:true}],accounts:[],logins:[login("default")],profiles:[profile("default")]};
        await t.on("accountList",{answer:list});
        await t.on("accountPreview",{answer:{stamp:"1",effects:[]}});
        await t.on("accountApply",{answer:{}});
        await t.on("sessionStart",{answer:{id:"s-ok"}});
        await t.page.getByRole("button",{name:"다시 시도"}).click();
        await t.page.getByRole("button",{name:"계정 추가"}).waitFor();
        await t.on("environmentReady",{answer:{ready:false,reason:"unavailable",code:"engine-unavailable"}});
        await t.page.getByRole("button",{name:"계정 추가"}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        const go = dlg.getByRole("button",{name:"로그인 화면 열기"});
        await go.click();
        await dlg.getByRole("button",{name:"다시 확인"}).waitFor();
        await dlg.getByRole("button",{name:"Docker 문제를 AI에게 맡기기"}).waitFor();
        assert.equal((await t.calls("accountApply")).length,0,"unavailable Docker must not create orphan claude-2 profile");
        assert.equal((await t.said()).length,0,"unavailable Docker must not toast 적용했습니다");

        // Recheck displays visible status text while checking (Pass 12 accounts #1), returning profile-missing must NOT falsely claim Docker is available, and tabbing to 취소 during 600ms check must NOT steal focus back!
        await t.on("environmentReady",{answer:{ready:false,reason:"profile-missing"}});
        await dlg.getByRole("button",{name:"다시 확인"}).click();
        await dlg.getByText("Docker 상태를 확인하는 중입니다.").waitFor();
        const cancelBtn = dlg.getByRole("button",{name:"취소"});
        await cancelBtn.focus();
        await dlg.getByText(/이 프로필이 없습니다/).waitFor();
        assert.equal(await dlg.getByText("Docker를 사용할 수 있습니다.").count(),0,"profile-missing must not claim Docker is available");
        assert.equal(await t.page.evaluate(() => document.activeElement?.textContent),"취소","recheck resolution must not steal focus away from 취소");

        // Start Docker -> click 다시 확인 -> confirms Docker available, then clicking 로그인 화면 열기 creates claude-2 and starts login!
        await t.on("environmentReady",{answer:{ready:true}});
        await dlg.getByRole("button",{name:"다시 확인"}).click();
        await dlg.getByText("Docker를 사용할 수 있습니다.").waitFor();
        assert.equal((await t.calls("accountApply")).length,0,"recheck alone does not create profile yet");
        await go.click();
        await dlg.waitFor({state:"detached"});
        assert.deepEqual((await t.calls("accountApply")).map(c => c.params.change),[{kind:"create",profile:"claude-2"}]);
        assert.deepEqual((await t.calls("sessionStart")).map(c => c.params.profile),["claude-2"]);
    },
    async "Pass 13 accounts & tools: recheck accepts unverified Docker as reachable and tools edit icon stays non-busy while modal is open (Pass 13 accounts #1 & tools #2)"(t) {
        // accounts #1: after unavailable Docker, recheck receiving reason:"unverified" aligns with probe() and shows Docker available!
        const list = {real:[{key:"k",runtime:"claude",email:"me@example.com",places:["default"],identified:true}],accounts:[],logins:[login("default")],profiles:[profile("default")]};
        await begin(t,list,"docker");
        await t.on("environmentReady",{answer:{ready:false,reason:"unavailable",code:"engine-unavailable"}});
        await t.page.getByRole("button",{name:"계정 추가"}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        await dlg.getByRole("button",{name:"로그인 화면 열기"}).click();
        await dlg.getByRole("button",{name:"다시 확인"}).waitFor();
        await t.on("environmentReady",{answer:{ready:false,reason:"unverified"}});
        await dlg.getByRole("button",{name:"다시 확인"}).click();
        await dlg.getByText("Docker를 사용할 수 있습니다.").waitFor();
        await t.page.keyboard.press("Escape");
        await dlg.waitFor({state:"detached"});
        await t.close();

        // tools #2: clicking edit icon button opens modal dialog WITHOUT leaving aria-busy="true" spinning on the button!
        const tool = (name, more) => ({tool:name,looked:[],found:{file:"/bin/" + name,args:[],path:"/bin/" + name,source:"path",version:"1.0.0"},...more});
        await t.on("toolList",{answer:{tools:[tool("claude")]}});
        await t.panel("tools",{});
        const editBtn = t.page.getByRole("button",{name:"Claude 파일 고르기"});
        await editBtn.waitFor();
        await editBtn.click();
        const toolDlg = t.page.locator("dialog[open]");
        await toolDlg.waitFor();
        assert.equal(await editBtn.getAttribute("aria-busy"),null,"tools edit iconButton must not show aria-busy=true while picker dialog is open");
        await t.page.keyboard.press("Escape");
        await toolDlg.waitFor({state:"detached"});
    },
    async "Pass 14 accounts & system: profile-missing probe never creates orphan profile; restart cancel/timeout avoids duplicate polls and hidden-tab navigate away stops polling (Pass 14 #17, #18, #19)"(t) {
        // #17: stale accountList where default profile was deleted and Docker is down -> profile-missing must NOT create claude-2 orphan profile!
        const list = {real:[{key:"k",runtime:"claude",email:"me@example.com",places:["default"],identified:true}],accounts:[],logins:[login("default")],profiles:[profile("default")]};
        await begin(t,list,"docker");
        await t.on("environmentReady",{answer:{ready:false,reason:"profile-missing"}});
        await t.page.getByRole("button",{name:"계정 추가"}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        await dlg.getByRole("button",{name:"로그인 화면 열기"}).click();
        await dlg.getByText(/이 프로필이 없습니다/).waitFor();
        assert.equal(await dlg.getByText(/위의 변경을 눌러/).count(),0,"dialog must not show misleading '위의 변경을 눌러' text");
        assert.equal((await t.calls("accountApply")).length,0,"profile-missing probe must NOT fall through to create orphan profile");
        await t.page.keyboard.press("Escape");
        await dlg.waitFor({state:"detached"});
        await t.close();

        // #18: cancel restart confirm clears busy immediately with 0 extra systemState calls; 40s unreachable timeout emits 1 notice and 0 extra failing polls!
        const now = Date.now();
        const baseState = {id:"s1",release:"1.0.0",startedAt:now,now,pid:1,node:"24",system:"linux",owner:{state:"running",release:"1.0.0",protocol:1},sessions:[],ended:0,login:"on"};
        await t.on("systemState",{answer:baseState});
        await t.panel("system",{});
        const callsBeforeCancel = (await t.calls("systemState")).length;
        await t.agrees(false);
        await t.page.getByRole("button",{name:"다시 시작",exact:true}).click();
        await t.settle();
        assert.equal((await t.calls("systemState")).length,callsBeforeCancel,"cancelling restart confirm must not trigger extra systemState poll");
        assert.equal(await t.page.getByRole("button",{name:"서버 끄기"}).getAttribute("aria-disabled"),null,"cancelling restart must release busy state immediately");

        // Unreachable 40s restart timeout: emits single notice in .sys-wrong and 0 duplicate read-failure notices in problem!
        await t.agrees(true);
        await t.on("systemRestart",{answer:{}});
        await t.on("systemState",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.page.evaluate(() => {
            const orig = Date.now;
            let n = 0;
            window.__restoreNowP14 = () => { Date.now = orig; };
            Date.now = () => orig() + (++n > 1 ? 45_000 : 0);
        });
        await t.page.getByRole("button",{name:"다시 시작",exact:true}).click();
        await t.page.getByText("서버가 다시 연결되지 않습니다").waitFor({timeout:4000});
        await t.settle();
        await t.page.evaluate(() => { window.__restoreNowP14?.(); });
        assert.equal(await t.page.locator(".sys-panel .ui-notice").count(),1,"40s unreachable restart timeout must render exactly 1 notice (no duplicate read-error notice)");

        // #19: navigating away while browser tab is hidden stops polling cleanly when tab returns!
        await t.on("systemState",{answer:baseState});
        await t.on("systemRestart",{held:true});
        await t.page.getByRole("button",{name:"다시 시작",exact:true}).click();
        const rst = await t.open("systemRestart");
        const statesBeforeNav = (await t.calls("systemState")).length;
        await t.page.evaluate(() => {
            Object.defineProperty(document,"hidden",{configurable:true,get:() => true});
            document.dispatchEvent(new Event("visibilitychange"));
        });
        await t.visible(false);
        await t.answer(rst.number,{});
        await t.page.waitForTimeout(300);
        // Return to tab while panel is NOT visible (navigated away while hidden) -> stops polling with 0 systemState calls!
        await t.page.evaluate(() => {
            delete document.hidden;
            document.dispatchEvent(new Event("visibilitychange"));
        });
        await t.page.waitForTimeout(300);
        assert.equal((await t.calls("systemState")).length,statesBeforeNav,"hidden-tab navigation away must cancel restart polling cleanly");
    },
    async "Pass 15 accounts: empty profile refresh unblocks probe() and recheck() falls back on profile-missing (Pass 15 accounts #1 & #2)"(t) {
        // #1: single stale profile "work", apart=true ("새 프로필에 로그인") -> environmentReady returns profile-missing on "work", accountList refreshes to [] -> proceeds to create claude-2!
        const account1 = {id:"a1",runtime:"claude",alias:"회사계정",places:["work"],blocked:{reason:"changed"}};
        const work1 = {...profile("work",["a1"]),blocked:{claude:{reason:"changed"}}};
        const list1 = {real:[{key:"k1",runtime:"claude",account:"a1",email:"me@example.com",places:["work"],identified:true}],accounts:[account1],logins:[],profiles:[work1]};
        await begin(t,list1,"docker");
        await t.on("environmentReady",{answer:"=>asked.profile==='work'?{ready:false,reason:'profile-missing'}:{ready:true}"});
        await t.on("accountPreview",{answer:{stamp:"1",effects:[]}});
        await t.on("accountApply",{answer:{}});
        await t.on("sessionStart",{answer:{id:"s-p15"}});
        await t.page.getByRole("button",{name:"새 프로필에 로그인"}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        await t.on("accountList",{answer:{real:[],accounts:[],logins:[],profiles:[]}});
        await dlg.getByRole("button",{name:"로그인 화면 열기"}).click();
        await dlg.waitFor({state:"detached"});
        assert.equal((await t.calls("accountApply")).length,1,"empty refresh after profile-missing must proceed to create new profile");
        await t.close();

        // #2: unavailable Docker on "default" -> default deleted, "work" remains -> clicking "다시 확인" falls back to "work" and shows Docker available!
        const list2 = {real:[{key:"k",runtime:"claude",email:"me@example.com",places:["default"],identified:true}],accounts:[],logins:[login("default")],profiles:[profile("default"),profile("work")]};
        await begin(t,list2,"docker");
        await t.on("environmentReady",{answer:{ready:false,reason:"unavailable",code:"engine-unavailable"}});
        await t.page.getByRole("button",{name:"계정 추가"}).click();
        await dlg.waitFor();
        await dlg.getByRole("button",{name:"로그인 화면 열기"}).click();
        await dlg.getByRole("button",{name:"다시 확인"}).waitFor();
        await t.on("accountList",{answer:{...list2,profiles:[profile("work")]}});
        await t.on("environmentReady",{answer:"=>asked.profile==='default'?{ready:false,reason:'profile-missing'}:{ready:true}"});
        await dlg.getByRole("button",{name:"다시 확인"}).click();
        await dlg.getByText("Docker를 사용할 수 있습니다.").waitFor();
        await t.page.keyboard.press("Escape");
        await dlg.waitFor({state:"detached"});
    },
    async "Pass 16 accounts: create/connect call accountPreview once and add() retry skips already-created profile (Pass 16 accounts #1 & #2)"(t) {
        const list = {
            real:[{key:"k1",runtime:"claude",email:"me@example.com",places:["default"],identified:true}],
            accounts:[],
            logins:[login("default",{connected:false})],
            profiles:[profile("default")],
        };
        await begin(t,list,"docker");
        await t.on("accountPreview",{answer:{stamp:"st1",effects:[]}});
        await t.on("accountApply",{answer:{}});
        await t.on("environmentReady",{answer:{ready:true}});

        // #1a: create profile calls accountPreview exactly ONCE between step 1 and step 2 review dialog!
        await t.page.getByText("고급",{exact:true}).click();
        await t.page.getByRole("button",{name:"프로필 만들기"}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        await dlg.locator("input").first().fill("work");
        await dlg.getByRole("button",{name:"계속",exact:true}).click();
        await dlg.getByText("work 프로필 만들기").waitFor();
        assert.equal((await t.calls("accountPreview")).length,1,"create() step 1 -> step 2 must invoke accountPreview exactly once");
        await t.page.keyboard.press("Escape");
        await dlg.waitFor({state:"detached"});

        // #1b: connect account calls accountPreview exactly ONCE!
        await t.page.locator('[data-key="connect:default"]').click();
        await dlg.waitFor();
        await dlg.locator("input").first().fill("업무");
        await dlg.getByRole("button",{name:"계속",exact:true}).click();
        await dlg.getByText("업무 계정을 default에 연결").waitFor();
        assert.equal((await t.calls("accountPreview")).length,2,"connect() step 1 -> step 2 must invoke accountPreview exactly once");
        await t.page.keyboard.press("Escape");
        await dlg.waitFor({state:"detached"});

        // #2: add() creates claude-2 -> trailing accountList refresh fails -> sessionStart fails -> retry skips accountApply & succeeds!
        await t.on("accountApply",{answer:{}});
        await t.on("accountList",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.on("sessionStart",{failure:{code:"offline",kind:"outside",text:"끊김"}});
        await t.page.getByRole("button",{name:"계정 추가"}).click();
        await dlg.waitFor();
        await dlg.getByRole("button",{name:"로그인 화면 열기"}).click();
        await dlg.locator(".ui-notice").waitFor();
        assert.equal((await t.calls("accountApply")).length,1,"first attempt creates claude-2 once");
        await t.on("sessionStart",{answer:{id:"s-p16-ok"}});
        await dlg.getByRole("button",{name:"로그인 화면 열기"}).click();
        await dlg.waitFor({state:"detached"});
        assert.equal((await t.calls("accountApply")).length,1,"retry after failed sessionStart must skip recreating already-created profile");
        assert.equal((await t.opened()).at(-1)?.[1]?.session,"s-p16-ok");
    },
    async "Pass 17 accounts: add() aborts projectList on hide without calling environmentList and skips create when probe reveals existing empty profile (Pass 17 W3B)"(t) {
        const list = {
            real:[{key:"k1",runtime:"claude",email:"me@example.com",places:["default"],identified:true}],
            accounts:[],
            logins:[login("default")],
            profiles:[profile("default")],
        };
        await begin(t,list,"docker");

        // #1: hold projectList on add() -> hide panel -> projectList aborted and 0 environmentList calls!
        const envBefore = (await t.calls("environmentList")).length;
        await t.on("projectList",{held:true});
        await t.page.getByRole("button",{name:"계정 추가"}).click();
        const projCall = await t.open("projectList");
        await t.visible(false);
        await t.settle();
        assert.equal((await t.calls("projectList")).find(c => c.number === projCall.number)?.gone,true,"hiding panel must abort add()'s projectList request");
        assert.equal((await t.calls("environmentList")).length,envBefore,"aborted add() must not invoke environmentList");
        assert.equal(await t.page.locator("dialog[open]").count(),0);

        // #2: during probe(), accounts.refresh() discovers claude-2 already exists and is empty -> skip accountPreview/accountApply and open login directly!
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게",archived:false,checkouts:[{id:"c",path:"/p",state:"ready"}]}]}});
        await t.on("accountPreview",{answer:{stamp:"st1",effects:[]}});
        await t.on("accountApply",{answer:{}});
        await t.on("sessionStart",{answer:{id:"s-p17-reuse"}});
        await t.visible(true);
        await t.page.getByRole("button",{name:"계정 추가"}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        await t.on("environmentReady",{answer:"=>asked.profile==='default'?{ready:false,reason:'profile-missing'}:{ready:true}"});
        await t.on("accountList",{answer:{...list,profiles:[profile("claude-2")]}});
        await dlg.getByRole("button",{name:"로그인 화면 열기"}).click();
        await dlg.waitFor({state:"detached"});
        assert.equal((await t.calls("accountPreview")).length,0,"existing empty profile discovered during probe must skip accountPreview");
        assert.equal((await t.calls("accountApply")).length,0,"existing empty profile discovered during probe must skip accountApply");
        const startCall = (await t.calls("sessionStart")).at(-1);
        assert.equal(startCall?.params?.profile,"claude-2","sessionStart must open directly on discovered existing claude-2 profile");
    },
    async "Pass 18 accounts: probe() superseding in-flight recheck() and rejecting clears stuck checking status (Pass 18 #23)"(t) {
        const list = {
            real:[{key:"k1",runtime:"claude",email:"me@example.com",places:["default"],identified:true}],
            accounts:[],
            logins:[login("default")],
            profiles:[profile("default")],
        };
        await begin(t,list,"docker");
        await t.on("environmentReady",{answer:{ready:false,reason:"unavailable",code:"engine-unavailable"}});
        await t.page.getByRole("button",{name:"계정 추가"}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        await dlg.getByRole("button",{name:"로그인 화면 열기"}).click();
        await dlg.getByRole("button",{name:"다시 확인"}).waitFor();

        // Start recheck() (shows "Docker 상태를 확인하는 중입니다." with 0 buttons), then click "로그인 화면 열기" to supersede it and fail!
        await t.on("environmentReady",{held:true});
        await dlg.getByRole("button",{name:"다시 확인"}).click();
        await dlg.getByText("Docker 상태를 확인하는 중입니다.").waitFor();
        await dlg.getByRole("button",{name:"로그인 화면 열기"}).click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "environmentReady" && c.open));
        const probeCall = (await t.calls("environmentReady")).filter(c => c.open).at(-1);
        await t.fail(probeCall.number,{code:"offline",kind:"outside",text:"끊김"});
        await dlg.locator(".ui-notice").waitFor();
        assert.equal(await dlg.getByText("Docker 상태를 확인하는 중입니다.").count(),0,"rejected probe() superseding recheck() must clear stuck checking status");
        await t.page.keyboard.press("Escape");
        await dlg.waitFor({state:"detached"});
    },
    async "Pass 19 system: navigating away during systemRestart with lost response emits no failure toast while non-lost failure still reports (Pass 19 #2)"(t) {
        const now = Date.now();
        const baseState = {id:"srv-p19",release:"1.0.0",startedAt:now,now,pid:1,node:"24",system:"linux",owner:{state:"running",release:"1.0.0",protocol:1},sessions:[],ended:0,login:"off"};
        await t.on("systemState",{answer:baseState});
        await t.on("systemRestart",{held:true});
        await t.panel("system",{});
        await t.agrees(true);
        const failuresBefore = (await t.failures()).length;
        await t.page.getByRole("button",{name:"다시 시작",exact:true}).click();
        const rst1 = await t.open("systemRestart");
        const reqId1 = rst1.params.requestId;
        await t.visible(false);
        await t.fail(rst1.number,{code:"unconfirmed",kind:"unsure",text:"전달 확인 불가"});
        await t.settle();
        assert.equal((await t.failures()).length,failuresBefore,"unsure systemRestart after leaving panel must not emit failure");
        assert.equal(await t.page.locator(".ui-toast").count(),0,"unsure systemRestart after leaving panel must not mount persistent failure toast");

        // Returning and restarting same server id with non-lost error reuses requestId and still reports!
        await t.visible(true);
        await t.page.getByRole("button",{name:"다시 시작",exact:true}).click();
        const rst2 = await t.open("systemRestart");
        assert.equal(rst2.params.requestId,reqId1,"retry on same server id after unsure loss must reuse requestId");
        await t.visible(false);
        await t.fail(rst2.number,{code:"busy",kind:"state",text:"바쁨"});
        await t.settle();
        assert.ok((await t.failures()).length > failuresBefore || await t.page.locator(".ui-toast").count() > 0,"non-lost systemRestart failure after leaving panel must still report");
    },
    async "Pass 20 system: stale pre-restart systemState cannot overwrite post-restart server state or wipe confirmation text (Pass 20 #3)"(t) {
        const now = Date.now();
        const s1 = {id:"srv-old",release:"1.0.0",startedAt:now,now,pid:111,node:"24",system:"linux",owner:{state:"running",release:"1.0.0",protocol:1},sessions:[],ended:0,login:"off"};
        const s2 = {...s1,id:"srv-new",pid:222};
        await t.on("systemState",{answer:s1});
        await t.on("systemRestart",{answer:{}});
        await t.panel("system",{});
        await t.agrees(true);
        await t.page.getByText("PID 111").waitFor();

        // Hold a pre-restart refresh triggered by system.update, then start & complete restart on srv-new!
        await t.on("systemState",{held:true});
        await t.tell("system.update",{});
        const staleCall = await t.open("systemState");
        await t.on("systemState",{answer:s2});
        await t.page.getByRole("button",{name:"다시 시작",exact:true}).click();
        await t.page.locator(".sys-status").getByText("서버를 다시 시작했습니다.").waitFor();
        await t.page.getByText("PID 222").waitFor();

        // Resolving the stale pre-restart systemState with srv-old must NOT revert PID or wipe confirmation status!
        await t.answer(staleCall.number,s1);
        await t.settle();
        assert.match(await t.page.locator(".sys-status").innerText(),/서버를 다시 시작했습니다\./,"stale pre-restart systemState must not clear restart confirmation");
        assert.equal(await t.page.getByText("PID 222").count(),1,"post-restart PID 222 must remain shown");
        assert.equal(await t.page.getByText("PID 111").count(),0,"stale pre-restart PID 111 must not reappear");
    },
    async "Pass 21 system: missed event during failed restart refreshes afterwards and retry click while busy keeps active toggle unblocked (Pass 21 #4, #5)"(t) {
        const now = Date.now();
        const s1 = {id:"srv-p21",release:"1.0.0",startedAt:now,now,pid:333,node:"24",system:"linux",owner:{state:"running",release:"1.0.0",protocol:1},sessions:[],ended:0,login:"off"};
        const s2 = {...s1,sessions:[{id:"s-live",project:"p",projectName:"가게",title:"실행 세션"}]};
        await t.on("systemState",{answer:s1});
        await t.on("systemRestart",{held:true});
        await t.on("systemLogin",{held:true});
        await t.panel("system",{});
        await t.agrees(true);
        await t.page.getByText("PID 333").waitFor();

        // Start restart, emit session.started while restartingState holds reads, then fail restart -> panel must refresh to s2!
        await t.page.getByRole("button",{name:"다시 시작",exact:true}).click();
        const restartCall = await t.open("systemRestart");
        await t.on("systemState",{answer:s2});
        await t.tell("session.started",{});
        await t.settle();
        await t.fail(restartCall.number,{code:"busy",kind:"state",retryable:true,text:"잠시 후 다시 시도하세요."});
        await t.page.getByText("실행 세션").waitFor();

        // Start login toggle (held -> busy=true, active=box) and click the stale failure notice's 다시 시도 -> toggle must stay active (not aria-disabled)!
        const toggleBox = t.page.getByRole("switch");
        await toggleBox.click();
        const loginCall = await t.open("systemLogin");
        const beforeRestart = (await t.calls("systemRestart")).length;
        await t.page.locator(".sys-wrong").getByRole("button",{name:"다시 시도"}).click();
        await t.settle();
        assert.equal((await t.calls("systemRestart")).length,beforeRestart,"retry click while login toggle is busy must not start restart");
        assert.equal(await toggleBox.getAttribute("aria-disabled"),null,"retry click while busy must not clear active and mark login switch aria-disabled");
        await t.answer(loginCall.number,{login:"on"});
    },
};
