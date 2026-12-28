import type { BrowserWindow, BrowserWindowConstructorOptions } from "electron";
import type { ShownPage } from "./page.js";

/** The top row of the page is the top row of the window. The page itself does not know about it: this adds a style to it,
 *  which relies on `.brand` and `main>header`, the two parts of that row in web/app/app.css. test/app.mjs measures that
 *  nothing lies under the buttons of the window. */
const mac = process.platform === "darwin";
/** Of macOS, in points of the screen. They are 14 high and stand in the middle of the row. */
const buttons = {x:18,y:17};
const row = 45, symbols = {light:"#26262b",dark:"#e7e7e8"};
export const chrome = (dark: boolean): BrowserWindowConstructorOptions => mac
    ? {titleBarStyle:"hidden",trafficLightPosition:buttons}
    : {titleBarStyle:"hidden",titleBarOverlay:{color:"#00000000",symbolColor:symbols[dark ? "dark" : "light"],height:row - 1}};

const moving = `
.brand,main>header{app-region:drag}
:is(.brand,main>header) :is(button,a,input,select,textarea,label,[role=button],[tabindex]),dialog,[popover]{app-region:no-drag}
/* A menu closes with a click beside it, and the open side bar of a narrow window lies above the row. A row that moves the window never tells the page of a click. */
:root:has([popover=auto]:popover-open) :is(.brand,main>header){app-region:no-drag}
@media(max-width:830px){body.menu>main>header{app-region:no-drag}}
`;
/** Without the side bar the header begins at the left edge: closed by the user, or in a narrow window.
 *  The buttons keep their size when the page gets another one by the zoom. */
const left = (zoom: number) => `
body>aside>.brand{padding-left:${82 / zoom}px}
body.compact>main>header{padding-left:${86 / zoom}px}
@media(max-width:830px){body>main>header{padding-left:${86 / zoom}px}}
`;
const right = `body>main>header{padding-right:calc(100vw - env(titlebar-area-width,100vw) + 8px)}`;

export function joinTitleBar(window: BrowserWindow, {document}: Pick<ShownPage,"document">) {
    const {webContents:page} = window;
    let room: Promise<string> | undefined;
    const add = (css: string) => page.insertCSS(css).catch(() => "");
    /** macOS hides the buttons in full screen. */
    function fit() {
        if (!mac) return;
        const full = window.isFullScreen();
        const old = room, factor = page.getZoomFactor();
        room = full ? undefined : add(left(factor));
        if (old) void old.then(key => page.removeInsertedCSS(key)).catch(() => undefined);
        // In a small page the row is lower than the usual place of the buttons.
        if (!full) window.setWindowButtonPosition({x:buttons.x,y:Math.min(buttons.y,Math.round((buttons.y + 7) * factor) - 7)});
    }
    page.on("did-navigate",(_event,url) => {
        room = undefined;
        if (!url.startsWith("http:")) return void add("html{app-region:drag}");
        void add(moving);
        if (mac) fit(); else { void add(right); void followTheme(); }
    });
    /** Windows draws its buttons in points of the screen, and the page is larger or smaller by the zoom. */
    let symbol: string = symbols.dark;
    const overlay = () => { if (!mac && !window.isDestroyed()) window.setTitleBarOverlay({color:"#00000000",symbolColor:symbol,height:Math.round(row * page.getZoomFactor()) - 1}); };
    window.on("enter-full-screen",fit).on("leave-full-screen",fit);

    /** Windows draws the buttons in one color, and the theme of the page can differ from the one of the system. */
    async function followTheme() {
        const followed = document();
        for (let shown = ""; !window.isDestroyed() && document() === followed;) {
            const now = await page.executeJavaScript(`new Promise(done => {
                const root = document.documentElement, look = () => { const now = root.dataset.theme === "light" ? "light" : "dark"; if (now !== ${JSON.stringify(shown)}) { seen.disconnect(); done(now); } };
                const seen = new MutationObserver(look); seen.observe(root,{attributeFilter:["data-theme"]}); look(); })`).catch(() => undefined) as keyof typeof symbols | undefined;
            if (!now || window.isDestroyed() || document() !== followed) return;
            symbol = symbols[now];
            overlay();
            shown = now;
        }
    }
    return {zoomed:() => { if (!mac) overlay(); else if (room) fit(); }};
}
