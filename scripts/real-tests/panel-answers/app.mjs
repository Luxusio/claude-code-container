import { strict as assert } from "node:assert";

const session = (id,project,title,more = {}) => ({id,project,source:"ccc",title,state:"running",origin:"user",mode:"pty",refs:{runtime:"claude",cwdRef:project + "-c"},...more});
const project = (id,name,path,more = {}) => ({id,name,archived:false,checkouts:[{id:id + "-c",path,state:"ready",...more}]});
async function left(t,projects,sessions) {
    await t.on("projectList",{answer:{projects}});
    await t.page.evaluate(all => globalThis.t.on("sessionList",{answer:({project}) => ({sessions:all.filter(s => s.project === project)})}),sessions);
    await t.on("conversationFolders",{answer:{folders:[],failed:[]}});
    await t.sidebar();
    await t.settle();
}
const find = (t,text) => t.page.getByRole("searchbox",{name:"검색"}).fill(text);

export const parts = {
    async "a name that the disk keeps in single letters is found, also before its last syllable is complete"(t) {
        await left(t,[project("a","결제 서버".normalize("NFD"),"/w/a"),project("b","창고","/w/b")],[session("s","b","주문 정리".normalize("NFD"))]);
        const names = () => t.page.locator(".tree .project .clip, .tree .session .name").allTextContents();
        await find(t,"결제 섭");
        assert.deepEqual((await names()).map(n => n.normalize("NFC")),["결제 서버"]);
        await find(t,"주문");
        assert.deepEqual((await names()).map(n => n.normalize("NFC")),["창고","주문 정리"]);
    },
    async "a session without a project is a result too"(t) {
        await left(t,[project("a","가게","/w/a"),{...project("l","빈 폴더","/w/l"),loose:true}],[session("s","l","영수증 읽기")]);
        await find(t,"영수증");
        await t.page.getByText("영수증 읽기").waitFor();
        assert.equal(await t.page.getByText("찾는 프로젝트나 세션이 없습니다.").count(),0);
        await find(t,"없는 말");
        await t.page.getByText("찾는 프로젝트나 세션이 없습니다.").waitFor();
    },
    async "a session in another working tree marks the project it belongs to"(t) {
        await left(t,[project("a","가게","/w/shop"),project("b","shop--pay","/w/shop--pay",{origin:"/w/shop"})],[session("s","b","결제")]);
        const marked = () => t.page.locator(".tree [aria-current] .clip").allTextContents();
        await t.go({project:"b"});
        assert.deepEqual(await marked(),["가게"]);
        await t.go({project:"b",session:"s"});
        assert.deepEqual(await marked(),["가게"]);
    },
    async "a tab that is closed while its group has the whole area is saved as closed"(t) {
        const saved = {id:"standard",revision:1,builtin:false,doc:{schemaVersion:1,id:"standard",title:"배치",root:{split:"row",sizes:[.5,.5],children:[{tabs:["session"]},{tabs:["one","two","three"],active:"two"}]}}};
        await t.on("dashboardList",{answer:{items:[saved],selected:"standard"}});
        await t.on("dashboardSave",{answer:{...saved,revision:2}});
        await t.dock(["one","two","three"]);
        await t.settle();
        await t.page.locator(".dv-groupview",{has:t.page.locator('[data-tab="two"]')}).getByRole("button",{name:"크게 보기"}).click();
        await t.page.getByRole("button",{name:"two 닫기"}).click();
        await t.page.getByRole("button",{name:"원래 크기로"}).click();
        const {params} = await t.page.waitForFunction(() => globalThis.t.calls.find(c => c.action === "dashboardSave")).then(h => h.evaluate(c => ({params:c.params})));
        assert.deepEqual(params.doc.root.children.map(c => c.tabs),[["session"],["one","three"]]);
    },
    async "a folder that was connected keeps the focus, and Enter does not go on to the next one"(t) {
        await t.on("projectList",{answer:{projects:[]}});
        const talk = id => ({id,at:Date.now(),title:id,runtime:"claude",environment:"local",profile:"default"});
        await t.on("conversationFolders",{answer:{folders:[{path:"/w/one",talks:[talk("x")]},{path:"/w/two",talks:[talk("y")]}],unplaced:0,incomplete:false}});
        const made = project("a","one","/w/one");
        await t.on("projectOpen",{answer:made});
        await t.on("sessionList",{answer:{sessions:[]}});
        await t.sidebar();
        await t.settle();
        await t.page.locator('[data-key="f:/w/one"]').focus();
        await t.on("projectList",{answer:{projects:[made]}});
        await t.page.keyboard.press("Enter");
        await t.page.locator('[data-key="p:a"]').waitFor();
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement.dataset.key),"p:a");
        await t.page.keyboard.press("Enter");
        await t.settle();
        assert.deepEqual((await t.calls("projectOpen")).map(c => c.params.path),["/w/one"]);
    },
};
