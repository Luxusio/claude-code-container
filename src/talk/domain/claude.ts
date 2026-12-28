import { cut, list, longest, record, word, unknown, type Told } from "./entry.js";

/** The one argument that tells a person what a tool was used for. */
const telling = ["file_path","notebook_path","path","command","pattern","query","url","description","skill","prompt","title","thread"];
const about = (input: Record<string,unknown>) => cut((telling.map(key => word(input[key])).find(Boolean) ?? word(record(list(input.questions)[0]).question)).trim().split("\n")[0],longest.about);
/** Claude writes what its commands and hooks add into the prompts of the user, in tags of its own. */
const own = /^\s*<(command-(name|message|args)|local-command-[a-z]+|system-reminder|task-notification|bash-(input|stdout|stderr))\b/;

const plain = (text: string) => text.replace(/&(lt|gt|quot|apos|#39|amp);/g,(_,name: string) => ({lt:"<",gt:">",quot:'"',amp:"&"})[name] ?? "'");
/** The projects of Claude hand each message over in an envelope, with others that only lead there. What the user wrote in it is the message.
 *  Undefined: nothing in it is from them. */
function unwrapped(text: string) {
    if (!/^\s*<(wake reason="|coordinator-relay>)/.test(text)) return text;
    const all = [...text.matchAll(/<(message|cited)\b([^>]*)>([\s\S]*?)<\/\1>/g)].filter(([,tag,given]) => tag === "message" ? /\bfrom="human"/.test(given) : /\bauthor="user"/.test(given));
    const own = all.filter(([,,given]) => given.includes('trigger="true"'));
    return (own.length ? own : all).map(([,,,said]) => plain(said).trim()).join("\n\n") || undefined;
}

/** One line of a conversation file of Claude Code. A line that is no part of the conversation says nothing.
 *  The format is not promised: what is not understood in a message is counted, never guessed. Other kinds of lines are notes of Claude for itself. */
const quiet = new Set(["thinking","redacted_thinking","fallback"]), files = new Set(["image","document"]);
export function claudeLine(value: unknown): Told[] {
    const line = record(value), message = record(line.message), id = word(line.uuid), at = Date.parse(word(line.timestamp));
    const isMessage = line.type === "user" || line.type === "assistant";
    if (line.isSidechain === true) return [];
    if (!id || !Number.isFinite(at)) return isMessage ? [unknown] : [];
    if (isMessage && typeof message.content !== "string" && !Array.isArray(message.content)) return [unknown];
    if (line.type === "system") return line.subtype === "compact_boundary" ? [{id,at,kind:"note",what:"summary"}] : [];
    const parts = typeof message.content === "string" ? [{type:"text",text:message.content}] : list(message.content);
    if (line.type === "assistant") return parts.flatMap((part,i): Told[] => {
        if (part.type === "text") return word(part.text).trim() ? [{id:id + ":" + i,at,kind:"answer",text:cut(word(part.text),longest.text)}] : [];
        if ((part.type === "tool_use" || part.type === "server_tool_use") && word(part.id)) return [{id:word(part.id),at,kind:"step",tool:word(part.name),about:about(record(part.input)),state:part.type === "tool_use" ? "running" : "done"}];
        return quiet.has(word(part.type)) || word(part.type).endsWith("_tool_result") ? [] : [unknown];
    });
    if (line.type !== "user") return [];
    const results = parts.filter(p => p.type === "tool_result").map(p => ({ends:word(p.tool_use_id),failed:p.is_error === true}));
    // What a tool gave back is no message of the user, and neither is what Claude wrote for itself.
    if (results.length || line.isMeta === true || line.isCompactSummary === true) return results;
    // Claude puts words of its own around what a plugin says, also around the words of CCC, and keeps the plain ones beside them.
    const byPlugin = word(record(line.pluginPrompt).text), texts = byPlugin ? [byPlugin] : parts.filter(p => p.type === "text").map(p => word(p.text)), given = parts.filter(p => files.has(word(p.type))).length;
    const strange = parts.filter(p => p.type !== "text" && !files.has(word(p.type))).map(() => unknown);
    if (texts.some(t => t.startsWith("[Request interrupted by user"))) return [{id,at,kind:"note",what:"stopped"}];
    const text = texts.filter(t => !own.test(t)).flatMap(t => unwrapped(t) ?? []).join("\n").trim();
    return text || given ? [...strange,{id,at,kind:"user",text:cut(text,longest.text),...(given ? {files:given} : {})}] : strange;
}
