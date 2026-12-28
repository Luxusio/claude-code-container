// The light and the dark theme in the real page of a built server: before the first paint, after a change without a
// reload (terminal, editor, diff, history, a plugin page), in another tab, taken back, and every page and tool measured.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/web-theme.cjs [picture folder]
const { pickFrom, valueOf } = require("./pick.cjs");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, center, section } = require("./web-support.cjs");
const { turnOn, viewIn, writeKit } = require("./plugin-kit.cjs");
const { faint } = require("./theme-look.cjs");
const { trialHome } = require("./trial-home.cjs");

const pictures = process.argv[2];
sandbox(async t => {
    const root = t.folder("app"), kit = t.folder("kit"), env = {...trialHome(t.home),PATH:"/usr/bin:/bin",GIT_CONFIG_NOSYSTEM:"1"};
    const git = (...args) => execFileSync("/usr/bin/git",args,{cwd:root,env,stdio:["ignore","pipe","pipe"]});
    writeFileSync(join(t.home,".gitconfig"),"[user]\n\tname = 김 개발\n\temail = dev@example.org\n[init]\n\tdefaultBranch = main\n");
    const code = "// 설명\nexport function login(name: string) {\n    const count = 3;\n    return name + \"님\" + count;\n}\n";
    git("init","-q");
    for (const [name,text] of [["login.ts",code],["notes.md","# 메모\n"]]) writeFileSync(join(root,name),text);
    git("add","."); git("commit","-qm","처음 버전"); git("tag","v1.0");
    git("switch","-qc","feature"); writeFileSync(join(root,"a"),"1\n"); git("add","."); git("commit","-qm","가지"); git("switch","-q","main");
    writeFileSync(join(root,"b"),"1\n"); git("add","."); git("commit","-qm","본류"); git("merge","-q","--no-ff","-m","병합","feature");
    writeFileSync(join(root,"login.ts"),code.replace("count = 3","count = 4"));
    writeKit(kit,{name:"kit",title:"Kit",views:[{id:"board",title:"Kit 화면",html:"<!doctype html><style>body{color:var(--color-text-primary)}</style><p id=out>플러그인 화면</p><input id=typed>"}]});

    const server = await t.serve(root), {browser} = await t.browser();
    const context = await browser.newContext({viewport:{width:1440,height:900},colorScheme:"light"});
    // Colors of the very first frame that has a body, before the program of the page runs.
    await context.addInitScript(() => {
        new MutationObserver((_,o) => {
            if (!document.body) return;
            o.disconnect();
            window.firstTheme = document.documentElement.dataset.theme;
        }).observe(document,{childList:true,subtree:true});
    });
    const page = await t.page(context,server.url,{search:"app"}), l = s => page.locator(s);
    const shot = async name => { if (pictures) { mkdirSync(pictures,{recursive:true}); await page.screenshot({path:join(pictures,name + ".png")}); } };
    const style = (selector, property) => l(selector).first().evaluate((e,p) => getComputedStyle(e)[p],property);
    const light = color => { const [r,g,b] = color.match(/[\d.]+/g).map(Number); return (r + g + b) / 3 > 128; };
    const isLight = async (selector, expected, property = "backgroundColor") =>
        t.until(async () => light(await style(selector,property)) === expected,`${selector} ${property} is ${expected ? "light" : "dark"}`);

    assert.equal(await page.evaluate(() => window.firstTheme),"light","the system is followed before the first paint");
    await isLight("body",true);

    // Everything that draws colors is open. None of it is loaded again.
    await t.start(page,"app");
    await t.line(page,"PS1='$ '; clear; printf '\\033[32mgreen\\033[0m \\033[93myellow\\033[0m \\033[97mwhite\\033[0m \\033[38;2;230;230;230mpale\\033[0m\\n'");
    await t.sees(page,"pale");
    await l("[data-tool=files]").click();
    await l(".file-list button").getByText("login.ts").click();
    await l(".cm-line").getByText("export function").waitFor();
    await l("[data-tool=git]").click();
    const panel = l(".git-panel2");
    const tab = panel.getByRole("tab",{name:"변경"});
    if (await tab.isVisible()) await tab.click();
    const changed = panel.locator(".git-row .file",{hasText:"login.ts"}).first();
    // The first reading of a repository takes long on a busy computer.
    await changed.waitFor({timeout:30000});
    await changed.click();
    await panel.locator(".git-code .plus").first().waitFor();
    await shot("light-editor-diff");

    const look = async bright => {
        await isLight("body",bright);
        await isLight("body>aside",bright);
        await isLight(".cm-editor",bright);
        await isLight(".cm-gutters",bright);
        await isLight(".git-panel2",bright);
        await isLight(".git-code .plus",bright);
        await isLight(".git-code .plus",!bright,"color");
        await isLight(".git-code .minus",bright);
    };
    await look(true);
    const inputBefore = await l(".cm-content").evaluate(e => { e.dataset.same = "1"; return e.textContent; });
    await page.emulateMedia({colorScheme:"dark"});
    await look(false);
    await shot("dark-editor-diff");
    assert.deepEqual(await l(".cm-content").evaluate(e => [e.dataset.same,e.textContent]),["1",inputBefore],"the editor is the same one");
    await page.emulateMedia({colorScheme:"light"});
    await look(true);
    console.log("PASS the system theme before the first paint, and editor and diff follow it without a reload");

    // Text of the terminal, as it is drawn.
    await l('.dv-default-tab[data-tab="session"]').click();
    const words = () => page.evaluate(selector => {
        const numbers = color => color.match(/[\d.]+/g).map(Number);
        const level = color => { const [r,g,b] = numbers(color).map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
        let ground = document.querySelector(selector + " .term-screen:not([hidden]) .xterm-rows");
        while (numbers(getComputedStyle(ground).backgroundColor)[3] === 0) ground = ground.parentElement;
        const back = level(getComputedStyle(ground).backgroundColor);
        return [...document.querySelectorAll(selector + " .term-screen:not([hidden]) .xterm-rows span")].filter(s => /^(green|yellow|white|pale)$/.test(s.textContent.trim()))
            .map(s => { const own = level(getComputedStyle(s).color); return [s.textContent.trim(),(Math.max(own,back) + .05) / (Math.min(own,back) + .05),back > .5]; });
    },center);
    const readable = async bright => {
        // A terminal that comes to the front shows its earlier colors until its next frame. What counts is what stays.
        let drawn = [];
        await t.until(async () => { drawn = await words(); return drawn.length >= 4 && drawn.every(w => w[2] === bright && w[1] >= 4.45); },"readable text")
            .catch(() => assert.fail(`terminal is to be ${bright ? "light" : "dark"} with a contrast of 4.45: ${JSON.stringify(drawn)}`));
    };
    await readable(true);
    await shot("light-terminal");

    // The setting: this browser, at once, in every tab.
    const second = await t.page(context,server.url,{search:"app"}), theme = p => p.evaluate(() => document.documentElement.dataset.theme);
    await second.locator("#settings").click();
    const choice = second.locator(".ui-select[name=theme]");
    assert.equal(await valueOf(choice),"system");
    await pickFrom(choice,"dark");
    assert.equal(await theme(second),"dark");
    await t.until(async () => await theme(page) === "dark","the other tab follows");
    await readable(false);
    await shot("dark-terminal");
    // Like every other setting it says what it did, and one step leads back.
    const saved = second.locator(".general .saved"), back = saved.getByRole("button",{name:"되돌리기"});
    await saved.getByText("화면 테마: 시스템과 같게 → 어둡게").waitFor();
    await back.click();
    assert.deepEqual([await theme(second),await valueOf(choice),await back.isVisible()],["light","system",false]);
    await saved.getByText("되돌렸습니다. 화면 테마: 시스템과 같게").waitFor();
    // Two steps in a row are one change. A change in another tab ends it.
    await pickFrom(choice,"light");
    await pickFrom(choice,"dark");
    await saved.getByText("화면 테마: 시스템과 같게 → 어둡게").waitFor();
    await page.evaluate(() => { localStorage.setItem("ccc-theme","light"); });
    await t.until(async () => await valueOf(choice) === "light","the setting shows the choice of the other tab");
    assert.equal(await back.isVisible(),false);
    // Without the server, and in a browser that refuses to keep it.
    await second.context().setOffline(true);
    await second.evaluate(() => { Storage.prototype.setItem = () => { throw new Error("QuotaExceededError"); }; });
    await pickFrom(choice,"dark");
    assert.equal(await theme(second),"dark");
    const refused = second.locator(".general").getByText("이 화면을 닫을 때까지만 적용됩니다."), said = () => saved.locator("[role=status]").textContent();
    await refused.waitFor();
    assert.equal(await said(),"적용했습니다. 화면 테마: 밝게 → 어둡게");
    await second.context().setOffline(false);
    // It is still true after the settings were read again, also when their file is damaged, which is said on its own.
    const config = join(t.home,".ccc/config.json"), stored = existsSync(config) ? readFileSync(config) : undefined;
    const reopen = async () => {
        await second.evaluate(() => { location.hash = "#v/inbox"; });
        const read = second.waitForResponse(r => r.request().postData()?.includes('"pageSettings"'));
        await second.locator("#settings").click();
        await read;
    };
    await reopen();
    await second.locator(".general .controls:not([inert])").nth(1).waitFor();
    assert.deepEqual([await refused.isVisible(),await said()],[true,"적용했습니다. 화면 테마: 밝게 → 어둡게"]);
    writeFileSync(config,"{bad");
    await reopen();
    const broken = second.locator(".general").getByText("저장된 설정을 읽을 수 없어");
    await broken.waitFor();
    await pickFrom(choice,"system");
    assert.equal(await said(),"저장했습니다. 화면 테마: 밝게 → 시스템과 같게");
    assert.equal(await refused.count(),0);
    assert.match(await broken.textContent(),/^저장된 설정을 읽을 수 없어/);
    await pickFrom(choice,"dark");
    await refused.waitFor();
    if (pictures) await second.screenshot({path:join(pictures,"settings-problems.png")});
    if (stored) writeFileSync(config,stored); else rmSync(config);
    // What the page asked for meanwhile could not be read, as intended.
    t.problems.splice(0,t.problems.length,...t.problems.filter(p => !p.includes("ERR_INTERNET_DISCONNECTED")));
    await page.evaluate(() => { localStorage.setItem("ccc-theme","dark"); });
    await second.reload();
    await second.locator("footer .line[hidden]").waitFor({state:"attached"});
    assert.deepEqual([await second.evaluate(() => window.firstTheme),await theme(second)],["dark","dark"],"kept, and set before the first paint although the system is light");
    await second.locator("#settings").click();
    await second.evaluate(() => { window.faded = []; document.addEventListener("transitionrun",e => { if (e.propertyName === "color") window.faded.push(e.target.textContent); }); });
    await pickFrom(choice,"light");
    await second.waitForTimeout(100);
    assert.deepEqual(await second.evaluate(() => window.faded),[],"no text fades while its ground has the other color already");
    await second.emulateMedia({colorScheme:"dark"});
    assert.equal(await theme(second),"light","the choice wins over the system");
    await t.until(async () => await theme(page) === "light","the other tab follows again");
    await second.close();
    console.log("PASS the setting is kept for this browser, reaches other tabs, recolors a running terminal and can be taken back");

    // Lanes and names of the history.
    await panel.getByRole("tab",{name:"기록"}).click().catch(() => undefined);
    await panel.locator(".git-graph .subject",{hasText:"병합"}).waitFor();
    const lane = () => l(".git-graph path").first().evaluate(e => getComputedStyle(e).stroke), before = await lane();
    await shot("light-history");
    const set = value => page.evaluate(v => { localStorage.setItem("ccc-theme",v); dispatchEvent(new StorageEvent("storage",{key:"ccc-theme"})); },value);
    await set("dark");
    assert.notEqual(await lane(),before);
    await shot("dark-history");
    await set("light");
    assert.equal(await lane(),before);
    console.log("PASS the history follows");

    // The ring of the focus, edges of buttons and fields, dots, and hints in empty fields. Measured, because libraries draw some of it.
    const measured = [];
    const visible = async (what, target, kind) => {
        const least = kind === "hint" ? 4.5 : 3;
        // A quiet ground marks fields and buttons. Their line is for whoever asks the system for more contrast.
        await page.emulateMedia({contrast:kind === "edge" ? "more" : null});
        for (const value of ["light","dark"]) {
            await set(value);
            // Changes of a color may take a moment.
            await t.delay(200);
            const found = await target.first().evaluate((element,k) => {
                const numbers = color => { const [r,g,b,a = 1] = color.match(/[\d.]+/g).map(Number); return [r,g,b,a]; };
                const over = (front, back) => front.slice(0,3).map((v,i) => v * front[3] + back[i] * (1 - front[3]));
                const ground = e => e ? over(numbers(getComputedStyle(e).backgroundColor),ground(e.parentElement)) : [255,255,255];
                const level = color => {
                    const [r,g,b] = color.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
                    return .2126 * r + .7152 * g + .0722 * b;
                };
                const contrast = (a, b) => { const [low,high] = [level(a),level(b)].sort((x,y) => x - y); return (high + .05) / (low + .05); };
                const style = getComputedStyle(element), around = ground(element.parentElement);
                if (k === "hint") {
                    const hint = getComputedStyle(element,"::placeholder"), below = ground(element), [r,g,b,a] = numbers(hint.color);
                    return contrast(over([r,g,b,a * Number(hint.opacity)],below),below);
                }
                if (k === "ring") {
                    if (!element.matches(":focus-visible, :has(:focus-visible)") || style.outlineStyle !== "solid") return 0;
                    const below = parseFloat(style.outlineOffset) < 0 ? ground(element) : around;
                    return contrast(over(numbers(style.outlineColor),below),below);
                }
                const edge = parseFloat(style.borderTopWidth) ? contrast(over(numbers(style.borderTopColor),around),around) : 1;
                return Math.max(edge,contrast(ground(element),around));
            },kind);
            measured.push(`${what} ${value} ${found.toFixed(2)}`);
            assert(found >= least,`${what} in the ${value} theme: ${found.toFixed(2)}`);
            await shot(`${value}-edge-${what.replaceAll(" ","-")}`);
        }
        await page.emulateMedia({contrast:null});
        await set("light");
    };
    /** Goes there with the keyboard, as only that shows the ring. */
    const tabTo = async target => {
        for (let n = 0; n < 60; n++) {
            if (await target.evaluate(e => e === document.activeElement)) return;
            await page.keyboard.press("Tab");
        }
        assert.fail("the keyboard does not reach the button");
    };
    // Without the focus it is a line like the others, known by its sign and its hint.
    await visible("hint in the filter",l(".filter input"),"hint");
    await l(".filter input").focus();
    await visible("filter of the sidebar",l(".filter"),"edge");
    await visible("ring of the filter",l(".filter"),"ring");
    await t.newSession(page,"app");
    const start = l("dialog button[type=submit]");
    await t.until(() => start.isEnabled(),"a session can be started");
    assert.deepEqual(await faint(page),[],"the dialog for a new session");
    await shot("light-create");
    await tabTo(start);
    await visible("ring of start",start,"ring");
    await page.keyboard.press("Escape");
    await l("dialog").waitFor({state:"detached"});

    await panel.getByRole("tab",{name:"브랜치"}).click().catch(() => undefined);
    const branch = panel.locator(".git-refs .git-row",{hasText:"feature"}).first();
    await branch.hover();
    await branch.getByLabel("메뉴").click();
    await page.locator(".ui-menu:popover-open").getByRole("menuitem",{name:"삭제"}).click();
    const remove = page.locator(".git-sheet button.danger");
    await t.until(() => remove.isEnabled(),"the branch can be deleted");
    await tabTo(remove);
    await visible("ring of delete",remove,"ring");
    await page.keyboard.press("Escape");

    await l('.dv-default-tab[data-tab="editor"]').click();
    await l(".cm-content").click();
    await page.keyboard.press("ControlOrMeta+f");
    await visible("search field",l(".cm-search input[name=search]"),"edge");
    await visible("replace field",l(".cm-search input[name=replace]"),"edge");
    await visible("search button",l(".cm-search button[name=next]"),"edge");
    await visible("hint in the replace field",l(".cm-search input[name=replace]"),"hint");
    // What was found. The current match is on the line of the cursor, and is selected.
    await l(".cm-search input[name=search]").fill("count");
    await l(".cm-search button[name=next]").click();
    await l(".cm-searchMatch-selected").waitFor();
    assert.equal(await l(".cm-searchMatch").count(),2);
    await shot("light-search");
    assert.deepEqual(await faint(page),[],"the editor while it searches");
    await set("dark");
    await shot("dark-search");
    await set("light");
    // Beside each other, not one below the other.
    const rows = await l(".cm-search .cm-button").evaluateAll(all => all.map(b => [b.textContent,b.offsetTop]));
    assert.deepEqual(rows.map(([name]) => name),["다음","이전","모두 선택","바꾸기","모두 바꾸기"]);
    assert.equal(new Set(rows.map(([,top]) => top)).size,2,"two rows of buttons: " + rows.join(" "));
    await page.keyboard.press("Escape");
    // Changed here and on the disk.
    await l(".cm-content").click();
    await page.keyboard.type("x");
    const save = l(".file-bar [data-action=save]");
    // Tab writes into the text, so the button is reached from the other side.
    await l('.dv-default-tab[data-tab="editor"]').click();
    await tabTo(save);
    await visible("ring of save",save,"ring");
    writeFileSync(join(root,"login.ts"),"// anders\n");
    await l(".file-status [data-action=reread]").waitFor({timeout:12000});
    await visible("button in the file status",l(".file-status [data-action=reread]"),"edge");
    await l(".file-status [data-action=reread]").click();

    const watcher = await t.page(context,server.url,{search:"app"});
    await t.show(watcher,(await t.sessions(watcher))[0].id);
    await watcher.locator(center + " [data-action=claim]").click();
    await watcher.locator(center + " .stage[data-owner=true]").waitFor();
    await l('.dv-default-tab[data-tab="session"]').click();
    await visible("button in the terminal note",l(center + " .note [data-action=claim]"),"edge");
    await watcher.locator(center + " .xterm-helper-textarea").focus();
    await t.line(watcher,"exit");
    // What the user has done with goes to the earlier sessions. It has no mark there.
    await t.past(watcher);
    assert.equal(await watcher.locator("body>aside .session .dot.ended").first().evaluate(e => getComputedStyle(e).backgroundColor),"rgba(0, 0, 0, 0)");
    await watcher.close();
    console.log("PASS edges, rings and dots:",measured.join(", "));

    // A plugin page follows and keeps what was typed into it.
    await turnOn(server.api,kit);
    await l('#more [data-plugin="plugin:kit/board"]').first().waitFor({state:"attached"});
    await t.tool(page,"plugin:kit/board");
    // An emulated system would also win over the scheme that a frame gets from its place.
    await page.emulateMedia({colorScheme:null});
    const frame = viewIn(page,'[data-panel="plugin:kit/board"]'), words2 = () => frame.locator("#out").evaluate(e => getComputedStyle(e).color);
    await frame.locator("#typed").fill("그대로");
    assert(!light(await words2()),"dark text on the light page");
    await set("dark");
    await t.until(async () => light(await words2()),"the frame follows");
    assert.equal(await valueOf(frame.locator("#typed")),"그대로");
    await shot("dark-plugin");
    await set("light");
    console.log("PASS a plugin page follows without loading anew");

    // Every page, tool and section, in both themes: measured, and as pictures.
    // A rule that asks, so the pages have something to show.
    const [{id:project}] = (await server.api("projectList")).projects;
    const steps = [{id:"ask",type:"ask",input:{question:"배포할까요?",choices:[{id:"yes",label:"예"},{id:"no",label:"아니요"}]}}];
    const rule = await server.api("automationCreate",{requestId:randomUUID(),name:"배포 확인",project,
        draft:{trigger:{type:"manual",settings:{}},limit:1,steps}});
    await server.api("automationActivate",{rule:rule.id,revision:rule.revision});
    await server.api("automationStart",{rule:rule.id,requestId:randomUUID()});
    const seen = [];
    const lookAt = async (name, width) => {
        await t.delay(400);
        assert.deepEqual(await faint(page),[],`${name} at ${width} px`);
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),`${name}: nothing beside the page at ${width} px`);
        for (const value of ["light","dark"]) {
            await set(value);
            await shot(`${value}-${name}-${width}`);
        }
        await set("light");
        seen.push(name + " " + width);
    };
    const hash = async value => {
        await page.goto(server.url + "#" + value);
        await page.reload();
        await l(".dot").first().waitFor({state:"attached"});
    };
    const place = page.url().split("#")[1];
    for (const width of [1440,390]) {
        await page.setViewportSize({width,height:width > 400 ? 900 : 844});
        await hash(place);
        await l(center + " .stage").waitFor();
        await lookAt("session",width);
        for (const tool of ["git","files","terminal","repositories","messages"]) {
            await t.tool(page,tool);
            await l(`[data-panel="${tool}"] .panel-body`).waitFor();
            if (tool === "git") await panel.locator(".git-row .file").first().waitFor();
            await lookAt(tool,width);
        }
        for (const name of ["inbox","dashboard","graph","automation","settings-file","settings"]) {
            await hash("v/" + name);
            await l(".page:not([hidden]) .panel-body").first().waitFor();
            await lookAt(name,width);
            if (name !== "automation") continue;
            await l(".auto-rule").first().click();
            await l(".auto-flow").waitFor();
            await lookAt("automation-blocks",width);
            await l(".auto-main").getByRole("button",{name:"고급"}).click();
            await l(".auto-main").getByLabel("동시 실행").waitFor();
            await lookAt("automation-rule",width);
        }
        for (const id of await l(".sections button").evaluateAll(all => all.map(b => b.dataset.section))) {
            await section(page,id);
            await l(".section-panel:not([hidden]) .panel-body").waitFor();
            await lookAt("settings-" + id,width);
        }
    }
    console.log("PASS every page is readable in both themes:",seen.join(", "));

    // A quiet box of the session relations is still a box: a click anywhere inside of it counts. The relations are a stand-in.
    await page.setViewportSize({width:1440,height:900});
    const [ended] = (await server.api("sessionList",{project})).sessions, made = (id, title) => ({...ended,id,title,project,state:"running",completed:false,external:false});
    const relations = {checkouts:[],edges:[{kind:"created",from:ended.id,to:"child"}],
        sessions:[{...made(ended.id,"끝난 부모"),state:"exited"},made("child","자식"),made("other","다른 세션")]};
    await page.route("**/api",route => {
        const asked = route.request().postDataJSON();
        return asked?.action === "dashboardQuery" && asked.query === "graph" ? route.fulfill({json:relations}) : route.fallback();
    });
    const node = id => l(`.graph-canvas:visible .node[data-id="${id}"]`);
    /** Beside the text and the dot, away from the edge. With the mouse, which hits what a user would hit. */
    const inside = async id => {
        await node(id).scrollIntoViewIfNeeded();
        const {x,y,width,height} = await node(id).locator("rect").boundingBox();
        return [x + width - 12,y + height - 6];
    };
    const chosen = () => l(".graph-canvas:visible .node.selected").evaluateAll(all => all.map(n => n.dataset.id));
    const opened = () => l(center + " .stage").waitFor();
    for (const value of ["light","dark"]) {
        await hash("v/graph");
        await set(value);
        await node(ended.id).waitFor();
        assert.match(await node(ended.id).getAttribute("class"),/faint/);
        for (const id of [ended.id,"other","child"]) {
            await page.mouse.click(...await inside(id));
            assert.deepEqual(await chosen(),[id],`one click chooses ${id} in the ${value} theme`);
        }
        await page.mouse.click(...await inside("other"));
        await page.mouse.dblclick(...await inside(ended.id));
        await opened();
        await hash("v/dashboard");
        await node(ended.id).waitFor();
        await page.mouse.click(...await inside(ended.id));
        await opened();
    }
    await page.unroute("**/api");
    console.log("PASS quiet boxes of the session relations take clicks, on their page and in the dashboard");
    await context.close();
    await server.end("SIGTERM");
});
