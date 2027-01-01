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
    async "Pass 11 graph: non-following setScope updates side open button, defers open select until light-dismiss, and narrow filter bar wraps (Pass 11 sessions #1 & #3)"(t) {
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게"},{id:"p2",name:"창고"}]}});
        await t.on("dashboardQuery",{answer:{
            sessions:[session(one,"첫째"),session(two,"둘째")],
            checkouts:[],
            edges:[{kind:"created",from:one,to:two}],
            unread:[],
        }});
        await t.panel("graph",{project:"p",session:one});
        // Switch scope dropdown from "이 세션" to project "가게" so aboutOwn() becomes false:
        const combo = t.page.getByRole("combobox",{name:"보여 줄 범위"});
        await combo.click();
        await t.page.getByRole("option",{name:"가게"}).click();
        await t.settle();
        // Select session one (currently own -> "세션 열기" hidden):
        await t.page.locator(`.node[data-id="${one}"]`).click();
        const side = t.page.locator(".graph-side");
        await side.waitFor();
        assert.equal(await side.getByRole("button",{name:"세션 열기"}).count(),0,"own session one hides 세션 열기");

        // Switch active session to two while viewing project "가게" (!follows) -> side immediately reveals "세션 열기" for one!
        await t.scope({project:"p",session:two});
        await t.settle();
        await side.getByRole("button",{name:"세션 열기"}).waitFor();
        // Selecting two (new own) hides "세션 열기":
        await t.page.locator(`.node[data-id="${two}"]`).click();
        assert.equal(await side.getByRole("button",{name:"세션 열기"}).count(),0,"new own session two hides 세션 열기");

        // Open select, then receive setScope(session: one) -> must not mutate open popover;
        // clicking stale "이 세션" (session:two) must NOT jump to "모든 프로젝트", and closing flushes offer to session:one!
        await combo.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        await t.scope({project:"p",session:one});
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),1,"open select stays intact during setScope");
        await t.page.getByRole("option",{name:"이 세션"}).click();
        await t.page.locator(".ui-menu:popover-open").waitFor({state:"detached"});
        await t.settle();
        assert.equal(await combo.textContent(),"가게","clicking stale 이 세션 while setScope deferred offer must stay on 가게, never jump to 모든 프로젝트");
        // Also verify light-dismiss flushes deferred offer when setScope switches to two and back to one:
        await combo.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        await t.scope({project:"p",session:two});
        await t.settle();
        await t.page.mouse.click(5,5);
        await t.page.locator(".ui-menu:popover-open").waitFor({state:"detached"});
        await t.settle();
        await combo.click();
        await t.page.getByRole("option",{name:"이 세션"}).click();
        await t.page.locator(`.node[data-id="${two}"].own`).waitFor();

        // Narrow 240px viewport wraps .graph-bar > div filter buttons with zero horizontal overflow:
        await t.page.setViewportSize({width:240,height:600});
        await t.settle();
        const barOverflow = await t.page.locator(".graph-bar").evaluate(el => el.scrollWidth > el.clientWidth + 1);
        assert.equal(barOverflow,false,"narrow 240px .graph-bar filter group must wrap without horizontal overflow");
    },
    async "Pass 12 graph: clearing canvas and hiding side during scope change restores focus to graph-canvas instead of BODY (Pass 12 sessions #6)"(t) {
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게"},{id:"p2",name:"창고"}]}});
        await t.on("dashboardQuery",{answer:{
            sessions:[session(one,"첫째"),session(two,"둘째")],
            checkouts:[],
            edges:[{kind:"created",from:one,to:two}],
            unread:[],
        }});
        await t.panel("graph",{project:"p",session:one});
        const node1 = t.page.locator(`.node[data-id="${one}"]`);
        await node1.click();
        const closeBtn = t.page.locator(".graph-side").getByRole("button",{name:"선택 해제"});
        await closeBtn.waitFor();
        await closeBtn.focus();
        // Hold next dashboardQuery so relationsOf.draw(undefined) clears canvas and hides side while focus is on closeBtn inside side!
        await t.on("dashboardQuery",{held:true});
        await t.scope({project:"p2",session:two});
        await t.open("dashboardQuery");
        await t.settle();
        const after = await t.page.evaluate(() => ({tag:document.activeElement?.tagName,cls:document.activeElement?.className}));
        assert.notEqual(after.tag,"BODY","clearing canvas/side on scope transition must not drop focus to BODY");
        assert.match(after.cls ?? "",/graph-canvas/);
    },
    async "Pass 13 graph: node role=button exposes and syncs aria-pressed across selection and clear (Pass 13 sessions #4)"(t) {
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게"}]}});
        await t.on("dashboardQuery",{answer:{
            sessions:[session(one,"첫째"),session(two,"둘째")],
            checkouts:[],
            edges:[{kind:"created",from:one,to:two}],
            unread:[],
        }});
        await t.panel("graph",{project:"p",session:one});
        const n1 = t.page.locator(`.node[data-id="${one}"]`);
        const n2 = t.page.locator(`.node[data-id="${two}"]`);
        await n1.waitFor();
        assert.equal(await n1.getAttribute("aria-pressed"),"false","unselected node starts with aria-pressed=false");
        assert.equal(await n2.getAttribute("aria-pressed"),"false");
        await n1.click();
        assert.equal(await n1.getAttribute("aria-pressed"),"true","selected node sets aria-pressed=true");
        assert.equal(await n2.getAttribute("aria-pressed"),"false");
        await n2.click();
        assert.equal(await n1.getAttribute("aria-pressed"),"false","previous node resets aria-pressed=false");
        assert.equal(await n2.getAttribute("aria-pressed"),"true","newly selected node sets aria-pressed=true");
        await t.page.locator(".graph-side").getByRole("button",{name:"선택 해제"}).click();
        assert.equal(await n1.getAttribute("aria-pressed"),"false");
        assert.equal(await n2.getAttribute("aria-pressed"),"false","clearing selection resets aria-pressed=false");
    },
    async "Pass 15 graph: forced-colors distinguishes selected, own, and dimmed non-near nodes on real SVG canvas (Pass 15 graph #1)"(t) {
        await t.page.emulateMedia({forcedColors:"active"});
        try {
            const three = "c0000000-0000-4000-8000-000000000003";
            const four = "d0000000-0000-4000-8000-000000000004";
            await t.on("projectList",{answer:{projects:[{id:"p",name:"가게"}]}});
            await t.on("dashboardQuery",{answer:{
                sessions:[session(one,"현재"),session(two,"연결"),session(three,"멀리"),session(four,"멀리2")],
                checkouts:[],
                edges:[{kind:"created",from:one,to:two},{kind:"created",from:two,to:three},{kind:"created",from:three,to:four}],
                unread:[],
            }});
            await t.panel("graph",{project:"p",session:one});
            const n1 = t.page.locator(`.node[data-id="${one}"]`);
            const n2 = t.page.locator(`.node[data-id="${two}"]`);
            const n4 = t.page.locator(`.node[data-id="${four}"]`);
            await n1.waitFor();
            await n4.waitFor();
            await n2.click();
            const styles = await t.page.evaluate(([id1,id2,id4]) => {
                const s = id => {
                    const r = document.querySelector(`.node[data-id="${id}"] rect`);
                    const cs = getComputedStyle(r);
                    return {stroke:cs.stroke,width:cs.strokeWidth,adjust:cs.forcedColorAdjust};
                };
                return {own:s(id1),sel:s(id2),far:s(id4)};
            },[one,two,four]);
            assert.equal(styles.sel.adjust,"none","selected node rect uses forced-color-adjust:none");
            assert.notEqual(styles.sel.stroke,styles.own.stroke,"selected node stroke must differ from .own node stroke under forced-colors");
            assert.notEqual(styles.far.stroke,styles.own.stroke,"non-near dimmed node stroke must differ from .own node stroke under forced-colors");
            assert.equal(styles.own.width,"2px");
        } finally {
            await t.page.emulateMedia({forcedColors:"none"});
        }
    },
    async "Pass 16 graph: setVisible(false) and dispose() close open project select popover cleanly (Pass 16 graph #1)"(t) {
        await t.on("projectList",{answer:{projects:[{id:"p",name:"가게"}]}});
        await t.on("dashboardQuery",{answer:{sessions:[session(one,"현재")],checkouts:[],edges:[],unread:[]}});
        await t.panel("graph",{project:"p",session:one});
        const combo = t.page.getByRole("combobox",{name:"보여 줄 범위"});
        await combo.waitFor();
        await combo.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        assert.equal(await combo.getAttribute("aria-expanded"),"true");
        await t.visible(false);
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"setVisible(false) must close open project select popover");
        assert.equal(await combo.getAttribute("aria-expanded"),"false");
        await t.visible(true);
        await combo.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        await t.close();
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"dispose() must close open project select popover");
    },
};
