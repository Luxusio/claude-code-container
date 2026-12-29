import { cut, longest, word, type Told, type Why } from "./entry.js";

/** One message or one part of it, as OpenCode keeps them in its database. Both of its versions fill the same names. */
export type OpenCodeRow = Record<string,unknown>;
/** What the page calls these tools. */
const names: Record<string,string> = {bash:"Bash",shell:"Bash",read:"Read",edit:"Edit",write:"Write",patch:"Edit",apply_patch:"Edit",grep:"Grep",glob:"Glob",task:"Task",subagent:"Task",webfetch:"WebFetch",websearch:"WebSearch",question:"AskUserQuestion",todowrite:"TodoWrite",skill:"Skill"};
/** The one argument that tells a person what a tool was used for, the most telling first. */
export const openCodeTelling = ["questions[0].question","filePath","path","command","pattern","query","url","description","name","title"];
const whyOf = (kind: string, status: number): Why => status === 429 ? "limit" : status === 401 || status === 403 || kind === "ProviderAuthError" ? "login" : "other";
/** The database gives a true of JSON as 1, and what CCC cuts to a length as text. */
const isTrue = (value: unknown) => String(value) === "1";
const order = (a: OpenCodeRow, b: OpenCodeRow) => Number(a.place) - Number(b.place) || (word(a.id) < word(b.id) ? -1 : word(a.id) > word(b.id) ? 1 : 0);

/** A conversation of OpenCode: what the user and the model said and what the model did. */
export function openCodeTold(messages: readonly OpenCodeRow[], parts: readonly OpenCodeRow[]): Told[] {
    const of = new Map<string,OpenCodeRow[]>();
    for (const part of [...parts].sort(order)) of.set(word(part.message),[...of.get(word(part.message)) ?? [],part]);
    return [...messages].sort(order).flatMap((message): Told[] => {
        const id = word(message.id), at = Number(message.at), role = word(message.role), own = of.get(id) ?? [];
        // Version 2 keeps the words of the user in the message itself.
        if (role === "user") {
            const said = [word(message.text),...own.filter(p => p.type === "text" && !isTrue(p.synthetic) && !isTrue(p.ignored)).map(p => word(p.text))].join("\n").trim(), files = own.filter(p => p.type === "file").length + Number(message.files ?? 0);
            return [...(own.some(p => p.type === "compaction") ? [{id:id + ":short",at,kind:"note",what:"summary"} as const] : []),...(said || files ? [{id,at,kind:"user",text:cut(said,longest.text),...(files ? {files} : {})} as const] : [])];
        }
        if (role === "compaction") return message.status === "completed" ? [{id,at,kind:"note",what:"summary"}] : [];
        // It wrote its own summary, for itself.
        if (role !== "assistant" || isTrue(message.summary)) return [];
        const kind = word(message.error), ends: Told[] = !kind ? [] : kind === "MessageAbortedError" || kind === "aborted" ? [{id:id + ":end",at,kind:"note",what:"stopped"}] : [{id:id + ":end",at,kind:"failed",why:whyOf(kind,Number(message.status))}];
        return [...own.flatMap((part): Told[] => {
            const when = Number(part.at) || at;
            if (part.type === "text") return word(part.text).trim() && !isTrue(part.synthetic) ? [{id:id + ":" + String(part.id),at:when,kind:"answer",text:cut(word(part.text).trim(),longest.text)}] : [];
            if (part.type !== "tool") return [];
            const tool = word(part.tool), about = openCodeTelling.map((_,i) => word(part["about" + i])).find(Boolean) ?? "";
            return [{id:id + ":" + String(part.id),at:when,kind:"step",tool:names[tool] ?? tool.replace(/^ccc_agent_/,"mcp__ccc_agent__"),about:cut(about.trim().split("\n")[0],longest.about),
                state:part.state === "completed" ? "done" : part.state === "error" ? "failed" : "running"}];
        }),...ends];
    });
}
