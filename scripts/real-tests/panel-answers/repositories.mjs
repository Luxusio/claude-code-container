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
};
