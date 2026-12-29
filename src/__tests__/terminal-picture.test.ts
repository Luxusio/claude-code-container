import { Unicode11Addon } from "@xterm/addon-unicode11";
import { Terminal } from "@xterm/headless";
import { describe, expect, it } from "vitest";
import { headlessScreen } from "../terminal/adapters/screen.js";
import { safeEnd } from "../terminal/domain/escapes.js";
import { TerminalReplay } from "../terminal/domain/replay.js";

const size = {cols:60,rows:16};
function terminal(cols = size.cols, rows = size.rows) {
    const term = new Terminal({cols,rows,scrollback:5000,allowProposedApi:true});
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = "11";
    return term;
}
const write = (term: Terminal, text: string) => new Promise<void>(done => term.write(text,done));

/** Everything a user or a program can tell apart: letters with their looks, the rows above, cursor and modes. */
async function look(term: Terminal, above = 200) {
    // Where the cursor really is shows only in what is printed next, for example at the end of a full line.
    const inner = (term as unknown as {_core: {coreService: {isCursorHidden: boolean}; coreMouseService: {activeEncoding: string}; buffer: {scrollTop: number; scrollBottom: number}}})._core;
    const modes = {...term.modes}, hidden = inner.coreService.isCursorHidden, mouse = inner.coreMouseService.activeEncoding, {scrollTop,scrollBottom} = inner.buffer;
    await write(term,"X\x1b[2mY");
    const {active} = term.buffer, rows = [];
    for (let y = Math.max(0,active.baseY - above); y < active.length; y++) {
        const line = active.getLine(y)!, cells = [];
        for (let x = 0; x < term.cols; x++) {
            const cell = line.getCell(x)!;
            cells.push([cell.getChars() || " ",cell.getWidth(),cell.getFgColorMode(),cell.getFgColor(),cell.getBgColorMode(),cell.getBgColor(),cell.isBold(),cell.isDim(),cell.isInverse(),cell.isUnderline()].join(","));
        }
        rows.push(cells.join("|"));
    }
    // Last, where a program goes that has remembered a place.
    const cursor = [active.cursorX,active.cursorY];
    await write(term,"\x1b8");
    return {remembered:[active.cursorX,active.cursorY],type:active.type,cursor,modes,hidden,mouse,scrollTop,scrollBottom,cols:term.cols,rows:term.rows,text:rows};
}
/** A page that opens now, as web/terminal/terminal.ts does it. */
async function opened(replay: TerminalReplay) {
    const term = terminal();
    let cursor = 0, caughtUp = false, first = true;
    while (!caughtUp) {
        const part = replay.read(cursor), picture = await part.picture;
        expect(part.gap,"only at the beginning").toBe(first && part.gap);
        if (picture) {
            term.resize(picture.cols,picture.rows);
            await write(term,picture.output);
        }
        let from = 0;
        for (const {at,cols,rows} of part.sizes) {
            await write(term,part.data.slice(from,at));
            term.resize(cols,rows);
            from = at;
        }
        await write(term,part.data.slice(from));
        ({cursor,caughtUp} = part);
        first = false;
    }
    return term;
}
/** The same numbers each time. */
function numbers(seed: number) {
    return (below: number) => {
        seed = Math.imul(seed ^ seed >>> 15,1 | seed) + 0x6d2b79f5 | 0;
        return (seed >>> 0) % below;
    };
}
const words = ["hello ","한글 ","😀","a","─│╭","wide 漢字 ","tab\t","x".repeat(70)];
function output(kind: string, next: (below: number) => number) {
    const at = () => `\x1b[${1 + next(16)};${1 + next(60)}H`, color = () => `\x1b[${[0,1,2,7,31,32,44,"38;5;" + next(256),"48;2;1;2;" + next(256)][next(9)]}m`;
    const word = () => words[next(words.length)];
    if (kind === "lines") return color() + word() + word() + (next(3) ? "" : "\r\n");
    if (kind === "agent") return next(4) ? `\x1b[2A\r\x1b[J${color()}box\x1b[0m\r\n${word()}\r\nend` : `${word()}\r\n`;
    return [at,color,word,() => "\x1b[K",() => "\x1b[2J",() => at() + "\x1b7",() => "\x1b8" + word(),() => `\x1b[${1 + next(4)};${8 + next(8)}r`,() => "\x1b[r",() => "\r\n",
        () => `\x1b[?${[1,7,25,1000,1002,1003,1004,1006,2004][next(9)]}${next(2) ? "h" : "l"}`,() => next(20) ? "" : `\x1b[?1049${next(2) ? "h" : "l"}`,
        () => `\x1b]0;title ${word()}\x07`,() => `\x1b]8;;https://example.org/${"p".repeat(next(300))}\x1b\\link\x1b]8;;\x1b\\`,() => "\x1bP+q" + "ab".repeat(next(40)) + "\x1b\\"][next(15)]();
}

