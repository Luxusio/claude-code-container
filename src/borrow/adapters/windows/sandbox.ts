import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { freemem } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ServerError } from "../../../server/adapters/errors.js";
import { featureDirectory } from "../../../server/adapters/json-store.js";
import { Unfit, type Device } from "../../ports/index.js";
import { inside, leadWindows } from "./guest.js";

const needed = 4 * 1024 ** 3, startMs = 180_000, commandMs = 120_000;
const tools = fileURLToPath(new URL("../../../../scripts/windows-guest",import.meta.url)), home = () => join(featureDirectory("borrow"),"windows");
/** Windows puts it there with its own Sandbox, from Windows 11 24H2 on. */
const program = () => join(process.env.LOCALAPPDATA ?? "","Microsoft","WindowsApps","wsb.exe");
/** It is only a name for another program, which some calls of Node.js take for nothing. */
const isThere = () => { try { return process.platform === "win32" && readdirSync(join(program(),"..")).includes("wsb.exe"); } catch { return false; } };

const wsb = (...args: string[]) => new Promise<string>((done,failed) => {
    execFile(program(),[...args,"--raw"],{timeout:commandMs,windowsHide:true},(error,out,said) => { if (error) failed(new Unfit("Windows Sandbox did not do it: " + ((said || out).trim() || error.message).slice(0,1000))); else done(out); });
});
/** Every name of a Sandbox in what it says. */
const idsIn = (said: string) => [...new Set(said.toLowerCase().match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g) ?? [])];
const escaped = (text: string) => text.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
/** Nothing of the computer reaches it but these folders, and of them it can only change `take`. */
export function describe(folder: string) {
    const shared = (host: string, there: string, isFixed: boolean) => `<MappedFolder><HostFolder>${escaped(host)}</HostFolder><SandboxFolder>${there}</SandboxFolder><ReadOnly>${isFixed}</ReadOnly></MappedFolder>`;
    return "<Configuration><ClipboardRedirection>Disable</ClipboardRedirection><AudioInput>Disable</AudioInput><VideoInput>Disable</VideoInput><PrinterRedirection>Disable</PrinterRedirection><MemoryInMB>4096</MemoryInMB><MappedFolders>"
        + shared(tools,inside.tools,true) + shared(join(folder,"give"),inside.give,true) + shared(join(folder,"take"),inside.take,false)
        + `</MappedFolders><LogonCommand><Command>powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ${inside.tools}\\guest.ps1 -Requests ${inside.give} -Answers ${inside.take}</Command></LogonCommand></Configuration>`;
}
const leave = (folder: string) => { rmSync(folder,{recursive:true,force:true,maxRetries:10,retryDelay:300}); };

/** A Windows that begins new each time, from the Sandbox that belongs to Windows. */
export const windows = {
    async start(gone: () => void): Promise<Device> {
        if (!isThere()) throw new ServerError("windows-missing",process.platform === "win32" ? "This computer has no Windows Sandbox yet." : "Only a computer with Windows can start a new Windows.");
        // There can be only one, and it could be the user's.
        if (idsIn(await wsb("list")).length) throw new Unfit("A Windows Sandbox is open on this computer already. Ask the user to close it.");
        if (freemem() < needed) throw new Unfit("The computer has too little free memory for a Windows now. Ask the user to close something, or try again later.");
        const folder = join(home(),randomUUID());
        for (const name of ["give","take"]) mkdirSync(join(folder,name),{recursive:true,mode:0o700});
        let id: string | undefined, over = false;
        const stop = async () => {
            over = true;
            if (id) await wsb("stop","--id",id).catch(() => undefined);
            leave(folder);
        };
        try {
            [id] = idsIn(await wsb("start","--config",describe(folder)));
            if (!id) throw new Unfit("Windows Sandbox did not say that it started.");
            writeFileSync(join(folder,"id"),id);
            // Somebody has to be signed in there. That is what this window does.
            await wsb("connect","--id",id);
            const {device,ready} = leadWindows({give:join(folder,"give"),take:join(folder,"take")},stop);
            await ready(startMs);
            const own = id;
            const watch = setInterval(() => {
                if (over) { clearInterval(watch); return; }
                void wsb("list").then(said => { if (!over && !idsIn(said).includes(own)) { clearInterval(watch); gone(); } },() => undefined);
            },15_000);
            watch.unref();
            return device;
        } catch (error) { await stop(); throw error; }
    },
    state(): {missing?: string} { return isThere() ? {} : {missing:"windows-missing"}; },
    /** Whether this computer could have one at all. */
    canBe:process.platform === "win32",
    /** Turns off what a server left that ended suddenly. */
    async sweep() {
        if (!existsSync(home())) return;
        for (const name of readdirSync(home())) {
            const folder = join(home(),name), at = join(folder,"id");
            if (existsSync(at)) await wsb("stop","--id",readFileSync(at,"utf8")).catch(() => undefined);
            leave(folder);
        }
    },
};
export type Windows = typeof windows;
