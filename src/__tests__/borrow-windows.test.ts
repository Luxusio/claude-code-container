// How CCC starts and ends the Sandbox of Windows, with a stand-in for its program `wsb`. The real helper inside is in scripts/real-tests/borrow-windows.mjs.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { leadWindows } from "../borrow/adapters/windows/guest.js";
import { describe, windows } from "../borrow/adapters/windows/sandbox.js";
import type { Device } from "../borrow/ports/index.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

vi.mock("node:os",async original => ({...await original<typeof import("node:os")>(),freemem:() => 64 * 1024 ** 3}));
const isWindows = process.platform === "win32", platform = Object.getOwnPropertyDescriptor(process,"platform")!;
/** One file for each Sandbox that runs. A file `slow` holds a start back, `stuck` lets no stop through. */
const program = (state: string) => `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path"), at = name => path.join(${JSON.stringify(state)},name), [what,,given,,config] = process.argv.slice(2);
const running = () => fs.readdirSync(at("run"));
if (what === "list") console.log(JSON.stringify({WindowsSandboxEnvironments:running().map(Id => ({Id}))}));
if (what === "start") {
    const id = fs.existsSync(at("other")) ? require("node:crypto").randomUUID() : given, wait = () => { if (fs.existsSync(at("slow"))) return setTimeout(wait,10); fs.writeFileSync(at("run/" + id),""); fs.writeFileSync(path.join(/<HostFolder>([^<]*take)</.exec(config)[1],"ready.json"),'{"ok":true}'); console.log(JSON.stringify({Id:id})); };
    fs.writeFileSync(at("asked"),""); wait();
}
if (what === "stop") { if (fs.existsSync(at("stuck"))) { console.error("busy"); process.exit(1); } fs.rmSync(at("run/" + given)); }
`;
let home: string, state: string, open: Device[];
const at = (name: string) => join(state,name), running = () => readdirSync(at("run")), kept = () => readdirSync(join(home,".ccc","server","borrow","windows"));
beforeEach(() => {
    home = temporaryHome(); state = join(home,"state"); open = [];
    const folder = join(home,"Microsoft","WindowsApps");
    mkdirSync(folder,{recursive:true}); mkdirSync(at("run"),{recursive:true});
    writeFileSync(join(folder,"wsb.exe"),program(state)); chmodSync(join(folder,"wsb.exe"),0o755);
    for (const name of ["LOCALAPPDATA","HOME","USERPROFILE"]) vi.stubEnv(name,home);
    Object.defineProperty(process,"platform",{...platform,value:"win32"});
});
afterEach(async () => {
    for (const name of ["slow","stuck"]) rmSync(at(name),{force:true});
    for (const one of open) await one.close().catch(() => undefined);
    Object.defineProperty(process,"platform",platform);
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
const start = async (left?: AbortSignal) => { const own = await windows.start(() => undefined,left); open.push(own); return own; };

it.skipIf(isWindows)("starts one and leaves neither it nor its folder", async () => {
    const own = await start();
    expect([running().length,kept().length]).toEqual([1,1]);
    // Another session hears whose it is. Its user has nothing to close.
    await expect(start()).rejects.toThrow("another session");
    await own.close();
    expect([running(),kept()]).toEqual([[],[]]);
    await start();
});
it.skipIf(isWindows)("turns off one that was still starting when nobody wanted it any more", async () => {
    writeFileSync(at("slow"),"");
    const left = new AbortController(), first = start(left.signal);
    first.catch(() => undefined);
    await vi.waitFor(() => { expect(existsSync(at("asked"))).toBe(true); });
    left.abort();
    rmSync(at("slow"));
    await expect(first).rejects.toThrow("Nobody wants");
    expect([running(),kept()]).toEqual([[],[]]);
    await start();
});
it.skipIf(isWindows)("keeps what it needs to turn one off that did not end, and does so before the next", async () => {
    const own = await start(), [id] = running();
    writeFileSync(at("stuck"),"");
    await expect(own.close()).rejects.toThrow("busy");
    expect(readFileSync(join(home,".ccc","server","borrow","windows",kept()[0],"id"),"utf8")).toBe(id);
    await expect(start()).rejects.toThrow("could not be turned off");
    rmSync(at("stuck"));
    await start();
    expect(running()).not.toContain(id);
    expect([running().length,kept().length]).toEqual([1,1]);
});
it.skipIf(isWindows)("knows one that was still starting when the server ended, and turns it off as soon as it is there", async () => {
    const root = join(home,".ccc","server","borrow","windows"), id = "0d0d0d0d-0000-4000-8000-000000000000", put = () => { mkdirSync(join(root,"a"),{recursive:true}); writeFileSync(join(root,"a","id"),id); };
    put();
    expect([await windows.sweep(),kept()]).toEqual([1,["a"]]);
    await expect(start()).rejects.toThrow("still starting");
    writeFileSync(at("run/" + id),"");
    expect([await windows.sweep(),running(),kept()]).toEqual([0,[],[]]);
    // Nothing takes that long.
    put();
    utimesSync(join(root,"a","id"),1,1);
    expect([await windows.sweep(),kept()]).toEqual([0,[]]);
});
it.skipIf(isWindows)("turns off the one that Windows started, also under another name", async () => {
    writeFileSync(at("other"),"");
    const own = await start();
    expect(running()).toHaveLength(1);
    await own.close();
    expect([running(),kept()]).toEqual([[],[]]);
});
it.skipIf(isWindows)("has the name of the Sandbox before Windows starts it", async () => {
    writeFileSync(at("slow"),"");
    const first = start();
    await vi.waitFor(() => { expect(existsSync(at("asked"))).toBe(true); });
    const id = readFileSync(join(home,".ccc","server","borrow","windows",kept()[0],"id"),"utf8");
    rmSync(at("slow"));
    await first;
    expect(running()).toEqual([id]);
});
it.skipIf(isWindows)("tries again by itself to turn one off", async () => {
    const own = await start();
    writeFileSync(at("stuck"),"");
    vi.useFakeTimers({toFake:["setTimeout","clearTimeout"]});
    try {
        await expect(own.close()).rejects.toThrow("busy");
        rmSync(at("stuck"));
        await vi.advanceTimersByTimeAsync(30_000);
    } finally { vi.useRealTimers(); }
    await vi.waitFor(() => { expect([running(),kept()]).toEqual([[],[]]); },5000);
});
it.skipIf(isWindows)("looks for what is left once, also when it is asked twice in the same moment", async () => {
    const root = join(home,".ccc","server","borrow","windows");
    for (let i = 0; i < 6; i++) { mkdirSync(join(root,"a" + i),{recursive:true}); writeFileSync(join(root,"a" + i,"id"),"0e0e0e0e-0000-4000-8000-00000000000" + i); utimesSync(join(root,"a" + i,"id"),1,1); }
    expect(await Promise.all([windows.sweep(),windows.sweep()])).toEqual([0,0]);
    expect(kept()).toEqual([]);
});
it.skipIf(isWindows)("leaves somebody who turns it off if CCC ends while it still starts", async () => {
    writeFileSync(at("slow"),"");
    const first = start();
    await vi.waitFor(() => { expect(existsSync(at("asked"))).toBe(true); });
    windows.stop();
    rmSync(at("slow"));
    await first;
    expect(running()).toHaveLength(1);
    await vi.waitFor(() => { expect(running()).toEqual([]); },15_000);
},20_000);
it.skipIf(isWindows)("does not touch a Sandbox of the user", async () => {
    writeFileSync(at("run/0a0a0a0a-0000-4000-8000-000000000000"),"");
    await expect(start()).rejects.toThrow("Ask the user to close it");
    expect([running().length,existsSync(join(home,".ccc","server","borrow","windows")) ? kept() : []]).toEqual([1,[]]);
});
it.skipIf(isWindows)("cleans up after a server that ended suddenly, one after the other", async () => {
    const root = join(home,".ccc","server","borrow","windows"), id = "0b0b0b0b-0000-4000-8000-000000000000";
    for (const [name,own] of [["a","0c0c0c0c-0000-4000-8000-000000000000"],["b",id],["c",undefined]] as const) { mkdirSync(join(root,name),{recursive:true}); if (own) for (const [file,words] of [["id",own],["settled",""]]) writeFileSync(join(root,name,file),words); }
    writeFileSync(at("run/" + id),"");
    // The first one is gone already.
    await windows.sweep();
    expect([running(),kept()]).toEqual([[],[]]);
});
it("gives the Sandbox nothing of the computer but its folders and the network", () => {
    const said = describe("C:\\a & b");
    for (const part of ["<VGpu>Disable</VGpu>","<Networking>Enable</Networking>","<ClipboardRedirection>Disable</ClipboardRedirection>","C:\\a &amp; b"]) expect(said).toContain(part);
    expect(said.match(/<ReadOnly>\w+/g)).toEqual(["<ReadOnly>true","<ReadOnly>true","<ReadOnly>false"]);
});
/** A Windows that answers with these, one after the other. */
function guest(...all: object[]) {
    const folder = join(home,"guest"), [give,take] = ["give","take"].map(n => join(folder,n)), asked: {do: string}[] = [];
    for (const f of [give,take]) mkdirSync(f,{recursive:true});
    const timer = setInterval(() => {
        for (const name of readdirSync(give).filter(n => n.endsWith(".json") && !existsSync(join(take,n)))) {
            const ask = JSON.parse(readFileSync(join(give,name),"utf8")) as {do: string};
            asked.push(ask);
            writeFileSync(join(take,name + ".part"),JSON.stringify({ok:true,got:ask.do === "see" ? all.shift() : ask.do === "tap" ? {window:"7,8"} : {}}));
            renameSync(join(take,name + ".part"),join(take,name));
        }
    },10);
    return {asked,device:leadWindows({give,take},() => { clearInterval(timer); return Promise.resolve(); }).device};
}
const screen = {app:"a",title:"t",window:"7",lines:[],others:[],isCut:false,picture:{width:1,height:1,data:""}};
const box = {depth:0,kind:"ComboBox",name:"Kind",id:"",value:"Out",left:0,top:0,right:20,bottom:10,isFocused:false,isOff:false,isPassword:false};
it("says so if a window has more than could be read in time", async () => {
    const {device} = guest({...screen,isCut:true});
    expect((await device.see()).text).toContain("(cut:");
    await device.close();
});
it("touches a named place only in the window it was seen in, chooses from lists and brings other windows to the front", async () => {
    const {device,asked} = guest({...screen,lines:[box],others:[{title:"Ledger",window:"9"}]});
    const {text} = await device.see();
    expect(text).toContain('ComboBox "Kind" = "Out" [ref=w1]');
    expect(text).toContain('"Ledger" [ref=o1]');
    expect(await device.act([{do:"choose",ref:"w1",text:"In"},{do:"tap",ref:"w1"},{do:"tap",ref:"3,4"},{do:"tap",ref:"o1"}])).toEqual({done:4});
    expect(asked.slice(1)).toEqual([{do:"choose",x:10,y:5,window:"7",text:"In"},{do:"tap",x:10,y:5,window:"7"},{do:"tap",x:3,y:4},{do:"front",window:"9"}]);
    await device.close();
});
it("writes only into the window that was tapped", async () => {
    const {device,asked} = guest({...screen,lines:[{...box,kind:"Edit"}]});
    await device.see();
    expect(await device.act([{do:"type",ref:"w1",text:"x"}])).toEqual({done:1});
    expect(asked.slice(1)).toMatchObject([{do:"tap",window:"7"},{do:"keys",window:"7,8"},{do:"keys",window:"7,8"},{do:"write",text:"x",window:"7,8"}]);
    await device.close();
});
