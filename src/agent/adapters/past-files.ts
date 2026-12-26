import { createReadStream } from "node:fs";
import { open, readdir, stat, type FileHandle } from "node:fs/promises";
// eslint-disable-next-line n/no-unsupported-features/node-builtins -- every supported version has it, and Codex writes no other form
import { createZstdDecompress } from "node:zlib";
import { z } from "zod";
import { nameFrom } from "../domain/name.js";

/** A conversation that a CLI keeps in its own files. CCC reads them when somebody asks and stores nothing of them. */
export interface PastConversation {
    id: string;
    /** When its CLI last wrote to it. */
    at: number;
    /** From the CLI, or the first prompt. Missing if neither gives a name, or if it could hold a secret. */
    title?: string;
    /** The folder in which its CLI was started, as the CLI saw the path. */
    cwd: string;
    /** Its own CLI has it archived, since about then. */
    archivedAt?: number;
    /** Its CLI has a command that archives it and brings it back. */
    archives?: true;
    /** It belongs to a desktop app, and no command opens it. */
    app?: true;
}
export type Conversation = Omit<PastConversation,"at" | "archivedAt">;
/** What the beginning of a file says. `settled`: more text at its end changes nothing of that. Without `found` it is no conversation of a user. */
export interface Head { found?: Conversation; settled: boolean }
export interface File { path: string; at: number; size: number }

export const chunk = 65536;
/** Codex writes its instructions into the first line. */
export const longestLine = 1048576;
export const titleLength = 80;

export async function read(file: FileHandle, from: number, length: number) {
    const buffer = Buffer.alloc(length), {bytesRead} = await file.read(buffer,0,length,from);
    return buffer.subarray(0,bytesRead).toString("utf8");
}
export async function reading<T>(path: string, use: (file: FileHandle) => Promise<T>) {
    const file = await open(path,"r");
    try { return await use(file); } finally { await file.close(); }
}
/** Codex compresses the files that it has not written to for some days. Only the beginning is unpacked: a whole one can have gigabytes. */
export async function beginning(path: string, length: number) {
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
export const object = z.record(z.string(),z.unknown());
/** A line that is cut or damaged says nothing. */
export function parsed(line: string) {
    try { return object.safeParse(JSON.parse(line)).data; } catch { return undefined; }
}
export const lines = (text: string) => text.split("\n").map(parsed).filter(line => line !== undefined);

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
export function firstName(prompts: Iterable<unknown>) {
    for (const prompt of prompts) { const name = promptName(prompt); if (name) return name; }
    return undefined;
}

/** A folder that is not there holds nothing. */
export async function names(folder: string) {
    try { return await readdir(folder); }
    catch (error) {
        if (["ENOENT","ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return [];
        throw error;
    }
}
export const fileAt = async (path: string): Promise<File> => {
    const {mtimeMs,size} = await stat(path);
    return {path,at:Math.round(mtimeMs),size};
};


/** Beginnings of files, looked at again only while what they say can change. */
export function headCache() {
    const heads = new Map<string,Head & {size: number}>();
    return async (path: string, look: (path: string) => Promise<Head>) => {
        const known = heads.get(path);
        if (known?.settled) return known.found;
        const {size} = await stat(path);
        if (known?.size === size) return known.found;
        const head = await look(path);
        // Whatever stands so far behind the beginning is not looked at.
        heads.set(path,{...head,settled:head.settled || size > longestLine,size});
        return head.found;
    };
}
/** What was removed or cannot be read is left out: the others are there all the same. */
export async function each<S>(sources: S[], use: (source: S) => Promise<PastConversation | undefined>) {
    const found: PastConversation[] = [], left = sources.values();
    await Promise.all(Array.from({length:16},async () => {
        for (const source of left) try {
            const one = await use(source);
            if (one) found.push(one);
        } catch { /* see above */ }
    }));
    return found;
}
