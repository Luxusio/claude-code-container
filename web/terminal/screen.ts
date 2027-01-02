import { Terminal } from "@xterm/xterm";
import { resizeLikeConsole } from "../../src/terminal/domain/index.js";
import type { App } from "../app/contract";
import type { Session } from "../app/store";
import type { Output, Size } from "./terminal";

/** What is on the screen of this terminal now. */
export function rowsOf(term: Terminal) {
    const {active} = term.buffer;
    return Array.from({length:term.rows},(_,i) => active.getLine(active.baseY + i)?.translateToString(true) ?? "");
}
/** Lines are where the program put them only if the terminal had the same size then. */
export async function printAt(term: Terminal, data: string, sizes: readonly (Size & {at: number})[], over: () => boolean) {
    const write = (part: string) => new Promise<void>(done => term.write(part,done));
    let from = 0;
    for (const {at,cols,rows} of sizes) {
        if (at > from) await write(data.slice(from,at));
        from = Math.max(from,at);
        if (over()) return;
        if (term.cols !== cols || term.rows !== rows) {
            if (term.options.windowsPty?.backend) resizeLikeConsole(term,cols,rows);
            else term.resize(cols,rows);
        }
    }
    if (from < data.length) await write(data.slice(from));
}

/** Follows the screen of a session that is not shown. `told` hears what stands there whenever the program has printed. It types nothing and takes the input from nobody. */
export async function followScreen(request: App["request"], {project,id}: Pick<Session,"project" | "id">, told: (screen: string) => void, signal: AbortSignal) {
    // The name of a window would tell that this window is there for the input.
    const client = crypto.randomUUID(), term = new Terminal({allowProposedApi:true,scrollback:0}), over = () => signal.aborted;
    try {
        for (let after = 0; !over();) {
            try {
                const {data,cursor,gap,picture,exited,cols,rows,sizes = [{at:0,cols,rows}]} = await request<Output>("sessionRead",{project,id,client,after,wait:after ? 5000 : 0},signal);
                if (gap) { term.reset(); if (picture) await printAt(term,picture.output,[{at:0,...picture}],over); }
                await printAt(term,data,sizes,over);
                if (over()) return;
                if (cursor !== after) told(rowsOf(term).join("\n"));
                after = cursor;
                if (exited) return;
            } catch {
                // The page tells by itself that the server is away. Without the screen the general words stay.
                if (!over()) await new Promise(done => setTimeout(done,2000));
            }
        }
    } finally { term.dispose(); }
}
