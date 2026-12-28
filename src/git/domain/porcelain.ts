/** Readers for `git status --porcelain=v2 -z` and friends. */
export interface Entry {
    /** XY as Git reports it, "??" for untracked. */
    code: string;
    path: string;
    from?: string;
    submodule: boolean;
    modes: string[];
    hashes: string[];
}
export interface ParsedStatus { head: string; branch: string; detached: boolean; upstream?: string; ahead?: number; behind?: number; entries: Entry[]; truncated: boolean;
    /** Changes whose name cannot be passed back. The new files among them. */
    unlisted: number; unlistedNew: number }

const fields = (text: string, count: number) => {
    const parts: string[] = [];
    let at = 0;
    for (let i = 0; i < count; i++) {
        const next = text.indexOf(" ",at);
        if (next < 0) return undefined;
        parts.push(text.slice(at,next));
        at = next + 1;
    }
    return [...parts,text.slice(at)];
};
/** `cut`: the output was limited, so its last record may be incomplete. */
export function parseStatus2(raw: string, cut: boolean): ParsedStatus {
    const records = raw.split("\0");
    records.pop();
    const status: ParsedStatus = {head:"",branch:"",detached:false,entries:[],truncated:cut,unlisted:0,unlistedNew:0};
    for (let i = 0; i < records.length; i++) {
        const record = records[i], type = record[0];
        if (type === "#") {
            const [,key,...rest] = record.split(" ");
            const value = rest.join(" ");
            if (key === "branch.oid") status.head = value === "(initial)" ? "" : value;
            else if (key === "branch.head") { status.detached = value === "(detached)"; status.branch = status.detached ? "" : value; }
            else if (key === "branch.upstream") status.upstream = value;
            else if (key === "branch.ab") { status.ahead = Number(rest[0]); status.behind = -Number(rest[1]); }
            continue;
        }
        let entry: Entry | undefined;
        if (type === "?") entry = {code:"??",path:record.slice(2),submodule:false,modes:[],hashes:[]};
        else if (type === "1") {
            const f = fields(record.slice(2),7);
            if (f) entry = {code:f[0],path:f[7],submodule:f[1][0] === "S",modes:f.slice(2,5),hashes:f.slice(5,7)};
        } else if (type === "2") {
            const f = fields(record.slice(2),8), from = records[++i];
            if (f && from !== undefined) entry = {code:f[0],path:f[8],from,submodule:f[1][0] === "S",modes:f.slice(2,5),hashes:f.slice(5,7)};
        } else if (type === "u") {
            const f = fields(record.slice(2),9);
            if (f) entry = {code:f[0],path:f[9],submodule:f[1][0] === "S",modes:f.slice(2,6),hashes:f.slice(6,9)};
        }
        // A nested repository is no change of this one.
        if (type === "?" && entry?.path.endsWith("/")) continue;
        // Names that are not UTF-8 cannot be passed back exactly.
        if (!entry || !entry.path || entry.path.includes("\ufffd") || entry.path.endsWith("/")) { status.unlisted++; if (type === "?") status.unlistedNew++; continue; }
        status.entries.push(entry);
    }
    return status;
}
export const conflicted = (code: string) => ["DD","AU","UD","UA","DU","AA","UU"].includes(code);

/** Splits output written with NUL after each of `count` fields. */
export function records(raw: string, count: number) {
    const all = raw.split("\0"), rows: string[][] = [];
    for (let i = 0; i + count < all.length; i += count) {
        const row = all.slice(i,i + count);
        row[0] = row[0].replace(/^\n/,"");
        rows.push(row);
    }
    return rows;
}
export interface WorktreeRecord { path: string; head: string; branch?: string; bare: boolean; locked?: string; prunable: boolean;
    /** On another computer. Nothing may open it unasked. */
    away?: true }
export function parseWorktrees(raw: string): WorktreeRecord[] {
    return raw.split("\0\0").filter(Boolean).flatMap(block => {
        const map = new Map(block.split("\0").filter(Boolean).map(line => { const at = line.indexOf(" "); return at < 0 ? [line,""] as const : [line.slice(0,at),line.slice(at + 1)] as const; }));
        const path = map.get("worktree");
        return path ? [{path,head:map.get("HEAD") ?? "",branch:map.get("branch"),bare:map.has("bare"),locked:map.get("locked"),prunable:map.has("prunable"),...(map.has("away") ? {away:true as const} : {})}] : [];
    });
}
/** `.git/sequencer/todo` of a cherry-pick or revert. Undefined if nothing is left in it. */
export function parseTodo(raw: string): {kind: "cherry-pick" | "revert"; todo: string[]} | undefined {
    const steps = [...raw.matchAll(/^(pick|revert) ([0-9a-f]+)/gm)];
    return steps.length ? {kind:steps[0][1] === "pick" ? "cherry-pick" : "revert",todo:steps.map(step => step[2])} : undefined;
}
/** `diff --raw -z`: mode and object ID of both sides. */
export function parseRaw(raw: string): {path: string; from?: string; code: string; modes: string[]; hashes: string[]}[] {
    const parts = raw.split("\0"), rows = [];
    for (let i = 0; i + 1 < parts.length;) {
        const [a,b,c,d,state] = parts[i++].slice(1).split(" "), first = parts[i++], code = state[0], moved = code === "R" || code === "C";
        rows.push({code,path:moved ? parts[i++] : first,...(moved ? {from:first} : {}),modes:[a,b],hashes:[c,d]});
    }
    return rows;
}
/** `--name-status -z` followed by nothing else. */
export function parseNames(raw: string): {path: string; from?: string; code: string}[] {
    const parts = raw.split("\0"), rows = [];
    for (let i = 0; i + 1 < parts.length;) {
        const code = parts[i++][0];
        if (code === "R" || code === "C") { const from = parts[i++], path = parts[i++]; if (path !== undefined) rows.push({code,from,path}); }
        else rows.push({code,path:parts[i++]});
    }
    return rows.filter(r => r.path);
}
