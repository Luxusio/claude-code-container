// The desktop app on Linux, as far as it goes there: Electron with the code of desktop/, and CCC as its installation. Nobody gets such an app,
// but its window, its server and what it does at the end are the real ones. DAILY_APP: its folder, made by scripts/daily/app-for-linux.mjs.
import { createRequire } from "node:module";
import { join } from "node:path";
import { alive, until } from "./kit.mjs";

const { _electron } = createRequire(join(process.env.DAILY_TOOLS,"package.json"))("playwright-core");
/** Opens it like a double click. `page`: what its window shows. */
export async function openApp(t) {
    const app = await _electron.launch({executablePath:join(process.env.DAILY_APP,"electron"),args:["--no-sandbox","--user-data-dir=" + join(t.home,"app")],env:{...t.env,DISPLAY:process.env.DISPLAY,CCC_DESKTOP_UNSEEN:"1"},timeout:60000});
    const page = await app.firstWindow(), pid = app.process().pid;
    page.setDefaultTimeout(20000);
    t.pages.add(page);
    page.on("pageerror",error => t.problems.push(error.stack));
    await page.waitForURL(/^http:\/\/127/,{timeout:60000});
    return {page,
        /** Closes the window as the user does. `answer`: the button for each question that comes. Gives the questions. */
        async close(answer = 0) {
            await app.evaluate((_,given) => { globalThis.asked = []; globalThis.answer = o => { console.log("asked: " + o.message); return given; }; },answer);
            const asked = [];
            app.on("console",m => { if (m.text().startsWith("asked: ")) asked.push(m.text().slice(7)); });
            const from = Date.now();
            await app.evaluate(({BrowserWindow}) => { setTimeout(() => BrowserWindow.getAllWindows()[0].close(),50); });
            await until(() => !alive(pid),"the app ends",15000);
            console.log("     the app ended in " + (Date.now() - from) / 1000 + " s");
            return asked;
        }};
}
