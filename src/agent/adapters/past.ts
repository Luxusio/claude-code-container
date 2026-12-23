import { open, readdir, stat, type FileHandle } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import { cleanName, nameFrom } from "../domain/name.js";

/** A conversation that a CLI keeps in its own files. CCC reads them when somebody asks and stores nothing of them. */
export interface PastConversation {
    id: string;
    /** When its CLI last wrote to it. */
    at: number;
    /** From the CLI, or the first prompt. Missing if neither gives a name, or if it could hold a secret. */
    title?: string;
}
/** What the files say that never changes. `undefined`: no conversation that a user had here. */
type Head = {cwd: string; id: string; title?: string} | undefined;
interface File { path: string; at: number; size: number }

const chunk = 65536;
/** Codex writes its instructions into the first line. */
const longestLine = 1048576;
/** Codex keeps all folders together, by day. Only this many of the newest files are looked through. */
export const codexFiles = 2000;
const titleLength = 80;

async function read(file: FileHandle, from: number, length: number) {
    const buffer = Buffer.alloc(length), {bytesRead} = await file.read(buffer,0,length,from);
    return buffer.subarray(0,bytesRead).toString("utf8");
}
async function reading<T>(path: string, use: (file: FileHandle) => Promise<T>) {
    const file = await open(path,"r");
    try { return await use(file); } finally { await file.close(); }
}
const object = z.record(z.string(),z.unknown());
/** A line that is cut or damaged says nothing. */
function parsed(line: string) {
    try { return object.safeParse(JSON.parse(line)).data; } catch { return undefined; }
}
const lines = (text: string) => text.split("\n").map(parsed).filter(line => line !== undefined);

