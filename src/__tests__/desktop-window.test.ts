import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** Stand-in: Electron. The real one is in desktop/test, and `npm test` does not install it, so these modules have no types here. */
const load = (name: string) => import(`../../desktop/src/${name}.ts`);
type Item = {label?: string; accelerator?: string; click?(): void; submenu?: Item[]};
const {menus,electron} = vi.hoisted(() => {
    const menus: Item[][] = [];
    return {menus,electron:() => ({shell:{},clipboard:{},Menu:{setApplicationMenu() { /* nothing to show */ },buildFromTemplate(items: Item[]) { menus.push(items); return {popup() { /* nothing to show */ }}; }}})};
});
// It is found in one of the two places: with the packages of the app installed, and without.
vi.mock("electron",electron);
vi.mock("../../desktop/node_modules/electron/index.js",electron);

const real = process.platform;
beforeEach(() => { vi.resetModules(); menus.length = 0; });
afterEach(() => { Object.defineProperty(process,"platform",{value:real}); });
const on = (platform: string) => Object.defineProperty(process,"platform",{value:platform});
/** `theme`: what the script in the page answers once it differs from what it was told. */
function window() {
    let level = 0, waiting: ((now: string) => void)[] = [];
    const page = Object.assign(new EventEmitter(),{getZoomLevel:() => level,setZoomLevel(to: number) { level = to; },getZoomFactor:() => 1.2 ** level,
        insertCSS:async () => "",getURL:() => "http://127.0.0.1/#" + Math.random(),executeJavaScript:() => new Promise<string>(done => waiting.push(done))});
    const symbols: string[] = [];
    return {window:Object.assign(new EventEmitter(),{webContents:page,isDestroyed:() => false,isFullScreen:() => false,setTitleBarOverlay:({symbolColor}: {symbolColor: string}) => { symbols.push(symbolColor); }}),page,symbols,
        async theme(now: string) { const all = waiting; waiting = []; for (const done of all) done(now); await new Promise(done => setTimeout(done)); }};
}

it("knows a page that could not be loaded, whatever its address says",async () => {
    const page = new EventEmitter(), {shownPage} = await load("page"), shown = shownPage(page), fail = (code: number, main: boolean) => page.emit("did-fail-load",{},code,"","http://127.0.0.1/",main);
    page.emit("did-navigate",{},"http://127.0.0.1/");
    fail(-3,true);
    fail(-102,false);
    expect(shown.failed()).toBe(false);
    fail(-102,true);
    expect(shown.failed()).toBe(true);
    page.emit("did-navigate",{},"http://127.0.0.1/");
    expect(shown.failed()).toBe(false);
});
it("draws the buttons of Windows in the color of the page, also after the user moved within it",async () => {
    on("win32");
    const {window:w,page,symbols,theme} = window(), [{shownPage},{joinTitleBar}] = await Promise.all([load("page"),load("chrome")]);
    joinTitleBar(w,shownPage(page));
    page.emit("did-navigate",{},"http://127.0.0.1/");
    for (const now of ["light","dark","light"]) await theme(now);
    expect(symbols).toEqual(["#26262b","#e7e7e8","#26262b"]);
    // Only one follower stays after the page was loaded again.
    page.emit("did-navigate",{},"http://127.0.0.1/");
    await theme("dark");
    await theme("light");
    expect(symbols.slice(3)).toEqual(["#e7e7e8","#26262b"]);
});
it("keeps the size of the page that was chosen in a menu when it is loaded again",async () => {
    const {window:w,page} = window(), changed = vi.fn(), {zoom,contextMenu,applicationMenu} = await load("menu");
    on("win32");
    const change = zoom(w,0,changed);
    contextMenu(w,() => { /* no log */ },change);
    page.emit("context-menu",{},{linkURL:"",selectionText:"",isEditable:false,editFlags:{}});
    menus[0].find(i => i.label === "확대")!.click!();
    expect([page.getZoomLevel(),changed.mock.calls.length]).toEqual([0.5,1]);
    page.setZoomLevel(0);
    page.emit("did-finish-load");
    expect(page.getZoomLevel()).toBe(0.5);
    on("darwin");
    applicationMenu("CCC",{zoom:change});
    const items = menus[1].flatMap(m => m.submenu ?? []);
    items.find(i => i.accelerator === "Cmd+-")!.click!();
    items.find(i => i.accelerator === "Cmd+-")!.click!();
    page.emit("did-finish-load");
    expect(page.getZoomLevel()).toBe(-0.5);
    items.find(i => i.accelerator === "Cmd+0")!.click!();
    expect(page.getZoomLevel()).toBe(0);
});
it("keeps the top row free of the buttons of macOS in every size of the page",async () => {
    on("darwin");
    const {window:w,page} = window(), styles = new Map<string,string>(), places: {x: number; y: number}[] = [];
    let last = 0;
    Object.assign(page,{insertCSS:async (css: string) => { styles.set(String(++last),css); return String(last); },removeInsertedCSS:async (key: string) => { styles.delete(key); }});
    Object.assign(w,{setWindowButtonPosition:(place: {x: number; y: number}) => { places.push(place); }});
    const [{shownPage},{joinTitleBar}] = await Promise.all([load("page"),load("chrome")]), bar = joinTitleBar(w,shownPage(page));
    /** Of the header without a side bar, in points of the screen. */
    const room = () => [...styles.values()].flatMap(css => [...css.matchAll(/compact>main>header\{padding-left:([\d.]+)px/g)]).map(m => Math.round(Number(m[1]) * page.getZoomFactor()));
    page.emit("did-navigate",{},"http://127.0.0.1/");
    expect(room()).toEqual([86]);
    for (const level of [-3,5,0]) {
        page.setZoomLevel(level);
        bar.zoomed();
        await new Promise(done => setTimeout(done));
        expect(room()).toEqual([86]);
        // The buttons are 14 high, the row 45.
        const {y} = places.at(-1)!;
        expect(y > 0 && y + 14 < 45 * page.getZoomFactor()).toBe(true);
    }
    expect(places.at(-1)).toEqual({x:18,y:17});
});
it("brings the window back each time the page asks for it, as with a click on a notice",async () => {
    const {window:w,page} = window(), show = vi.fn(), {shownPage,followFocus} = await load("page"), place: {focus(): void} = {focus() { /* Chromium leaves a minimized window where it is */ }};
    Object.assign(page,{executeJavaScript:(script: string) => new Function("window","return " + script)(place) as Promise<unknown>});
    followFocus(w.webContents,shownPage(page),show);
    page.emit("did-navigate",{},"http://127.0.0.1/");
    for (const times of [1,2]) {
        place.focus();
        await new Promise(done => setTimeout(done));
        expect(show).toHaveBeenCalledTimes(times);
    }
});
