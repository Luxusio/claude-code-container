import { createHash } from "node:crypto";
import { Elsewhere, Unfit, type May } from "../../ports/index.js";

export interface Box { left: number; top: number; right: number; bottom: number }
/** One that is on the screen now. */
export interface Window extends Box { id: string; app: string; kind: string }

/** Which windows there are, and which one gets the keys. Android tells that in two places. */
export const askWindows = "dumpsys window windows; dumpsys window displays | grep mCurrentFocus=";
/** Every line that `readWindows` goes by. */
const telling = "^ *(Window #|#[0-9]+ Window[{]|isVisible=|mOwnerUid=|mAttrs=[{]|Frames: |mGivenContentInsets=|mCurrentFocus=)|SkRegion[(]", isTelling = new RegExp(telling);
export const sumOf = (said: string) => createHash("sha256").update(said.split("\n").filter(l => isTelling.test(l)).map(l => l + "\n").join("")).digest("hex");
/** Runs a command only if the windows are still those of `sum`, asked in the same breath. Says `ccc-did` or `ccc-failed` if it ran. */
export const onlyAt = (sum: string, command: string) => "if [ \"$( { " + askWindows + "; } | grep -aE '" + telling + "' | sha256sum | cut -c1-64)\" = " + sum + " ]; then " + command + " && echo ccc-did || echo ccc-failed; fi";
/** What Android answers to that, the topmost window first. Undefined if it cannot be read for sure: an app may write what it wants into the title of its window. */
export function readWindows(said: string): {all: Window[]; front?: Window} | undefined {
    const all: Window[] = [], ids = new Set<string>(), from = said.search(/^ {2}Window #/m), listed = from < 0 ? "" : said.slice(from), end = listed.search(/^ {0,2}(?!Window #)\S/m);
    // No list goes on after its end: then something in it was written by an app.
    const after = end < 0 ? "" : listed.slice(end);
    if (/^ *Window #/m.test(after)) return undefined;
    for (const [,id,rest] of (end < 0 ? listed : listed.slice(0,end)).matchAll(/^ {2}Window #\d+ Window\{(\w+) [^\n]*\n([^]*?)(?=^ {2}Window #|(?![^]))/gm)) {
        if (ids.has(id)) return undefined;
        ids.add(id);
        const one = (words: RegExp) => { const found = [...new Set([...rest.matchAll(words)].map(m => m[1]))]; return found.length === 1 ? found[0] : undefined; };
        const isSeen = one(/^\s*isVisible=(true|false)\s*$/gm), app = one(/^\s*mOwnerUid=\d+ [^\n]*?\bpackage=([\w.]+)/gm), kind = one(/^\s*mAttrs=\{[^\n]*? ty=(\w+)/gm);
        const box = one(/^\s*Frames: [^\n]*?\bframe=(\[-?\d+,-?\d+\]\[-?\d+,-?\d+\])/gm)?.match(/-?\d+/g)?.map(Number);
        if (isSeen === "false") continue;
        if (!isSeen || !app || !kind || !box) return undefined;
        const [left,over,right,bottom] = box;
        // A keyboard has the whole screen, and says where it really is.
        const keyboard = kind === "INPUT_METHOD" ? [over + Number(one(/^\s*mGivenContentInsets=\[-?\d+,(-?\d+)\]/gm)),...[...rest.matchAll(/SkRegion\(([(),\d]+)\)/g)].flatMap(([,all]) => [...all.matchAll(/\((\d+),(\d+),/g)].map(m => Number(m[2])))] : [];
        const top = keyboard.length > 1 && keyboard.every(y => y >= over && y <= bottom) ? Math.min(...keyboard) : over;
        if (right > left && bottom > top) all.push({id,app,kind,left,top,right,bottom});
    }
    // Later lists name some of these windows again, and others that are about to go. As long as one of those is seen, nothing is sure.
    for (const [own,id] of after.matchAll(/^ {2}[^\n]*#\d+ Window\{(\w+) [^\n]*(?:\n {3}[^\n]*)*/gm)) if (!ids.has(id) && /^ *isVisible=true/m.test(own)) return undefined;
    const front = [...new Set([...said.matchAll(/^\s*mCurrentFocus=Window\{(\w+) /gm)].map(m => m[1]))];
    if (!all.length || front.length > 1) return undefined;
    return {all,front:all.find(w => w.id === front[0])};
}
export const meet = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const system = "com.android.systemui";
/** Which app the agent may see now, and what lies over it. Throws if the user has not agreed to what is there. */
export function lookOf({all,front}: NonNullable<ReturnType<typeof readWindows>>, may: May): {app: string; seen: Window[]; over: Window[]; all: Window[]} {
    if (!front) throw new Unfit("The phone does not say which window is in front. Try again in a moment. If it stays so, ask the user to look at the phone.");
    if (front.app === system) throw new Unfit("The phone is locked, or its notifications are open. Ask the user to unlock it.");
    if (!may(front.app)) throw new Elsewhere(front.app);
    // Through an app that is not opaque the ones behind it can be seen.
    for (const [i,own] of all.entries()) if (may(own.app)) {
        // A keyboard stays behind a dialog that was opened while somebody typed. The picture has none of it.
        const behind = all.slice(i + 1).find(w => !may(w.app) && w.kind !== "INPUT_METHOD" && meet(own,w));
        if (behind) throw new Elsewhere(behind.app);
    }
    return {app:front.app,seen:all.filter(w => may(w.app)),over:all.filter(w => !may(w.app)),all};
}
