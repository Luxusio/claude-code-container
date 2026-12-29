// A phone of the user: what of it reaches an agent, what is asked, and that apps of the agent are free. The phone is a stand-in that answers as Android does.
// scripts/real-tests/borrow-phone.mjs has a real Android. The cable needs a real phone.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import { leadPhone, type Own } from "../borrow/adapters/android/lent.js";
import type { Link } from "../borrow/adapters/android/link.js";
import { pictureOf, readCapture } from "../borrow/adapters/android/picture.js";
import { fieldIn, readScreen } from "../borrow/adapters/android/screen.js";
import { phones } from "../borrow/adapters/android/usb.js";
import { follow, type } from "../borrow/adapters/android/typing.js";
import { askWindows, lookOf, onlyAt, readWindows, sumOf } from "../borrow/adapters/android/windows.js";
import { phoneKind } from "../borrow/application/kinds.js";
import { createLoans } from "../borrow/application/loans.js";
import { Elsewhere, type Keep, type LoanPorts, type Running } from "../borrow/ports/index.js";

interface Stand { id: string; app: string; kind?: string; box?: string; isHidden?: true; /** Where a keyboard begins. */ keys?: number; title?: string }
const whole = "[0,0][4,8]";
/** As Android 14 writes it, without what CCC does not read. */
const said = (all: Stand[], front = all.find(w => !w.kind)?.id) => "WINDOW MANAGER WINDOWS (dumpsys window windows)\n" + all.map(({id,app,kind = "BASE_APPLICATION",box = whole,isHidden,keys,title},i) =>
    `  Window #${i} Window{${id} u0 ${title ?? app + "/.Main"}}:\n    mDisplayId=0 mSession=Session{1 2:u0a3} mClient=android.os.BinderProxy@4\n    mOwnerUid=10123 showForAllUsers=false package=${app} appop=NONE\n    mAttrs={(0,0)(fillxfill) sim={adjust=resize} ty=${kind} fmt=TRANSPARENT}\n${keys === undefined ? "" : `    mGivenContentInsets=[0,${keys}][0,0] mGivenVisibleInsets=[0,0][0,0]\n    mTouchableInsets=3 mGivenInsetsPending=false\n    touchable region=SkRegion((0,${keys + 1},4,8))\n`}    Frames: parent=[0,0][4,8] display=[0,0][4,8] frame=${box} last=[0,0][0,0] insetsChanged=false\n    mInsetsSource={frame=[0,0][1,1]}\n    isOnScreen=true\n    isVisible=${isHidden ? "false" : "true"}\n`).join("")
    + `\n  mGlobalConfiguration={1.0}\n  mHasPermanentDpad=false\n  mCurrentFocus=${front ? "Window{" + front + " u0 x}" : "null"}\n  mFocusedApp=ActivityRecord{1}\n`;
const shop = {id:"a1",app:"kr.shop"}, bank = {id:"b1",app:"kr.bank"}, bar = {id:"c1",app:"com.android.systemui",kind:"STATUS_BAR",box:"[0,0][4,1]"};

