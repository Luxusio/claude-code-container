import { dialog, type BrowserWindow, type MessageBoxOptions } from "electron";

/** For test/app.mjs: the app runs without showing a window, taking the focus or appearing in the Dock, and the test answers
 *  the questions with `globalThis.answer`. */
export const unseen = process.env.CCC_DESKTOP_UNSEEN === "1";
type Answer = (options: MessageBoxOptions) => number;
async function tested(options: MessageBoxOptions) {
    const place = globalThis as {answer?: Answer};
    while (!place.answer) await new Promise(done => setTimeout(done,50));
    return place.answer(options);
}
/** Resolves with the number of the button. */
export async function tell(window: BrowserWindow | undefined, options: MessageBoxOptions) {
    if (unseen) return tested(options);
    return (await (window ? dialog.showMessageBox(window,options) : dialog.showMessageBox(options))).response;
}
