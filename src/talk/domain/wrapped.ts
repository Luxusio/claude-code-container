/** Programs hand messages over in tags: other sessions, projects of Claude, the CLIs themselves. A piece is what one of them holds. */
export type Piece =
    /** `passed`: another session handed these words of the user on. */
    | {by: "user"; text: string; passed?: true}
    | {by: "pasted"; text: string}
    /** `who`: the name that the tag gives. `agent`: an agent of this conversation. `quoted`: they cite what was said elsewhere. */
    | {by: "session"; who: string; text: string; agent?: true; quoted?: true}
    /** `given`: a program put it in, and says no more. `fixed`: only for the agent. It stands in the original. */
    | {by: "machine"; what: "task" | "command" | "output" | "files" | "given" | "fixed"; about: string; text: string; state?: "done" | "failed"};
/** What the CLI notes about a message beside its text: a program sent it, or the user typed it. Without a note a tag proves nothing, because anybody can type one. */
export type Proof = "given" | "typed";

const envelopes = ["wake","coordinator-relay","project_claude_message","relay"], senders: Record<string,string> = {"cross-session-message":"from-name","agent-message":"from","teammate-message":"teammate_id"};
/** The CLI and its input field write these around what the user typed, or beside it. */
const inside = ["pasted_content","system-reminder"], typed = ["command-name","command-message","command-args","bash-input","bash-stdout","bash-stderr","local-command-stdout","local-command-stderr","local-command-caveat",...inside];
const others = [...envelopes,...Object.keys(senders),"task-notification","user_shell_command","send_user_message_question_reply"];

