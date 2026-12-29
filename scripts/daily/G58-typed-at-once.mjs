// G58: what is typed the moment a new shell opens, with and without a click first, while another session was on the screen. Where does every key go?
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { delay, task, until } from "./kit.mjs";
process.env.PW ||= join(process.env.DAILY_TOOLS,"node_modules/playwright-core");
const {newSession,sessions,show} = createRequire(import.meta.url)("../real-tests/page-moves.cjs");
await task("G58","새 셸에 바로 치기",async t => {
    const project = t.folder("가게 shop",{git:true}); t.settleClaude(project); for (const f of [".zshrc",".bashrc"]) writeFileSync(join(t.home,f),"# mine\n");
    if (process.platform === "linux") t.env.LANG = "C.UTF-8";
    const server = await t.serve(project), {open} = await t.browser(), page = await open(server.url), {choose} = createRequire(import.meta.url)("../real-tests/web-support.cjs"), sent = [];
    page.on("request",r => { const b = r.postData() ?? ""; if (/"action":"sessionInput"/.test(b)) { const {id,data} = JSON.parse(b); sent.push([id.slice(0,4),data]); } });
    const table = {}; let n = 0;
    await t.session(page,"가게 shop","claude"); await page.locator(".term").getByLabel("세션에 할 말").waitFor(); const talk = new URL(page.url()).hash.split("/")[2];
    for (const before of ["claude talk","ended shell","home"]) for (const click of ["no click","click as G4"]) for (const wait of [0,50,150,400]) for (let i = 0; i < Number(process.env.DAILY_TIMES ?? 4); i++) {
        if (before === "claude talk") { await show(page,talk); await page.locator(".term").getByLabel("세션에 할 말").waitFor(); }
        if (before === "home") await page.getByText("홈",{exact:true}).first().click();
        await delay(700); sent.length = 0; n++;
        await newSession(page,"가게 shop"); await choose(page,{runtime:"shell",environment:"local"});
        await page.evaluate(() => { const w = window, from = performance.now(); w.trace = []; let last = ""; const at = () => Math.round(performance.now() - from); addEventListener("submit",() => w.trace.push([at(),"submit"]),{capture:true,once:true}); addEventListener("keydown",e => { if (w.trace.length < 60) w.trace.push([at(),"key " + e.key + " on " + document.activeElement?.tagName]); },true);
            const look = () => { const now = [document.querySelector("dialog[open]") ? "dialog" : "", document.activeElement?.className || document.activeElement?.tagName, document.activeElement?.closest?.(".term-screen,.session-talk,.threads") ? "in" : "", location.hash.slice(-6)].join("|"); if (now !== last) { last = now; w.trace.push([at(),now]); } if (at() < 9000) requestAnimationFrame(look); }; look(); });
        await page.locator("dialog[open] button[type=submit]").click(); await page.locator("dialog[open]").waitFor({state:"detached"});
        if (wait) await delay(wait);
        if (click !== "no click") await page.locator(".term-screen:not([hidden])").last().click({timeout:3000}).catch(() => { console.log("   the click held on to an old one"); });
        await page.keyboard.type(`echo n${n} >> typed.txt`); await page.keyboard.press("Enter");
        const file = join(project,"typed.txt"), fine = await until(() => existsSync(file) && readFileSync(file,"utf8").split("\n").includes("n" + n),"typed",4000).catch(() => false), key = `${before}, ${click}, ${wait} ms`;
        table[key] ??= [0,0]; table[key][0] += fine ? 1 : 0; table[key][1]++;
        if (!fine) { const now = new URL(page.url()).hash.split("/")[2]?.slice(0,4), draft = await page.getByLabel("세션에 할 말").evaluateAll(all => all.map(a => a.value).filter(Boolean)); console.log(`LOST ${key}: shell ${now}, sent ${JSON.stringify(sent)}, fields ${JSON.stringify(draft)}\n   trace ${JSON.stringify((await page.evaluate(() => window.trace)).slice(0,24))}\n   screen ${JSON.stringify((await t.screen(page)).trim().slice(0,300))}`); }
        const shell = page.locator('[data-panel="session"] .term-screen:not([hidden]) textarea'); await shell.focus().catch(() => undefined); await page.keyboard.press("Control+c"); await page.keyboard.type("exit"); await page.keyboard.press("Enter");
        await until(async () => (await sessions(page)).filter(s => s.refs.runtime === "shell" && s.state === "running").length === 0,"the shell ended",8000).catch(e => console.log("   " + e.message));
    }
    console.log("TABLE " + JSON.stringify(table,null,1));
    await server.stop();
});
