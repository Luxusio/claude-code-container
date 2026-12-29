// New Androids for agents: which one is taken, how its screen is read, and who has it. scripts/real-tests/borrow-android.mjs has a real emulator.
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emulator } from "../borrow/adapters/android/emulator.js";
import { leadAndroid } from "../borrow/adapters/android/phone.js";
import { newestImage } from "../borrow/adapters/android/sdk.js";
import { readScreen } from "../borrow/adapters/android/screen.js";
import { withCopy } from "../borrow/adapters/files.js";
import { createClean } from "../borrow/application/clean.js";
import { Unfit, type CleanPorts, type Device } from "../borrow/ports/index.js";
import { placeInContainer } from "../folder-access.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

vi.mock("node:os",async original => ({...await original<typeof import("node:os")>(),freemem:() => 64 * 1024 ** 3}));
it("takes the newest Android that this processor runs, and one with the shop only if there is no other", () => {
    const image = (api: string, tag = "google_apis", abi = "x86_64") => ({api,tag,abi});
    const all = [image("android-34"),image("android-36","google_apis_playstore"),image("android-35","google_apis","arm64-v8a"),image("android-9"),image("android-36.1","android-wear"),image("android-Next")];
    expect(newestImage(all,"x64")).toEqual(all[0]);
    expect(newestImage(all,"arm64")).toEqual(all[2]);
    expect(newestImage([all[1]],"x64")).toEqual(all[1]);
    expect(newestImage([all[4],all[5]],"x64")).toBeUndefined();
});
it("reads a screen as lines with a ref for every place, without passwords", () => {
    const node = (attributes: string, inner = "") => `<node ${attributes}${inner ? ">" + inner + "</node>" : " />"}`;
    const xml = `<?xml version='1.0'?><hierarchy rotation="0">` + node(`class="android.widget.FrameLayout" package="kr.shop" bounds="[0,0][720,1600]"`,
        node(`class="android.widget.LinearLayout" clickable="true" bounds="[0,100][720,200]" package="kr.shop"`,node(`class="android.widget.TextView" text="사과 &amp; 배 &#10;둘" bounds="[0,100][300,200]"`))
        + node(`class="android.widget.EditText" password="true" text="geheim" resource-id="kr.shop:id/pin" bounds="[0,200][720,300]"`)
        + node(`class="android.widget.Button" text="결제 > 확인" clickable="true" enabled="false" bounds="[0,300][720,400]"`)
        + node(`class="android.widget.Button" text="밖" clickable="true" bounds="[0,0][0,0]"`)) + "</hierarchy>";
    const {app,text,places} = readScreen(xml);
    expect(app).toBe("kr.shop");
    expect(text.split("\n").map(l => l.trim())).toEqual(['- LinearLayout "사과 & 배 \\n둘" [ref=a1]',"- EditText #pin (password) [ref=a2]",'- Button "결제 > 확인" (disabled) [ref=a3]']);
    expect(places.get("a3")).toMatchObject({left:0,top:300,right:720,bottom:400});
});

