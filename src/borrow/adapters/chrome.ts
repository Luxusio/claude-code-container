import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, openSync, closeSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { probeDeviceRuntimeProcessLiveness } from "@ccc/device-lab/device-lab-process-identity.js";
import { featureDirectory } from "../../feature-directory.js";
import { ServerError } from "../../server/adapters/errors.js";
import type { May, Running } from "../ports/index.js";
import { lead, within } from "./browser.js";

/** Chrome first, because most sites are made for it. Every Windows has Edge. */
function candidates(): string[] {
    if (process.platform === "win32") return ["Google\\Chrome\\Application\\chrome.exe","Microsoft\\Edge\\Application\\msedge.exe"].flatMap(file =>
        [process.env.PROGRAMFILES,process.env["PROGRAMFILES(X86)"],process.env.LOCALAPPDATA].flatMap(root => root ? [join(root,file)] : []));
    if (process.platform === "darwin") return ["Google Chrome","Microsoft Edge","Chromium"].flatMap(name => ["/Applications",join(homedir(),"Applications")].map(root => join(root,name + ".app","Contents","MacOS",name)));
    return ["google-chrome","google-chrome-stable","chromium","chromium-browser","microsoft-edge"].flatMap(name => (process.env.PATH ?? "").split(delimiter).filter(Boolean).map(root => join(root,name)));
}
export function program() {
    const found = candidates().find(existsSync);
    if (!found) throw new ServerError("browser-missing","No Chrome or Edge was found on this computer.");
    return found;
}
const folder = (id: string) => join(featureDirectory("borrow"),"browsers",id);
const hasScreen = () => process.platform !== "linux" || !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
/** Sites that forget the user with the window stay signed in, as in a browser that opens where it was left. */
const kept = ["--restore-last-session","--no-first-run","--no-default-browser-check"];

/** With which words a process was started. Undefined if nobody tells. */
function startOf(pid: number) {
    try { return process.platform === "linux" ? readFileSync("/proc/" + pid + "/cmdline","utf8") : execFileSync("/bin/ps",["-ww","-o","command=","-p",String(pid)],{encoding:"utf8",timeout:5000}); } catch { return undefined; }
}
/** Chrome holds its folder while it runs, whoever started it. */
function isHeld(id: string) {
    const root = folder(id);
    if (process.platform === "win32") {
        const file = join(root,"lockfile");
        if (!existsSync(file)) return false;
        try { closeSync(openSync(file,"r+")); return false; } catch { return existsSync(file); }
    }
    // A link to `<computer>-<process>`. One of a process that is gone is only a leftover.
    let owner: string;
    try { owner = readlinkSync(join(root,"SingletonLock")); } catch { return false; }
    const pid = Number(owner.slice(owner.lastIndexOf("-") + 1));
    // Another program can have the number by now, as after a restart of the computer. Chrome was given the folder at its start.
    return probeDeviceRuntimeProcessLiveness(pid) !== "exited" && startOf(pid)?.includes(id) !== false;
}

const startMs = 30_000;
/** Such as an unpacked Chromium that the system denies its sandbox. CCC never starts one without it. */
const notStarted = () => new ServerError("browser-start","It ended by itself, or the system did not let it start. Ask the user to install Chrome from its package.");
/** Runs a Chrome that only this process can lead: through a pipe, not through an address that others could reach. */
async function launch(id: string, headless: boolean) {
    const {chromium} = await import("playwright-core"), executablePath = program();
    return chromium.launchPersistentContext(folder(id),{executablePath,headless,acceptDownloads:false,viewport:headless ? {width:1280,height:800} : null,
        // Chrome refuses its sandbox to root.
        chromiumSandbox:process.getuid?.() !== 0,
        // The same way to keep secrets as in the window for signing in. Otherwise the sign-in cannot be read.
        ignoreDefaultArgs:["--password-store=basic","--use-mock-keychain"],args:kept,
        handleSIGHUP:false,handleSIGINT:false,handleSIGTERM:false,timeout:startMs}).catch(() => { throw notStarted(); });
}
/** Many sites want to be forgotten with the window. Chrome does that when its last window is closed, unless it is set to go on where it was left.
 *  Only Chrome itself can write this setting, so its own page for settings does it, once per folder. */
