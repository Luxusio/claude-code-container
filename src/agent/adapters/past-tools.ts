import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { conversationId } from "../domain/conversation.js";
import { cleanName, nameFrom } from "../domain/name.js";
import { beginning, chunk, each, fileAt, firstName, lines, names, object, parsed, titleLength, type Head, type headCache, type PastConversation } from "./past-files.js";

const about = z.object({sessionId:z.string().regex(conversationId),kind:z.string().optional(),summary:z.string().optional(),directories:z.array(z.string()).optional()});
/** Gemini writes a line about the conversation and then one for each message. Before that it kept all in one object. */
async function geminiHead(path: string, root: string | undefined): Promise<Head> {
    const whole = path.endsWith(".json") ? parsed(await readFile(path,"utf8")) : undefined;
    const all = whole ? [whole,...(Array.isArray(whole.messages) ? whole.messages as Record<string,unknown>[] : [])] : lines(await beginning(path,4 * chunk));
    const first = all.map(line => about.safeParse(line).data).find(a => a), cwd = root ?? first?.directories?.[0];
    if (!first || cwd === undefined) return {settled:false};
    if (first.kind === "subagent") return {settled:true};
    const prompts = all.filter(line => object.safeParse(line).data?.type === "user").map(line => line.displayContent ?? line.content);
    if (!prompts.length) return {settled:false};
    // Its summary comes later, so a title from the first prompt may still change.
    const title = first.summary ? nameFrom(first.summary) : firstName(prompts);
    return {found:{id:first.sessionId,cwd,title},settled:false};
}
/** Gemini keeps a folder for each project, which says where that is. */
export async function geminiConversations(folder: string, headOf: ReturnType<typeof headCache>) {
    const at = join(folder,"tmp"), files = await Promise.all((await names(at)).map(async name => {
        const chats = join(at,name,"chats"), found = (await names(chats)).filter(file => /^session-.*\.jsonl?$/.test(file));
        if (!found.length) return [];
        const root = (await readFile(join(at,name,".project_root"),"utf8").catch(() => "")).trim() || undefined;
        return found.map(file => ({path:join(chats,file),root}));
    }));
    const newest = new Map<string,PastConversation>();
    for (const one of await each(files.flat(),async ({path,root}) => {
        const head = await headOf(path,file => geminiHead(file,root));
        return head && {...head,at:(await fileAt(path)).at};
    })) if ((newest.get(one.id)?.at ?? -1) < one.at) newest.set(one.id,one);
    return [...newest.values()];
}

type Row = Record<string,unknown>;
/** Only read, also while the tool has it open. A file that is not there has no rows. */
async function rowsOf(path: string, ask: (all: (sql: string) => Row[], columns: (table: string) => Set<string>) => Row[]) {
    if (!await fileAt(path).catch(() => undefined)) return [];
    // Loaded only where one of these tools is used.
    const {DatabaseSync} = await import("node:sqlite");
    const db = new DatabaseSync(path,{readOnly:true,timeout:2000});
    try {
        const all = (sql: string) => db.prepare(sql).all() as Row[];
        return ask(all,table => new Set(all("select name from pragma_table_info('" + table + "')").map(c => String(c.name))));
    } finally { db.close(); }
}
const text = (value: unknown) => typeof value === "string" ? value : "";

/** The first folder, as the tool saw it. Inside of a container that is no path of this computer. */
function workspace(uris: string) {
    let first: unknown;
    try { first = (JSON.parse(uris) as unknown[])[0]; } catch { return undefined; }
    if (typeof first !== "string" || !first.startsWith("file:")) return undefined;
    try {
        const path = decodeURIComponent(new URL(first).pathname);
        return /^\/[^/:]+\//.test(path) ? path : fileURLToPath(first);
    } catch { return undefined; }
}
/** The app notes beside each conversation what the user did with it. Names are taken out first, because they can say anything. */
async function noted(path: string) {
    const words = (await readFile(path,"utf8").catch(() => "")).replace(/"(?:[^"\\]|\\.)*"/g,"");
    if (!/(?:^|\s)archived:\s*true\b/.test(words)) return undefined;
    return Number(/archival_status_timestamp:\s*\{\s*seconds:\s*(\d+)/.exec(words)?.[1] ?? 0) * 1000;
}
async function antigravityIn(home: string, app: boolean) {
    // Helpers have a parent, and what nobody wrote to has no steps.
    const rows = await rowsOf(join(home,"conversation_summaries.db"),all => all("select conversation_id as id, title, preview, last_modified_time as at, workspace_uris as uris"
        + " from conversation_summaries where parent_conversation_id = '' and step_count > 0"));
    return each(rows,async row => {
        const id = text(row.id), cwd = workspace(text(row.uris)), at = Date.parse(text(row.at).replace(" ","T").replace(/(\.\d{3})\d+/,"$1"));
        if (!conversationId.test(id) || cwd === undefined || Number.isNaN(at)) return undefined;
        const archivedAt = await noted(join(home,"annotations",id + ".pbtxt"));
        return {id,cwd,at,title:cleanName(text(row.title),titleLength) || nameFrom(text(row.preview).split("\n")[0]),...(app ? {app:true as const} : {}),
            ...(archivedAt === undefined ? {} : {archivedAt})};
    });
}
/** The CLI and the desktop app have a folder each. */
export const antigravityConversations = async (folder: string) =>
    (await Promise.all([antigravityIn(join(folder,"antigravity-cli"),false),antigravityIn(join(folder,"antigravity"),true)])).flat();

/** `session_v2` belongs to the versions with a server that archives. A conversation can be in both tables after an update. */
function openCodeRows(all: (sql: string) => Row[], columns: (table: string) => Set<string>) {
    const found = new Map<unknown,Row>();
    for (const table of ["session","session_v2"]) {
        const has = columns(table);
        if (!has.has("directory") || !has.has("time_updated")) continue;
        for (const row of all("select id, directory, title, time_updated as at, " + (has.has("time_archived") ? "time_archived" : "null") + " as archived, '" + table + "' as kind from " + table
            + (has.has("parent_id") ? " where parent_id is null" : ""))) found.set(row.id,row);
    }
    return [...found.values()];
}
export async function openCodeConversations(folder: string) {
    const own = process.env.OPENCODE_DB, files = own ? [resolve(folder,own)] : (await names(folder)).filter(name => /^opencode(?:-[\w.-]+)?\.db$/.test(name)).map(name => join(folder,name));
    const rows = (await Promise.all(files.map(path => rowsOf(path,openCodeRows)))).flat();
    return each(rows,async row => {
        const id = text(row.id), title = text(row.title);
        if (!conversationId.test(id) || !text(row.directory)) return undefined;
        return {id,cwd:text(row.directory),at:Number(row.at),
            // Until its first answer it has a name that says nothing.
            title:/^(?:New|Child) session - /.test(title) ? undefined : cleanName(title,titleLength) || undefined,
            ...(row.kind === "session_v2" ? {archives:true as const} : {}),...(row.archived == null ? {} : {archivedAt:Number(row.archived)})};
    });
}
