import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { rowsOf, type Wanted } from "./past-database.js";
import { conversationId } from "../domain/conversation.js";
import { cleanName, delegatedLine, nameFrom } from "../domain/name.js";
import { beginning, chunk, each, fileAt, firstName, lines, names, object, parsed, titleLength, whole as wholeFile, type Head, type headCache, type LeftOut, type PastConversation, type Place } from "./past-files.js";

const about = z.object({sessionId:z.string().regex(conversationId),kind:z.string().optional(),summary:z.string().optional(),directories:z.array(z.string()).optional()});
/** Gemini writes a line about the conversation and then one for each message. Before that it kept all in one object. */
async function geminiHead(place: Place, path: string, root: string | undefined): Promise<Head> {
    const whole = path.endsWith(".json") ? parsed(await wholeFile(place,path)) : undefined;
    const all = whole ? [whole,...(Array.isArray(whole.messages) ? whole.messages as Record<string,unknown>[] : [])] : lines(await beginning(place,path,4 * chunk));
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
export async function geminiConversations(folder: string, headOf: ReturnType<typeof headCache>, leftOut?: LeftOut) {
    const place = {root:folder}, at = join(folder,"tmp"), files = await Promise.all((await names(at)).map(async name => {
        const chats = join(at,name,"chats"), found = (await names(chats)).filter(file => /^session-.*\.jsonl?$/.test(file));
        if (!found.length) return [];
        const root = (await wholeFile(place,join(at,name,".project_root")).catch(() => "")).trim() || undefined;
        return found.map(file => ({path:join(chats,file),root}));
    }));
    const newest = new Map<string,PastConversation>();
    for (const one of await each(files.flat(),async ({path,root}) => {
        const head = await headOf(path,file => geminiHead(place,file,root));
        return head && {...head,at:(await fileAt(path)).at};
    },leftOut)) if ((newest.get(one.id)?.at ?? -1) < one.at) newest.set(one.id,one);
    return [...newest.values()];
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
async function noted(place: Place, path: string) {
    const words = (await wholeFile(place,path).catch(() => "")).replace(/"(?:[^"\\]|\\[\s\S])*"?/g,"");
    if (!/(?:^|\s)archived:\s*true\b/.test(words)) return undefined;
    return Number(/archival_status_timestamp:\s*\{\s*seconds:\s*(\d+)/.exec(words)?.[1] ?? 0) * 1000;
}
async function antigravityIn(folder: string, name: string, app: boolean, leftOut?: LeftOut) {
    const place = {root:folder}, home = join(folder,name);
    // Helpers have a parent, and what nobody wrote to has no steps.
    const rows = await rowsOf(join(home,"conversation_summaries.db"),[{table:"conversation_summaries",must:true,
        columns:{id:"conversation_id",title:"title",preview:"preview",at:"last_modified_time",uris:"workspace_uris"},where:{parent_conversation_id:"= ''",step_count:"> 0"}}],folder);
    return each(rows,async row => {
        const id = text(row.id), cwd = workspace(text(row.uris)), at = Date.parse(text(row.at).replace(" ","T").replace(/(\.\d{3})\d+/,"$1"));
        // Work that CCC gave it is no conversation of the user.
        if (text(row.preview).startsWith(delegatedLine)) return undefined;
        if (!conversationId.test(id) || cwd === undefined || Number.isNaN(at)) return undefined;
        const archivedAt = await noted(place,join(home,"annotations",id + ".pbtxt"));
        return {id,cwd,at,title:cleanName(text(row.title),titleLength) || nameFrom(text(row.preview).split("\n")[0]),...(app ? {app:true as const} : {}),
            ...(archivedAt === undefined ? {} : {archivedAt})};
    },leftOut);
}
/** The CLI and the desktop app have a folder each. */
export const antigravityConversations = async (folder: string, leftOut?: LeftOut) =>
    (await Promise.all([antigravityIn(folder,"antigravity-cli",false,leftOut),antigravityIn(folder,"antigravity",true,leftOut)])).flat();

/** `session_v2` belongs to the versions with a server that archives. A conversation can be in both tables after an update. */
const openCodeTables: Wanted[] = ["session","session_v2"].map(table => ({table,columns:{id:"id",directory:"directory",title:"title",at:"time_updated"},
    optional:{archived:"time_archived"},where:{},whereIfThere:{parent_id:"is null"}}));
/** Its databases in this folder. `mayChoose`: the user can have named one for this computer. */
export async function openCodeFiles(folder: string, mayChoose = true) {
    const own = mayChoose ? process.env.OPENCODE_DB : undefined;
    return own ? [resolve(folder,own)] : (await names(folder)).filter(name => /^opencode(?:-[\w.-]+)?\.db$/.test(name)).map(name => join(folder,name));
}
export async function openCodeConversations(folder: string, leftOut?: LeftOut) {
    const own = process.env.OPENCODE_DB, files = await openCodeFiles(folder);
    // The user may have chosen a file that lies anywhere.
    const rows = (await Promise.all(files.map(path => rowsOf(path,openCodeTables,own ? undefined : folder)))).flatMap(all => [...new Map(all.map(row => [row.id,row])).values()]);
    return each(rows,async row => {
        const id = text(row.id), title = text(row.title);
        if (!conversationId.test(id) || !text(row.directory)) return undefined;
        return {id,cwd:text(row.directory),at:Number(row.at),
            // Until its first answer it has a name that says nothing.
            title:/^(?:New|Child) session - /.test(title) ? undefined : cleanName(title,titleLength) || undefined,
            ...(row.table === "session_v2" ? {archives:true as const} : {}),...(row.archived == null ? {} : {archivedAt:Number(row.archived)})};
    },leftOut);
}
