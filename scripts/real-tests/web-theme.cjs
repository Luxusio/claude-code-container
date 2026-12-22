// The light and the dark theme in the real page of a built server: before the first paint, after a change without a
// reload (terminal, editor, diff, history, an extension page), in another tab, and panels that stay dark until they are moved.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/web-theme.cjs [picture folder]
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, center } = require("./web-support.cjs");

const pictures = process.argv[2];
sandbox(async t => {
    const root = t.folder("app"), kit = t.folder("kit"), env = {HOME:t.home,PATH:"/usr/bin:/bin",GIT_CONFIG_NOSYSTEM:"1"};
    const git = (...args) => execFileSync("/usr/bin/git",args,{cwd:root,env,stdio:["ignore","pipe","pipe"]});
    writeFileSync(join(t.home,".gitconfig"),"[user]\n\tname = 김 개발\n\temail = dev@example.org\n[init]\n\tdefaultBranch = main\n");
    const code = "// 설명\nexport function login(name: string) {\n    const count = 3;\n    return name + \"님\" + count;\n}\n";
    git("init","-q");
    for (const [name,text] of [["login.ts",code],["notes.md","# 메모\n"]]) writeFileSync(join(root,name),text);
    git("add","."); git("commit","-qm","처음 버전"); git("tag","v1.0");
    git("switch","-qc","feature"); writeFileSync(join(root,"a"),"1\n"); git("add","."); git("commit","-qm","가지"); git("switch","-q","main");
    writeFileSync(join(root,"b"),"1\n"); git("add","."); git("commit","-qm","본류"); git("merge","-q","--no-ff","-m","병합","feature");
    writeFileSync(join(root,"login.ts"),code.replace("count = 3","count = 4"));
    writeFileSync(join(kit,"ccc-extension.json"),JSON.stringify({manifest:1,id:"test.kit",name:"Kit",version:"1.0.0",sdk:"1.0",main:"main.mjs",capabilities:["panels"],permissions:[]}));
    writeFileSync(join(kit,"main.mjs"),"export function activate(c) { c.register(\"panels\",{id:\"board\",title:\"Kit 화면\",place:\"right\",page:\"board.html\"}); }");
    writeFileSync(join(kit,"board.html"),"<!doctype html><p id=out>확장 화면</p><input id=typed>");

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
    const page = await t.page(context,server.url), l = s => page.locator(s);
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
    await panel.locator(".git-row .name",{hasText:"login.ts"}).first().click();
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
        const drawn = await t.until(async () => { const all = await words(); return all.length >= 4 && all.every(w => w[2] === bright) && all; },"terminal is " + (bright ? "light" : "dark"));
        for (const [word,contrast] of drawn) assert(contrast >= 4.45,`${word} in the terminal: ${contrast.toFixed(2)}`);
    };
    await readable(true);
    await shot("light-terminal");

    // The setting: this browser, at once, in every tab.
    const second = await t.page(context,server.url), theme = p => p.evaluate(() => document.documentElement.dataset.theme);
    await second.locator("#settings").click();
    const choice = second.locator("select[name=theme]");
    assert.equal(await choice.inputValue(),"system");
    await choice.selectOption("dark");
    assert.equal(await theme(second),"dark");
    await t.until(async () => await theme(page) === "dark","the other tab follows");
    await readable(false);
    await shot("dark-terminal");
    await second.reload();
    await second.locator(".dot.running").first().waitFor();
    assert.deepEqual([await second.evaluate(() => window.firstTheme),await theme(second)],["dark","dark"],"kept, and set before the first paint although the system is light");
    await second.locator("#settings").click();
    await choice.selectOption("light");
    await second.emulateMedia({colorScheme:"dark"});
    assert.equal(await theme(second),"light","the choice wins over the system");
    await t.until(async () => await theme(page) === "light","the other tab follows again");
    await second.close();
    console.log("PASS the setting is kept for this browser, reaches other tabs and recolors a running terminal");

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

    // An extension page follows and keeps what was typed into it.
    await server.api("extensionConnect",{path:kit});
    const {extensions:[e]} = await server.api("extensionList");
    if (e.waiting) await server.api("extensionApprove",{extension:e.id,revision:e.waiting.revision,permissions:e.waiting.permissions});
    await page.getByRole("button",{name:"Extension 화면"}).click();
    await l('#extra [data-extension="test.kit/board"]').click();
    // An emulated system would also win over the scheme that a frame gets from its place.
    await page.emulateMedia({colorScheme:null});
    const frame = page.frameLocator('[data-panel="test.kit/board"] iframe'), words2 = () => frame.locator("#out").evaluate(e => getComputedStyle(e).color);
    await frame.locator("#typed").fill("그대로");
    assert(!light(await words2()),"dark text on the light page");
    await set("dark");
    await t.until(async () => light(await words2()),"the frame follows");
    assert.equal(await frame.locator("#typed").inputValue(),"그대로");
    await shot("dark-extension");
    await set("light");
    console.log("PASS an extension page follows without loading anew");

    // Panels that were not moved yet are dark inside of the light page, with light text.
    const seen = [];
    for (const [open,name] of [["[data-page=dashboard]","dashboard"],["[data-page=graph]","graph"],["[data-page=automation]","automation"],["[data-page=inbox]","inbox"]]) {
        await l("body>aside").getByRole("button",{name:{dashboard:"대시보드",graph:"Graph",automation:"자동화",inbox:"Inbox"}[name]}).first().click();
        await l(`.page${open}:not([hidden]) .panel-body`).waitFor();
        const stays = await l(`.page${open}`).evaluate(e => e.classList.contains("theme-dark"));
        assert.equal(light(await style(`.page${open}`,"color")),stays,name + ": text fits its ground");
        seen.push(name + (stays ? " dark" : " light"));
        await t.delay(400);
        await shot("light-page-" + name);
    }
    await l("#settings").click();
    await l(".sections button").first().waitFor();
    for (const id of await l(".sections button").evaluateAll(all => all.map(b => b.dataset.section))) {
        await l(`.sections [data-section="${id}"]`).click();
        await l(".section-panel:not([hidden]) .panel-body").waitFor();
        await t.delay(400);
        await shot("light-settings-" + id);
        const stays = await l(".section-panel:not([hidden])").evaluate(e => e.classList.contains("theme-dark"));
        assert.equal(light(await style(".section-panel:not([hidden])","color")),stays,id + ": text fits its ground");
        seen.push(id + (stays ? " dark" : " light"));
    }
    assert(seen.length > 10,"all pages and sections were seen");
    for (const width of [700,390]) {
        await page.setViewportSize({width,height:844});
        await l(".sections [data-section=general]").click();
        await l("select[name=theme]").waitFor();
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),"nothing beside the page at " + width);
        for (const value of ["light","dark"]) {
            await set(value);
            await shot(value + "-settings-" + width);
        }
        await set("light");
    }
    console.log("PASS every page is readable in the light theme:",seen.join(", "));
    await context.close();
    await server.end("SIGTERM");
});
