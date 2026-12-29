import { strict as assert } from "node:assert";

const session = (id,title,phase = "ready") => ({id,title,project:"p",state:"running",runtime:"claude",phase,external:false,subagents:phase === "ready" ? [] : [{id:"h",type:"도우미",state:"running"}]});
const [one,two] = ["a","b"].map(letter => letter.repeat(8) + "-0000-4000-8000-000000000000");
const graph = phase => ({answer:{sessions:[session(one,"만든 쪽",phase),session(two,"이름😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀")],checkouts:[],edges:[{kind:"created",from:one,to:two}],unread:[]}});

export const parts = {
    async "a session that is held while another one changes gets the click"(t) {
        await t.on("projectList",{answer:{projects:[{id:"p",name:"p"}]}});
        await t.on("dashboardQuery",graph("ready"));
        await t.panel("graph",{});
        const node = t.page.locator(`.node[data-id="${two}"]`), {x,y,width,height} = await node.boundingBox(), side = t.page.locator(".graph-side");
        await t.page.mouse.move(x + width / 2,y + height / 2);
        await t.page.mouse.down();
        const before = (await t.calls("dashboardQuery")).length;
        await t.on("dashboardQuery",graph("helped"));
        await t.tell("session.changed",{project:"p"});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "dashboardQuery").length > n,before);
        await t.settle();
        await t.page.mouse.up();
        await side.getByRole("heading",{name:/이름/}).waitFor();
        // What came meanwhile is drawn now.
        await t.page.locator(`.node[data-id="${one}"]`).click();
        await side.getByText("도우미").waitFor();
        // The control in use goes with its session.
        await side.getByRole("button",{name:"세션 열기"}).focus();
        await t.on("dashboardQuery",{answer:{sessions:[session(two,"남은 쪽")],checkouts:[],edges:[],unread:[]}});
        await t.tell("session.changed",{project:"p"});
        await side.waitFor({state:"hidden"});
        assert.notEqual(await t.page.evaluate(() => document.activeElement.tagName),"BODY");
    },
    async "the keys stay beside the drawing when a session changes, and go along to a related one"(t) {
        await t.on("projectList",{answer:{projects:[{id:"p",name:"p"}]}});
        await t.on("dashboardQuery",graph("ready"));
        await t.panel("graph",{});
        const node = id => t.page.locator(`.node[data-id="${id}"]`), at = () => t.page.evaluate(() => document.activeElement.dataset.id ?? document.activeElement.textContent);
        await node(one).click();
        await t.page.getByRole("button",{name:"세션 열기"}).focus();
        await t.on("dashboardQuery",graph("helped"));
        await t.tell("session.changed",{project:"p"});
        await t.page.locator(".graph-side",{hasText:"도우미"}).waitFor({timeout:8000});
        assert.equal(await at(),"세션 열기");
        await t.page.locator(".graph-side .ui-row",{hasText:"이름😀"}).click();
        assert.equal(await at(),two);
        // No half of a letter is left where the name is cut.
        assert.ok((await node(two).locator("text").first().textContent()).isWellFormed());
    },
};
