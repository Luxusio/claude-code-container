import { execFile } from "node:child_process";
import { Unfit } from "../../ports/index.js";

const most = 64 * 1024 * 1024;
export interface Adb {
    /** Fails if adb says so in any way: it often ends with 0 although nothing happened. */
    (args: string[], limit?: number): Promise<string>;
    raw(args: string[], limit?: number): Promise<Buffer>;
}
/** One device. `serial` is always named, because the user's own devices are there too. */
export function adbOf(program: string, serial: string): Adb {
    const raw = (args: string[], limit = 60_000) => new Promise<Buffer>((done,failed) => {
        execFile(program,["-s",serial,...args],{encoding:"buffer",maxBuffer:most,timeout:limit,killSignal:"SIGKILL",windowsHide:true},(error,stdout,stderr) => {
            if (!error) return done(stdout);
            const said = (stderr.toString() || stdout.toString()).trim().split("\n").slice(-5).join("\n");
            failed(new Unfit(error.killed ? "Android did not answer in " + limit / 1000 + " seconds." : said.slice(0,2000) || "Android did not do it."));
        });
    });
    const text = async (args: string[], limit?: number) => (await raw(args,limit)).toString("utf8").replaceAll("\r\n","\n");
    return Object.assign(text,{raw});
}
/** For the shell of the device, which reads the words once more. */
export const quoted = (word: string) => "'" + word.replaceAll("'","'\\''") + "'";