const content = z.union([z.string(),z.array(z.object({text:z.string().optional()}))]);
/** The first line of a prompt that can be a name. What a CLI adds by itself begins with a tag or a heading. */
function promptName(value: unknown) {
    const found = content.safeParse(value).data;
    for (const text of typeof found === "string" ? [found] : found?.map(part => part.text ?? "") ?? []) {
        if (/^\s*[<#]/.test(text)) continue;
        const name = nameFrom(text.split("\n").find(line => line.trim()) ?? "");
        if (name) return name;
    }
    return undefined;
}
function firstName(prompts: Iterable<unknown>) {
    for (const prompt of prompts) { const name = promptName(prompt); if (name) return name; }
    return undefined;
}

async function claudeHead(path: string): Promise<Head> {
    const all = lines(await reading(path,file => read(file,0,4 * chunk)));
    const prompts = all.filter(l => l.type === "user" && !l.isMeta && !l.isSidechain).map(l => object.safeParse(l.message).data?.content);
    const cwd = all.find(l => typeof l.cwd === "string")?.cwd as string | undefined;
    // `claude -p` works for a program, not for the user.
    if (!prompts.length || cwd === undefined || all.some(l => l.entrypoint === "sdk-cli")) return undefined;
    return {cwd,id:basename(path,".jsonl"),title:firstName(prompts)};
}
/** The name that the user or Claude gave it, which is written again and again as the file grows. */
async function claudeTitle({path,size}: File) {
    const last = lines(await reading(path,file => read(file,Math.max(0,size - chunk),chunk)));
    const find = (type: string, field: string) => last.filter(l => l.type === type && typeof l[field] === "string").at(-1)?.[field] as string | undefined;
    const title = find("custom-title","customTitle") ?? find("ai-title","aiTitle");
    return title && cleanName(title,titleLength) || undefined;
}

const meta = z.object({type:z.literal("session_meta"),payload:z.object({id:z.uuid(),cwd:z.string(),originator:z.string().optional(),
    source:z.unknown(),parent_thread_id:z.string().nullish()})});
async function codexHead(path: string): Promise<Head> {
    return reading(path,async file => {
        let text = await read(file,0,chunk);
        for (let length = 4 * chunk; !text.includes("\n") && length <= longestLine; length *= 4) text = await read(file,0,length);
        const end = text.indexOf("\n"), first = meta.safeParse(parsed(end < 0 ? text : text.slice(0,end))).data?.payload;
        // Agents inside of Codex, and `codex exec`, have files of their own.
        if (!first || first.parent_thread_id || typeof first.source === "object" && first.source !== null || first.originator === "codex_exec") return undefined;
        const prompts = lines(await read(file,Buffer.byteLength(text.slice(0,end)),4 * chunk)).map(l => object.safeParse(l.payload).data)
            .filter(p => p?.type === "message" && p.role === "user").map(p => p!.content);
        return {cwd:first.cwd,id:first.id,title:firstName(prompts)};
    });
}
/** Codex keeps the names of its conversations in one file. The last line of each counts. */
async function codexTitles(folder: string) {
    const path = join(folder,"session_index.jsonl"), found = new Map<string,string>();
    try {
        const {size} = await stat(path);
        for (const {id,thread_name:name} of lines(await reading(path,file => read(file,Math.max(0,size - longestLine),longestLine))))
            if (typeof id === "string" && typeof name === "string" && name.trim()) found.set(id,cleanName(name,titleLength));
    } catch { /* there are no names */ }
    return found;
}

/** A folder that is not there holds nothing. */
async function names(folder: string) {
    try { return await readdir(folder); }
    catch (error) {
        if (["ENOENT","ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return [];
        throw error;
    }
}
/** Newest day first. */
async function codexPaths(folder: string) {
    const found: string[] = [];
    async function look(at: string, depth: number) {
        for (const name of (await names(at)).sort().reverse()) {
            if (found.length >= codexFiles) return;
            if (depth) { if (/^\d+$/.test(name)) await look(join(at,name),depth - 1); }
            else if (/^rollout-.*\.jsonl$/.test(name)) found.push(join(at,name));
        }
    }
    await look(join(folder,"sessions"),3);
    return found;
}
/** Claude names a folder after the path that it works in. Different paths can have the same one, so the files are asked too. */
const claudePaths = async (folder: string, cwd: string) => {
    const at = join(folder,"projects",cwd.replace(/[^A-Za-z0-9]/g,"-"));
    return (await names(at)).filter(name => z.uuid().safeParse(name.replace(/\.jsonl$/,"")).success && name.endsWith(".jsonl")).map(name => join(at,name));
};

export function pastConversations() {
    const heads = new Map<string,Head>();
    async function headOf(file: File, look: (path: string) => Promise<Head>) {
        if (heads.has(file.path)) return heads.get(file.path);
        const head = await look(file.path);
        // A file that has only begun can say more later.
        if (head?.title || file.size > longestLine) heads.set(file.path,head);
        return head;
    }
    /** What was removed or cannot be read is left out: the others are there all the same. */
    async function each<T>(paths: string[], use: (file: File) => Promise<T | undefined>) {
        const found: T[] = [], left = [...paths];
        await Promise.all(Array.from({length:8},async () => {
            for (let path = left.shift(); path !== undefined; path = left.shift()) try {
                const {mtimeMs,size} = await stat(path), one = await use({path,at:Math.round(mtimeMs),size});
                if (one !== undefined) found.push(one);
            } catch { /* see above */ }
        }));
        return found;
    }
    return {
        /** `folder`: where Claude keeps its files. `cwd`: where it was started, as it saw the path. */
        claude:async (folder: string, cwd: string): Promise<PastConversation[]> => each(await claudePaths(folder,cwd),async file => {
            const head = await headOf(file,claudeHead);
            if (head?.cwd !== cwd) return undefined;
            return {id:head.id,at:file.at,title:await claudeTitle(file) ?? head.title};
        }),
        async codex(folder: string, cwd: string): Promise<PastConversation[]> {
            const titles = await codexTitles(folder);
            return each(await codexPaths(folder),async file => {
                const head = await headOf(file,codexHead);
                return head?.cwd === cwd ? {id:head.id,at:file.at,title:titles.get(head.id) ?? head.title} : undefined;
            });
        },
    };
}
export type PastConversations = ReturnType<typeof pastConversations>;