const plain = (text: string) => text.replace(/&(lt|gt|quot|apos|#39|amp);/g,(_,name: string) => ({lt:"<",gt:">",quot:'"',amp:"&"})[name] ?? "'");
/** Without the indentation that all lines share, which would change what Markdown means. */
function clean(text: string) {
    const lines = plain(text).replace(/\r\n?/g,"\n").split("\n"), first = lines[0].trim() ? 1 : 0, own = lines.slice(first).filter(l => l.trim());
    const depth = own.length ? Math.min(...own.map(l => /^[ \t]*/.exec(l)![0].length)) : 0;
    return lines.map((l,i) => i < first ? l.trim() : l.slice(depth)).join("\n").trim();
}
interface Element { name: string; attributes: Record<string,string>; inner: string; from: number; end: number }
/** The tag that opens at `from`. `most`: up to the last end of this name, for one that holds everything. A message that was cut has no end. */
function elementAt(text: string, from: number, most = false): Element | undefined {
    const open = /<([a-zA-Z][\w-]*)((?:\s+[\w-]+="[^"]*")*)\s*>/y;
    open.lastIndex = from;
    const found = open.exec(text);
    if (!found) return undefined;
    const [whole,name,given] = found, start = from + whole.length, attributes = Object.fromEntries([...given.matchAll(/([\w-]+)="([^"]*)"/g)].map(([,key,value]) => [key,plain(value)]));
    const marks = [...text.slice(start).matchAll(new RegExp(`<(/?)${name}(?:\\s[^<>]*)?>`,"g"))];
    let depth = 1;
    const close = most ? marks.filter(m => m[1]).at(-1) : marks.find(m => (depth += m[1] ? -1 : 1) === 0);
    if (!close) return text.endsWith("…") ? {name,attributes,inner:text.slice(start),from,end:text.length} : undefined;
    return {name,attributes,inner:text.slice(start,start + close.index),from,end:start + close.index + close[0].length};
}
/** The elements with these names, and what stands around them. */
function split(text: string, names: string[]) {
    const elements: Element[] = [], opening = new RegExp(`<(?:${names.join("|")})\\b`,"g");
    let rest = "", at = 0;
    for (let found; (found = opening.exec(text));) {
        const element = elementAt(text,found.index);
        if (!element) continue;
        rest += text.slice(at,element.from);
        elements.push(element);
        at = opening.lastIndex = element.end;
    }
    return {elements,rest:rest + text.slice(at)};
}
const child = (text: string, name: string) => { const [found] = split(text,[name]).elements; return found && clean(found.inner); };
const fixed = (text: string): Piece[] => text.trim() ? [{by:"machine",what:"fixed",about:"",text:clean(text)}] : [];

const stateOf = (status?: string): {state?: "done" | "failed"} => status === "completed" ? {state:"done"} : status === "failed" || status === "killed" ? {state:"failed"} : {};

function meaning({name,attributes,inner}: Element, proof: Proof | undefined): Piece[] {
    const text = clean(inner), about = (what: "command" | "output"): Piece[] => text ? [{by:"machine",what,about:what === "command" ? text : "",text:what === "command" ? "" : text}] : [];
    if (name === "wake") {
        const {elements,rest} = split(inner,["message","system-note"]), said = elements.filter(e => e.name === "message" && e.attributes.trigger === "true");
        const own = said.length ? said : elements.filter(e => e.name === "message");
        return [...own.map((e): Piece => e.attributes.from === "human" ? {by:"user",text:clean(e.inner)} : {by:"session",who:e.attributes.author || e.attributes.from || "",text:clean(e.inner)}),
            ...fixed(elements.filter(e => !own.includes(e)).map(e => e.inner).join("\n") + rest.replace(/<\/?(?:project|thread)\b[^<>]*>/g,""))];
    }
    if (name === "relay") {
        const {elements,rest} = split(inner,["cited","note"]);
        return [...elements.map((e): Piece => e.name === "note" ? {by:"session",who:attributes.from ?? "",text:clean(e.inner)}
            : e.attributes.author === "user" ? {by:"user",text:clean(e.inner),passed:true} : {by:"session",who:e.attributes.author ?? "",text:clean(e.inner),quoted:true}),...fixed(rest)];
    }
    if (envelopes.includes(name)) return walk(inner,proof,[...envelopes]) ?? fixed(inner);
    if (Object.hasOwn(senders,name)) return [{by:"session",who:attributes[senders[name]] || attributes.from || "",text,...(name === "cross-session-message" ? {} : {agent:true as const})}];
    if (name === "task-notification") return [{by:"machine",what:"task",about:child(inner,"summary") ?? "",text:child(inner,"result") ?? child(inner,"event") ?? "",...stateOf(child(inner,"status"))}];
    if (name === "command-name") return about("command");
    if (name === "bash-input") return text ? [{by:"machine",what:"command",about:"! " + text,text:""}] : [];
    if (/(stdout|stderr)$/.test(name)) return about("output");
    if (name === "pasted_content") return text ? [{by:"pasted",text}] : [];
    if (name === "user_shell_command") {
        const command = child(inner,"command"), result = child(inner,"result");
        return command === undefined ? [{by:"machine",what:"output",about:"",text}] : [{by:"machine",what:"command",about:"! " + command,text:""},...(result ? [{by:"machine" as const,what:"output" as const,about:"",text:result}] : [])];
    }
    if (name === "send_user_message_question_reply") {
        try {
            const all = (JSON.parse(text) as {question?: unknown; answer?: unknown}[]).map(({question,answer}) => [question,answer]);
            if (all.every(pair => pair.every(p => typeof p === "string"))) return (all as string[][]).flatMap(([question,answer]): Piece[] => [{by:"session",who:"",text:question,quoted:true},{by:"user",text:answer}]);
        } catch { /* another form */ }
        return [{by:"user",text}];
    }
    return fixed(inner);
}
function walk(text: string, proof: Proof | undefined, names: string[]): Piece[] | undefined {
    const pieces: Piece[] = [], opening = new RegExp(`(?:^[ \\t]*|(?<=</[\\w-]+>))(?=<(${names.join("|")})\\b)`,"gm");
    let at = 0, found = false;
    const between = (to: number) => { const words = text.slice(at,to); if (words.trim()) pieces.push(...(proof === "given" ? fixed(words) : [{by:"user" as const,text:words.trim()}])); };
    for (let match; (match = opening.exec(text));) {
        const [lead,name] = match, start = match.index + lead.length;
        // The regular expression matches nothing where a line begins with the tag.
        opening.lastIndex = start + 1;
        const before = text.slice(0,start), isAfter = !text.slice(at,start).trim() && (found || !before.trim());
        if (proof !== "given" && !isAfter && (!inside.includes(name) || (before.match(/^\s*(```|~~~)/gm)?.length ?? 0) % 2)) continue;
        const element = elementAt(text,start,envelopes.includes(name));
        if (!element) continue;
        between(start);
        const last = pieces.at(-1);
        if (name === "command-args" && last?.by === "machine" && last.what === "command") last.about = (last.about + " " + clean(element.inner)).trim();
        // It says the name of the command again.
        else if (name !== "command-message") pieces.push(...meaning(element,proof));
        found = true;
        at = opening.lastIndex = element.end;
    }
    if (!found) return undefined;
    between(text.length);
    return pieces;
}
/** The app of Codex puts the files that the user gave along above their words. */
function withNames(text: string): Piece[] | undefined {
    const [,above,said] = /^\s*# Files mentioned by the user:\s*\n([\s\S]*?)\n## My request[^\n]*:\s*\n([\s\S]*)$/.exec(text) ?? [];
    if (above === undefined) return undefined;
    const names = [...above.matchAll(/^## (.+?): \S/gm)].map(([,name]) => name);
    return [{by:"machine",what:"files",about:names.join(", "),text:""},...(said.trim() ? [{by:"user" as const,text:said.trim()}] : [])];
}
/** Undefined: it is what it looks like, words of the user. Tags that nobody knows stay in the text. */
export function piecesOf(raw: string, proof?: Proof): Piece[] | undefined {
    return walk(raw,proof,proof === "typed" ? typed : [...typed,...others]) ?? (proof === "given" ? [{by:"machine",what:"given",about:"",text:raw.trim()}] : withNames(raw));
}
/** What the user said in it themself. */
export const wordsIn = (raw: string, proof?: Proof) => (piecesOf(raw,proof) ?? [{by:"user" as const,text:raw}]).flatMap(p => p.by === "user" ? [p.text] : []).join("\n\n");
