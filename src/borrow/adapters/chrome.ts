import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, openSync, closeSync, readlinkSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { probeDeviceRuntimeProcessLiveness } from "@ccc/device-lab/device-lab-process-identity.js";
import { featureDirectory } from "../../feature-directory.js";
import { ServerError } from "../../server/adapters/errors.js";
import type { May, Running } from "../ports/index.js";
import { lead } from "./browser.js";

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
    return probeDeviceRuntimeProcessLiveness(Number(owner.slice(owner.lastIndexOf("-") + 1))) !== "exited";
}

const signingIn = new Map<string,ChildProcess>();
/** The browsers that the user has signed in to, each with a folder of its own. */
export const chrome = {
    /** Chrome takes the folder a moment after its start. */
    inUse:async (id: string) => signingIn.has(id) || isHeld(id),
    /** An ordinary window that CCC cannot look into, because sites refuse a sign-in in a window that a program leads. */
    signIn(id: string, address: string, closed: () => void) {
        if (!hasScreen()) throw new ServerError("no-display","This computer has no screen on which a window could open.");
        const child = spawn(program(),["--user-data-dir=" + folder(id),...kept,address],{stdio:"ignore"});
        const own = !signingIn.has(id);
        if (own) signingIn.set(id,child);
        return new Promise<void>((done,failed) => {
            child.once("error",() => { signingIn.delete(id); failed(new ServerError("browser-missing","The browser could not be started.")); });
            child.once("spawn",() => { done(); });
            child.once("exit",() => { if (signingIn.get(id) === child) signingIn.delete(id); closed(); });
        });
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
    /** A window that only this process can lead: through a pipe, not through an address that others could reach. */
    async start(id: string, may: May, gone: () => void): Promise<Running> {
        const {chromium} = await import("playwright-core"), headless = !hasScreen();
        const context = await chromium.launchPersistentContext(folder(id),{executablePath:program(),headless,acceptDownloads:false,viewport:headless ? {width:1280,height:800} : null,
            // Chrome refuses its sandbox to root.
            chromiumSandbox:process.getuid?.() !== 0,
            // The same way to keep secrets as in the window for signing in. Otherwise the sign-in cannot be read.
            ignoreDefaultArgs:["--password-store=basic","--use-mock-keychain"],args:kept,
            handleSIGHUP:false,handleSIGINT:false,handleSIGTERM:false,timeout:30_000});
        context.on("close",gone);
        // What was open before is loaded again otherwise, and could be taken for something that the agent did.
        const own = await context.newPage();
        await Promise.all(context.pages().filter(p => p !== own).map(p => p.close().catch(() => undefined)));
        return lead(context,may,() => context.close());
    },
    remove(id: string) {
        if (isHeld(id)) throw new ServerError("window-open","The window is still open.");
        rmSync(folder(id),{recursive:true,force:true,maxRetries:5});
    },
};
export type Chrome = typeof chrome;
