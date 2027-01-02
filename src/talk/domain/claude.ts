import { cut, list, longest, record, saidIn, word, unknown, type Told, type Why } from "./entry.js";
import { piecesOf, type Proof } from "./wrapped.js";

/** The one argument that tells a person what a tool was used for. */
const telling = ["question","file_path","notebook_path","path","command","pattern","query","url","description","skill","prompt","title","thread"];
const about = (input: Record<string,unknown>) => cut((telling.map(key => word(input[key])).find(Boolean) ?? word(record(list(input.questions)[0]).question)).trim().split("\n")[0],longest.about);
/** Who sent a message, by the notes of Claude beside it. Undefined: an earlier version, which had none. */
function proofOf(line: Record<string,unknown>, origin: string, raw: string): Proof | undefined {
    if (!origin) return undefined;
    // An app that hands over what the user wrote elsewhere is noted as if they had sent it, but not as typed.
    return origin !== "human" && origin !== "plugin" || line.promptSource === "sdk" && /^\s*<(wake|coordinator-relay|relay|project_claude_message)\b/.test(raw) ? "given" : "typed";
}
/** A message as it stands in the conversation. What only Claude reads is left out. */
function messageOf(id: string, at: number, texts: string[], given: number, line: Record<string,unknown>, origin: string): Told[] {
    const raw = texts.join("\n").trim(), files = given ? {files:given} : {}, proof = proofOf(line,origin,raw), pieces = piecesOf(raw,proof);
    if (!pieces) return raw || given ? [{id,at,kind:"user",text:cut(raw,longest.text),...files}] : [];
    if (!given && pieces.every(p => p.by === "machine" && p.what === "fixed")) return [];
    return [{id,at,kind:"wrapped",raw:cut(raw,longest.text),...(proof ? {proof} : {}),...files}];
}

/** One line of a conversation file of Claude Code. A line that is no part of the conversation says nothing.
 *  The format is not promised: what is not understood in a message is counted, never guessed. Other kinds of lines are notes of Claude for itself. */
