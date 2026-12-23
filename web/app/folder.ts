import type { App } from "./contract";

/** The name that the file manager of this computer has for its user. The page is only used on the computer of the server. */
export const folderLabel = /Mac/.test(navigator.platform) ? "Finder에서 열기" : /Win/.test(navigator.platform) ? "탐색기에서 열기" : "폴더 열기";
export async function showFolder(app: App, project: string, checkout?: string) {
    try { await app.request("folderReveal",{project,...(checkout ? {checkout} : {})}); }
    catch (error) { app.failed(error); }
}
