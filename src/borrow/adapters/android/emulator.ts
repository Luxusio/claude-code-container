import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { freemem } from "node:os";
import { join, resolve } from "node:path";
import { featureDirectory } from "../../../feature-directory.js";
import { ServerError } from "../../../server/adapters/errors.js";
import { Unfit } from "../../ports/index.js";
import { adbOf, ownPort, ownServer, type Adb } from "./adb.js";
import type { Sdk } from "./sdk.js";

const name = "ccc-clean", firstBootMs = 8 * 60_000, bootMs = 3 * 60_000;
/** One Android takes about 2.5 GB. A computer without memory stops everything that the user has open. */
const needed = 4 * 1024 ** 3;
/** Without the help of the processor Android takes minutes. Only our own checks want that, with this word of the emulator. */
const slowly = process.env.ANDROID_I_WANT_MY_TCG ? ["-accel","off"] : [];
const home = () => join(featureDirectory("borrow"),"android");
const folder = () => join(home(),name + ".avd");
const wait = (ms: number) => new Promise<void>(done => { setTimeout(done,ms); });
/** The state right after the first start. Of this emulator and this Android only. */
const saved = (sdk: Sdk) => "clean-" + sdk.version.replace(/\W+/g,"-");

function describe(sdk: Sdk) {
    const [,api,tag,abi] = sdk.image.split("/");
    return ["avd.ini.encoding=UTF-8","PlayStore.enabled=no","abi.type=" + abi,"hw.cpu.arch=" + (abi === "arm64-v8a" ? "arm64" : abi),"hw.cpu.ncore=2","hw.ramSize=2048","vm.heapSize=256",
        ...(slowly.length ? ["hw.lcd.width=360","hw.lcd.height=800","hw.lcd.density=160"] : ["hw.lcd.width=720","hw.lcd.height=1600","hw.lcd.density=320"]),"hw.keyboard=yes","hw.mainKeys=no","hw.gpu.enabled=yes","hw.gpu.mode=swiftshader","hw.audioInput=no","hw.audioOutput=no",
        "disk.dataPartition.size=6G","image.sysdir.1=" + sdk.image + "/","tag.id=" + tag,"target=" + api,""].join("\n");
}
const isPrepared = (sdk: Sdk) => existsSync(join(folder(),"snapshots",saved(sdk),"snapshot.pb")) && existsSync(join(folder(),"config.ini")) && readFileSync(join(folder(),"config.ini"),"utf8").includes("image.sysdir.1=" + sdk.image + "/");

const isFree = (port: number) => new Promise<boolean>(done => {
    const server = createServer().once("error",() => { done(false); });
    server.listen(port,"127.0.0.1",() => { server.close(() => { done(true); }); });
});
const taken = new Set<number>();
/** Every adb server looks for emulators up to 5585. Above that only ours knows them. The emulator takes up to 5682. */
const ports = Array.from({length:40},(_,i) => 5600 + i * 2);
/** The emulator takes this port and the next one, and is called after it. */
async function freePort() {
    for (const port of ports) if (!taken.has(port)) {
        taken.add(port);
        if (await isFree(port) && await isFree(port + 1)) return port;
        taken.delete(port);
    }
    throw new Unfit("Too many emulators run on this computer.");
}
export interface Emulator { adb: Adb; serial: string; close(): Promise<void> }