it("shows windows only of agreed apps, and nothing through them", () => {
    const may = (app: string) => app === "kr.shop", look = (all: Stand[], front?: string) => lookOf(readWindows(said(all,front))!,may);
    expect(look([bar,shop,{...bank,isHidden:true}])).toMatchObject({app:"kr.shop",seen:[{id:"a1"}],over:[{id:"c1",bottom:1}]});
    expect(() => look([bar,bank])).toThrow(new Elsewhere("kr.bank"));
    expect(look([{id:"k1",app:"kr.keys",kind:"INPUT_METHOD",keys:5},shop]).over).toMatchObject([{top:5,bottom:8}]);
    expect(look([{id:"k1",app:"kr.keys",kind:"INPUT_METHOD"},shop]).over).toMatchObject([{top:0,bottom:8}]);
    // A dialog that was opened while somebody typed.
    expect(look([{...shop,id:"d1",box:"[0,2][4,7]"},{id:"k1",app:"kr.keys",kind:"INPUT_METHOD",keys:5},shop],"d1")).toMatchObject({app:"kr.shop",over:[{id:"k1"}]});
    expect(() => lookOf(readWindows(said([shop]).replace(/mCurrentFocus=.*/,"mCurrentFocus=null"))!,may)).toThrow(/which window/);
    // An app that lets the one behind it shine through.
    expect(() => look([bar,shop,bank])).toThrow(new Elsewhere("kr.bank"));
    expect(() => look([{...bar,kind:"NOTIFICATION_SHADE",box:whole},shop],"c1")).toThrow(/locked/);
});
it("does not trust what an app writes into the title of its window", () => {
    const liar = (title: string) => readWindows(said([{...shop,title},bank],"b1"));
    expect(liar("x}:\n    isVisible=false\n  Window #1 Window{b1 u0 y")).toBeUndefined();
    expect(liar("x\n  mCurrentFocus=Window{a1 u0 x}\n")).toBeUndefined();
    expect(readWindows("")).toBeUndefined();
});
it("takes a window that Android names again for the same, and waits for one that goes", () => {
    const again = (id: string) => said([bar,shop]).replace("\n  mGlobal",`\n  Hiding System Alert Windows:\n  #0 Window{${id} u0 x}:\n    mDisplayId=0\n    isVisible=true\n\n  mGlobal`);
    expect(readWindows(again("a1"))).toMatchObject({all:[{id:"c1"},{id:"a1"}],front:{id:"a1"}});
    expect(readWindows(again("b1"))).toBeUndefined();
});
/** The points of a PNG of ours, as one letter each: the red part, or a dot for black. */
function pointsOf(png: Buffer) {
    const width = png.readUInt32BE(16), height = png.readUInt32BE(20), length = png.readUInt32BE(33), rows = inflateSync(png.subarray(41,41 + length));
    return Array.from({length:height},(_,y) => { let red = 0; return Array.from({length:width},(_,x) => { red = (red + rows[y * (width * 3 + 1) + 1 + x * 3]) & 255; return red ? String.fromCharCode(red) : "."; }).join(""); });
}
const capture = (letter: string) => { const head = Buffer.alloc(16); head.writeUInt32LE(4,0); head.writeUInt32LE(8,4); head.writeUInt32LE(1,8); return Buffer.concat([head,Buffer.alloc(4 * 8 * 4,letter)]); };
it("a picture holds nothing of what lies outside of an agreed window", async () => {
    const box = (left: number, top: number, right: number, bottom: number) => ({left,top,right,bottom});
    expect(pointsOf(await pictureOf(readCapture(capture("s")),[box(0,2,4,99)],[box(1,6,9,8)]))).toEqual(["....","....","ssss","ssss","ssss","ssss","s...","s..."]);
    expect(() => readCapture(Buffer.from("nothing"))).toThrow("no picture");
});

