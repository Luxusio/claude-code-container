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
};
