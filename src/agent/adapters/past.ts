import { createReadStream } from "node:fs";
import { open, readdir, stat, type FileHandle } from "node:fs/promises";
import { basename, join } from "node:path";
// eslint-disable-next-line n/no-unsupported-features/node-builtins -- every supported version has it, and Codex writes no other form
import { createZstdDecompress } from "node:zlib";
import { z } from "zod";
import { cleanName, nameFrom } from "../domain/name.js";

/** A conversation that a CLI keeps in its own files. CCC reads them when somebody asks and stores nothing of them. */
export interface PastConversation {
    id: string;
    /** When its CLI last wrote to it. */
    at: number;
    /** From the CLI, or the first prompt. Missing if neither gives a name, or if it could hold a secret. */
    title?: string;
    /** The folder in which its CLI was started, as the CLI saw the path. */
    cwd: string;
}
type Conversation = Omit<PastConversation,"at">;
/** What the beginning of a file says. `settled`: more text at its end changes nothing of that. Without `found` it is no conversation of a user. */
interface Head { found?: Conversation; settled: boolean }
interface File { path: string; at: number; size: number }

const chunk = 65536;
/** Codex writes its instructions into the first line. */
const longestLine = 1048576;
const titleLength = 80;

async function read(file: FileHandle, from: number, length: number) {
    const buffer = Buffer.alloc(length), {bytesRead} = await file.read(buffer,0,length,from);
    return buffer.subarray(0,bytesRead).toString("utf8");
}
async function reading<T>(path: string, use: (file: FileHandle) => Promise<T>) {
    const file = await open(path,"r");
    try { return await use(file); } finally { await file.close(); }
}
/** Codex compresses the files that it has not written to for some days. Only the beginning is unpacked: a whole one can have gigabytes. */
async function beginning(path: string, length: number) {
    if (!path.endsWith(".zst")) return reading(path,file => read(file,0,length));
    const packed = createReadStream(path,{highWaterMark:chunk}), plain = createZstdDecompress(), parts: Buffer[] = [];
    packed.on("error",error => plain.destroy(error));
    try {
        let size = 0;
        for await (const part of packed.pipe(plain) as AsyncIterable<Buffer>) {
            parts.push(part);
            if ((size += part.length) >= length) break;
        }
    } finally { packed.destroy(); plain.destroy(); }
    return Buffer.concat(parts).subarray(0,length).toString("utf8");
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
    const all = lines(await beginning(path,4 * chunk));
    const prompts = all.filter(l => l.type === "user" && !l.isMeta && !l.isSidechain).map(l => object.safeParse(l.message).data?.content);
    const cwd = all.find(l => typeof l.cwd === "string")?.cwd as string | undefined;
    // `claude -p` works for a program, not for the user.
    if (all.some(l => l.entrypoint === "sdk-cli")) return {settled:true};
    if (!prompts.length || cwd === undefined) return {settled:false};
    const title = firstName(prompts);
    return {found:{cwd,id:basename(path,".jsonl"),title},settled:title !== undefined};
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
    let text = await beginning(path,chunk);
    for (let length = 4 * chunk; !text.includes("\n") && length <= longestLine; length *= 4) text = await beginning(path,length);
    const end = text.indexOf("\n"), first = meta.safeParse(parsed(end < 0 ? text : text.slice(0,end))).data?.payload;
    if (!first) return {settled:end >= 0};
    // Agents inside of Codex, and `codex exec`, have files of their own.
    if (first.parent_thread_id || typeof first.source === "object" && first.source !== null || first.source === "exec" || first.originator === "codex_exec") return {settled:true};
    const length = Buffer.byteLength(text) + 4 * chunk, more = await beginning(path,length), rest = end < 0 ? "" : more.slice(end);
    const prompts = lines(rest).map(l => object.safeParse(l.payload).data).filter(p => p?.type === "message" && p.role === "user").map(p => p!.content);
    // Codex begins a file as soon as its window opens. Until somebody writes there it holds no conversation.
    if (!prompts.length && Buffer.byteLength(more) < length) return {settled:false};
    const title = firstName(prompts);
    return {found:{cwd:first.cwd,id:first.id,title},settled:title !== undefined};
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
const uuid = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const rollout = new RegExp("^rollout-.*?-(" + uuid + ")(_" + uuid + ")?\\.jsonl(\\.zst)?$");
/** The files of one conversation. It begins in `first`, and a long one goes on in further files that only name it. */
interface Rollout { first?: string; all: string[] }
/** Codex keeps all folders together, by day. What the user archived there is in another folder. */
async function codexRollouts(folder: string) {
    const found = new Map<string,Rollout>();
    async function look(at: string, depth: number): Promise<void> {
        const entries = await names(at);
        if (depth) return void await Promise.all(entries.filter(name => /^\d+$/.test(name)).map(name => look(join(at,name),depth - 1)));
        for (const name of entries) {
            const [,id,further,packed] = rollout.exec(name) ?? [];
            if (!id) continue;
            const one = found.get(id) ?? {all:[]}, path = join(at,name);
            found.set(id,one);
            one.all.push(path);
            // While Codex compresses it, both are there.
            if (!further && (!one.first || !packed)) one.first = path;
        }
    }
    await look(join(folder,"sessions"),3);
    return [...found.values()];
}
/** Claude keeps a folder of files for each folder that it worked in. The files say which one that was. */
async function claudePaths(folder: string) {
    const at = join(folder,"projects"), found = await Promise.all((await names(at)).map(async name => (await names(join(at,name)))
        .filter(file => file.endsWith(".jsonl") && z.uuid().safeParse(file.slice(0,-6)).success).map(file => join(at,name,file))));
    return found.flat();
}
const fileAt = async (path: string): Promise<File> => {
    const {mtimeMs,size} = await stat(path);
    return {path,at:Math.round(mtimeMs),size};
};

export function pastConversations() {
    const heads = new Map<string,Head & {size: number}>(), titles = new Map<string,File & {title?: string}>();
    /** Several panels can ask at once, and the first look goes through every file. */
    const looking = new Map<string,Promise<PastConversation[]>>();
    async function headOf(path: string, look: (path: string) => Promise<Head>) {
        const known = heads.get(path);
        if (known?.settled) return known.found;
        const {size} = await stat(path);
        if (known?.size === size) return known.found;
        const head = await look(path);
        // Whatever stands so far behind the beginning is not looked at.
        heads.set(path,{...head,settled:head.settled || size > longestLine,size});
        return head.found;
    }
    async function titleOf(file: File) {
        const known = titles.get(file.path);
        if (known?.at === file.at && known.size === file.size) return known.title;
        const title = await claudeTitle(file);
        titles.set(file.path,{...file,title});
        return title;
    }
    /** What was removed or cannot be read is left out: the others are there all the same. */
    async function each<S>(sources: S[], use: (source: S) => Promise<PastConversation | undefined>) {
        const found: PastConversation[] = [], left = sources.values();
        await Promise.all(Array.from({length:16},async () => {
            for (const source of left) try {
                const one = await use(source);
                if (one) found.push(one);
            } catch { /* see above */ }
        }));
        return found;
    }
    function once(key: string, look: () => Promise<PastConversation[]>) {
        const task = looking.get(key) ?? look().finally(() => looking.delete(key));
        looking.set(key,task);
        return task;
    }
    return {
        /** All that Claude keeps in `folder`, in no order. */
        claude:(folder: string) => once("claude " + folder,async () => each(await claudePaths(folder),async path => {
            const head = await headOf(path,claudeHead);
            if (!head) return undefined;
            const file = await fileAt(path);
            return {...head,at:file.at,title:await titleOf(file) ?? head.title};
        })),
        codex:(folder: string) => once("codex " + folder,async () => {
            const names = await codexTitles(folder);
            return each(await codexRollouts(folder),async ({first,all}) => {
                const head = first === undefined ? undefined : await headOf(first,codexHead);
                if (!head) return undefined;
                const files = await Promise.all(all.map(fileAt));
                return {...head,at:Math.max(...files.map(f => f.at)),title:names.get(head.id) ?? head.title};
            });
        }),
    };
}
export type PastConversations = ReturnType<typeof pastConversations>;
