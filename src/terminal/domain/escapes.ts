/** A text of the program to the terminal that is still open: a title, a link or the like. */
export type Inside = "command" | "other" | undefined;
const command = /[\]\u009d]/, text = /[PX^_\u0090\u0098\u009e\u009f]/;

/** Where the output can be cut without breaking a control sequence or a character in two. What follows `safe` belongs together
 *  with the output that comes next. A long text such as an image is cut all the same, and `inside` says what is open then. */
export function safeEnd(output: string, before: Inside): {safe: number; inside: Inside} {
    let state: "plain" | "escape" | "sequence" | "text" = before ? "text" : "plain", inside = before, begin = 0;
    for (let i = 0; i < output.length; i++) {
        const code = output.charCodeAt(i);
        if (code === 0x1b) {
            state = "escape";
            begin = i;
            inside = undefined;
        } else if (state === "plain" && code >= 0x80 && code < 0xa0 || state === "escape" && code >= 0x30) {
            const c = output[i];
            if (state === "plain") begin = i;
            const kind = command.test(c) ? "command" as const : text.test(c) ? "other" as const : undefined;
            state = kind ? "text" : c === "[" || code === 0x9b ? "sequence" : "plain";
            inside = kind;
        } else if (code === 0x18 || code === 0x1a || state === "sequence" && code >= 0x40
            || state === "text" && (code === 0x9c || code === 7 && inside === "command")) {
            state = "plain";
            inside = undefined;
        }
    }
    if (state === "escape" || state === "sequence") return {safe:begin,inside:undefined};
    const half = output.length > 0 && /[\uD800-\uDBFF]$/.test(output);
    return {safe:output.length - (half ? 1 : 0),inside};
}
/** Opens such a text again, so that the rest of it is not shown as letters. */
export const reopened = (inside: Inside) => inside === "command" ? "\x1b]7777;" : inside === "other" ? "\x1bX" : "";
