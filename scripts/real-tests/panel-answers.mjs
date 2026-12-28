// Panels whose answers come late, fail, get lost, or come after the user has turned to something else. The real panels, their host and
// the real parts in Chromium. The server is a stand-in that answers when the test says so, so every order of events can be made.
// Every part runs, also after another one failed.
//   PW=<playwright-core> BIN=<chromium> [ONLY=<a part of the names>] node scripts/real-tests/panel-answers.mjs
import { strict as assert } from "node:assert";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { openPanels } from "./support/panel-page.mjs";

const {chromium} = createRequire(import.meta.url)(process.env.PW ?? "playwright-core");
const folder = new URL("./panel-answers/",import.meta.url);
const parts = (await Promise.all(readdirSync(folder).filter(name => name.endsWith(".mjs")).sort().map(async name =>
    Object.entries((await import(new URL(name,folder).href)).parts).map(([title,run]) => ({title:name.replace(".mjs","") + ": " + title,run}))))).flat()
    .filter(({title}) => title.includes(process.env.ONLY ?? ""));
assert.ok(parts.length,"there is such a part");
const browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
let failed = 0;
try {
    const open = await openPanels(browser);
    // Each part has a page of its own, so they do not wait for each other.
    const waiting = [...parts];
    await Promise.all(Array.from({length:4},async () => {
        for (let part; (part = waiting.shift());) {
            const panel = await open();
            try {
                await part.run(panel);
                assert.deepEqual(panel.errors,[],"no error of the page");
                console.log("PASS " + part.title);
            } catch (error) {
                failed++;
                console.log("FAIL " + part.title + "\n" + (error?.stack ?? error));
                if (process.env.SHOTS) await panel.page.screenshot({path:process.env.SHOTS + "/" + part.title.replace(/[^\p{L}\d]+/gu,"-") + ".png"});
            } finally { await panel.page.close(); }
        }
    }));
} finally { await browser.close(); }
console.log(`${parts.length - failed} of ${parts.length} parts passed`);
process.exitCode = failed ? 1 : 0;
