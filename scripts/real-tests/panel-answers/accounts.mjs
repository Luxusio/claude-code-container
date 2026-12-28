import { strict as assert } from "node:assert";

const projects = [{id:"p",name:"옮긴 폴더",checkouts:[{state:"missing"}]},{id:"q",name:"가게",checkouts:[{state:"ready"}]}];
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
    await t.panel("accounts",{});
    await t.settle();
}

export const parts = {
    async "an account signs in again in its own profile, wherever new sessions run, and in a folder that is there"(t) {
        const account = {id:"a",runtime:"claude",alias:"회사",places:["work"],blocked:{reason:"login"}};
        await begin(t,{real:[{key:"k",runtime:"claude",account:"a",places:["work"],identified:true}],accounts:[account],logins:[],profiles:[profile("default"),profile("work",["a"])]},"local");
        await t.page.getByRole("button",{name:"로그인",exact:true}).click();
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
};