it("touches a named place only in the window it was seen in, and says what crashed", async () => {
    const asked: string[] = []; let front = "a1", crash = "";
    const shell = (command: string) => {
        if (command.startsWith("uiautomator")) return `<hierarchy rotation="0"><node class="android.widget.Button" text="Delete" clickable="true" bounds="[0,0][20,10]" package="t.app" /></hierarchy>`;
        if (command.includes("mCurrentFocus")) return "  mCurrentFocus=Window{" + front + " u0 t.app/.Main}\n";
        if (command.startsWith("logcat -d -b crash")) return crash;
        if (command.startsWith("input tap")) { asked.push(command); front = "d1"; }
        if (command.startsWith("pm list")) return asked.includes("put") ? "package:/data/app/x/base.apk=t.app" : "";
        if (command.startsWith("pm install")) return "Success";
        return command.startsWith("cmd package") ? "t.app/.Main" : command.startsWith("date") ? "12-29 01:00:00.000" : "";
    };
    const device = leadAndroid({shell:async c => shell(c),bytes:async () => Buffer.from("p"),put:async () => { asked.push("put"); },keep:() => Promise.reject(new Error("no")),open:() => Promise.reject(new Error("no")),close:async () => undefined},async () => undefined);
    await device.install("/tmp/a.apk");
    await device.see();
    expect(await device.act([{do:"tap",ref:"a1"},{do:"tap",ref:"a1"}])).toEqual({done:1,stopped:expect.stringContaining("Another window")});
    expect(await device.act([{do:"tap",ref:"5,5"}])).toEqual({done:1});
    crash = "Process: t.app, PID: 8\njava.lang.IllegalStateException: empty title\n";
    expect((await device.see()).text).toMatch(/^The app t\.app crashed: java\.lang\.IllegalStateException: empty title\n/);
    expect(asked).toEqual(["put","input tap 10 5","input tap 5 5"]);
});
it("writes only into the field that was tapped, also into one that offers words", async () => {
    const asked: string[] = [], field = (kind: string, y: number, more = "") => `<node class="android.widget.${kind}" text="kept" bounds="[0,${y}][20,${y + 10}]" package="t.app"${more} />`;
    vi.useFakeTimers({toFake:["Date"]});
    try {
        let nodes = field("EditText",0,` focused="true"`) + field("EditText",10) + field("AutoCompleteTextView",20);
        const shell = (command: string) => {
            if (command.startsWith("uiautomator")) { vi.setSystemTime(Date.now() + 3000); return `<hierarchy rotation="0">${nodes}</hierarchy>`; }
            asked.push(command);
            return "";
        };
        const device = leadAndroid({shell:async c => shell(c),bytes:async () => Buffer.from("p"),put:async () => { throw new Error("it writes"); },keep:() => Promise.reject(new Error("no")),open:() => Promise.reject(new Error("no")),close:async () => undefined},async () => undefined);
        await device.see();
        for (const ref of ["a2","5,15"]) expect(await device.act([{do:"type",ref,text:"x"}])).toEqual({done:0,stopped:expect.stringContaining("another field has the focus")});
        nodes = field("EditText",0) + field("EditText",10) + field("AutoCompleteTextView",20,` focused="true"`);
        expect(await device.act([{do:"type",ref:"a3",text:"x"}])).toEqual({done:0,stopped:expect.stringContaining("it writes")});
    } finally { vi.useRealTimers(); }
});
const holder = (session: string) => ({project:"p1",session,local:false}), never = new AbortController().signal;
function setUp(start: (left: AbortSignal) => Promise<void> = async () => undefined, faults: unknown[] = []) {
    const told: string[] = [], notes: string[] = [], ran: string[] = [];
    let closed = 0, gone: (() => void) | undefined, waited: (() => void) | undefined, rested: (() => void) | undefined;
    const device: Device = {see:async () => ({app:"home",text:"- Button",picture:Buffer.from("p")}),act:async steps => { if (steps[0].ref === "a9") return {done:0,stopped:"no place"}; return {done:steps.length}; },
        install:async path => { ran.push(path); return {app:"kr.shop",started:true}; },log:async () => ["crash"],run:async c => { if (c === "bad") throw new Unfit("Android did not do it."); ran.push(c); return "ok"; },close:async () => { closed++; }};
    const ports: CleanPorts = {start:async (ended,left) => { gone = ended; await start(left); return device; },explain:error => ({why:(error as Error).message,next:"Tell the user"}),tell:(_of,text) => { if (text.includes("ended") && faults.length) throw faults[0]; told.push(text); },
        note:n => { notes.push(n.session); },forget:s => { notes.splice(0,notes.length,...notes.filter(n => n !== s)); },changed:vi.fn(),report:error => { if (!faults.includes(error)) throw error; },
        patience:signal => new Promise(done => { waited = done; signal.addEventListener("abort",() => { done(); }); }),rest:over => { rested = over; return () => { rested = undefined; }; }};
    return {clean:createClean(ports),told,notes,ran,closed:() => closed,leave:() => { gone!(); },wait:() => { waited!(); },rest:() => { rested?.(); }};
}
it("gives every session a new Android at once and throws it away afterwards", async () => {
    const {clean,notes,ran,closed} = setUp();
    expect(await clean.borrow(holder("s1"),never)).toMatchObject({state:"open",app:"home",pictureType:"image/png"});
    await clean.borrow(holder("s2"),never);
    expect(notes).toEqual(["s1","s2"]);
    expect(await clean.install("s1","/tmp/a.apk")).toMatchObject({state:"started",installed:"kr.shop"});
    expect(await clean.act("s1",[{do:"tap",ref:"a1"}])).toMatchObject({state:"done",done:1});
    expect(await clean.act("s1",[{do:"tap",ref:"a9"}])).toMatchObject({state:"stopped",why:"no place"});
    expect(await clean.run("s1","bad")).toMatchObject({state:"refused",why:"Android did not do it."});
    expect(ran).toEqual(["/tmp/a.apk"]);
    await clean.giveBack("s1");
    expect([closed(),clean.has("s1"),clean.has("s2"),notes]).toEqual([1,false,true,["s2"]]);
});
it("tells a slow start later, and also that it failed", async () => {
    let done: (() => void) | undefined, failed: ((error: Error) => void) | undefined;
    const {clean,told,wait} = setUp(() => new Promise((yes,no) => { done = yes; failed = no; }));
    const slow = clean.borrow(holder("s1"),never);
    await vi.waitFor(() => { expect(done).toBeDefined(); });
    wait();
    expect(await slow).toMatchObject({state:"starting"});
    expect(await clean.see("s1")).toMatchObject({state:"starting"});
    done!();
    await vi.waitFor(() => { expect(told).toEqual([expect.stringContaining("runs now")]); });
    const other = clean.borrow(holder("s2"),never);
    wait();
    expect(await other).toMatchObject({state:"starting"});
    failed!(new Error("no room"));
    await vi.waitFor(() => { expect(told[1]).toBe("Your Android did not start: no room Tell the user"); });
    expect(clean.has("s2")).toBe(false);
});
it("throws away one that was given back while it started, that nobody uses, or that ended by itself", async () => {
    let done: (() => void) | undefined;
    const early = setUp(() => new Promise(yes => { done = yes; })), first = early.clean.borrow(holder("s1"),never);
    let isBack = false;
    const back = early.clean.giveBack("s1").then(() => { isBack = true; });
    expect(early.clean.has("s1")).toBe(false);
    await new Promise(next => { setTimeout(next,20); });
    // It could not be had again before that one is gone.
    expect(isBack).toBe(false);
    done!();
    await back;
    expect(await first).toMatchObject({state:"refused"});
    expect(early.closed()).toBe(1);
    const idle = setUp();
    await idle.clean.borrow(holder("s1"),never);
    idle.rest();
    await vi.waitFor(() => { expect(idle.told).toEqual([expect.stringContaining("not used")]); });
    expect([idle.closed(),idle.clean.has("s1")]).toEqual([1,false]);
    await idle.clean.borrow(holder("s1"),never);
    idle.leave();
    await vi.waitFor(() => { expect(idle.told).toHaveLength(2); });
    expect(idle.clean.has("s1")).toBe(false);
});
it("leaves nothing running that was still starting, neither when it is taken back nor when the server ends", async () => {
    for (const end of ["takeBack","stop"] as const) {
        const own = setUp(left => new Promise((_yes,no) => { left.addEventListener("abort",() => { no(new Error("left")); }); })), first = own.clean.borrow(holder("s1"),never);
        await own.clean[end]("s1");
        expect(await first).toMatchObject({state:"refused",why:"It was given back."});
        const late = setUp(() => new Promise(yes => { setTimeout(yes,30); })), second = late.clean.borrow(holder("s1"),never);
        await late.clean[end]("s1");
        expect(late.closed()).toBe(1);
        await second;
    }
});
it("is gone also if its agent takes no more messages", async () => {
    const own = setUp(undefined,[new Error("inbox full")]);
    await own.clean.borrow(holder("s1"),never);
    own.leave();
    await vi.waitFor(() => { expect(own.closed()).toBe(1); });
    expect([own.clean.has("s1"),own.told]).toEqual([false,[]]);
});

