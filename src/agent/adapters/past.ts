import { stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { cleanName } from "../domain/name.js";
import { beginning, chunk, each, fileAt, firstName, headCache, isCommand, lines, longestLine, names, object, parsed, quoted, read, reading, titleLength,
    whole, type File, type Head, type LeftOut, type PastConversation, type Place } from "./past-files.js";
import { antigravityConversations, geminiConversations, openCodeConversations } from "./past-tools.js";

export type { PastConversation } from "./past-files.js";

/** Claude takes up to 100 pictures with a prompt. One line this long is enough for several. */
const longestPrompt = 64 * 1024 * 1024;
/** From the model: a command gave it work then, unlike `/login`. What the CLI answers by itself carries another name. */
function isAnswer(line: Record<string,unknown>) {
    const model = object.safeParse(line.message).data?.model;
    return line.type === "assistant" && !line.isSidechain && typeof model === "string" && model !== "<synthetic>";
}
async function claudeHead(place: Place, path: string): Promise<Head> {
    let length = 4 * chunk, text = await beginning(place,path,length), all = lines(text);
    const promptsOf = () => all.filter(l => l.type === "user" && !l.isMeta && !l.isSidechain).map(l => object.safeParse(l.message).data?.content);
    // A picture stands in the line of its prompt. While that line is cut, nothing tells yet that somebody wrote there.
    while (promptsOf().every(isCommand) && Buffer.byteLength(text) >= length && length < longestPrompt) all = lines(text = await beginning(place,path,length *= 4));
    const prompts = promptsOf();
    const cwd = all.find(l => typeof l.cwd === "string")?.cwd as string | undefined;
    // `claude -p` works for a program, not for the user.
    if (all.some(l => l.entrypoint === "sdk-cli")) return {settled:true};
    if (cwd === undefined || prompts.every(isCommand) && !(prompts.length && all.some(isAnswer))) return {settled:false};
    // An app can put what was said before into the conversation as its own words.
    const title = firstName([...prompts,...all.filter(l => l.type === "user" && l.isMeta).flatMap(l => quoted(object.safeParse(l.message).data?.content))]);
    return {found:{cwd,id:basename(path,".jsonl"),title},settled:title !== undefined};
}
const mark = z.object({archived:z.literal(true),at:z.string()});
/** Something that the user wrote, also a command. Results of tools and what Claude adds itself have the same type. */
function isPrompt(line: Record<string,unknown>) {
    if (line.type !== "user" || line.isMeta || line.isSidechain || line.isCompactSummary || line.toolUseResult != null) return false;
    const said = object.safeParse(line.message).data?.content;
    return typeof said === "string" ? !!said.trim() : Array.isArray(said) && said.some(part => ["text","image","document"].includes((part as {type?: string} | null)?.type ?? ""));
}
const longestLook = 64 * 1024 * 1024;
/** Claude puts a mark beside the file, and leaves it there when the user writes in that conversation again. From then on it does not count. */
async function claudeArchived(place: Place, {path,size,at}: File) {
    const beside = join(dirname(path),basename(path,".jsonl"),"archived.json");
    let found: z.infer<typeof mark> | undefined;
    try { found = mark.safeParse(parsed(await reading(place,beside,file => read(file,0,4096)))).data; } catch { return undefined; } // there is none
    const since = found ? Date.parse(found.at) : NaN;
    if (Number.isNaN(since)) return undefined;
    if (at <= since) return since;
    // The lines stand in the order of time.
    for (let length = chunk; length <= longestLook; length *= 4) {
        const from = Math.max(0,size - length), text = await reading(place,path,file => read(file,from,size - from));
        const last = lines(from ? text.slice(text.indexOf("\n") + 1) : text).map(line => ({line,time:typeof line.timestamp === "string" ? Date.parse(line.timestamp) : NaN}));
        if (last.some(({line,time}) => time > since && isPrompt(line))) return undefined;
        if (!from || last.some(({time}) => time <= since)) return since;
    }
    // So much was written after the mark that somebody went on with it.
    return undefined;
}
/** The name that the user or Claude gave it, which is written again and again as the file grows. */
async function claudeTitle(place: Place, {path,size}: File) {
    const last = lines(await reading(place,path,file => read(file,Math.max(0,size - chunk),chunk)));
    const find = (type: string, field: string) => last.filter(l => l.type === type && typeof l[field] === "string").at(-1)?.[field] as string | undefined;
    const title = find("custom-title","customTitle") ?? find("ai-title","aiTitle");
    return title && cleanName(title,titleLength) || undefined;
}

const meta = z.object({type:z.literal("session_meta"),payload:z.object({id:z.uuid(),cwd:z.string(),originator:z.string().optional(),
    // Codex noted this only from the autumn of 2025 on, and still opens what it kept before.
    source:z.unknown().optional(),parent_thread_id:z.string().nullish()})});
/** Work with many agents leaves thousands of files. What they are stands right at the beginning, long before the instructions.
 *  Inside of a text the quotes of this name would be escaped. */
const ofAgent = (text: string) => /[{,]"parent_thread_id":"/.test(text.split("\n",1)[0]);
/** The last line begins as a prompt of the user. */
const isCutPrompt = (text: string) => text.slice(text.lastIndexOf("\n") + 1).slice(0,512).includes('"role":"user"');
async function codexHead(place: Place, path: string): Promise<Head> {
    if (ofAgent(await beginning(place,path,4096))) return {settled:true};
    let text = await beginning(place,path,chunk);
    for (let length = 4 * chunk; !text.includes("\n") && length <= longestLine; length *= 4) text = await beginning(place,path,length);
    const end = text.indexOf("\n"), first = meta.safeParse(parsed(end < 0 ? text : text.slice(0,end))).data?.payload;
    if (!first) return {settled:end >= 0};
    // Agents inside of Codex, and `codex exec`, have files of their own.
    if (first.parent_thread_id || typeof first.source === "object" && first.source !== null || first.source === "exec" || first.originator === "codex_exec") return {settled:true};
    let length = Buffer.byteLength(text) + 4 * chunk, more = await beginning(place,path,length);
    const promptsOf = () => lines(end < 0 ? "" : more.slice(end)).map(l => object.safeParse(l.payload).data).filter(p => p?.type === "message" && p.role === "user").map(p => p!.content);
    // As with Claude: a picture stands in the line of its prompt, so more is read while that line is cut.
    while (firstName(promptsOf()) === undefined && isCutPrompt(more) && Buffer.byteLength(more) >= length && length < longestPrompt) more = await beginning(place,path,length *= 4);
    const prompts = promptsOf();
    // Codex begins a file as soon as its window opens. Until somebody writes there it holds no conversation.
    if (!prompts.length && Buffer.byteLength(more) < length) return {settled:false};
    const title = firstName(prompts);
    return {found:{cwd:first.cwd,id:first.id,title},settled:title !== undefined};
}
/** Codex keeps the names of its conversations in one file. The last line of each counts. */
async function codexTitles(place: Place, folder: string) {
    const path = join(folder,"session_index.jsonl"), found = new Map<string,string>();
    try {
        const {size} = await stat(path);
        for (const {id,thread_name:name} of lines(await reading(place,path,file => read(file,Math.max(0,size - longestLine),longestLine))))
            if (typeof id === "string" && typeof name === "string" && name.trim()) found.set(id,cleanName(name,titleLength));
    } catch { /* there are no names */ }
    return found;
}

const copies = z.object({records:z.array(z.object({source_path:z.string(),imported_thread_id:z.string()}))});
/** Codex copies the conversations of Claude on this computer into its own files, and notes which. */
async function codexCopies(place: Place, folder: string) {
    const path = join(folder,"external_agent_session_imports.json");
    try {
        const found = copies.parse(JSON.parse(await whole(place,path)));
        return new Map(found.records.flatMap(({source_path:from,imported_thread_id:id}) => {
            const original = /(?<![^\\/])([^\\/]+)\.jsonl$/.exec(from)?.[1];
            return original === undefined ? [] : [[id,original] as const];
        }));
    } catch { return new Map<string,string>(); } // it copied none
}
/** Whether somebody went on with a copy. Codex gives the turns that it copied a name of their own. */
async function isContinued(place: Place, {path,size}: File) {
    if (path.endsWith(".zst")) return true;
    const last = lines(await reading(place,path,file => read(file,Math.max(0,size - chunk),chunk)));
    return last.some(l => { const turn = object.safeParse(l.payload).data?.turn_id; return typeof turn === "string" && !turn.startsWith("external-import-turn-"); });
}

const uuid = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const rollout = new RegExp("^rollout-.*?-(" + uuid + ")(_" + uuid + ")?\\.jsonl(\\.zst)?$");
/** The files of one conversation. It begins in `first`, and a long one goes on in further files that only name it. */
interface Rollout { first?: string; all: string[]; archived: boolean }
/** Codex keeps all folders together, by day, and what the user archived in one folder beside them. */
async function codexRollouts(folder: string) {
    const found = new Map<string,Rollout>();
    async function look(at: string, depth: number, archived = false): Promise<void> {
        const entries = await names(at);
        if (depth) return void await Promise.all(entries.filter(name => /^\d+$/.test(name)).map(name => look(join(at,name),depth - 1)));
        for (const name of entries) {
            const [,id,further,packed] = rollout.exec(name) ?? [];
            if (!id) continue;
            const one = found.get(id) ?? {all:[],archived}, path = join(at,name);
            found.set(id,one);
            one.all.push(path);
            // Codex moves the files one after the other. It is archived when none is left in the other folder.
            one.archived &&= archived;
            // While Codex compresses it, both are there.
            if (!further && (!one.first || !packed)) one.first = path;
        }
    }
    await Promise.all([look(join(folder,"sessions"),3),look(join(folder,"archived_sessions"),0,true)]);
    return [...found.values()];
}
/** Claude keeps a folder of files for each folder that it worked in. The files say which one that was. */
async function claudePaths(folder: string) {
    const at = join(folder,"projects"), found = await Promise.all((await names(at)).map(async name => (await names(join(at,name)))
        .filter(file => file.endsWith(".jsonl") && z.uuid().safeParse(file.slice(0,-6)).success).map(file => join(at,name,file))));
    return found.flat();
}
const placeIn = (folder: string, shared: boolean): Place => shared ? {root:folder} : {};
/** `leftOut`: told about each file that is there and was not opened. */
export function pastConversations(leftOut?: LeftOut) {
    const headOf = headCache(), titles = new Map<string,File & {title?: string}>();
    const marks = new Map<string,{key: string; since?: number}>(), continued = new Map<string,File & {is: boolean}>();
    /** Several panels can ask at once, and the first look goes through every file. */
    const looking = new Map<string,Promise<PastConversation[]>>();
    async function titleOf(place: Place, file: File) {
        const known = titles.get(file.path);
        if (known?.at === file.at && known.size === file.size) return known.title;
        const title = await claudeTitle(place,file);
        titles.set(file.path,{...file,title});
        return title;
    }
    /** Whether something was written since is asked only after the file has changed. */
    async function archivedOf(place: Place, file: File) {
        const beside = await stat(join(dirname(file.path),basename(file.path,".jsonl"),"archived.json")).catch(() => undefined);
        if (!beside) return undefined;
        const key = [file.at,file.size,beside.mtimeMs].join(" "), known = marks.get(file.path);
        if (known?.key === key) return known.since;
        const since = await claudeArchived(place,file);
        marks.set(file.path,{key,since});
        return since;
    }
    async function continuedOf(place: Place, file: File) {
        const known = continued.get(file.path);
        if (known?.at === file.at && known.size === file.size) return known.is;
        const is = await isContinued(place,file);
        continued.set(file.path,{...file,is});
        return is;
    }
    function once(key: string, look: () => Promise<PastConversation[]>) {
        const task = looking.get(key) ?? look().finally(() => looking.delete(key));
        looking.set(key,task);
        return task;
    }
    return {
        /** All that Claude keeps in `folder`, in no order. `shared`: a container can write there. */
        claude:(folder: string, shared = false) => once("claude " + folder,async () => each(await claudePaths(folder),async path => {
            const place = placeIn(folder,shared), head = await headOf(path,path => claudeHead(place,path));
            if (!head) return undefined;
            const file = await fileAt(path), archivedAt = await archivedOf(place,file);
            return {...head,at:file.at,title:await titleOf(place,file) ?? head.title,...(archivedAt === undefined ? {} : {archivedAt})};
        },leftOut)),
        codex:(folder: string, shared = false) => once("codex " + folder,async () => {
            const place = placeIn(folder,shared), [names,copied] = await Promise.all([codexTitles(place,folder),codexCopies(place,folder)]);
            return each(await codexRollouts(folder),async ({first,all,archived}) => {
                const head = first === undefined ? undefined : await headOf(first,path => codexHead(place,path));
                if (!head) return undefined;
                const files = await Promise.all(all.map(fileAt));
                const original = copied.get(head.id), copy = original !== undefined && !(await Promise.all(files.map(file => continuedOf(place,file)))).includes(true) && original;
                // Moving a file changes this time and leaves the other one alone.
                const moved = archived ? {archivedAt:Math.round(Math.max(...(await Promise.all(all.map(path => stat(path)))).map(s => s.ctimeMs)))} : {};
                return {...head,at:Math.max(...files.map(f => f.at)),title:names.get(head.id) ?? head.title,archives:true as const,...moved,...(copy ? {copyOf:copy} : {})};
            },leftOut);
        }),
        /** `folder`: the `.gemini` folder, which both tools share. Containers can write in all of these. */
        gemini:(folder: string) => once("gemini " + folder,() => geminiConversations(folder,headOf,leftOut)),
        antigravity:(folder: string) => once("antigravity " + folder,() => antigravityConversations(folder,leftOut)),
        opencode:(folder: string) => once("opencode " + folder,() => openCodeConversations(folder,leftOut)),
    };
}
export type PastConversations = ReturnType<typeof pastConversations>;