const open: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const close of open.splice(0)) await close(); });
/** A phone with a shop and a bank of the user. `asked`: the commands that change something. */
function phone() {
    const asked: string[] = [], own: Own[] = [], put: string[] = [];
    const state = {all:[bar,bank] as Stand[],front:undefined as string | undefined,apps:new Map([["kr.shop","2020"],["kr.bank","2020"]]),nodes:"",onCapture:() => undefined as void,apk:"t.app",alongside:[] as string[],letter:"s",crash:"",beforeAct:() => undefined as void,isMoving:false};
    const front = () => state.all.find(w => !w.kind)!;
    const answer = (command: string): string => {
        if (command === askWindows) return said(state.all,state.front);
        const guarded = / = ([0-9a-f]{64}) \]; then (.*) && echo ccc-did \|\| echo ccc-failed; fi$/.exec(command);
        if (guarded) { state.beforeAct(); if (sumOf(said(state.all,state.front)) !== guarded[1]) return ""; asked.push(guarded[2]); if (guarded[2] === "input tap 2 5") state.nodes = state.nodes.replace("Signed out","Hello"); return "ccc-did\n"; }
        if (command.startsWith("uiautomator")) return state.isMoving ? "" : `<hierarchy rotation="0"><node class="android.widget.FrameLayout" package="${front().app}" bounds="${whole}">${state.nodes}</node></hierarchy>`;
        if (command.startsWith("dumpsys package ")) { const first = state.apps.get(command.split("'")[1]); return first ? "    userId=10123\n    firstInstallTime=" + first + "\n" : ""; }
        if (command.startsWith("pm path ")) return state.apps.has(command.split("'")[1]) ? "package:/data/app/x\n" : "";
        if (command.startsWith("pm list")) return [...state.apps.keys()].map(a => "package:/data/app/" + a + "/base.apk=" + a).join("\n");
        if (command.startsWith("pm install")) {
            asked.push(command.split(" -t")[0]);
            if (command.includes("-R") && state.apps.has(state.apk)) return "Failure [INSTALL_FAILED_ALREADY_EXISTS: Attempt to re-install " + state.apk + " without first uninstalling.]";
            for (const app of state.alongside) state.apps.set(app,"2026");
            if (!state.apps.has(state.apk)) state.apps.set(state.apk,"2026");
            return "Success\n";
        }
        if (command.startsWith("cmp ")) return command.includes("/" + state.apk + "/") ? "ccc-same\n" : "";
        if (command.startsWith("am force-stop")) { asked.push(command); return ""; }
        if (command.startsWith("cmd package")) return command.split("'")[1] + "/.Main\n";
        if (command.startsWith("am start")) { const app = command.split("'")[1].split("/")[0]; state.all = [bar,{id:"f" + app.length,app}]; return "Status: ok\n"; }
        if (command.startsWith("logcat -d -b crash")) return state.crash;
        if (command.startsWith("logcat")) return "log of " + command.split("--uid=")[1].split(" ")[0];
        return command.startsWith("date") ? "12-29 01:00:00.000\n" : "";
    };
    const link: Link = {shell:async command => answer(command),bytes:async command => { if (command !== "screencap") throw new Error(command); state.onCapture(); return capture(state.letter); },
        put:async file => { put.push(file); },keep:async () => ({ended:Promise.resolve(),end() { asked.push("may sleep"); }}),open:() => Promise.reject(new Error("no")),close:async () => { asked.push("closed"); }};
    const cards: {about: Record<string,string>; decided(allow: boolean, keep?: Keep): void}[] = [], agreed: {project: string; address: string}[] = [];
    let running: Running | undefined, count = 0;
    const ports: LoanPorts = {browsers:() => [{id:"p",name:"Pixel",agreed}],agree:(_id,project,address) => { agreed.push({project,address}); },inUse:() => Promise.resolve(false),
        start:async (_id,may) => running = await leadPhone(link,may,{all:() => own,add:o => { own.push(o); }}),
        ask(_of,_id,_tool,about,decided) { cards.push({about,decided}); return true; },withdraw:() => undefined,tell:() => undefined,note:() => undefined,forget:() => undefined,changed:() => undefined,id:() => "c" + count++,
        patience:signal => new Promise(done => { signal.addEventListener("abort",() => { done(); }); }),report:error => { throw error; }};
    const loans = createLoans(ports,phoneKind), never = new AbortController().signal;
    open.push(() => loans.stop());
    /** Asks, answers the card that comes, if one does. */
    async function borrow(address: string, allow = true) {
        const before = cards.length, answer = loans.borrow({project:"p1",session:"s",local:false},{address,reason:"r"},never);
        await Promise.race([answer,new Promise<void>(done => { const look = () => { if (cards.length > before) done(); else setTimeout(look,5); }; look(); })]);
        if (cards.length > before) cards.at(-1)!.decided(allow);
        return answer;
    }
    return {device:link,state,asked,own,put,cards,loans,borrow,never,running:() => running!};
}
const node = (kind: string, text: string, box: string, more = "clickable=\"true\"", app = "t.app") => `<node class="android.widget.${kind}" text="${text}" package="${app}" bounds="${box}" ${more}/>`;

