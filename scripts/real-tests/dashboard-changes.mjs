// The dashboard and the session relations of the built page while something changes or fails around them: a project is
// archived and restored, sessions change under a scrolled drawing, readings and saves fail.
// The server and the page are real. The relations of 40 sessions and the failures are stand-in answers.
//   PW=<playwright-core> BIN=<chromium> [SHOTS=<folder>] node scripts/real-tests/dashboard-changes.mjs   (after a build)
import { pickFrom, valueOf } from "./pick.cjs";
import { strict as assert } from "node:assert";
import { createRequire } from "node:module";
import { join } from "node:path";
const { sandbox } = createRequire(import.meta.url)("./web-support.cjs");

await sandbox(async t => {
    const server = await t.serve(t.folder("app"));
    await server.api("projectOpen",{path:t.folder("other")});
    const {projects} = await server.api("projectList");
    const other = projects.find(p => p.name === "other").id;
    const {browser} = await t.browser();
    const failures = [];
    const outside = {code:"provider-unavailable",kind:"outside",message:"away"};
    const defect = () => ({code:"internal",kind:"defect",message:"CCC failed.",uncertain:true,
        incident:"1234-" + String(Math.random()).slice(2,6)});
    /** Every check gets a page of its own, and the next one runs also after a failure. */
    async function check(name, run) {
        const context = await browser.newContext({viewport:{width:1280,height:900}});
        const page = await t.page(context,server.url);
        const fakes = new Map();
        await page.route("**/api",async route => {
            const body = route.request().postDataJSON(), answer = fakes.get(body.action)?.(body);
            if (!answer) return route.continue();
            await route.fulfill({status:answer.code ? 502 : 200,contentType:"application/json",body:JSON.stringify(answer)});
        });
        const l = selector => page.locator(selector);
        const readings = action => page.calls.filter(c => c === action).length;
        const again = async (action, times = 1) => {
            const before = readings(action);
            await t.until(() => readings(action) >= before + times,"another " + action,16000);
            await t.delay(400);
        };
        try {
            await run({page,l,fakes,again,open:id => page.evaluate(to => { location.hash = to; },"#v/" + id)});
            console.log("PASS " + name);
        } catch (error) {
            failures.push(name);
            console.log("FAIL " + name + ": " + error.message.split("\n").slice(0,12).join("\n  "));
        }
        if (process.env.SHOTS) await page.screenshot({path:join(process.env.SHOTS,"changes-" + name.replaceAll(" ","-").slice(0,40) + ".png")});
        await context.close();
    }

    let title = "처음";
    const relations = ({project} = {}) => ({checkouts:[],edges:Array.from({length:39},(_,i) => ({kind:"created",from:"s-" + (i >> 1),to:"s-" + (i + 1)})),
        sessions:Array.from({length:40},(_,i) => ({id:"s-" + i,project:project ?? other,title:i ? "세션 " + i : title,runtime:"claude",state:"running",
            completed:false,external:false}))});
    const drawn = body => body.query === "graph" ? relations(body) : undefined;
    const failing = answer => body => body.query === "graph" ? answer() : undefined;
    const element = (selector, read) => page => page.locator(selector).evaluate(read);
    const place = selector => element(selector,e => [e.scrollLeft,e.scrollTop]);
    const focusedText = page => page.evaluate(() => document.activeElement.textContent);

    await server.api("dashboardSave",{kind:"dashboard",id:"changes",base:0,doc:{schemaVersion:1,id:"changes",columns:12,widgets:[
        {id:"fixed",type:"ccc.recentSessions",rect:[0,0,6,3],project:other},{id:"relations",type:"ccc.sessionGraph",rect:[6,0,4,4]}]}});
    await server.api("dashboardSelect",{kind:"dashboard",id:"changes"});

    await check("a widget follows its project into the archive and back",async ({l,open}) => {
        const widget = l('.dash-widget[data-id="fixed"]'), gone = widget.getByText(/보관했거나 이 컴퓨터에 없는 프로젝트입니다/);
        await server.api("projectArchive",{project:other,archived:true});
        try {
            await open("dashboard");
            await gone.waitFor();
        } finally { await server.api("projectArchive",{project:other,archived:false}); }
        await widget.getByText("아직 세션이 없습니다.").waitFor();
        await server.api("projectArchive",{project:other,archived:true});
        try { await gone.waitFor(); } finally { await server.api("projectArchive",{project:other,archived:false}); }
        await widget.getByText("아직 세션이 없습니다.").waitFor();
    });

    await check("the relations stay where the user scrolled",async ({page,l,fakes,open}) => {
        fakes.set("dashboardQuery",drawn);
        await open("graph");
        await l(".graph-canvas .node").first().waitFor();
        const at = place(".graph-canvas"), chosen = l('.node[data-id="s-0"]');
        // The chosen node has the focus and is not on the screen afterwards.
        await chosen.click();
        await chosen.focus();
        await element(".graph-canvas",e => e.scrollTo(e.scrollWidth,e.scrollHeight))(page);
        const before = await at(page);
        assert(before[0] > 50 && before[1] > 50,"the drawing is larger than the panel: " + before);
        title = "바뀐 이름";
        await l('.node[data-id="s-0"]').getByText(title).waitFor({state:"attached",timeout:9000});
        assert.deepEqual(await at(page),before);
        assert.equal(await page.evaluate(() => document.activeElement.dataset.id),"s-0");
        // Another project is another drawing. It starts at its beginning.
        await pickFrom(l(".graph-bar .ui-select"),other);
        await t.until(async () => (await at(page)).join() === "0,0","the start of the other drawing");
    });

    await check("the relations go on with all projects when theirs is gone",async ({page,l,fakes,open}) => {
        const own = projects.find(p => p.name === "app").id, session = (id, project) => ({id,project,title:id,runtime:"claude",state:"running",completed:false,external:false});
        const all = [session("s-own",own),session("s-other",other)];
        fakes.set("dashboardQuery",({query,project}) => query === "graph" ? {checkouts:[],edges:[],sessions:all.filter(s => !project || s.project === project)} : undefined);
        const shows = async () => [await valueOf(l(".graph-bar .ui-select")),await l(".graph-bar [role=status]").textContent(),await l(".graph-canvas .node").count()];
        await open("graph");
        await pickFrom(l(".graph-bar .ui-select"),other);
        await t.until(async () => (await shows()).join() === [other,"세션 1개",1].join(),"the drawing of one project");
        await server.api("projectArchive",{project:other,archived:true});
        try {
            await t.until(async () => (await shows())[0] === "","the choice of all projects");
            assert.deepEqual(await shows(),["","세션 2개",2]);
        } finally { await server.api("projectArchive",{project:other,archived:false}); }
    });

    await check("the relations in a widget stay where the user scrolled",async ({page,l,fakes,open}) => {
        fakes.set("dashboardQuery",drawn);
        await open("dashboard");
        const canvas = '.dash-widget[data-id="relations"] .graph-canvas', node = l(canvas + ' .node[data-id="s-0"]');
        await node.waitFor();
        await element(canvas,e => e.scrollTo({left:200}))(page);
        const before = await place(canvas)(page);
        assert(before[0] > 50,"the drawing is wider than the widget: " + before);
        title = "다른 이름";
        await node.getByText(title).waitFor({state:"attached",timeout:12000});
        assert.deepEqual(await place(canvas)(page),before);
    });

    await check("a failure for another project never leaves the former drawing",async ({l,fakes,open,again}) => {
        fakes.set("dashboardQuery",drawn);
        await open("graph");
        await l(".graph-canvas .node").first().waitFor();
        fakes.set("dashboardQuery",failing(() => outside));
        const told = l(".graph .ui-notice");
        await told.waitFor({timeout:9000});
        assert(await l(".graph-canvas .node").count() > 0,"a failed refresh keeps the drawing");
        await again("dashboardQuery");
        assert.equal(await told.count(),1,"a failure that lasts is told once");
        assert.equal(await l(".ui-toast").count(),0);
        // It goes by itself with the next reading that works.
        fakes.set("dashboardQuery",drawn);
        await told.waitFor({state:"detached",timeout:9000});
        fakes.set("dashboardQuery",failing(() => outside));
        await pickFrom(l(".graph-bar .ui-select"),other);
        await told.waitFor();
        assert.equal(await l(".graph-canvas .node").count(),0);
        fakes.set("dashboardQuery",drawn);
        await l(".graph").getByRole("button",{name:"다시 시도"}).click();
        await l(".graph-canvas .node").first().waitFor();
        assert.equal(await told.count(),0);
    });

    await check("trying again reads at once, and a second failure stays",async ({l,fakes,open,again}) => {
        fakes.set("dashboardQuery",drawn);
        await open("graph");
        await l(".graph-canvas .node").first().waitFor();
        fakes.set("dashboardQuery",failing(() => outside));
        const retry = l(".graph").getByRole("button",{name:"다시 시도"});
        await retry.waitFor({timeout:9000});
        const next = again("dashboardQuery");
        await retry.click();
        await next;
        assert.equal(await retry.count(),1);
    });

    await check("a filter does not turn a failed reading into no sessions",async ({page,l,fakes,open}) => {
        fakes.set("dashboardQuery",failing(() => outside));
        await open("graph");
        await l(".graph .ui-notice").waitFor();
        await l(".graph-bar").getByRole("button",{name:"통신"}).click();
        await l(".graph-bar input[type=search]").fill("x");
        assert.equal(await page.getByText("아직 세션이 없습니다").count(),0);
        assert.equal(await l(".graph .ui-notice").count(),1);
    });

    for (const [name,id,scope] of [["relations","graph",".graph"],["widget","dashboard",'.dash-widget[data-id="relations"]']]) {
        await check("a lasting failure keeps the focus in the " + name,async ({page,l,fakes,open,again}) => {
            fakes.set("dashboardQuery",failing(() => outside));
            await open(id);
            const retry = l(scope).getByRole("button",{name:"다시 시도"});
            await retry.focus();
            const shown = await l(scope + " .ui-notice").elementHandle();
            await again("dashboardQuery");
            assert.equal(await focusedText(page),"다시 시도");
            assert(await shown.evaluate(e => e.isConnected),"the same notice stays and is not read out again");
            // A defect has another number each time.
            fakes.set("dashboardQuery",failing(defect));
            const check = l(scope).getByRole("button",{name:"상태 확인"});
            await check.waitFor({timeout:12000});
            await check.focus();
            const number = await l(scope + " .ui-notice code").textContent();
            await t.until(async () => await l(scope + " .ui-notice code").textContent() !== number,"the next defect",12000);
            assert.equal(await focusedText(page),"상태 확인");
        });
    }

    await check("a defect while the arrangement is saved names the arrangement",async ({page,l,fakes}) => {
        await t.start(page,"app");
        fakes.set("dashboardSave",defect);
        await l('[data-tool="files"]').click();
        await l(".ui-toast .ui-notice.defect").getByText(/^화면 배치가 저장됐는지 확인하지 못했습니다\. .*이 번호로 서버 기록에서/).waitFor();
    });

    assert.deepEqual(failures,[]);
});