let home: string;
beforeEach(() => { home = temporaryHome(); });
afterEach(() => { rmSync(home,{recursive:true,force:true}); });
it("hands over a copy of a file of the project only, under the path that the agent knows", async () => {
    const root = join(home,"app");
    mkdirSync(join(root,"build"),{recursive:true});
    writeFileSync(join(root,"build","a.apk"),"app");
    writeFileSync(join(home,"other.apk"),"secret");
    let copy = "";
    const read = async (path: string) => { copy = path; return {state:readFileSync(path,"utf8")}; };
    for (const path of ["build/a.apk",join(root,"build","a.apk"),placeInContainer(root) + "/build/a.apk"]) expect(await withCopy(root,"",path,read)).toEqual({state:"app"});
    expect([copy.startsWith(root),existsSync(copy)]).toEqual([false,false]);
    for (const path of ["../other.apk",join(home,"other.apk"),"build","no.apk"]) expect(await withCopy(root,"",path,read),path).toMatchObject({state:"refused"});
    // A session in a folder of the project names files from there.
    expect(await withCopy(root,"build","a.apk",read)).toEqual({state:"app"});
    expect(await withCopy(root,"build","../../other.apk",read)).toMatchObject({state:"refused"});
    if (process.platform === "win32") return;
    symlinkSync(join(home,"other.apk"),join(root,"link.apk"));
    expect(await withCopy(root,"","link.apk",read)).toMatchObject({state:"refused"});
});
it.skipIf(process.platform === "win32")("ends a first start that is still going on when the server ends", async () => {
    const home = temporaryHome(), pid = join(home,"pid"), program = join(home,"emulator");
    writeFileSync(program,`#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(pid)},String(process.pid)); setInterval(() => {},1000);\n`,{mode:0o755});
    for (const name of ["HOME","USERPROFILE"]) vi.stubEnv(name,home);
    const isAlive = () => { try { process.kill(Number(readFileSync(pid,"utf8")),0); return true; } catch { return false; } };
    try {
        const started = emulator.start({root:home,emulator:program,version:"1",image:"system-images/android-36/google_apis/x86_64"} as Parameters<typeof emulator.start>[0],() => undefined);
        started.catch(() => undefined);
        await vi.waitFor(() => { expect(isAlive()).toBe(true); });
        await emulator.stop();
        expect(isAlive()).toBe(false);
        await expect(started).rejects.toThrow("Nobody wants");
    } finally { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); }
});
