// The file list follows what a shell or another program does in the folder, without losing what the user opened there.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/web-files.cjs
const assert = require("node:assert/strict");
const { mkdirSync, rmSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox } = require("./web-support.cjs");

sandbox(async t => {
    const one = t.folder("one"), write = name => writeFileSync(join(one,name),name);
    for (const folder of ["deep","deep/er","shut"]) mkdirSync(join(one,folder));
    for (const name of ["a.txt","b.txt","deep/x.txt","deep/er/y.txt"]) write(name);
    const server = await t.serve(one), {browser} = await t.browser();
    const page = await t.page(await browser.newContext({viewport:{width:1360,height:860}}),server.url);
    await t.start(page,"one");
    await page.locator('[data-tool="files"]').click();
    const list = page.locator('[data-panel="files"] .file-list'), at = path => list.locator(`[data-path="${path}"]`);
    const shown = () => list.locator("[data-path]:visible").evaluateAll(all => all.map(b => b.dataset.path));
    const becomes = async wanted => { try { await t.until(async () => JSON.stringify(await shown()) === JSON.stringify(wanted),"list"); } catch { assert.deepEqual(await shown(),wanted); } };
    await becomes(["deep","shut","a.txt","b.txt"]);
    await at("deep").click();
    await at("deep/er").click();
    await becomes(["deep","deep/er","deep/er/y.txt","deep/x.txt","shut","a.txt","b.txt"]);
    await at("deep/x.txt").focus();
    write("new.txt"); write("deep/er/z.txt"); rmSync(join(one,"b.txt")); mkdirSync(join(one,"deep/more"));
    await becomes(["deep","deep/er","deep/er/y.txt","deep/er/z.txt","deep/more","deep/x.txt","shut","a.txt","new.txt"]);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.path),"deep/x.txt","the focus stays on its file");
    // An open folder disappears.
    rmSync(join(one,"deep/er"),{recursive:true});
    await becomes(["deep","deep/more","deep/x.txt","shut","a.txt","new.txt"]);
    assert.equal(await page.locator('[data-panel="files"] [role=status]').textContent(),"");
    // While it is hidden nobody asks. It is current as soon as it is shown again.
    await page.locator('[data-tool="git"]').click();
    await t.delay(300);
    const asked = page.calls.filter(c => c === "fileList").length;
    write("c.txt");
    await t.delay(5000);
    assert.equal(page.calls.filter(c => c === "fileList").length,asked);
    await page.locator('[data-tool="files"]').click();
    await t.until(async () => (await shown()).includes("c.txt"),"the list after the return",2000);
    await at("c.txt").click();
    await page.locator('[data-panel="editor"]').getByText("c.txt").first().waitFor();
    console.log("PASS the file list follows changes of other programs and keeps open folders and the focus");

    // A long list stays where the user scrolled to while the focus is on a row in it.
    for (let n = 10; n < 100; n++) write(`long-${n}`);
    await t.until(async () => (await shown()).includes("long-99"),"the long list");
    const top = path => at(path).evaluate(b => b.getBoundingClientRect().top);
    await list.hover();
    await page.mouse.wheel(0,900);
    await t.until(() => list.evaluate(l => l.scrollTop > 800),"the scrolled list");
    const row = await list.evaluate(l => { const {top,height} = l.getBoundingClientRect(); return document.elementFromPoint(l.getBoundingClientRect().left + 40,top + height / 2).closest("[data-path]").dataset.path; });
    await at(row).focus();
    const place = await top(row);
    write("zz-made-later"); write("aa-made-later");
    await t.until(async () => (await shown()).includes("aa-made-later"),"the created files");
    assert(Math.abs(await top(row) - place) < 2,"the focused row stays where it was");
    rmSync(join(one,"long-10"));
    await t.until(async () => !(await shown()).includes("long-10"),"the removed file");
    assert(Math.abs(await top(row) - place) < 2,"the focused row stays where it was");
    assert.equal(await page.evaluate(() => document.activeElement.dataset.path),row);
    console.log("PASS the file list keeps its place while files appear and disappear");
});