async function prepare(id: string) {
    const done = join(folder(id),"ccc-prepared-2");
    if (existsSync(done)) return;
    const context = await launch(id,true);
    try {
        const page = await context.newPage();
        await page.goto("chrome://settings/onStartup",{timeout:15_000});
        await page.evaluate(async () => {
            const settings = (globalThis as unknown as {chrome: {settingsPrivate: {setPref(key: string, value: unknown): Promise<unknown>}}}).chrome.settingsPrivate;
            await settings.setPref("session.restore_on_startup",1);
            // Its warning about a password lies over the page and takes every press.
            await settings.setPref("profile.password_manager_leak_detection",false);
        });
        writeFileSync(done,"");
    } catch {
        // The sign-in works without it too, only not for sites that want to be forgotten. The next sign-in tries again.
    } finally { await context.close(); }
    // Only that page was open. The window for signing in would show it again.
    // Newer ones keep it twice.
    for (const name of ["Sessions","Sessions_Encrypted"]) rmSync(join(folder(id),"Default",name),{recursive:true,force:true});
}
const signingIn = new Map<string,ChildProcess>();
/** The browsers that the user has signed in to, each with a folder of its own. */
export const chrome = {
    /** Chrome takes the folder a moment after its start. */
    inUse:async (id: string) => signingIn.has(id) || isHeld(id),
    /** An ordinary window that CCC cannot look into, because sites refuse a sign-in in a window that a program leads. */
    async signIn(id: string, address: string, closed: () => void) {
        if (!hasScreen()) throw new ServerError("no-display","This computer has no screen on which a window could open.");
        await prepare(id);
        const child = spawn(program(),["--user-data-dir=" + folder(id),...kept,address],{stdio:"ignore"});
        const own = !signingIn.has(id);
        let isGone = false;
        if (own) signingIn.set(id,child);
        await new Promise<void>((done,failed) => {
            child.once("error",() => { signingIn.delete(id); failed(new ServerError("browser-missing","The browser could not be started.")); });
            child.once("spawn",() => { done(); });
            child.once("exit",() => { isGone = true; if (signingIn.get(id) === child) signingIn.delete(id); closed(); });
        });
        // It takes its folder once it runs. One that ends before that opened no window.
        const until = Date.now() + startMs;
        while (!isGone && !isHeld(id) && Date.now() < until) await new Promise(done => { setTimeout(done,100); });
        if (isGone && !isHeld(id)) throw notStarted();
    },
    /** Closes the window as the user would, so that Chrome writes down who is signed in. */
    async finish(id: string) {
        const child = signingIn.get(id);
        if (!child?.pid) {
            // One that was opened before CCC was restarted. Only the user can say what else is in it.
            if (isHeld(id)) throw new ServerError("window-open","The window is still open.");
            return;
        }
        const gone = new Promise<void>(done => { child.once("exit",() => { done(); }); });
        if (process.platform === "win32") execFile("taskkill",["/PID",String(child.pid)],{windowsHide:true},() => undefined);
        else child.kill("SIGTERM");
        await Promise.race([gone,new Promise(done => { setTimeout(done,10_000).unref(); })]);
        if (isHeld(id)) throw new ServerError("window-open","The window is still open.");
    },
    async start(id: string, may: May, gone: () => void): Promise<Running> {
        const context = await launch(id,!hasScreen());
        // What was open before is loaded again otherwise, and could be taken for something that the agent did.
        try {
            await within((async () => {
                const own = await context.newPage();
                await Promise.all(context.pages().filter(p => p !== own).map(p => p.close().catch(() => undefined)));
            })(),startMs,"It does not answer.");
        } catch (error) {
            void context.close().catch(() => undefined);
            throw error;
        }
        context.on("close",gone);
        return lead(context,may,() => context.close());
    },
    remove(id: string) {
        if (isHeld(id)) throw new ServerError("window-open","The window is still open.");
        rmSync(folder(id),{recursive:true,force:true,maxRetries:5});
    },
};
export type Chrome = typeof chrome;