it("an app of the agent is installed after one yes, and is free from then on", async () => {
    const p = phone();
    p.state.nodes = node("TextView","Signed out","[0,1][4,2]","") + node("Button","Sign in","[0,4][4,6]");
    expect(await p.borrow("test")).toMatchObject({state:"open",text:expect.stringContaining("Install one")});
    expect(p.cards[0].about).toMatchObject({device:"phone",browser:"Pixel",place:"test"});
    const app = await p.loans.install("s","/tmp/copy.apk");
    expect(app).toMatchObject({state:"started",installed:"t.app",text:expect.stringMatching(/Signed out[^]*Sign in/),pictureType:"image/png"});
    expect(await p.loans.act("s",[{do:"tap",ref:"a1"}],"r",p.never)).toMatchObject({state:"done",text:expect.stringContaining("Hello")});
    expect(p.cards).toHaveLength(1);
    expect([p.own,p.put,(await p.loans.log("s")).log]).toEqual([[{app:"t.app",first:"2026"}],["/tmp/copy.apk"],["log of 10123"]]);
    // Another app gets in front of the free one.
    p.state.all = [bar,bank];
    expect(await p.loans.act("s",[{do:"tap",ref:"a1"}],"r",p.never)).toMatchObject({state:"elsewhere",place:"kr.bank"});
    await p.loans.giveBack("s");
    expect(p.asked).toEqual(["pm install -R","input tap 2 5","am force-stop 't.app'","may sleep","closed"]);
});
it("says that the app of the agent crashed, once, also if another app is in front then", async () => {
    const p = phone(), crash = (app: string, pid: number) => "FATAL EXCEPTION: main\nProcess: " + app + ", PID: " + pid + "\njava.lang.IllegalStateException: empty title\n\tat t.Main\n";
    p.state.nodes = node("Button","Add","[0,4][4,6]");
    await p.borrow("test");
    await p.loans.install("s","/tmp/copy.apk");
    p.state.beforeAct = () => { p.state.crash = crash("kr.bank",7) + crash("t.app",8); };
    const said = await p.loans.act("s",[{do:"tap",ref:"a1"},{do:"tap",ref:"a1"}],"r",p.never);
    expect(said).toMatchObject({state:"stopped",done:1,text:expect.stringMatching(/^The app t\.app crashed: java\.lang\.IllegalStateException: empty title\n/)});
    expect((await p.loans.see("s")).text).not.toContain("crashed");
    p.state.beforeAct = () => { p.state.crash += crash("t.app",9); p.state.all = [bar,bank]; };
    expect(await p.loans.act("s",[{do:"tap",ref:"a1"}],"r",p.never)).toMatchObject({state:"stopped",place:"kr.bank",why:expect.stringContaining("The app t.app crashed")});
});
it("never replaces an app of the user, nor takes one of the same name for that of the agent", async () => {
    const p = phone();
    p.state.apk = "kr.shop";
    await p.borrow("test");
    expect(await p.loans.install("s","/tmp/copy.apk")).toMatchObject({state:"refused",why:expect.stringContaining("kr.shop.test")});
    p.own.push({app:"kr.shop",first:"2019"});
    await p.loans.giveBack("s");
    await p.borrow("test");
    expect(await p.loans.install("s","/tmp/copy.apk")).toMatchObject({state:"refused"});
    expect(p.asked.filter(a => a.startsWith("pm"))).toEqual(["pm install -R","pm install -R"]);
});
it("in an app of the user every tap is asked, and one yes counts for what was on the screen", async () => {
    const p = phone(), row = (name: string, top: number) => node("TextView",name,`[0,${top}][2,${top + 2}]`,"","kr.shop") + node("Button","Delete",`[2,${top}][4,${top + 2}]`,undefined,"kr.shop");
    p.state.nodes = row("Apple",2) + row("Pear",4);
    expect(await p.borrow("kr.shop")).toMatchObject({state:"open",address:"kr.shop"});
    expect(await p.loans.install("s","/tmp/copy.apk")).toMatchObject({state:"refused",why:expect.stringContaining("\"test\"")});
    const tap = async (ref: string, meanwhile?: () => void) => {
        const count = p.cards.length, answer = p.loans.act("s",[{do:"tap",ref}],"r",p.never);
        await expect.poll(() => p.cards.length).toBe(count + 1);
        meanwhile?.();
        p.cards.at(-1)!.decided(true);
        return answer;
    };
    expect(await tap("a2")).toMatchObject({state:"done"});
    expect(JSON.parse(p.cards.at(-1)!.about.steps)).toMatchObject([{do:"tap",name:"Delete",at:{x:50,y:50,width:50,height:25}}]);
    // The list moves up under the same button while the user thinks.
    expect(await tap("a2",() => { p.state.nodes = row("Pear",2) + row("Plum",4); })).toMatchObject({state:"done"});
    expect(await tap("a2",() => { p.state.nodes = row("Fig",2) + row("Date",4); })).toMatchObject({state:"stopped",done:0});
    expect(p.asked).toEqual(["input tap 3 5","input tap 3 3"]);
    expect(await p.loans.act("s",[{do:"key",text:"home"}],"r",p.never)).toMatchObject({state:"refused",why:expect.stringContaining("Keys are")});
});
it("a picture is not taken while another app comes in front", async () => {
    const p = phone();
    p.state.nodes = node("Button","Buy","[0,4][4,6]",undefined,"kr.shop");
    await p.borrow("kr.shop");
    p.state.onCapture = () => { p.state.all = [bar,bank]; };
    expect(await p.loans.see("s")).toMatchObject({state:"elsewhere",place:"kr.bank"});
    p.state.all = [bar,{id:"f7",app:"kr.shop"}]; p.state.onCapture = () => undefined;
    const seen = await p.loans.see("s");
    expect(pointsOf(seen.picture!)).toEqual(["....",...Array.from({length:7},() => "ssss")]);
});
const small = "[0,0][4,3]";
/** The agent's app is there, and that of the user is agreed to as well. */
async function both(own?: string) {
    const p = phone();
    await p.borrow("test");
    await p.loans.install("s","/tmp/copy.apk");
    await p.borrow("kr.shop");
    p.state.all = own ? [bar,{id:"f5",app:"t.app",box:own},shop] : [bar,shop];
    p.asked.length = p.cards.length = 0;
    return p;
}
it("looking around never presses anything, whatever it is told to move", async () => {
    const p = await both();
    p.state.nodes = node("Button","Buy","[0,5][4,6]",undefined,"kr.shop");
    await p.loans.see("s");
    for (const ref of ["a1","2,5","2,3"]) expect(await p.loans.act("s",[{do:"scroll",text:"down",ref}],"r",p.never)).toMatchObject({state:"done"});
    expect(p.asked).toEqual(["input swipe 2 6 2 5 400","input swipe 2 6 2 5 400","input swipe 2 6 2 2 400"]);
    expect(p.cards).toEqual([]);
    // The list has moved since the last look. To look further, that does not matter.
    p.state.nodes = node("Button","Sell","[0,5][4,6]",undefined,"kr.shop");
    expect(await p.loans.act("s",[{do:"scroll",text:"down",ref:"2,5"}],"r",p.never)).toMatchObject({state:"done"});
    // On a larger screen the same way is a press, and here the window has no room for more.
    p.state.all = [{...bar,box:"[3,0][4,900]"},{...shop,box:small}];
    expect(await p.loans.act("s",[{do:"scroll",text:"down"}],"r",p.never)).toMatchObject({state:"stopped",why:expect.stringContaining("too small")});
});
it("beside a small window of the agent the app of the user is not free, and nothing lands in it", async () => {
    const p = await both(small);
    p.state.nodes = node("Button","Mine","[0,1][4,3]");
    await p.loans.see("s");
    for (const ref of ["2,6","a1"]) {
        const answer = p.loans.act("s",[{do:"tap",ref}],"r",p.never);
        await expect.poll(() => p.cards.length).toBe(1);
        p.cards.pop()!.decided(true);
        expect(await answer).toMatchObject(ref === "a1" ? {state:"done"} : {state:"stopped",why:expect.stringContaining("not in the app in front")});
    }
    expect(p.asked).toEqual(["input tap 2 2"]);
    // It comes there only after the look.
    p.state.all = [bar,{id:"f5",app:"t.app"}];
    await p.loans.see("s");
    const plan = await p.running().plan([{do:"tap",ref:"2,6"}]);
    expect(plan.isFree).toBe(true);
    p.state.all = [bar,{id:"f5",app:"t.app",box:small},shop];
    expect(await plan.run()).toMatchObject({done:0,stopped:expect.stringContaining("Another app")});
});
it("a yes for what has no name counts only as long as it looks the same", async () => {
    const p = await both(), agree = async (step: {do: "tap" | "key"; ref?: string; text?: string}, letter: string) => {
        p.state.letter = "s";
        const answer = p.loans.act("s",[step],"r",p.never);
        await expect.poll(() => p.cards.length).toBe(1);
        p.state.letter = letter;
        p.cards.pop()!.decided(true);
        return answer;
    };
    // A map has a name, and the user looks at its picture all the same.
    p.state.nodes = node("View","Map","[0,1][4,7]",undefined,"kr.shop");
    await p.loans.see("s");
    expect(await agree({do:"tap",ref:"2,5"},"z")).toMatchObject({state:"stopped",done:0});
    p.state.nodes = "";
    await p.loans.see("s");
    for (const step of [{do:"tap" as const,ref:"2,5"},{do:"key" as const,text:"Enter"}]) {
        expect(await agree(step,"z")).toMatchObject({state:"stopped",done:0});
        expect(await agree(step,"s")).toMatchObject({state:"done"});
    }
    p.state.nodes = node("ImageView","","[0,4][4,6]",undefined,"kr.shop");
    await p.loans.see("s");
    expect(await agree({do:"tap",ref:"a1"},"z")).toMatchObject({state:"stopped",done:0});
    expect(await agree({do:"tap",ref:"a1"},"s")).toMatchObject({state:"done"});
    expect(p.asked).toEqual(["input tap 2 5","input keyevent 66","input tap 2 5"]);
});
it("puts the keyboard away only after a yes, once, and waits until it has gone", async () => {
    const p = await both(), keyboard = {id:"k1",app:"kr.keys",kind:"INPUT_METHOD"}, away = "input keyevent 111";
    p.state.all = [bar,keyboard,shop];
    // Without a name the user knows it only by the picture, and there the keyboard is.
    p.state.nodes = node("ImageView","","[0,4][4,6]",undefined,"kr.shop");
    await p.loans.see("s");
    expect(await p.loans.act("s",[{do:"tap",ref:"a1"}],"r",p.never)).toMatchObject({state:"refused",why:expect.stringContaining("back step")});
    expect([p.asked,p.cards]).toEqual([[],[]]);
    p.state.nodes = node("Button","Buy","[0,4][4,6]",undefined,"kr.shop");
    await p.loans.see("s");
    const answer = p.loans.act("s",[{do:"tap",ref:"a1"}],"r",p.never);
    await expect.poll(() => p.cards.length).toBe(1);
    expect(p.asked).toEqual([]);
    p.cards[0].decided(true);
    await expect.poll(() => p.asked).toEqual([away]);
    // It takes longer to go than one look.
    await new Promise(done => { setTimeout(done,700); });
    p.state.all = [bar,shop];
    expect(await answer).toMatchObject({state:"done"});
    expect(p.asked).toEqual([away,"input tap 2 5"]);
});
it("a keyboard that comes after the card has to go before the look counts", async () => {
    const p = await both(), keyboard = {id:"k1",app:"kr.keys",kind:"INPUT_METHOD",keys:5}, away = "input keyevent 111";
    p.state.nodes = node("ImageView","","[0,4][4,6]",undefined,"kr.shop");
    await p.loans.see("s");
    const answer = p.loans.act("s",[{do:"tap",ref:"a1"}],"r",p.never);
    await expect.poll(() => p.cards.length).toBe(1);
    // It lies over the edge of the place only, and that is enough to change how it looks.
    p.state.all = [bar,keyboard,shop];
    p.cards[0].decided(true);
    await expect.poll(() => p.asked).toEqual([away]);
    p.state.all = [bar,shop];
    expect(await answer).toMatchObject({state:"done"});
});
it("a screen that cannot be read says nothing about where the focus is", async () => {
    let count = 0;
    const holds = follow(async () => ++count === 1 ? {holds:"",which:"a"} : count < 4 ? false : undefined);
    expect([await holds(),await holds(),await holds(),await holds()]).toEqual(["",undefined,undefined,null]);
    // Through the phone itself, in which something moves as long as the app is busy.
    const p = await both(), field = (text: string) => `<node class="android.widget.EditText" text="${text}" package="kr.shop" bounds="[0,4][4,6]" clickable="true" focused="true"/>`, box = slowField(2500,{holds:""});
    p.state.nodes = field("");
    await p.loans.see("s");
    p.device.keep = box.link.keep; p.device.open = box.link.open;
    const answer = p.loans.act("s",[{do:"type",ref:"a1",text:"hello"}],"r",p.never);
    await expect.poll(() => p.cards.length).toBe(1);
    p.cards[0].decided(true);
    await expect.poll(() => box.state.copied).toBe("hello");
    p.state.isMoving = true;
    await expect.poll(() => box.state.holds,{timeout:5000}).not.toBe("");
    expect(box.state.holds).toBe("hello");
    p.state.nodes = field("hello"); p.state.isMoving = false;
    expect(await answer).toMatchObject({state:"done"});
    expect(box.state.copied).toBe("SECRET of the user");
},20_000);
it("the card names the key that is really pressed", async () => {
    const p = await both();
    void p.loans.act("s",[{do:"key",text:"E-n-t-e-r"}],"r",p.never);
    await expect.poll(() => p.cards.length).toBe(1);
    expect(JSON.parse(p.cards[0].about.steps)).toMatchObject([{do:"key",text:"enter"}]);
});
it("an app that somebody else installs in the same moment is not that of the agent", async () => {
    const p = phone();
    p.state.alongside = ["kr.game"];
    await p.borrow("test");
    expect(await p.loans.install("s","/tmp/copy.apk")).toMatchObject({installed:"t.app"});
    expect(p.own.map(o => o.app)).toEqual(["t.app"]);
});

