// Dashboard, Graph, Inbox and the settings file inside the built page, before and after a Git panel was open there.
// Every panel shares one document, so the style sheet of one area must not change another one.
//   PW=<playwright-core> BIN=<chromium> [SHOTS=<folder>] node scripts/real-tests/dashboard-page.mjs   (after a build)
import { pickFrom } from "./pick.cjs";
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { turnOn, writeKit } from "./plugin-kit.cjs";
import { trialHome } from "./trial-home.cjs";
const { sandbox, choose, section } = createRequire(import.meta.url)("./web-support.cjs");

await sandbox(async t => {
    const app = t.folder("app"), git = (...args) => execFileSync("git",["-c","user.name=t","-c","user.email=t@example.org",...args],{cwd:app,stdio:"pipe",env:{...trialHome(t.home),PATH:"/usr/bin:/bin",GIT_CONFIG_NOSYSTEM:"1"}});
    const commit = text => { writeFileSync(join(app,"login.ts"),text + "\n"); git("add","."); git("commit","-qm",text); };
    git("init","-qb","main"); commit("base"); git("switch","-qc","side"); commit("side"); git("switch","-q","main"); commit("main");
    assert.throws(() => git("merge","side"));
    writeFileSync(join(app,"note.txt"),"new\n");
    // Stand-in for the CLI: the first one breaks down, the others stay.
    t.program("claude",`const {existsSync,writeFileSync} = require("node:fs"), f = process.env.HOME + "/crashed"; if (existsSync(f)) setInterval(() => {},1000); else setTimeout(() => { writeFileSync(f,""); process.exit(3); },1500);`);
    const server = await t.serve(app), {browser} = await t.browser();
    const context = await browser.newContext({viewport:{width:1440,height:900},acceptDownloads:true}), page = await t.page(context,server.url), l = s => page.locator(s);
    const shot = name => process.env.SHOTS ? page.screenshot({path:join(process.env.SHOTS,name + ".png")}) : undefined;
    const start = async () => {
        await t.newSession(page,"app");
        await choose(page,{runtime:"claude",environment:"local"});
        await l("dialog button[type=submit]").click();
        await l("dialog").waitFor({state:"detached"});
    };
    await start();
    const notices = async () => (await server.api("inboxList")).notices;
    await t.until(async () => { const kinds = (await notices()).map(n => n.kind); return kinds.includes("failed") && kinds.includes("conflict"); },"notices of the crash and the conflict",30000);
    await start();

    const go = async name => {
        if (name === "settings-file" && !await l("#settings").isVisible()) await page.getByLabel("사이드바",{exact:true}).click();
        if (name === "settings-file") { await l("#settings").click(); await section(page,"settings-file"); }
        else if (name === "git") { await t.show(page,(await t.sessions(page))[0].id); await l('[data-tool="git"]').click(); }
        else if (name === "graph") { await page.evaluate(() => { location.hash = "#v/dashboard"; }); await l(".dash-widget button:visible").filter({hasText:"세션 관계 모두 보기"}).click(); }
        else await page.evaluate(to => { location.hash = to; },"#v/" + name);
    };
    const ready = {dashboard:".dash-widget .ui-row",graph:".graph-canvas .node",inbox:".inbox-card","settings-file":".dash-file h3"};
    /** What the style sheets decide about every element of the shown panel. */
    const look = () => page.evaluate(() => [...document.querySelectorAll(".dash-root,.graph,.dash-file,.inbox")].filter(r => r.offsetParent).flatMap(r => [r,
        ...r.querySelectorAll("*")]).map(e => {
        const s = getComputedStyle(e), b = e.getBoundingClientRect();
        return [e.tagName,e.getAttribute("class"),s.display,s.position,s.padding,s.margin,s.borderWidth,s.backgroundColor,s.color,s.font,s.flex,s.gridTemplateColumns,s.visibility,Math.round(b.width),Math.round(b.height)].join("|");
    }));
    /** Text under 12 px and targets under 28 px of this area. A closed list and a hidden part count for nothing. */
    const small = () => page.evaluate(() => [...document.querySelectorAll(".dash-root,.graph,.dash-file")].filter(r => r.offsetParent).flatMap(r =>
        [...r.querySelectorAll("*")].filter(e => e.checkVisibility()).flatMap(e => {
            const {width,height} = e.getBoundingClientRect(), own = [...e.childNodes].some(n => n.nodeType === 3 && n.data.trim()), name = e.tagName + "." + e.getAttribute("class");
            const target = e.matches("button,select,a,label,summary,textarea,.dash-handle") && !e.closest("[inert]");
            return [own && parseFloat(getComputedStyle(e).fontSize) < 12 && "text " + name,target && (width < 28 || height < 28) && "target " + name + " " + [width,height]];
        }).filter(Boolean)));
    const seen = {};
    for (const when of ["before","after"]) {
        for (const width of [1440,700,390]) {
            await page.setViewportSize({width,height:900});
            for (const name of Object.keys(ready)) {
                await go(name);
                await l(ready[name] + ":visible").first().waitFor();
                if (name === "graph") { await l(".graph-canvas .node:visible").first().click(); await l(".graph-side").waitFor(); }
                // The page sizes every svg like an icon.
                if (name === "graph" || name === "dashboard") assert((await l(".graph-canvas:visible svg").first().boundingBox()).width > 200,"the graph has its own size");
                await t.until(async () => await l(".ui-loading:visible").count() === 0,name + " has read everything");
                // Widgets get their data one after the other. Only what stopped changing can be compared.
                let now = await look();
                for (let quiet = 0; quiet < 3;) {
                    await t.delay(500);
                    const next = await look();
                    quiet = JSON.stringify(next) === JSON.stringify(now) ? quiet + 1 : 0;
                    now = next;
                }
                await shot([name,width,when].join("-"));
                assert.deepEqual(await small(),[],name + " can be read and pressed at " + width + " px");
                const key = name + width;
                assert(now.length > 3);
                if (when === "before") seen[key] = now; else assert.deepEqual(now,seen[key],name + " at " + width + " px looks the same after the Git panel was open");
                // Nothing is wider than the window, and nothing that belongs to the panel is cut off at its side.
                assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll(".dash-root,.graph,.dash-file")].filter(r => r.offsetParent).every(r => [...r.querySelectorAll(".dash-bar>*,.dash-end>*,.graph-bar>*,.graph-side")].every(e => { const b = e.getBoundingClientRect(); return !b.width || b.right <= r.getBoundingClientRect().right + 1; }))),name + " fits into " + width + " px");
            }
            await go("git");
            await l(".git-panel2").waitFor();
            await t.delay(1200);
            await shot(["git",width,when].join("-"));
        }
    }
    console.log("PASS the panels look the same before and after a Git panel, at 1440, 700 and 390 px");

    for (const width of [1440,700,390]) {
        await page.setViewportSize({width,height:900});
        await go("dashboard");
        for (const [kind,view] of [["대시보드","편집"],["대시보드","코드"],["화면 배치","편집"],["화면 배치","코드"]]) {
            const by = name => l(".dash-root:visible").getByRole("button",{name,exact:true});
            await by(kind).click(); await by(view).click(); await by("편집 끝내기").waitFor(); await t.delay(400);
            await shot(["edit",kind === "대시보드" ? "dashboard" : "layout",view === "편집" ? "visual" : "code",width].join("-"));
            assert(await page.evaluate(() => [...document.querySelectorAll(".dash-root")].filter(r => r.offsetParent).every(r => r.scrollWidth <= r.clientWidth && [...r.querySelectorAll(".dash-bar>*,.dash-end>*")].every(e => { const b = e.getBoundingClientRect(); return !b.width || b.right <= r.getBoundingClientRect().right + 1; }))),kind + " " + view + " fits into " + width + " px");
            assert.deepEqual(await small(),[],kind + " " + view + " can be read and pressed at " + width + " px");
            await by("편집 끝내기").click();
        }
    }
    await go("git"); await l(".git-panel2").getByText("기록",{exact:true}).click().catch(() => {}); await t.delay(500); await shot("git-history");
    // The lines between commits join only if each drawing fills its row.
    await l(".git-graph .lanes svg:visible").first().waitFor();
    const lanes = await page.evaluate(() => [...document.querySelectorAll(".git-graph .lanes svg")].filter(e => e.checkVisibility()).map(e => { const b = e.getBoundingClientRect(); return [b.width,b.height,Number(e.getAttribute("width")),e.closest(".git-row").getBoundingClientRect().height]; }));
    assert(lanes.length >= 3 && lanes.every(([w,h,wide,row]) => w === wide && h === row),"every lane drawing fills its row: " + JSON.stringify(lanes));
    console.log("PASS editing fits at 1440, 700 and 390 px");

    // A reload directly after a change of the arrangement does not lose it.
    await page.setViewportSize({width:1440,height:900}); await go("git"); const kept = async () => JSON.stringify((await server.api("dashboardList",{kind:"layout"})).items[0].doc.root);
    for (const [name,there] of [["terminal",true],["layout",false]]) { await t.delay(1500); if (name === "layout") await t.tool(page,"layout"); else await l('[data-tool="terminal"]').click(); await t.delay(100); await page.reload(); await t.until(async () => (await kept()).includes("terminal") === there,"the arrangement after " + name); }
    await l("footer .line[hidden]").waitFor({state:"attached"});
    console.log("PASS a reload keeps the last change of the arrangement");

    // In a narrow window all panels share one strip of tabs. What comes and goes there keeps its place in the wide arrangement.
    const kit = t.folder("kit");
    writeKit(kit,{name:"kit",title:"Kit",views:[{id:"board",title:"Kit 화면",html:"<!doctype html><p>board</p>"}]});
    await turnOn(server.api,kit);
    const board = "plugin:kit/board", tabs = () => l(".dv-default-tab").evaluateAll(all => all.map(e => e.dataset.tab).sort()), shows = (...ids) => t.until(async () => JSON.stringify(await tabs()) === JSON.stringify(ids.sort()),"the tabs " + ids.join(", "));
    const groups = async () => (await kept()).replaceAll(/"sizes":\[[^\]]*\],?|"active":"[^"]*",?/g,""), turn = enabled => server.api("pluginEnable",{plugin:"kit",enabled}), wide = value => page.setViewportSize({width:value ? 1440 : 600,height:900});
    const front = () => l(".dv-active-group .dv-active-tab .dv-default-tab").getAttribute("data-tab");
    await t.tool(page,board); await l('[data-tool="git"]').click(); await shows("session","git",board);
    await t.until(async () => (await kept()).includes(board),"the saved panel"); await t.delay(1000);
    // It opens beside the session. The user moved it below.
    { const {id,revision,doc} = (await server.api("dashboardList",{kind:"layout"})).items[0]; await server.api("dashboardSave",{kind:"layout",id,base:revision,doc:{...doc,root:{split:"row",children:[{split:"column",children:[{tabs:["session"]},{tabs:[board]}]},{tabs:["git"]}]}}}); }
    await t.until(async () => (await l(".dv-groupview").count()) === 3,"three groups"); await t.delay(1000); const arranged = await groups();
    await wide(false); await t.until(async () => (await l(".dv-groupview").count()) === 1,"one strip of tabs"); await shows("session","git",board); await l('.dv-default-tab[data-tab="session"]').click();
    await turn(false); await shows("session","git"); await turn(true); await shows("session","git",board); assert.equal(await front(),"session","the panel comes back behind the one in use");
    await wide(true); await t.until(async () => (await l(".dv-groupview").count()) === 3,"three groups again"); await shows("session","git",board); await t.delay(1500); assert.equal(await groups(),arranged);
    // Another window adds one and later removes it. What the user closes here stays closed.
    const store = async change => { const {id,revision,doc} = (await server.api("dashboardList",{kind:"layout"})).items[0]; await server.api("dashboardSave",{kind:"layout",id,base:revision,doc:{...doc,root:change(doc.root)}}); };
    const first = await server.api("dashboardList",{kind:"layout"}).then(({items}) => items[0].doc.root);
    await wide(false); await shows("session","git",board); await store(root => ({split:"column",children:[root,{tabs:["terminal"]}]})); await shows("session","git",board,"terminal"); await wide(true); await shows("session","git",board,"terminal"); await t.delay(1500); assert((await kept()).includes("terminal"));
    await wide(false); await shows("session","git",board,"terminal"); await store(() => first); await shows("session","git",board);
    await l('.dv-default-tab[data-tab="git"]').getByRole("button").click(); await shows("session",board); await t.until(async () => !(await kept()).includes('"git"'),"the closed panel leaves the saved arrangement"); assert((await kept()).includes(board));
    await store(root => ({split:"column",children:[root,{tabs:["terminal"]}]})); await shows("session",board,"terminal"); await wide(true); await shows("session",board,"terminal");
    // The same for the button that resets everything.
    await wide(false); await shows("session",board,"terminal"); await t.tool(page,"layout"); await shows("session"); await t.until(async () => !(await kept()).includes(board),"the reset arrangement"); await wide(true); await shows("session");
    await turn(false); await shot("narrow");
    console.log("PASS a narrow window keeps the place of panels that come and go");

    // The size of the window changes no share, also after a reload in a narrow one, and on the way through widths where a panel cannot get its share.
    const uneven = {split:"row",sizes:[.88,.12],children:[{split:"column",sizes:[.75,.25],children:[{tabs:["session"]},{tabs:["terminal"]}]},{tabs:["git","files"],active:"git"}]};
    const boxes = () => l(".dv-groupview").evaluateAll(all => all.map(e => { const {width,height} = e.getBoundingClientRect(); return [Math.round(width),Math.round(height)]; }));
    const same = async (expected, what) => { await t.delay(500); const now = await boxes(); assert(now.length === expected.length && now.flat().every((n,i) => Math.abs(n - expected.flat()[i]) < 3),what + ": " + JSON.stringify([now,expected])); };
    const reload = async () => { await t.delay(100); await page.reload(); await l(".dv-default-tab").first().waitFor({state:"attached"}); };
    await store(() => uneven); await shows("session","terminal","git","files"); await t.delay(500); const drawn = await boxes(), saved = await kept();
    for (const width of [1000,900,600,940,1440]) { await page.setViewportSize({width,height:900}); await t.delay(200); }
    await same(drawn,"narrow and wide again"); await t.delay(1000); assert.equal(await kept(),saved);
    await wide(false); await t.until(async () => (await l(".dv-groupview").count()) === 1,"one strip of tabs"); await reload(); await shows("session","terminal","git","files");
    for (const width of [940,1440]) { await page.setViewportSize({width,height:900}); await t.delay(200); }
    await same(drawn,"widened after a reload in a narrow window");
    // The next change of the user saves the whole arrangement.
    await l('.dv-default-tab[data-tab="files"]').click(); await t.until(async () => (await kept()).includes('"active":"files"'),"the chosen tab");
    const stored = JSON.parse(await kept()); assert([...stored.sizes,...stored.children[0].sizes].every((n,i) => Math.abs(n - [.88,.12,.75,.25][i]) < .005),JSON.stringify(stored));
    // Closed, opened and reset in a narrow window, all of it lasts over a reload there, also soon after the click.
    await wide(false); await l('.dv-default-tab[data-tab="git"]').getByRole("button").click(); await shows("session","terminal","files"); await reload(); await shows("session","terminal","files");
    await l('.dv-default-tab[data-tab="files"]').getByRole("button").click(); await shows("session","terminal"); await l('[data-tool="git"]').click(); await shows("session","terminal","git"); await reload(); await shows("session","terminal","git");
    await wide(true); await t.until(async () => (await l(".dv-groupview").count()) === 3,"the panel opened there has its own place"); const [middle,, right] = await boxes(); assert(right[0] > 300 && right[0] < middle[0],"it gets the usual share: " + JSON.stringify([middle,right]));
    await wide(false); await t.tool(page,"layout"); await shows("session"); await reload(); await shows("session"); await wide(true); await shows("session");
    console.log("PASS the size of the window changes no share, and changes in a narrow window last over a reload");

    // One place for files: the basic settings point there, and an applied file shows up in them.
    await page.setViewportSize({width:1440,height:900});
    await l("#settings").click(); await section(page,"general");
    // The rare settings are folded away.
    await l(".general summary").click();
    const seconds = l(".general").getByLabel(/^목록을 새로 읽는 간격/);
    await t.until(async () => await seconds.inputValue() === "10","basic settings");
    assert.equal(await l('.general :text("내보내기"),.general :text("가져오기")').count(),0);
    await shot("general");
    await section(page,"settings-file");
    const download = page.waitForEvent("download");
    await page.getByRole("button",{name:"파일로 내보내기"}).click();
    assert.equal((await download).suggestedFilename(),"ccc-settings.json");
    await l("#status").getByText("다른 사람에게 주기 전에 확인하세요.").waitFor();
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button",{name:"파일 가져오기"}).click();
    await (await chooser).setFiles({name:"x.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({version:1,defaultTool:"claude",inbox:{showRead:false,refreshSeconds:3},usage:{warningPercent:20}}))});
    await l("dialog").getByText("목록 갱신 주기: 10초 → 3초",{exact:true}).waitFor();
    await shot("import");
    const asked = page.calls.length, since = name => page.calls.slice(asked).filter(c => c === name).length;
    await l("dialog").getByRole("button",{name:"적용"}).click();
    await page.getByText("설정을 적용했습니다.").waitFor();
    // The lists of the open page follow the new interval without a reload. With the former 10 s this takes longer.
    await t.until(() => since("projectList") >= 2,"two readings of the lists at 3 s",8000);
    assert.equal(since("pageOptions"),1);
    await section(page,"general");
    await t.until(async () => await seconds.inputValue() === "3","the imported value in the basic settings");
    // A change here applies at once. A file that is imported later wins, and nothing old is written back.
    const form = () => page.evaluate(() => ["새 세션에서 쓸 도구","확인한 알림도","목록을 새로 읽는","남은 사용량이"].map(name => {
        const e = [...document.querySelectorAll(".general .ui-select,.general input")].find(e => e.labels[0].textContent.startsWith(name));
        return e.type === "checkbox" ? e.checked : e.value;
    }));
    const values = (defaultTool,showRead,refreshSeconds,warningPercent) => ({version:1,defaultTool,inbox:{showRead,refreshSeconds},usage:{warningPercent}});
    const settings = () => server.api("pageSettings"), says = text => l(".general").getByText(text).waitFor();
    await seconds.fill("30"); await page.keyboard.press("Enter"); await says("3초 → 30초");
    await section(page,"settings-file");
    const second = page.waitForEvent("filechooser");
    await page.getByRole("button",{name:"파일 가져오기"}).click();
    await (await second).setFiles({name:"y.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(values("codex",true,26,44)))});
    await l("dialog").getByRole("button",{name:"적용"}).click();
    await l("dialog").waitFor({state:"detached"});
    await t.until(async () => (await settings()).usage.warningPercent === 44,"the second file");
    await section(page,"general");
    await t.until(async () => (await form())[0] === "codex","the imported tool");
    assert.deepEqual(await form(),["codex",true,"26","44"]);
    // Another window changes them while this page is open. Only the field that the user changed is written, and taking it back leaves the rest too.
    await server.api("pageSettingsApply",{candidate:values("claude",true,26,50),expected:values("codex",true,26,44)});
    await seconds.fill("30"); await page.keyboard.press("Enter"); await says("26초 → 30초");
    assert.deepEqual(await settings(),values("claude",true,30,50));
    await seconds.fill("31"); await page.keyboard.press("Enter"); await says("26초 → 31초");
    await l(".general").getByRole("button",{name:"되돌리기"}).click(); await says("되돌렸습니다.");
    assert.deepEqual([await settings(),await form()],[values("claude",true,26,50),["claude",true,"26","50"]]);
    // An impossible number is not saved.
    await seconds.fill("1"); await page.keyboard.press("Enter"); await t.delay(300);
    assert.deepEqual(await settings(),values("claude",true,26,50));
    await seconds.fill("26");
    // OpenCode is offered only while it is the stored tool, also if that changes somewhere else.
    const offered = () => l(".general .ui-select:not([name=theme])").evaluate(e => e.offered.map(o => o.value)), usual = ["claude","codex","agy"];
    const elsewhere = async (from, to) => { await section(page,"settings-file"); await server.api("pageSettingsApply",{candidate:to,expected:from}); await section(page,"general"); };
    assert.deepEqual(await offered(),usual);
    await elsewhere(values("claude",true,26,50),values("opencode",true,26,50));
    await t.until(async () => (await form())[0] === "opencode","the stored OpenCode");
    assert.deepEqual(await offered(),[...usual,"opencode"]);
    await pickFrom(l(".general .ui-select:not([name=theme])"),"codex"); await says("OpenCode → Codex");
    assert.deepEqual([await offered(),(await settings()).defaultTool],[usual,"codex"]);
    await l(".general").getByRole("button",{name:"되돌리기"}).click(); await says("되돌렸습니다.");
    assert.deepEqual([await offered(),(await form())[0]],[[...usual,"opencode"],"opencode"]);
    // Names after the first prompt: on without a word in the file, and off with one click.
    const names = l(".general").getByLabel("첫 입력으로 세션 이름 붙이기");
    assert.deepEqual([await names.isChecked(),(await settings()).sessions],[true,undefined]);
    await names.click(); await says("자동 세션 이름: 켬 → 끔");
    assert.deepEqual((await settings()).sessions,{nameFromPrompt:false});
    await page.reload();
    await t.until(async () => await names.isVisible() && !await names.isChecked(),"the switch after a reload");
    await shot("general-names");
    // What does not fit is said at the field, and nothing is stored.
    await l(".general summary").click();
    await l(".general").getByLabel(/^목록을 새로 읽는 간격/).fill("1"); await page.keyboard.press("Enter"); await says("3부터 300까지의 정수를 입력하세요.");
    await shot("general-number");
    console.log("PASS one place for settings files, and a switch for the names of sessions");
});
