import { createRequire } from "node:module";
import type { IBuffer } from "@xterm/headless";
import type { Screen, TerminalSize } from "../domain/screen.js";
import { resizeLikeConsole } from "../domain/console-size.js";
import { consoleBuild } from "./windows-console.js";

/** Rows above the screen. The output that is kept as it was gives the page far more. */
const scrollback = 1000;
const load = createRequire(import.meta.url);

/** What @xterm/headless knows and its public interface does not tell. src/__tests__/terminal-picture.test.ts compares the result. */
interface Inner {
    _core: {
        coreService: {isCursorHidden: boolean};
        coreMouseService: {activeEncoding: string};
        buffer: {x: number; y: number; ybase: number; scrollTop: number; scrollBottom: number; savedX: number; savedY: number};
    };
}

/** The same terminal as in the page, so both agree about every output. It is loaded when the first session prints more than CCC keeps. */
export function headlessScreen(size: TerminalSize, plainLines: boolean): Screen {
    const {Terminal} = load("@xterm/headless") as typeof import("@xterm/headless");
    const {SerializeAddon} = load("@xterm/addon-serialize") as typeof import("@xterm/addon-serialize");
    const {Unicode11Addon} = load("@xterm/addon-unicode11") as typeof import("@xterm/addon-unicode11");
    const build = plainLines ? undefined : consoleBuild();
    const term = new Terminal({...size,scrollback,convertEol:plainLines,allowProposedApi:true,
        ...(build ? {windowsPty:{backend:"conpty" as const,buildNumber:build},reflowCursorLine:true} : {})}), serializer = new SerializeAddon();
    term.loadAddon(serializer);
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = "11";

    function lastCell(buffer: IBuffer) {
        const line = buffer.getLine(buffer.baseY + buffer.cursorY), wide = line?.getCell(term.cols - 1)?.getWidth() === 0;
        const column = term.cols - (wide ? 2 : 1);
        return {column,text:line?.getCell(column)?.getChars() || " "};
    }
    function draw() {
        const {coreService,coreMouseService,buffer} = (term as unknown as Inner)._core, {modes} = term;
        const set = (mode: string | number, on: boolean, usual = false) => on === usual ? "" : `\x1b[?${mode}${on ? "h" : "l"}`;
        let output = serializer.serialize({excludeModes:true});
        // A program that remembered a place goes back there.
        const {savedX,scrollTop,scrollBottom,ybase} = buffer, savedY = buffer.savedY - ybase;
        const saved = savedY >= 0 && savedY < term.rows && (savedX > 0 || savedY > 0);
        if (scrollTop > 0 || scrollBottom < term.rows - 1) output += `\x1b[${scrollTop + 1};${scrollBottom + 1}r`;
        if (saved) output += `\x1b[${savedY + 1};${Math.min(savedX,term.cols - 1) + 1}H\x1b7`;
        // This one moves the cursor, so it comes before the place of the cursor, which counts from the top of the region then.
        output += set(6,modes.originMode);
        const row = buffer.y + 1 - (modes.originMode ? scrollTop : 0);
        if (buffer.x < term.cols) output += `\x1b[${row};${buffer.x + 1}H`;
        else {
            // The next letter goes to a new line. Only a letter in the last column brings the cursor to that place.
            const last = lastCell(term.buffer.active);
            output += `\x1b[${row};${last.column + 1}H${last.text}`;
        }
        output += set(1,modes.applicationCursorKeysMode) + (modes.applicationKeypadMode ? "\x1b=" : "") + (modes.insertMode ? "\x1b[4h" : "")
            + set(45,modes.reverseWraparoundMode) + set(7,modes.wraparoundMode,true) + set(2004,modes.bracketedPasteMode) + set(1004,modes.sendFocusMode)
            + set(25,!coreService.isCursorHidden,true);
        const mouse = {none:0,x10:9,vt200:1000,drag:1002,any:1003}[modes.mouseTrackingMode];
        const encoding = {SGR:1006,SGR_PIXELS:1016}[coreMouseService.activeEncoding];
        return output + (mouse ? set(mouse,true) : "") + (encoding ? set(encoding,true) : "");
    }
    // xterm calls back in the order of the writes, before it reads what was written later.
    const after = <T>(act: () => T) => new Promise<T>((done,fail) => term.write("",() => {
        try { done(act()); }
        catch (error) { fail(error as Error); }
    }));
    return {
        write:output => term.write(output),
        resize({cols,rows}) { term.write("",() => { if (build) resizeLikeConsole(term,cols,rows); else term.resize(cols,rows); }); },
        picture:() => after(() => ({cols:term.cols,rows:term.rows,above:term.buffer.normal.baseY,output:draw()})),
        settled:() => after(() => undefined),
        dispose:() => term.dispose(),
    };
}
