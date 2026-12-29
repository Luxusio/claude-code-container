import { readdir, stat, type FileHandle } from "node:fs/promises";
// eslint-disable-next-line n/no-unsupported-features/node-builtins -- every supported version has it, and Codex writes no other form
import { createZstdDecompress } from "node:zlib";
import { z } from "zod";
import { openFile, readFile, UnsafeFile } from "@ccc/safe-files";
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
    /** A program held it without the user (`claude -p`, `codex exec`). No list shows it, but whoever knows it can go on with it. */
    run?: true;
    /** Its own CLI has it archived, since about then. */
    archivedAt?: number;
    /** Its CLI has a command that archives it and brings it back. */
    archives?: true;
    /** It belongs to a desktop app, and no command opens it. */
    app?: true;
    /** Its CLI no longer has it where it would go on. */
    unopenable?: true;
    /** The conversation of Claude that Codex copied here. Missing once somebody has gone on with the copy. */
    copyOf?: string;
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
/** Where files are read. `root`: they have to lie below it, because a container can write there. */
export interface Place { root?: string }
export async function reading<T>({root}: Place, path: string, use: (file: FileHandle) => Promise<T>) {
    const file = await openFile(path,root);
    try { return await use(file); } finally { await file.close(); }
}
/** More than any of these tools writes into a file that is only useful as a whole. */
const longestWhole = 128 * 1024 * 1024;
export const whole = async ({root}: Place, path: string) => (await readFile(path,longestWhole,root)).toString("utf8");
/** Codex compresses the files that it has not written to for some days. Only the beginning is unpacked: a whole one can have gigabytes. */
export async function beginning(place: Place, path: string, length: number) {
    if (!path.endsWith(".zst")) return reading(place,path,file => read(file,0,length));
    const packed = (await openFile(path,place.root)).createReadStream({highWaterMark:chunk}), plain = createZstdDecompress(), parts: Buffer[] = [];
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
/** What a person wrote in a chat that Claude answers from. The message that the CLI gets wraps it, and quotes of others stand beside it. */
const wrapped = /<(message|cited)\b([^<>]*)>/g, byUser: Record<string,RegExp> = {message:/\sfrom="human"/,cited:/\sauthor="user"/};
const marks: Record<string,string> = {lt:"<",gt:">",quot:'"',amp:"&"};
const plain = (text: string) => text.replace(/&(lt|gt|quot|amp);/g,(_,name: string) => marks[name]);
/** Codex lists attached files above the words of the user. */
const request = /^## My request for Codex:[ \t\r]*$/m;
/** The parts of a prompt that can be words of the user, the likeliest first. */
function words(text: string): string[] {
    if (/^\s*#/.test(text)) { const found = /^\s*# /.test(text) ? request.exec(text) : undefined; return found ? [text.slice(found.index + found[0].length)] : []; }
    if (!/^\s*</.test(text)) return [text];
    const said = quoted(text);
    // What an app adds stands in whole tags above the prompt.
    let rest = text;
    for (let tag; (tag = /^\s*<([\w-]+)(?:\s[^>]*)?>[\s\S]*?<\/\1>/.exec(rest)); rest = rest.slice(tag[0].length));
    return /^\s*</.test(rest) ? said : [...said,rest];
}
/** The quoted words of the user in something that no user sent. */
export function quoted(value: unknown) {
    const found: string[] = [], unended = new Set<string>();
    if (typeof value !== "string") return found;
    let at = 0;
    for (const {0:tag,1:name,2:attributes,index} of value.matchAll(wrapped)) {
        if (index < at || unended.has(name) || !byUser[name].test(attributes)) continue;
        const from = index + tag.length, close = `</${name}>`, to = value.indexOf(close,from);
        // The rest of a text that was cut is not looked through again for each tag in it.
        if (to < 0) { unended.add(name); continue; }
        found.push(plain(value.slice(from,to)));
        at = to + close.length;
    }
    return found;
}
/** The user only gave commands to the CLI itself, such as `/login`. */
export const isCommand = (value: unknown) => typeof value === "string" && /^\s*<(?:command-|local-command-)/.test(value);
/** The first line of a prompt that can be a name. What a CLI adds by itself begins with a tag or a heading. */
function promptName(value: unknown) {
    const found = content.safeParse(value).data;
    for (const text of (typeof found === "string" ? [found] : found?.map(part => part.text ?? "") ?? []).flatMap(words)) {
        const name = nameFrom(text.split("\n").find(line => line.trim()) ?? "");
        if (name) return name;
    }
    return undefined;
}
export function firstName(prompts: Iterable<unknown>) {
    let short: string | undefined;
    for (const prompt of prompts) {
        const name = promptName(prompt);
        // A mere yes says nothing about the conversation, if something else does.
        if (name && name.length > 3) return name;
        short ??= name;
    }
    return short;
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
/** Told about each file that was not opened, so that the list does not look complete. */
export type LeftOut = (error: UnsafeFile) => void;
/** What was removed or cannot be read is left out: the others are there all the same. */
export async function each<S>(sources: S[], use: (source: S) => Promise<PastConversation | undefined>, leftOut?: LeftOut) {
    const found: PastConversation[] = [], left = sources.values();
    await Promise.all(Array.from({length:16},async () => {
        for (const source of left) try {
            const one = await use(source);
            if (one) found.push(one);
        } catch (error) { if (error instanceof UnsafeFile) leftOut?.(error); }
    }));
    return found;
}
