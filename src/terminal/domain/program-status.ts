/** What a program says about itself with OSC 7501. It is text of the program: it only changes what is shown, never what is allowed. */
export const programStates = ["idle","working","done","blocked","error"] as const;
export type ProgramState = typeof programStates[number];

const longest = 4096, most = 256;
/** Several parts of one program can report. The one that needs the user most is shown. */
const order: ProgramState[] = ["blocked","error","working","done","idle"];
const name = /^[A-Za-z0-9_.+-]{1,32}$/, value = /^[A-Za-z0-9_.,+/=-]*$/;
const isId = (id: string) => id.length <= 128 && id.split("/").length <= 8 && id.split("/").every(part => name.test(part));

/** Undefined for a report that has to be ignored as a whole. Without an ID it is about the program itself, "". */
export function readReport(body: string): {id: string; state: ProgramState | "clear"} | undefined {
    const pairs = new Map<string,string>();
    for (const pair of body.split(":")) {
        const at = pair.indexOf("="), key = pair.slice(0,at).trim(), given = pair.slice(at + 1).trim();
        if (at > 0 && /^[a-z]{1,16}$/.test(key) && value.test(given)) pairs.set(key,given);
    }
    const state = pairs.get("state"), id = pairs.get("id");
    if (id !== undefined && !isId(id)) return undefined;
    const known = state === "clear" ? state : programStates.find(one => one === state);
    return known && {id:id ?? "",state:known};
}

/** A report, the question whether the terminal knows them, the begin of a prompt (OSC 133 A) and the reset of the terminal. */
const spoken = /\x1b(?:c|\]133;A[^\x07\x1b]*(?:\x07|\x1b\\)|\]7501;([^\x07\x1b]*)(?:\x07|\x1b\\))/g;
const pasting = /\x1b\[\?(?:\d+;)*2004(?:;\d+)*([hl])/g;
/** The begin of one of them at the end of the output. */
const begun = /\x1b(?:\](?:1(?:3(?:3(?:;(?:A[^\x07\x1b]*\x1b?)?)?)?)?|7(?:5(?:0(?:1(?:;[^\x07\x1b]*\x1b?)?)?)?)?)?)?$/;
/** The only thing a terminal may answer. It repeats nothing of what the program sent. */
export const reportAnswer = "\x1b]7501;?:states=" + programStates.join(",") + "\x1b\\";

/** Follows the reports in the output of one terminal. */
export class ProgramStatus {
    private readonly records = new Map<string,ProgramState>();
    private rest = "";
    private mode = "";
    /** The program takes a text with marks around it as one piece (mode 2004). */
    pastes = false;

    /** Undefined: it said nothing that still holds. */
    get state(): ProgramState | undefined {
        const states = new Set(this.records.values());
        return order.find(one => states.has(one));
    }
    /** `asked`: the program waits for `reportAnswer`. */
    read(output: string): {asked: boolean} {
        let asked = false;
        const modes = this.mode + output, set = [...modes.matchAll(pasting)].at(-1);
        if (set) this.pastes = set[1] === "h";
        this.mode = modes.slice(-32);
        if (!this.rest && !output.includes("\x1b")) return {asked};
        const text = this.rest + output;
        for (const [whole,body] of text.matchAll(spoken)) {
            if (whole === "\x1bc") this.records.clear();
            else if (body === undefined) this.over();
            else if (body.trim() === "?") asked = true;
            else if (whole.length <= longest) this.take(body);
        }
        const [rest = ""] = begun.exec(text.slice(-longest)) ?? [];
        this.rest = rest;
        return {asked};
    }
    private take(body: string) {
        const report = readReport(body);
        if (!report) return;
        const {id,state} = report;
        if (state === "clear") {
            for (const one of [...this.records.keys()]) if (!id || one === id || one.startsWith(id + "/")) this.records.delete(one);
            return;
        }
        // The one that was not heard of for the longest time goes first.
        this.records.delete(id);
        if (this.records.size === most) this.records.delete(this.records.keys().next().value!);
        this.records.set(id,state);
    }
    /** The program is back at the prompt: nothing works or waits any more. */
    private over() {
        for (const [id,state] of [...this.records]) if (state !== "done" && state !== "error") this.records.delete(id);
    }
    /** The user has seen how it ended. */
    seen() {
        for (const [id,state] of [...this.records]) if (state === "done" || state === "error") this.records.delete(id);
    }
}
