import { readdir } from "node:fs/promises";
import { join } from "node:path";

const walkMs = 60_000;
export const names = async (folder: string) => { try { return await readdir(folder); } catch { return []; } };
const rollout = /^rollout-.*?-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(_[0-9a-f-]{36})?\.jsonl(\.zst)?$/;

/** Where Codex keeps its conversations: one folder a day, what was archived beside them, and further files of a long conversation under the same ID. */
export function codexFiles(now = Date.now) {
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
    return {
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
}
export type CodexFiles = ReturnType<typeof codexFiles>;
