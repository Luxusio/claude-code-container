import { appendFileSync, chmodSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { featureDirectory, jsonStore } from "../../server/adapters/json-store.js";
import { turnsBefore, type Entry } from "../domain/index.js";

const folder = "assistant";
const place = z.object({project:z.string(),session:z.string()});
const state = z.object({
    /** When the user agreed that the main agent starts sessions, which use up their quota. */
    agreed:z.number().optional(),
    /** The session of the CLI that answers. */
    engine:place.optional(),
    /** Automatic turns that are left. */
    turns:z.int(),
    /** The last entry that the user saw. */
    seen:z.string().optional(),
    /** Sessions that got work from the main agent. `told`: what the conversation said about each last. `moved`: when it was seen that the session was opened again. */
    works:z.array(place.extend({linked:z.boolean().optional(),at:z.number().optional(),moved:z.number().optional(),told:z.string().optional()})),
    /** Work that came back, and whether an automation was offered for it. */
    repeats:z.array(z.object({id:z.string(),project:z.string(),offered:z.string().optional(),
        work:z.array(z.object({id:z.string(),session:z.string(),request:z.string(),text:z.string(),at:z.number()}))})).optional(),
    /** The user stopped it. Nothing goes on by itself until they write again. */
    stopped:z.boolean().optional(),
    /** Entries of the present turn, and those that got no answer. */
    turn:z.array(z.string()).optional(),
    /** The entry of the answer to the present turn. */
    answering:z.string().optional(),
    lost:z.array(z.string()).optional(),
    /** The note that the user can still act on. */
    notice:z.string().optional(),
    /** Its CLI has not been given the conversation yet. */
    fresh:z.boolean().optional(),
});
export type AssistantState = z.infer<typeof state>;
export const assistantState = (turns: number) => jsonStore<AssistantState>({file:"assistant/state.json",version:3,schema:state,initial:() => ({turns,works:[]}),
    migrate:(content,version) => version === 1 && typeof content === "object" && content ? {...content,...turnsBefore(conversationLog(() => undefined).entries(),"stopped" in content && content.stopped === true)} : content});

/** The conversation, one line for each entry. A later line with the same ID replaces the earlier one, so an answer costs one line and
 *  a crash can cut off no more than the last one. */
export function conversationLog(report: (error: unknown) => void) {
    const file = () => join(featureDirectory(folder),"conversation.jsonl");
    let known: Map<string,Entry> | undefined, torn = false;
    function read() {
        if (known) return known;
        const entries = new Map<string,Entry>(), path = file();
        if (existsSync(path)) {
            const text = readFileSync(path,"utf8");
            torn = text !== "" && !text.endsWith("\n");
            for (const line of text.split("\n")) if (line) try {
                const entry = JSON.parse(line) as Entry;
                if (typeof entry?.id === "string" && typeof entry.kind === "string") entries.set(entry.id,entry);
            } catch { report(new Error("One line of the conversation with the main agent could not be read. The others are kept.")); }
        }
        return known = entries;
    }
    return {
        entries:() => [...read().values()],
        find:(id: string) => read().get(id),
        /** Stored before anybody hears about it. */
        put(entry: Entry) {
            const all = read(), path = file(), isNew = !existsSync(path);
            const line = (torn ? "\n" : "") + JSON.stringify(entry) + "\n";
            // Until it is complete, the file may end in the middle of it.
            torn = true;
            appendFileSync(path,line,{mode:0o600,flush:true});
            torn = false;
            if (isNew && process.platform !== "win32") chmodSync(path,0o600);
            all.set(entry.id,entry);
        },
    };
}
export type ConversationLog = ReturnType<typeof conversationLog>;
