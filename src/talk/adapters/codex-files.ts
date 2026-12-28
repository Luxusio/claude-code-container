import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { openFile } from "@ccc/safe-files";
import { codexLine } from "../domain/codex.js";
import { record, word, type Told } from "../domain/entry.js";
import { isPacked, pieces } from "./pieces.js";

const walkMs = 60_000;
export const names = async (folder: string) => { try { return await readdir(folder); } catch { return []; } };
const rollout = /^rollout-.*?-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(_[0-9a-f-]{36})?\.jsonl(\.zst)?$/;

/** The first line has all instructions of Codex in it. */
const longestHead = 1024 * 1024, mostBases = 20;
const nameOf = (path: string) => basename(path).replace(/\.zst$/,"");
/** A copy of a conversation holds only what came after the copying, and names the one it was made from. `end`: number of the first line there that does not belong to it. */
interface Base { id: string; end: number }
/** `null`: it stands alone. Undefined: that cannot be told now. Whoever reads the conversation itself says what is wrong with the file. */
async function baseOf(path: string, root: string | undefined): Promise<Base | null | undefined> {
    try {
        const file = await openFile(path,root), {size} = await file.stat(), packed = isPacked(path), read: Buffer[] = [];
        let length = 0;
        for await (const piece of pieces(file,0,packed ? size : Math.min(size,longestHead),packed)) { read.push(piece); if ((length += piece.length) > longestHead || piece.includes(10)) break; }
        const [head,...rest] = Buffer.concat(read).toString("utf8").split("\n");
        if (!rest.length) return length < longestHead ? undefined : null;
        const {thread_id,end_ordinal_exclusive:end} = record(record(record(JSON.parse(head)).payload).history_base), id = word(thread_id);
        return id && typeof end === "number" ? {id,end} : null;
    } catch { return undefined; }
}
/** Where Codex keeps its conversations: one folder a day, what was archived beside them, and further files of a long conversation under the same ID. */
export function codexFiles(now = Date.now) {
    /** What a file says about that never changes. */
    const bases = new Map<string,Base | null>();
    const walks = new Map<string,{at: number; files: Promise<Map<string,string[]>>}>();
    async function walk(folder: string) {
        const found = new Map<string,string[]>();
        async function look(at: string, depth: number): Promise<void> {
            const inside = await names(at);
            if (depth) return void await Promise.all(inside.filter(n => /^\d+$/.test(n)).map(n => look(join(at,n),depth - 1)));
            for (const name of inside) { const id = rollout.exec(name)?.[1]; if (id) found.set(id,[...found.get(id) ?? [],join(at,name)]); }
        }
        await Promise.all([look(join(folder,"sessions"),3),look(join(folder,"archived_sessions"),0)]);
        return found;
    }
    const files = {
        /** The files that make up a conversation, the oldest first, with those of the conversations it was copied from. `meaning`: of a line in one of them. */
        async all(folder: string, id: string, root: string | undefined, patience = 0, age = walkMs) {
            const paths = await files.of(folder,id,patience,age), ends = new Map<string,number>(), seen = new Set([id]);
            for (let first = paths.at(0), end = Infinity; first !== undefined && seen.size <= mostBases;) {
                const known = bases.get(nameOf(first)), base = known === undefined ? await baseOf(first,root) : known;
                if (base !== undefined) bases.set(nameOf(first),base);
                if (!base || seen.has(base.id)) break;
                seen.add(base.id);
                end = Math.min(end,base.end);
                const earlier = await files.of(folder,base.id);
                for (const path of earlier) ends.set(nameOf(path),end);
                paths.unshift(...earlier);
                first = earlier.at(0);
            }
            return {paths,meaning(line: unknown, number: number, path: string): Told[] {
                const end = ends.get(nameOf(path)), {ordinal} = record(line);
                return end !== undefined && !(typeof ordinal === "number" && ordinal < end) ? [] : codexLine(line,number);
            }};
        },
        /** All files of a conversation, the oldest first. A list that does not know it is made again, unless it is younger than `patience`.
         *  `age`: how old a list may be that knows it, because Codex can have begun a further file since then. */
        async of(folder: string, id: string, patience = 0, age = walkMs): Promise<string[]> {
            for (;;) {
                let walked = walks.get(folder);
                const isNew = !walked || now() - walked.at > age;
                if (!walked || isNew) walks.set(folder,walked = {at:now(),files:walk(folder)});
                const paths = (await walked.files).get(id) ?? [];
                // While Codex compresses a file, both are there. Their names begin with the time.
                if (paths.length) return paths.filter(p => !p.endsWith(".zst") || !paths.includes(p.slice(0,-4))).sort();
                if (isNew || now() - walked.at < patience) return [];
                if (walks.get(folder) === walked) walks.delete(folder);
            }
        },
        /** A file was not where the list says. */
        forget(folder: string) { walks.delete(folder); },
    };
    return files;
}
export type CodexFiles = ReturnType<typeof codexFiles>;
