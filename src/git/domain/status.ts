export type Layer = "staged" | "unstaged" | "untracked";
export type Change = {path: string; code: string; layer: Layer};

const conflicts = new Set(["DD","AU","UD","UA","DU","AA","UU"]);

// Porcelain v1 -z preserves spaces, tabs and newlines. --no-renames keeps
// every record self-contained, even when the byte limit cuts off the stream.
export function parseStatus(raw: string, truncated: boolean) {
    const [header, ...records] = raw.split("\0");
    if (!header.startsWith("## ")) throw Error("Missing Git branch");
    const branch = header.slice(3).replace(/^(No commits yet on |Initial commit on )/,"");
    const changes: Change[] = [];
    records.pop(); // empty terminator or a partial final record
    for (const record of records) {
        if (changes.length >= 1000) { truncated = true; break; }
        const path = record.slice(3);
        const code = record.slice(0,2);
        if (record[2] !== " " || !path || path.includes("\ufffd") || path.endsWith("/")) {
            truncated = true;
            continue;
        }
        if (code === "??") changes.push({path, code:"?", layer:"untracked"});
        else if (conflicts.has(code)) changes.push({path, code:"U", layer:"unstaged"});
        else {
            if (code[0] !== " ") changes.push({path, code:code[0], layer:"staged"});
            if (code[1] !== " ") changes.push({path, code:code[1], layer:"unstaged"});
        }
    }
    return { branch, changes:changes.slice(0,1000), truncated:truncated || changes.length > 1000 };
}

export function preview(text: string, truncated: boolean, untracked = false) {
    if (text.includes("\0") || (!untracked && /^Binary files .* differ$/m.test(text))) {
        return { lines: [], binary:true, truncated:false };
    }
    const lines = text.split("\n", 1501);
    if (lines.length > 1500) { lines.pop(); truncated = true; }
    else if (lines.at(-1) === "") lines.pop();
    return { binary:false, truncated, lines:lines.map(line=>untracked ? "+"+line : line) };
}
