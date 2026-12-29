// What Playwright cannot do by itself: letters that a Korean keyboard composes, and files that are dropped from outside. Chromium takes both
// as real input through its debugger. Firefox and WebKit offer no such way, so there the page gets the events of these browsers, in their order.
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { delay } from "./kit.mjs";

export const engineOf = page => page.context().browser()?.browserType().name() ?? "chromium";

/** `syllables`: for each its steps, for example ["ㅎ","하","한"]. Anything else is typed. */
export async function compose(page, syllables) {
    const engine = engineOf(page), keys = engine === "chromium" ? await page.context().newCDPSession(page) : undefined;
    for (const parts of syllables) {
        if (parts.length === 1 && !/[가-힣ㄱ-ㅎ]/.test(parts[0])) { await page.keyboard.type(parts[0]); continue; }
        if (keys) {
            for (const text of parts) { await keys.send("Input.imeSetComposition",{text,selectionStart:text.length,selectionEnd:text.length}); await delay(40); }
            await keys.send("Input.insertText",{text:parts.at(-1)}); await delay(30);
            continue;
        }
        for (const [i,text] of [...parts,parts.at(-1)].entries()) {
            await page.evaluate(({text,before,first,last,safari}) => {
                const field = document.activeElement, end = field.selectionEnd;
                const says = (type, more = {}) => field.dispatchEvent(new CompositionEvent(type,{data:text,bubbles:true,cancelable:true,composed:true,...more}));
                const wrote = (inputType, isComposing) => field.dispatchEvent(new InputEvent("input",{data:text,inputType,isComposing,bubbles:true,composed:true}));
                const key = isComposing => field.dispatchEvent(new KeyboardEvent("keydown",{key:"Process",keyCode:229,which:229,isComposing,bubbles:true,cancelable:true,composed:true}));
                // WebKit tells of the key after what it did, Firefox before.
                if (!safari) key(!first);
                if (first) says("compositionstart",{data:""});
                if (!last) says("compositionupdate");
                field.setRangeText(text,end - before.length,end,"end");
                if (!last) wrote("insertCompositionText",true);
                else if (safari) { wrote("insertFromComposition",true); says("compositionend"); }
                else { says("compositionend"); wrote("insertCompositionText",false); }
                if (safari) key(!last);
            },{text,before:i ? parts[i - 1] : "",first:!i,last:i === parts.length,safari:engine === "webkit"});
            await delay(40);
        }
    }
    await keys?.detach();
}

/** Files of the file manager, let go over the middle of `target`. */
export async function dropFiles(page, target, ...files) {
    const box = await target.boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
    if (engineOf(page) === "chromium") {
        const cdp = await page.context().newCDPSession(page);
        for (const type of ["dragEnter","dragOver","drop"]) await cdp.send("Input.dispatchDragEvent",{type,x,y,data:{items:[],files,dragOperationsMask:1}});
        return cdp.detach();
    }
    const contents = files.map(file => { try { return [basename(file),readFileSync(file).toString("base64")]; } catch { return [basename(file)]; } });
    await page.evaluate(({contents,x,y}) => {
        const data = new DataTransfer(), at = document.elementFromPoint(x,y);
        for (const [name,text] of contents) {
            const file = new File(text === undefined ? [] : [Uint8Array.from(atob(text),c => c.charCodeAt(0))],name,{type:/\.png$/.test(name) ? "image/png" : /\.jpe?g$/.test(name) ? "image/jpeg" : ""});
            // The browser knows pictures by their names. A folder comes as a file that cannot be read.
            if (text === undefined) for (const read of ["arrayBuffer","text","slice","stream"]) Object.defineProperty(file,read,{value() { throw new DOMException("not readable","NotReadableError"); }});
            data.items.add(file);
        }
        for (const type of ["dragenter","dragover","drop"]) at.dispatchEvent(new DragEvent(type,{dataTransfer:data,clientX:x,clientY:y,bubbles:true,cancelable:true,composed:true}));
    },{contents,x,y});
}

/** A syllable that Enter ends: that key belongs to the keyboard program, and the page must do nothing with it. Safari says that the syllable has
 *  ended before it tells of the key, so there only its number 229 says whose it is. */
export async function endWithEnter(page, parts) {
    const engine = engineOf(page);
    await compose(page,[parts]);
    await page.evaluate(({text,safari}) => {
        const field = document.activeElement, says = type => field.dispatchEvent(new CompositionEvent(type,{data:text,bubbles:true,composed:true}));
        const key = isComposing => field.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",code:"Enter",keyCode:229,which:229,isComposing,bubbles:true,cancelable:true,composed:true}));
        says("compositionstart");
        if (!safari) key(true);
        says("compositionend");
        if (safari) key(false);
    },{text:parts.at(-1),safari:engine === "webkit"});
}
