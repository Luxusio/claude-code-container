export interface FileText { bom: string; newline: "\n" | "\r\n"; text: string; /** Line ends of more than one kind. They stay as they are. */ mixed: boolean }

/** What the editor shows. `encode` gives back the same characters for every file.
 *  With one kind of line end the editor works with \n. Otherwise each \r stays in the text, where the editor marks it. */
export function decode(content: string): FileText {
    const bom = content.startsWith("\uFEFF") ? "\uFEFF" : "", body = content.slice(bom.length);
    if (!body.includes("\r")) return {bom,newline:"\n",text:body,mixed:false};
    const text = body.replaceAll("\r\n","\n");
    return !text.includes("\r") && text.replaceAll("\n","\r\n") === body ? {bom,newline:"\r\n",text,mixed:false} : {bom,newline:"\n",text:body,mixed:true};
}
export const encode = ({bom,newline}: Pick<FileText,"bom" | "newline">, text: string) => bom + (newline === "\n" ? text : text.replaceAll("\n",newline));
interface Difference { from: number; to: number; insert: string }
/** The one part in which two texts differ. `at`: where they stand. */
function part(before: string, after: string, at: number): Difference {
    const most = Math.min(before.length,after.length);
    let from = 0, same = 0;
    while (from < most && before[from] === after[from]) from++;
    // A sign of two halves stays whole.
    if (/[\ud800-\udbff]/.test(before[from - 1] ?? "")) from--;
    while (same < most - from && before[before.length - 1 - same] === after[after.length - 1 - same]) same++;
    if (/[\udc00-\udfff]/.test(before[before.length - same] ?? "")) same--;
    return {from:at + from,to:at + before.length - same,insert:after.slice(from,after.length - same)};
}
const mostSteps = 500;
/** The lines that stay, as pairs of their numbers: the shortest way from one text to the other (Myers). Undefined if they differ too much for that. */
function staying(a: string[], b: string[]) {
    const reach: number[][] = [], most = Math.min(mostSteps,a.length + b.length), zero = most + 1;
    let last = new Array<number>(2 * most + 3).fill(0);
    /** Whether the way comes from a line that is new, not from one that is gone. */
    const down = (v: number[], d: number, k: number) => k === -d || (k !== d && v[zero + k - 1] < v[zero + k + 1]);
    for (let d = 0; d <= most; d++) {
        reach.push(last);
        const v = last = [...last];
        for (let k = -d; k <= d; k += 2) {
            let x = down(v,d,k) ? v[zero + k + 1] : v[zero + k - 1] + 1;
            while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++;
            v[zero + k] = x;
            if (x < a.length || x - k < b.length) continue;
            const pairs: [number,number][] = [];
            for (let at = k; d >= 0; d--) {
                const from = reach[d], fresh = down(from,d,at), start = d === 0 ? 0 : fresh ? from[zero + at + 1] : from[zero + at - 1] + 1;
                while (x > start) pairs.push([--x,x - at]);
                at += fresh ? 1 : -1;
                x = fresh ? start : start - 1;
            }
            return pairs.reverse();
        }
    }
    return undefined;
}
/** Where two texts differ, for an editor that keeps the cursor and the view in all the rest. */
export function differences(before: string, after: string): Difference[] {
    const a = before.split(/(?<=\n)/), b = after.split(/(?<=\n)/), pairs = staying(a,b);
    if (!pairs) return [part(before,after,0)];
    const found: Difference[] = [];
    let i = 0, j = 0, at = 0;
    for (const [x,y] of [...pairs,[a.length,b.length]]) {
        const old = a.slice(i,x).join(""), now = b.slice(j,y).join("");
        if (old !== now) found.push(part(old,now,at));
        at += old.length + (a[x]?.length ?? 0);
        i = x + 1;
        j = y + 1;
    }
    return found;
}
