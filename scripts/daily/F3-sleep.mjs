// F3: the computer sleeps for a while and the network goes away, while the user goes on typing. Everything said arrives once.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { seen } from "../real-tests/fixtures/claude-model.mjs";
import { delay, task, until, windows } from "./kit.mjs";

/** Holds or releases the programs, as a sleep does: they keep everything and notice only that time has passed. */
function hold(pids, on) {
    if (!windows) { for (const pid of pids) try { process.kill(pid,on ? "SIGSTOP" : "SIGCONT"); } catch { /* ended */ } return; }
    execFileSync("powershell.exe",["-NoProfile","-Command",`Add-Type -Namespace N -Name P -MemberDefinition '[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr h); [DllImport("ntdll.dll")] public static extern int NtResumeProcess(IntPtr h);'; foreach ($i in ${pids.join(",")}) { $p = Get-Process -Id $i -ErrorAction SilentlyContinue; if ($p) { [void][N.P]::${on ? "NtSuspendProcess" : "NtResumeProcess"}($p.Handle) } }`],{windowsHide:true});
}
await task("F3","절전과 네트워크 끊김",async t => {
    const project = t.folder("가게 shop",{git:true});
    t.settleClaude(project);
    const server = await t.serve(project), {context,open} = await t.browser(), page = await open(server.url);
    const field = page.locator(".term").getByLabel("세션에 할 말"), log = page.getByRole("log",{name:"대화"}), banner = page.getByText(/연결 끊김|다시 연결하는 중/).first();
    const type = async text => { await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    const once = async text => {
        await log.getByText("답: " + text,{exact:true}).waitFor({timeout:30000}); await delay(3000);
        assert.equal(await log.locator(".talk-bubble").getByText(text,{exact:true}).count(),1,"it stands there once: " + text);
        assert.equal(seen.filter(s => s.text.split("\n").at(-1) === text).length,1,"Claude got it once: " + text);
    };
    /** Everything of CCC sleeps for so long. `then`: what the user does meanwhile. For that the window of the app stays awake. */
    async function sleep(ms, then) {
        const pids = t.running().filter(r => !then || !r.command.includes("--user-data-dir")).map(r => r.pid), end = Date.now() + ms;
        hold(pids,true);
        try { await then?.(); await delay(Math.max(0,end - Date.now())); } finally { hold(pids,false); }
    }
    await t.step("a talk",async () => { await t.session(page,"가게 shop","claude"); await field.waitFor(); await type("처음 말"); await once("처음 말"); });
    await t.also("what is said while everything sleeps arrives once",async () => {
        await sleep(20000,async () => { await type("자는 동안 한 말"); await delay(1000); await t.picture(page,"asleep"); await delay(12000); await t.picture(page,"asleep longer"); });
        const woke = Date.now(); await once("자는 동안 한 말"); t.note("answered " + (Date.now() - woke) + " ms after waking"); await t.picture(page,"awake");
    });
    await t.also("a sleep in the middle of work",async () => { await type("오래 걸리는 일"); await delay(2500); await sleep(45000); await once("오래 걸리는 일"); });
    await t.also("without a connection the words are kept, and arrive once afterwards",async () => {
        await context.setOffline(true); await banner.waitFor({timeout:15000}); await t.picture(page,"offline");
        await type("끊긴 동안 한 말"); await delay(1500); await t.picture(page,"offline said");
        await context.setOffline(false); await banner.waitFor({state:"hidden",timeout:15000}); await delay(1500); await t.picture(page,"online");
        const again = page.getByRole("button",{name:/다시 보내기|다시 시도/}).first(); if (await again.isVisible()) await again.click();
        await once("끊긴 동안 한 말");
    });
    await t.also("the connection goes right after sending",async () => {
        await type("보내자마자 끊김"); await context.setOffline(true); await delay(4000); await t.picture(page,"cut"); await context.setOffline(false); await delay(3000); await t.picture(page,"cut over");
        const again = page.getByRole("button",{name:/다시 보내기|다시 시도/}).first(); if (await again.isVisible()) await again.click();
        await once("보내자마자 끊김");
    });
    await t.also("a shell takes what was typed while everything slept, once",async () => {
        await t.session(page,"가게 shop","shell"); await t.sees(page,t.windows ? "shop>" : /[$%] *$/m); const screen = page.locator('[data-panel="session"] .term-screen:not([hidden])'); await screen.click(); await delay(500);
        await sleep(12000,async () => { await page.keyboard.type("echo one >> typed.txt"); await page.keyboard.press("Enter"); await delay(8000); await t.picture(page,"shell asleep"); });
        await until(() => existsSync(join(project,"typed.txt")),"the command runs",10000); await delay(2000); await t.picture(page,"shell awake");
        assert.equal(readFileSync(join(project,"typed.txt"),"utf8").trim(),"one");
    });
});
