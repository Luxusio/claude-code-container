import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { freemem } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ServerError } from "../../../server/adapters/errors.js";
import { featureDirectory } from "../../../server/adapters/json-store.js";
import { Unfit, type Device } from "../../ports/index.js";
import { inside, leadWindows } from "./guest.js";

const needed = 4 * 1024 ** 3, startMs = 180_000, commandMs = 120_000, lateMs = 5 * 60_000, againMs = 30_000;
const tools = fileURLToPath(new URL("../../../../scripts/windows-guest",import.meta.url)), home = () => join(featureDirectory("borrow"),"windows");
/** Windows puts it there with its own Sandbox, from Windows 11 24H2 on. */
const program = () => join(process.env.LOCALAPPDATA ?? "","Microsoft","WindowsApps","wsb.exe");
/** It is only a name for another program, which some calls of Node.js take for nothing. */
const isThere = () => { try { return process.platform === "win32" && readdirSync(join(program(),"..")).includes("wsb.exe"); } catch { return false; } };

/** It was asked and gave no answer in time, so it may still do it. */
class Late extends Unfit {}
const wsb = (...args: string[]) => new Promise<string>((done,failed) => {
    execFile(program(),[...args,"--raw"],{timeout:commandMs,windowsHide:true},(error,out,said) => { if (error) failed(new (error.killed ? Late : Unfit)("Windows Sandbox did not do it: " + ((said || out).trim() || error.message).slice(0,1000))); else done(out); });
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
/** In its folder: which one it is, written before it is asked for, and whether that call has ended, after which none comes any more. */
const idAt = (folder: string) => join(folder,"id"), settledAt = (folder: string) => join(folder,"settled");
/** Turns off the one of this folder. False if it may still come. */
async function turnOff(folder: string): Promise<boolean> {
    if (!existsSync(idAt(folder))) return true;
    const id = readFileSync(idAt(folder),"utf8"), isListed = async () => idsIn(await wsb("list")).includes(id);
    if (!existsSync(settledAt(folder)) && !await isListed()) return Date.now() - statSync(idAt(folder)).mtimeMs > lateMs;
    try { await wsb("stop","--id",id); } catch (error) { if (await isListed()) throw error; }
    return true;
}
/** What belongs to one that may still come stays, so that somebody can turn it off then. */
async function end(folder: string) {
    let isOff = false;
    try { isOff = await turnOff(folder); } finally { if (!isOff) later(); }
    if (isOff) await leave(folder);
}
/** Goes on when CCC ends, because Windows then still starts what nobody could turn off yet. It ends with it, or once somebody else did that. */
const cleaner = `const [program,id,mark,until] = process.argv.slice(1), {execFileSync} = require("node:child_process"), {existsSync} = require("node:fs");
const ask = (...args) => { try { return execFileSync(program,args,{encoding:"utf8",timeout:60000,windowsHide:true,stdio:["ignore","pipe","ignore"]}); } catch { return ""; } };
setInterval(() => {
    if (Date.now() > Number(until) || !existsSync(mark)) process.exit();
    if (!ask("list","--raw").toLowerCase().includes(id)) return;
    ask("stop","--id",id,"--raw");
    if (!ask("list","--raw").toLowerCase().includes(id)) process.exit();
},2000);`;
let again: ReturnType<typeof setTimeout> | undefined;
/** Looks again for one that nobody waits for. */
function later() {
    again ??= setTimeout(() => { again = undefined; windows.sweep().catch(later); },againMs).unref();
}
/** Of the one that CCC has now, from before its start to after its end. There can be only one on a computer. */
let own: string | undefined;
let sweeping: Promise<number> | undefined;
async function sweep(): Promise<number> {
    if (!existsSync(home())) return 0;
    const failed: unknown[] = [];
    let coming = 0;
    for (const name of readdirSync(home())) {
        const folder = join(home(),name);
        if (folder === own) continue;
        // A folder that is still held for a moment is left to the next time.
        try { if (await turnOff(folder)) await leave(folder).catch(() => undefined); else coming++; } catch (error) { failed.push(error); }
    }
    if (coming) later();
    if (failed.length) throw new AggregateError(failed,"A Windows Sandbox of CCC could not be turned off.");
    return coming;
}

/** A Windows that begins new each time, from the Sandbox that belongs to Windows. */
export const windows = {
    async start(gone: () => void, left?: AbortSignal): Promise<Device> {
        if (!isThere()) throw new ServerError("windows-missing",process.platform === "win32" ? "This computer has no Windows Sandbox yet." : "Only a computer with Windows can start a new Windows.");
        if (own) throw new Unfit("CCC has a new Windows for another session, or one that is just ending. There can be only one on a computer. Try again when it is gone.");
        const folder = own = join(home(),randomUUID());
        let id: string = randomUUID(), over = false, stopped: Promise<void> | undefined;
        const stop = () => stopped ??= (async () => { over = true; try { await end(folder); } finally { own = undefined; } })();
        const goOn = () => { if (left?.aborted) throw new Unfit("Nobody wants this Windows any more."); };
        const leaves = new Promise<never>((_done,failed) => { left?.addEventListener("abort",() => { failed(new Unfit("Nobody wants this Windows any more.")); },{once:true}); });
        leaves.catch(() => undefined);
        try {
            // It could be one of ours that did not end.
            if (await windows.sweep()) throw new Unfit("An earlier Windows of CCC is still starting, and CCC turns it off then. Try again in a few minutes.");
            if (idsIn(await wsb("list")).length) throw new Unfit("A Windows Sandbox is open on this computer already. Ask the user to close it.");
            if (freemem() < needed) throw new Unfit("The computer has too little free memory for a Windows now. Ask the user to close something, or try again later.");
            goOn();
            for (const name of ["give","take"]) mkdirSync(join(folder,name),{recursive:true,mode:0o700});
            writeFileSync(idAt(folder),id);
            try {
                const [given] = idsIn(await wsb("start","--id",id,"--config",describe(folder)));
                if (!given) throw new Unfit("Windows Sandbox did not say that it started.");
                if (given !== id) writeFileSync(idAt(folder),id = given);
                writeFileSync(settledAt(folder),"");
            } catch (error) { if (!(error instanceof Late)) writeFileSync(settledAt(folder),""); throw error; }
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
    /** Turns off what did not end, also what a server left that ended suddenly. One that cannot be turned off keeps no other. Says how many may still come. */
    sweep(): Promise<number> { return sweeping ??= sweep().finally(() => { sweeping = undefined; }); },
    /** The server ends. It does not wait for a start as long as Windows may take for it. */
    stop() {
        if (!own || !existsSync(idAt(own)) || existsSync(settledAt(own))) return;
        spawn(process.execPath,["-e",cleaner,program(),readFileSync(idAt(own),"utf8"),idAt(own),String(Date.now() + lateMs)],{detached:true,stdio:"ignore",windowsHide:true}).on("error",() => undefined).unref();
    },
};
export type Windows = typeof windows;