/** One thing on USB, as the package `usb` hands it out. */
const onCable = (serialNumber: string, connect: () => Promise<void> = () => Promise.resolve()) => {
    const alternate = {alternateSetting:0,interfaceClass:255,interfaceSubclass:66,interfaceProtocol:1,endpoints:[]}, one = {interfaceNumber:0,claimed:false,alternate,alternates:[alternate]}, configuration = {configurationValue:1,interfaces:[one]};
    return {serialNumber,vendorId:1,productId:2,opened:false,open:connect,close:() => Promise.resolve(),configuration,configurations:[configuration]};
};
const usb = vi.hoisted(() => ({there:[] as unknown[]}));
vi.mock("usb",() => {
    const listed = (all: () => unknown[]) => ({getDevices:() => Promise.resolve(all()),addEventListener:() => undefined,removeEventListener:() => undefined});
    return {usb:listed(() => usb.there),webusb:listed(() => [])};
});
it("finds a phone on the cable without a choice before, also beside things that cannot be opened", async () => {
    const closed = {get configurations(): never { throw new Error("open error: Permission denied (os error 13)"); }};
    usb.there = [closed,onCable("ABC"),closed];
    expect(await phones.serials()).toEqual(["ABC"]);
    usb.there = [];
    expect(await phones.serials()).toEqual([]);
    await expect(phones.meet("ABC")).rejects.toMatchObject({code:"phone-missing"});
    usb.there = [closed];
    await expect(phones.serials()).rejects.toMatchObject({code:"phone-barred"});
});
it("says whether another program holds the phone or this computer does not let CCC open it", async () => {
    for (const [why,code] of [["open error: Resource busy (os error 16)","phone-busy"],["open error: Permission denied (os error 13)","phone-barred"]]) {
        usb.there = [onCable("ABC",() => Promise.reject(new Error(why)))];
        await expect(phones.meet("ABC")).rejects.toMatchObject({code});
    }
});