async function run(sdk: Sdk, args: string[], limit: number, gone: () => void): Promise<Emulator> {
    if (freemem() < needed) throw new Unfit("The computer has too little free memory for an Android now. Ask the user to close something, or try again later.");
    await ownServer.start(sdk.adb);
    const port = await freePort(), serial = "emulator-" + port, adb = adbOf(sdk.adb,serial);
    let said = "", over = false;
    const child: ChildProcess = spawn(sdk.emulator,["-avd",name,"-port",String(port),"-no-window","-no-audio","-no-boot-anim","-no-metrics","-gpu","swiftshader","-memory","2048",...slowly,...args],
        {env:{...process.env,ANDROID_ADB_SERVER_PORT:String(ownPort),ANDROID_AVD_HOME:home(),ANDROID_SDK_ROOT:sdk.root,ANDROID_HOME:sdk.root},stdio:["ignore","pipe","pipe"],windowsHide:true});
    for (const stream of [child.stdout!,child.stderr!]) stream.on("data",(data: Buffer) => { said = (said + data.toString()).slice(-4000); });
    const ended = new Promise<void>(done => { child.once("error",error => { said += error.message; done(); }); child.once("exit",() => { done(); }); }).then(() => { over = true; taken.delete(port); });
    const close = async () => {
        if (over) return;
        await adb(["emu","kill"],5000).catch(() => undefined);
        await Promise.race([ended,wait(10_000)]);
        if (!over) child.kill("SIGKILL");
        await Promise.race([ended,wait(5000)]);
    };
    const until = Date.now() + limit;
    try {
        // It counts as started only when its own first screen can be asked.
        while ((await adb(["shell","getprop","sys.boot_completed"],30_000).catch(() => "")).trim() !== "1") {
            if (over && /requires hardware acceleration|acceleration status|hypervisor/i.test(said)) throw new ServerError("android-acceleration","The processor does not help the emulator on this computer.");
            if (over) throw new Unfit("The emulator ended: " + (said.split("\n").filter(l => /error|fatal|panic|require|fail/i.test(l)).at(-1) ?? "it did not say why.").trim().slice(0,500));
            if (Date.now() > until) throw new Unfit("Android did not start in " + limit / 60_000 + " minutes.");
            await wait(500);
        }
    } catch (error) { await close(); throw error; }
    void ended.then(gone);
    return {adb,serial,close};
}
let preparing: Promise<void> | undefined;
/** Starts it once and keeps that state. Every later one begins there in seconds, and nothing of what it does stays. */
function prepare(sdk: Sdk) {
    return preparing ??= (async () => {
        rmSync(folder(),{recursive:true,force:true,maxRetries:5});
        mkdirSync(folder(),{recursive:true,mode:0o700});
        writeFileSync(join(home(),name + ".ini"),"avd.ini.encoding=UTF-8\npath=" + folder() + "\n");
        writeFileSync(join(folder(),"config.ini"),describe(sdk));
        const own = await run(sdk,["-no-snapshot-load","-no-snapshot-save"],firstBootMs,() => undefined);
        // Android has just started and can be too busy for an answer. Doing one of these twice does no harm.
        const settle = async (...args: string[]) => {
            for (let left = 5;; left--) try { await own.adb(["shell",...args]); return; } catch (error) { if (!left) throw error; await wait(2000); }
        };
        try {
            for (const scale of ["window_animation_scale","transition_animation_scale","animator_duration_scale"]) await settle("settings","put","global",scale,"0");
            // What Android does right after its first start would slow down each of the copies.
            await settle("settings","put","system","screen_off_timeout","2147483647");
            await settle("input","keyevent","KEYCODE_WAKEUP");
            await settle("wm","dismiss-keyguard");
            await wait(15_000);
            const answer = await own.adb(["emu","avd","snapshot","save",saved(sdk)],120_000);
            if (!/^OK/m.test(answer)) throw new Unfit("The state of Android could not be saved: " + answer.trim().slice(0,300));
        } finally { await own.close(); }
    })().finally(() => { preparing = undefined; });
}
export const emulator = {
    isPrepared,
    /** Whether there ever was one. adb is not started for nothing. */
    wasUsed:() => existsSync(folder()),
    /** A new Android as after its first start. Several can run at once. */
    async start(sdk: Sdk, gone: () => void) {
        if (preparing || !isPrepared(sdk)) await prepare(sdk);
        return run(sdk,["-read-only","-snapshot",saved(sdk),"-no-snapshot-save"],bootMs,gone);
    },
    /** Those that a server left behind which ended suddenly. They are known by their folder. */
    async sweep(sdk: Sdk) {
        await Promise.all(ports.map(async port => {
            if (taken.has(port) || await isFree(port)) return;
            const adb = adbOf(sdk.adb,"emulator-" + port), path = await adb(["emu","avd","path"],5000).catch(() => "");
            if (!taken.has(port) && resolve(path.split("\n")[0].trim()) === resolve(folder())) await adb(["emu","kill"],5000).catch(() => undefined);
        }));
    },
    /** What is left after the last one. */
    stop:(sdk: Sdk) => ownServer.stop(sdk.adb),
};
