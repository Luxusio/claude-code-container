import { execFile, spawn, type ChildProcess } from "node:child_process";
import { Unfit } from "../../ports/index.js";

const most = 64 * 1024 * 1024;
export interface Adb {
    /** Fails if adb says so in any way: it often ends with 0 although nothing happened. */
    (args: string[], limit?: number): Promise<string>;
    raw(args: string[], limit?: number): Promise<Buffer>;
    /** Runs until somebody ends it. */
    keep(args: string[]): ChildProcess;
}
/** An adb server of our own that knows nothing but our own emulators. What runs in a container can reach servers of this computer,
 *  so a phone of the user, or an emulator of theirs, must never be behind this one. */
export const ownPort = 15037;
/** With an address adb never starts a server by itself. That one would take the phones too. */
const client = ["-H","127.0.0.1","-P",String(ownPort)];
const alone = {ADB_USB:"0",ADB_MDNS:"0",ADB_MDNS_AUTO_CONNECT:"0",ADB_LOCAL_TRANSPORT_MAX_PORT:"5554"};
export const ownServer = {
    /** Does nothing if it runs. */
    start:(program: string) => new Promise<void>((done,failed) => {
        execFile(program,["-P",String(ownPort),"--one-device","ccc-has-no-phone","start-server"],{timeout:30_000,windowsHide:true,env:{...process.env,...alone}},(error,_out,said) => {
            if (!error) return done();
            failed(new Unfit(/unknown|--one-device/.test(said) ? "The Android platform tools of this computer are too old. Ask the user to update them in Android Studio, under SDK Manager, SDK Tools." : "adb did not start: " + said.trim().slice(-500)));
        });
    }),
    /** Unless another CCC still uses it. */
    stop:(program: string) => new Promise<void>(done => {
        execFile(program,[...client,"devices"],{timeout:10_000,windowsHide:true},(error,out) => {
            if (error || /^\S+\t/m.test(out)) return done();
            execFile(program,["-P",String(ownPort),"kill-server"],{timeout:10_000,windowsHide:true},() => { done(); });
        });
    }),
};
/** One of our emulators. */
export function adbOf(program: string, serial: string): Adb {
    const raw = (args: string[], limit = 60_000) => new Promise<Buffer>((done,failed) => {
        execFile(program,[...client,"-s",serial,...args],{encoding:"buffer",maxBuffer:most,timeout:limit,killSignal:"SIGKILL",windowsHide:true},(error,stdout,stderr) => {
            if (!error) return done(stdout);
            const said = (stderr.toString() || stdout.toString()).trim().split("\n").slice(-5).join("\n");
            failed(new Unfit(error.killed ? "Android did not answer in " + limit / 1000 + " seconds." : said.slice(0,2000) || "Android did not do it."));
        });
    });
    const text = async (args: string[], limit?: number) => (await raw(args,limit)).toString("utf8").replaceAll("\r\n","\n");
    return Object.assign(text,{raw,keep:(args: string[]) => spawn(program,[...client,"-s",serial,...args],{stdio:"ignore",windowsHide:true})});
}
/** For the shell of the device, which reads the words once more. */
export const quoted = (word: string) => "'" + word.replaceAll("'","'\\''") + "'";
