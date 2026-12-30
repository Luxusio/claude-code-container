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
    async "open project select is not overwritten while open, plugin runtime hides raw id, talks deduplicates, Escape stops bubbling, and dispose mid-press is safe (Batch 7)"(t) {
        await t.on("projectList",{answer:{projects:[{id:"p",name:"p1"}]}});
        const customSession = {...session(one,"플러그인 세션"),runtime:"my-plugin.secret-agent"};
        await t.on("dashboardQuery",{answer:{
            sessions:[customSession,session(two,"상대 세션")],
            checkouts:[],
            edges:[{kind:"talks",from:one,to:two},{kind:"talks",from:two,to:one}],
            unread:[],
        }});
        await t.panel("graph",{});
        // 1) Plugin runtime shows "플러그인" (never raw ID), bidirectional talks renders once, Escape does not bubble.
        await t.page.evaluate(() => {
            window.__graphEscaped = 0;
            window.__graphEscListener = e => { if (e.key === "Escape") window.__graphEscaped++; };
            document.body.addEventListener("keydown",window.__graphEscListener);
        });
        const node1 = t.page.locator(`.node[data-id="${one}"]`);
        await node1.click();
        const side = t.page.locator(".graph-side");
        await side.waitFor();
        const sideText = await side.innerText();
        assert.match(sideText,/플러그인/);
        assert.doesNotMatch(sideText,/my-plugin\.secret-agent/);
        assert.equal(await side.locator(".ui-row",{hasText:"상대 세션"}).count(),1,"bidirectional talks deduplicated");
        await node1.focus();
        await t.page.keyboard.press("Escape");
        await side.waitFor({state:"hidden"});
        assert.equal(await t.page.evaluate(() => {
            document.body.removeEventListener("keydown",window.__graphEscListener);
            return window.__graphEscaped;
        }),0,"Escape consumed when clearing selection");

        // 2) Open project select dropdown is not overwritten by project.changed until closed & blurred.
        const combo = t.page.getByRole("combobox",{name:"보여 줄 범위"});
        await combo.click();
        await t.page.getByRole("option",{name:"p1"}).waitFor();
        const beforeList = (await t.calls("projectList")).length;
        await t.on("projectList",{answer:{projects:[{id:"p",name:"p1-새이름"},{id:"p2",name:"p2"}]}});
        await t.tell("project.changed",{});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "projectList").length > n,beforeList);
        await t.settle();
        assert.equal(await t.page.getByRole("option",{name:"p1"}).isVisible(),true,"popover stays intact while open");
        // Selecting an option while pendingOffer is true must not drop the deferred project update.
        await t.page.getByRole("option",{name:"p1"}).click();
        await t.page.getByRole("searchbox",{name:"세션 관계에서 찾기"}).focus();
        await t.settle();
        await combo.click();
        await t.page.getByRole("option",{name:"p1-새이름"}).waitFor();
        await t.page.getByRole("option",{name:"p2"}).waitFor();
        await t.page.keyboard.press("Escape");

        // 3) Disposing mid-press with pending update causes zero errors.
        const {x,y,width,height} = await node1.boundingBox();
        await t.page.mouse.move(x + width / 2,y + height / 2);
        await t.page.mouse.down();
        await t.tell("session.changed",{project:"p"});
        await t.settle();
        await t.close();
        await t.page.mouse.up();
        await t.settle();
    },
    async "column-0 talks edge curves inside SVG bounds without left-edge clipping (Step 4 P5C-1)"(t) {
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게"}]}});
        await t.on("dashboardQuery",{answer:{
            sessions:[session(one,"첫째"),session(two,"둘째")],
            checkouts:[],
            edges:[{kind:"talks",from:one,to:two}],
            unread:[],
        }});
        await t.panel("graph",{});
        const edgeEl = t.page.locator("svg path.edge").first();
        await edgeEl.waitFor();
        const bounds = await t.page.evaluate(() => {
            const path = document.querySelector("svg path.edge");
            const svg = path?.closest("svg");
            const sr = svg.getBoundingClientRect(), pr = path.getBoundingClientRect();
            return {svgLeft:sr.left,pathLeft:pr.left,pathRight:pr.right,svgRight:sr.right,bboxX:path.getBBox().x};
        });
        assert.ok(bounds.bboxX > 0,`col-0 talks curve must stay positive inside viewBox, got bbox.x=${bounds.bboxX}`);
        assert.ok(bounds.pathLeft >= bounds.svgLeft - 1,"col-0 talks edge must not clip past left edge of SVG");
    },
    async "activating empty-state 끝난 세션 표시 via Enter moves focus to graph canvas instead of BODY (Step 4 P6C tasks #1)"(t) {
        const endedSession = {...session(one,"끝난 작업"),state:"exited",phase:"completed"};
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게"}]}});
        await t.on("dashboardQuery",{answer:{sessions:[endedSession],checkouts:[],edges:[],unread:[]}});
        await t.panel("graph",{});
        const showEnded = t.page.locator(".graph-canvas").getByRole("button",{name:"끝난 세션 표시"});
        await showEnded.waitFor();
        await showEnded.focus();
        await t.page.keyboard.press("Enter");
        await t.page.locator(`.node[data-id="${one}"]`).waitFor();
        const after = await t.page.evaluate(() => ({tag:document.activeElement?.tagName,cls:document.activeElement?.className}));
        assert.notEqual(after.tag,"BODY","replacing empty-state action button must not drop focus to BODY");
        assert.match(after.cls ?? "",/graph-canvas/);
    },
};