/** A phone whose app comes to a paste only after `late` ms, and then takes what is copied at that moment. */
function slowField(late: number, {holds = "old",isDeaf = false} = {}) {
    const state = {holds,copied:"SECRET of the user"}, answers: Buffer[] = [Buffer.from([0])];
    const link = {shell:async () => "there",keep:async () => ({ended:new Promise(() => undefined),end() {}}),open:async () => ({
        read:async () => answers.shift(),close() {},
        async write(data: Uint8Array) {
            const message = Buffer.from(data);
            if (message[0] === 8) { const words = Buffer.from(state.copied), head = Buffer.alloc(5); head.writeUInt32BE(words.length,1); answers.push(Buffer.concat([head,words])); }
            if (message[0] !== 9) return;
            state.copied = message.toString("utf8",14);
            answers.push(Buffer.concat([Buffer.from([1]),Buffer.alloc(8)]));
            if (message[9] && !isDeaf) setTimeout(() => { state.holds = state.copied; },late);
        }})} as unknown as Link;
    return {state,link};
}
const sure = () => Promise.resolve();
it("a busy app gets the text and never what the user had copied, which is back afterwards", async () => {
    const {state,link} = slowField(1500);
    await type(link,"hello",async () => state.holds,sure);
    expect(state).toEqual({holds:"hello",copied:"SECRET of the user"});
});
it("says so if a field takes no text", async () => {
    vi.useFakeTimers();
    try {
        const {state,link} = slowField(0,{isDeaf:true}), typed = expect(type(link,"hello",async () => state.holds,sure)).rejects.toThrow("did not take");
        await vi.advanceTimersByTimeAsync(30_000);
        await typed;
        expect(state).toEqual({holds:"old",copied:"SECRET of the user"});
    } finally { vi.useRealTimers(); }
});
it("does not write once the keys would go somewhere else", async () => {
    for (const calls of [1,2]) {
        const {state,link} = slowField(0);
        let count = 0;
        await expect(type(link,"hello",async () => state.holds,async () => { if (++count === calls) throw new Error("elsewhere"); })).rejects.toThrow("elsewhere");
        expect(state).toEqual({holds:"old",copied:"SECRET of the user"});
    }
});
it("a field that hands on the focus took the text, also if the next one looks the same", async () => {
    // One box for each digit of a code: all alike, only their order tells them apart.
    const {state,link} = slowField(50,{holds:""}), began = Date.now();
    await type(link,"4",follow(async () => state.holds === "4" ? {holds:"",which:"box1"} : {holds:state.holds,which:"box0"}),sure);
    expect(Date.now() - began).toBeLessThan(4000);
    expect(state).toEqual({holds:"4",copied:"SECRET of the user"});
    const boxes = (at: number) => readScreen(`<hierarchy><node bounds="[0,0][4,8]" package="t.app">${[0,1].map(i => `<node class="android.widget.EditText" package="t.app" bounds="[${i},0][${i + 1},2]" text="" focused="${i === at}"/>`).join("")}</node></hierarchy>`).places;
    expect(fieldIn(boxes(0))!.which).not.toBe(fieldIn(boxes(1))!.which);
});
it("writes also what the hint of an empty field says already", async () => {
    vi.useFakeTimers();
    try {
        const {state,link} = slowField(3000,{holds:"hello"}), written = type(link,"hello",async () => "hello",sure);
        await vi.advanceTimersByTimeAsync(3500);
        // Until then the app could still ask for what is copied.
        expect(state.copied).toBe("hello");
        await vi.advanceTimersByTimeAsync(5000);
        await written;
        expect(state.copied).toBe("SECRET of the user");
    } finally { vi.useRealTimers(); }
});
it("an app that comes between the look and the tap gets nothing", async () => {
    const p = await both(), late = {id:"o1",app:"kr.bank",kind:"APPLICATION_OVERLAY"};
    p.state.all = [bar,{id:"f5",app:"t.app"}];
    p.state.nodes = node("Button","Mine","[0,4][4,6]");
    await p.loans.see("s");
    // The focus stays where it was.
    p.state.beforeAct = () => { p.state.all = [bar,late,{id:"f5",app:"t.app"}]; p.state.front = "f5"; setTimeout(() => { p.state.beforeAct = () => undefined; p.state.all = [bar,{id:"f5",app:"t.app"}]; },500); };
    expect(await p.loans.act("s",[{do:"tap",ref:"a1"}],"r",p.never)).toMatchObject({state:"done"});
    expect(p.asked).toEqual(["input tap 2 5"]);
});
it.skipIf(process.platform === "win32")("the shell of the phone compares every window in the same breath", () => {
    const folder = mkdtempSync(join(tmpdir(),"ccc-windows-")), before = said([bar,shop]), run = (now: string, command: string) => {
        writeFileSync(join(folder,"said"),now);
        writeFileSync(join(folder,"dumpsys"),`#!/bin/sh\n[ "$2" = windows ] && grep -v mCurrentFocus= '${folder}/said' || cat '${folder}/said'\n`,{mode:0o755});
        return execFileSync("sh",["-c",onlyAt(sumOf(before),command)],{encoding:"utf8",env:{...process.env,PATH:folder + ":" + process.env.PATH}}).trim();
    };
    try {
        expect([run(before,"true"),run(before.replace("mHasPermanentDpad=false","x"),"true"),run(before,"false"),run(said([bar,{...bank,kind:"TOAST"},shop]),"true"),run(said([bar,shop],"c1"),"true")]).toEqual(["ccc-did","ccc-did","ccc-failed","",""]);
    } finally { rmSync(folder,{recursive:true,force:true}); }
});
it("nothing is pressed any more once the phone was given back", async () => {
    const p = await both();
    p.state.all = [bar,{id:"f5",app:"t.app"}];
    p.state.nodes = node("Button","Mine","[0,4][4,6]");
    await p.loans.see("s");
    const plan = await p.running().plan([1,2,3].map(() => ({do:"tap" as const,ref:"a1"}))), run = plan.run();
    await expect.poll(() => p.asked).toEqual(["input tap 2 5"]);
    await p.loans.giveBack("s");
    expect(await run).toMatchObject({done:1,stopped:expect.stringContaining("given back")});
    expect(p.asked.filter(a => a.startsWith("input"))).toHaveLength(1);
});
it("ends an app of the agent that went on after a sudden end", async () => {
    const p = phone();
    p.own.push({app:"kr.shop",first:"2020"},{app:"kr.bank",first:"2019"});
    await p.borrow("test");
    expect(p.asked).toEqual(["am force-stop 'kr.shop'"]);
});
