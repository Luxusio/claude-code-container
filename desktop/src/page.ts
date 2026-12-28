import type { WebContents } from "electron";

/** What the window shows. The address does not tell: it changes within one page, and a page that could not be loaded has it as well. */
export function shownPage(page: Pick<WebContents,"on">) {
    let document = 0, failed = false;
    page.on("did-navigate",() => { document++; failed = false; });
    // -3: something else is loaded instead.
    page.on("did-fail-load",(_event,code,_text,_url,isMainFrame) => { if (isMainFrame && code !== -3) { document++; failed = true; } });
    return {
        /** Another number for each page that was loaded. */
        document:() => document,
        /** Whether there is only the error page of Chromium. It never looks for the server again. */
        failed:() => failed,
    };
}
export type ShownPage = ReturnType<typeof shownPage>;

/** The page calls `window.focus()` when the user clicks one of its notices. Chromium does not bring back a minimized window for that,
 *  and tells the app nothing, so the function of the page is replaced by one that does. */
export function followFocus(page: Pick<WebContents,"on" | "executeJavaScript">, {document}: Pick<ShownPage,"document">, show: () => void) {
    page.on("did-navigate",(_event,url) => { if (url.startsWith("http:")) void follow(); });
    async function follow() {
        const followed = document();
        for (;;) {
            const asked = await page.executeJavaScript("new Promise(done => { window.focus = () => done(true); })").catch(() => false) as boolean;
            if (!asked || document() !== followed) return;
            show();
        }
    }
}
