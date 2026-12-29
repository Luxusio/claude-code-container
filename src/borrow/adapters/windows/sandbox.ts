import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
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
/** Of the files of the computer it has only these folders, and can only change `take`. It has the network, as a new Android does, because most programs need it. */
export function describe(folder: string) {
    const shared = (host: string, there: string, isFixed: boolean) => `<MappedFolder><HostFolder>${escaped(host)}</HostFolder><SandboxFolder>${there}</SandboxFolder><ReadOnly>${isFixed}</ReadOnly></MappedFolder>`;
    return "<Configuration><VGpu>Disable</VGpu><Networking>Enable</Networking><ClipboardRedirection>Disable</ClipboardRedirection><AudioInput>Disable</AudioInput><VideoInput>Disable</VideoInput><PrinterRedirection>Disable</PrinterRedirection><MemoryInMB>4096</MemoryInMB><MappedFolders>"
        + shared(tools,inside.tools,true) + shared(join(folder,"give"),inside.give,true) + shared(join(folder,"take"),inside.take,false)
        + `</MappedFolders><LogonCommand><Command>powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ${inside.tools}\\guest.ps1 -Requests ${inside.give} -Answers ${inside.take}</Command></LogonCommand></Configuration>`;
}
/** It can still be held for a moment. The server goes on meanwhile. */
const leave = (folder: string) => rm(folder,{recursive:true,force:true,maxRetries:10,retryDelay:300});
/** Its folder with the id in it stays until it is gone for sure, so that whoever comes next can still turn it off. */
async function end(folder: string, id: string | undefined) {
    if (id) try { await wsb("stop","--id",id); } catch (error) { if (idsIn(await wsb("list")).includes(id)) throw error; }
    await leave(folder);
}
/** Of the one that CCC has now, from before its start to after its end. There can be only one on a computer. */
let own: string | undefined;

/** A Windows that begins new each time, from the Sandbox that belongs to Windows. */
export const windows = {
    async start(gone: () => void, left?: AbortSignal): Promise<Device> {
        if (!isThere()) throw new ServerError("windows-missing",process.platform === "win32" ? "This computer has no Windows Sandbox yet." : "Only a computer with Windows can start a new Windows.");
        if (own) throw new Unfit("CCC has a new Windows for another session, or one that is just ending. There can be only one on a computer. Try again when it is gone.");
        const folder = own = join(home(),randomUUID());
        let id: string | undefined, over = false, stopped: Promise<void> | undefined;
        const stop = () => stopped ??= (async () => { over = true; try { await end(folder,id); } finally { own = undefined; } })();
        const goOn = () => { if (left?.aborted) throw new Unfit("Nobody wants this Windows any more."); };
        const leaves = new Promise<never>((_done,failed) => { left?.addEventListener("abort",() => { failed(new Unfit("Nobody wants this Windows any more.")); },{once:true}); });
        leaves.catch(() => undefined);
        try {
            if (idsIn(await wsb("list")).length) {
                // It could be one of ours that did not end.
                await windows.sweep();
                if (idsIn(await wsb("list")).length) throw new Unfit("A Windows Sandbox is open on this computer already. Ask the user to close it.");
            }
            if (freemem() < needed) throw new Unfit("The computer has too little free memory for a Windows now. Ask the user to close something, or try again later.");
            goOn();
            for (const name of ["give","take"]) mkdirSync(join(folder,name),{recursive:true,mode:0o700});
            [id] = idsIn(await wsb("start","--config",describe(folder)));
            if (!id) throw new Unfit("Windows Sandbox did not say that it started.");
            writeFileSync(join(folder,"id"),id);
            goOn();
            // Somebody has to be signed in there. That is what this window does.
            await wsb("connect","--id",id);
            goOn();
            const {device,ready} = leadWindows({give:join(folder,"give"),take:join(folder,"take")},stop);
            await Promise.race([ready(startMs),leaves]);
            const started = id;
            const watch = setInterval(() => {
                if (over) { clearInterval(watch); return; }
                void wsb("list").then(said => { if (!over && !idsIn(said).includes(started)) { clearInterval(watch); gone(); } },() => undefined);
            },15_000);
            watch.unref();
            return device;
        } catch (error) { await stop().catch(() => undefined); throw error; }
    },
    state(): {missing?: string} { return isThere() ? {} : {missing:"windows-missing"}; },
    /** Whether this computer could have one at all. */
    canBe:process.platform === "win32",
    /** Turns off what did not end, also what a server left that ended suddenly. One that cannot be turned off keeps no other. */
    async sweep() {
        if (!existsSync(home())) return;
        const failed: unknown[] = [];
        for (const name of readdirSync(home())) {
            const folder = join(home(),name), at = join(folder,"id");
            if (folder !== own) await end(folder,existsSync(at) ? readFileSync(at,"utf8") : undefined).catch((error: unknown) => { failed.push(error); });
        }
        if (failed.length) throw new AggregateError(failed,"A Windows Sandbox of CCC could not be turned off.");
    },
};
export type Windows = typeof windows;