const reasons: Record<string,Why> = {rate_limit:"limit",authentication_failed:"login",model_not_found:"model"};
/** Claude writes down whether it goes on by itself after a limit. Whoever is told to say the same again then has the work done twice. */
const waits: [RegExp,Why][] = [[/^Usage limit reached(?: again)? · set to continue automatically/,"resumes"],[/^Automatic continue (?:cancelled|stopped|was turned off|did not run)\b/,"limit"]];
const quiet = new Set(["thinking","redacted_thinking","fallback"]), files = new Set(["image","document"]);
export function claudeLine(value: unknown): Told[] {
    const line = record(value), message = record(line.message), id = word(line.uuid), at = Date.parse(word(line.timestamp));
    const isMessage = line.type === "user" || line.type === "assistant";
    if (line.isSidechain === true) return [];
    if (!id || !Number.isFinite(at)) return isMessage ? [unknown] : [];
    if (isMessage && typeof message.content !== "string" && !Array.isArray(message.content)) return [unknown];
    const added = record(line.attachment);
    // What arrives while Claude works does not become a line of its own kind.
    if (line.type === "attachment" && added.type === "queued_command") {
        const given = typeof added.prompt === "string" ? [{type:"text",text:added.prompt}] : list(added.prompt);
        return messageOf(id,at,given.filter(p => p.type === "text").map(p => word(p.text)),given.filter(p => files.has(word(p.type))).length,{promptSource:"queued",...added},word(record(added.origin).kind));
    }
    // The part of CCC inside of Claude Code writes this row when the user stops a turn on the page. Claude writes one itself only for Esc.
    if (line.type === "system" && record(line.pluginRow).name === "ccc-link.stopped") return [{id,at,kind:"note",what:"stopped"}];
    const goesOn = line.type === "system" && line.subtype === "informational" ? waits.find(([words]) => words.test(word(line.content)))?.[1] : undefined;
    if (goesOn) return [{id,at,kind:"failed",why:goesOn}];
    if (line.type === "system") return line.subtype === "compact_boundary" ? [{id,at,kind:"note",what:"summary"}] : [];
    const parts = typeof message.content === "string" ? [{type:"text",text:message.content}] : list(message.content);
    // Claude Code fills the place of an answer that never came with this, for itself. Its other words of that kind say what failed.
    if (message.model === "<synthetic>" && parts.length === 1 && parts[0].text === "No response requested." && line.isApiErrorMessage !== true) return [];
    if (line.type === "assistant") return parts.flatMap((part,i): Told[] => {
        if (part.type === "text") return word(part.text).trim() ? [{id:id + ":" + i,at,kind:"answer",text:cut(word(part.text),longest.text),...(line.isApiErrorMessage === true ? {failed:reasons[word(line.error)] ?? "other"} : {})}] : [];
        if ((part.type === "tool_use" || part.type === "server_tool_use") && word(part.id)) return [{id:word(part.id),at,kind:"step",tool:word(part.name),about:about(record(part.input)),state:part.type === "tool_use" ? "running" : "done"}];
        return quiet.has(word(part.type)) || word(part.type).endsWith("_tool_result") ? [] : [unknown];
    });
    if (line.type !== "user") return [];
    const results = parts.filter(p => p.type === "tool_result").map(p => ({ends:word(p.tool_use_id),failed:p.is_error === true}));
    // What a tool gave back is no message of the user, and neither is what Claude wrote for itself.
    const origin = word(record(line.origin).kind);
    if (results.length || line.isMeta === true && proofOf(line,origin,"") !== "given" || line.isCompactSummary === true) return results;
    // Claude puts words of its own around what a plugin says, also around the words of CCC, and keeps the plain ones beside them.
    const byPlugin = word(record(line.pluginPrompt).text), texts = byPlugin ? [byPlugin] : parts.filter(p => p.type === "text").map(p => word(p.text)), given = parts.filter(p => files.has(word(p.type))).length;
    const strange = parts.filter(p => p.type !== "text" && !files.has(word(p.type))).map(() => unknown);
    if (texts.some(t => t.startsWith("[Request interrupted by user"))) return [{id,at,kind:"note",what:"stopped"}];
    return [...strange,...messageOf(id,at,texts,given,line,origin)];
}
/** All lines of one file in their order. Claude only adds to it: what it has forgotten since stays there, and each line names the one that it follows. */
export function claudeLines() {
    let last = 0, asked: string | undefined;
    const before = new Map<string,string | null | undefined>(), said = new Map<string,string>();
    /** Where the conversation goes on, if not after the last words of the user. Undefined: it does, or the file does not tell. */
    function backTo(id: string): {to?: string} | undefined {
        let at = before.get(id);
        // Lines that name each other in a circle are no conversation.
        for (let left = before.size; at && !said.has(at) && left; left--) at = before.get(at);
        if (at === null) return {};
        return at === undefined || at === asked || !said.has(at) ? undefined : {to:said.get(at)};
    }
    return (value: unknown, number: number): Told[] => {
        // The file is read from its beginning again.
        if (number <= last) { before.clear(); said.clear(); asked = undefined; }
        last = number;
        const told = claudeLine(value), line = record(value), id = word(line.uuid);
        if (!id || line.isSidechain === true) return told;
        // A summary follows nothing, and what it says about the time before is known.
        before.set(id,line.subtype === "compact_boundary" ? undefined : line.parentUuid === null ? null : word(line.parentUuid) || undefined);
        // Words that came while Claude worked can stand beside the steps of that turn.
        const words = line.type === "user" ? told.flatMap(t => "kind" in t && saidIn(t) || []) : [];
        if (!words.length) return told;
        const back = asked === undefined ? undefined : backTo(id);
        said.set(id,cut(words.join(" ").replace(/\s+/g," ").trim(),60));
        asked = id;
        return back ? [{id:"back:" + id,at:Date.parse(word(line.timestamp)),kind:"note",what:"back",...back},...told] : told;
    };
}