describe("a page that opens a terminal after far more output than is kept", () => {
    it.each(["lines","agent","screen"].flatMap(kind => [1,2,3,4].map(seed => [kind,seed] as const)))("shows the same as one that followed: %s %i",async (kind,seed) => {
        const next = numbers(seed * 7919), replay = new TerminalReplay(size,at => headlessScreen(at,false)), followed = terminal();
        let printed = 0;
        const print = async (total: number) => {
            for (; printed < total;) {
                let text = "";
                while (text.length < 3000) text += output(kind,next);
                printed += text.length;
                // In pieces that break sequences, as they arrive.
                for (let i = 0; i < text.length;) { const n = 1 + next(700); void replay.append(text.slice(i,i + n)); i += n; }
                await write(followed,text);
                if (kind !== "screen" && !next(40)) {
                    const change = {cols:40 + next(40),rows:10 + next(10)};
                    replay.resize(change);
                    followed.resize(change.cols,change.rows);
                }
            }
        };
        for (const total of [262144 + 3000,300000 + next(30000),420000]) {
            await print(total);
            expect(replay.read(0).gap).toBe(true);
            const page = await opened(replay), copy = await opened(replay);
            // `look` prints, so the terminal that follows is compared through a page of its own only at the end.
            expect(await look(page)).toEqual(await look(copy));
        }
        expect(await look(await opened(replay))).toEqual(await look(followed));
    },60000);

    it("keeps the picture when the program has ended", async () => {
        const replay = new TerminalReplay(size,at => headlessScreen(at,false));
        void replay.append("\x1b[31mred\x1b[0m\r\n" + "line of text\r\n".repeat(30000) + "last");
        replay.close();
        const page = await opened(replay);
        expect(page.buffer.active.getLine(page.buffer.active.baseY + 15)!.translateToString(true)).toBe("last");
        expect((await opened(replay)).buffer.active.length).toBe(page.buffer.active.length);
    });
    it("asks a program that prints faster than anybody can read to wait", async () => {
        const replay = new TerminalReplay(size,at => headlessScreen(at,false)), wait = replay.append("0123456789\r\n".repeat(200000));
        expect(wait).toBeInstanceOf(Promise);
        await wait;
        expect(replay.append("more")).toBeUndefined();
    });
    it("preserves last-cell SGR and active pen SGR on deferred-wrap lines (Batch 8)", async () => {
        for (const tail of [
            "\x1b[1;31m" + "a".repeat(59) + "Z\x1b[0;32m",
            "\x1b[1;31m" + "a".repeat(58) + "한\x1b[0;32m",
            "\x1b[38;5;1;48;5;4m" + "a".repeat(59) + "Q\x1b[38;5;2m",
        ]) {
            const replay = new TerminalReplay(size,at => headlessScreen(at,false)), followed = terminal();
            const prefix = "line of text\r\n".repeat(25000);
            void replay.append(prefix + tail);
            await write(followed,prefix + tail);
            expect(replay.read(0).gap).toBe(true);
            expect(await look(await opened(replay))).toEqual(await look(followed));
        }
    });
});

it.each([
    ["plain",undefined,5,undefined],["a\x1b",undefined,1,undefined],["ab\x1b[12;",undefined,2,undefined],["ab\x1b[12;3H",undefined,9,undefined],["a\x1b[3\x1b[4",undefined,4,undefined],
    ["a\x1b(",undefined,1,undefined],["a\x1b(B",undefined,4,undefined],["\x1b]0;title",undefined,9,"command"],["more\x07x","command",6,undefined],["more\x07x","other",6,"other"],
    ["x\x1b","command",1,undefined],["\x1bPabc",undefined,5,"other"],["a\ud83d",undefined,1,undefined],["a\x1b[3\x18b",undefined,6,undefined],
] as const)("cuts %j only where nothing breaks",(text,before,safe,inside) => {
    expect(safeEnd(text,before)).toEqual({safe,inside});
});
