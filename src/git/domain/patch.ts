/** Patches as byte strings: one character per byte, so that every encoding and line end survives. */
export interface PatchLine { op: " " | "-" | "+"; text: string; eol: boolean }
export interface Hunk { oldStart: number; newStart: number; title: string; lines: PatchLine[] }
export interface Patch {
    /** Everything before the first hunk. With full object IDs it identifies both sides. */
    header: string;
    hunks: Hunk[];
    binary: boolean;
    added: boolean;
    deleted: boolean;
    oldMode?: string;
    newMode?: string;
    /** More than one patch, as for a file that became a link. Only usable as a whole. */
    several: boolean;
}
export function parsePatch(raw: string): Patch {
    const lines = raw.split("\n");
    if (lines.at(-1) === "") lines.pop();
    const first = lines.findIndex(l => l.startsWith("@@ "));
    const head = first < 0 ? lines : lines.slice(0,first);
    const value = (prefix: string) => head.find(l => l.startsWith(prefix))?.slice(prefix.length);
    const added = value("new file mode "), deleted = value("deleted file mode ");
    const patch: Patch = {header:head.join("\n"),hunks:[],binary:head.some(l => l.startsWith("Binary files ") || l === "GIT binary patch"),
        added:added !== undefined,deleted:deleted !== undefined,oldMode:value("old mode ") ?? deleted,newMode:value("new mode ") ?? added,several:false};
    if (first < 0) return patch;
    for (const line of lines.slice(first)) {
        const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/s.exec(line);
        const current = patch.hunks.at(-1);
        if (hunk) patch.hunks.push({oldStart:Number(hunk[1]),newStart:Number(hunk[2]),title:hunk[3],lines:[]});
        else if (line[0] === "\\") { const last = current?.lines.at(-1); if (last) last.eol = false; }
        else if (current && (line[0] === " " || line[0] === "+" || line[0] === "-")) current.lines.push({op:line[0],text:line.slice(1),eol:true});
        else { patch.several = true; break; }
    }
    return patch;
}

/** C-style quoting that every version of `git apply` reads, for any byte. */
export const quoted = (path: string) => '"' + path.replace(/[^ -~]|["\\]/g,c => c === '"' || c === "\\" ? "\\" + c : "\\" + c.charCodeAt(0).toString(8).padStart(3,"0")) + '"';

/**
 * A patch with only the chosen changed lines. Lines are counted over all hunks, starting at 0.
 * `forward` is applied to the old side (stage). Otherwise it is applied in reverse to the new side (unstage).
 * The side that is already there never changes. Only the other side is composed from the choice.
 */
export function selectLines(patch: Patch, chosen: ReadonlySet<number>, path: string, forward: boolean): string | undefined {
    const mine = forward ? "+" : "-", theirs = forward ? "-" : "+";
    let number = 0, all = true, any = false, shift = 0;
    const hunks: {hunk: Hunk; lines: PatchLine[]}[] = [];
    for (const hunk of patch.hunks) {
        const lines: PatchLine[] = [];
        let used = false;
        for (const line of hunk.lines) {
            const picked = chosen.has(number++);
            if (line.op === " ") lines.push({...line});
            else if (picked) { lines.push({...line}); used = true; }
            else { all = false; if (line.op === theirs) lines.push({...line,op:" "}); }
        }
        if (used) { any = true; hunks.push({hunk,lines}); }
    }
    if (!any) return undefined;
    const name = quoted("a/" + path), other = quoted("b/" + path);
    // The composed side exists only if it would without the choice, or if lines remain in it.
    const born = patch.added && (forward || all), gone = patch.deleted && (!forward || all);
    const out = [`diff --git ${name} ${other}`,...(born ? ["new file mode " + patch.newMode] : gone ? ["deleted file mode " + patch.oldMode] : []),
        "--- " + (born ? "/dev/null" : name),"+++ " + (gone ? "/dev/null" : other)];
    for (const {hunk,lines} of hunks) {
        const body = endings(lines,mine,forward);
        const count = (skip: string) => body.filter(l => l.op !== skip).length;
        const oldCount = count("+"), newCount = count("-");
        const start = forward ? hunk.oldStart : hunk.newStart, fixed = forward ? oldCount : newCount, made = forward ? newCount : oldCount;
        // A side without lines is numbered by the line before it.
        const position = start + shift + (fixed ? 0 : 1) - (made ? 0 : 1);
        shift += made - fixed;
        const [oldStart,newStart] = forward ? [start,position] : [position,start];
        out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
        for (const l of body) { out.push(l.op + l.text); if (!l.eol) out.push("\\ No newline at end of file"); }
    }
    return out.join("\n") + "\n";
}
/** Only the last line of a file can lack its line end. Lines that are no longer last in the composed side get one. */
function endings(lines: PatchLine[], mine: "+" | "-", forward: boolean) {
    const last = lines.map(l => l.op === " " || l.op === mine).lastIndexOf(true);
    return lines.flatMap((line,i): PatchLine[] => {
        if (line.eol || i >= last || (line.op !== " " && line.op !== mine)) return [line];
        if (line.op === mine) return [{...line,eol:true}];
        const kept: PatchLine = {...line,op:forward ? "-" : "+"}, whole: PatchLine = {...line,op:mine,eol:true};
        return forward ? [kept,whole] : [whole,kept];
    });
}
