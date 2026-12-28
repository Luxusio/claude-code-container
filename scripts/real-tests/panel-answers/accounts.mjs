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
        const go = t.page.getByRole("button",{name:"로그인 화면 열기"});
        await go.click();
        await t.page.getByRole("button",{name:"이 컴퓨터에서 실행"}).click();
        await go.click();
        await go.waitFor({state:"hidden"});
        assert.deepEqual((await t.calls("accountApply")).map(c => c.params.change),[{kind:"create",profile:"claude-3"}]);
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
};
