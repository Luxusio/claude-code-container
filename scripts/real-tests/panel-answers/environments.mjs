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
        assert.equal(await at(),"folder-/b");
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
};
