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
    const depth = own.reduce((least,l) => Math.min(least,/^[ \t]*/.exec(l)![0].length),own.length ? Infinity : 0);
    return lines.map((l,i) => i < first ? l.trim() : l.slice(depth)).join("\n").trim();
}
interface Element { name: string; attributes: Record<string,string>; inner: string; from: number; end: number }
/** Finds the elements of a text by the place where they open, asked from the front to the back. The ends of a name are looked up only once,
 *  because programs write these texts and one can hold any number of tags. */
function elementsIn(text: string) {
    interface Tags { marks: RegExpExecArray[]; /** For each tag, the next one that ends what is open before it. */ ends: (number | undefined)[]; last: number; at: number }
    const known = new Map<string,Tags>();
    function tagsOf(name: string) {
        const marks = [...text.matchAll(new RegExp(`<(/?)${name}(?:\\s[^<>]*)?>`,"g"))], ends: Tags["ends"] = [];
        let last = -1;
        for (let i = marks.length - 1; i >= 0; i--) {
            // One that opens is skipped with its own end.
            const own = marks[i][1] ? undefined : ends[i + 1];
            if (marks[i][1]) last = Math.max(last,i);
            ends[i] = marks[i][1] ? i : own === undefined ? undefined : ends[own + 1];
        }
        const tags = {marks,ends,last,at:0};
        known.set(name,tags);
        return tags;
    }
    /** `most`: up to the last end of this name, for one that holds everything. A message that was cut has no end. */
    return (from: number, most = false): Element | undefined => {
        const open = /<([a-zA-Z][\w-]*)((?:\s+[\w-]+="[^"]*")*)\s*>/y;
        open.lastIndex = from;
        const found = open.exec(text);
        if (!found) return undefined;
        const [whole,name,given] = found, start = from + whole.length, attributes = Object.fromEntries([...given.matchAll(/([\w-]+)="([^"]*)"/g)].map(([,key,value]) => [key,plain(value)]));
        const tags = known.get(name) ?? tagsOf(name), {marks,ends,last} = tags;
        while (tags.at < marks.length && marks[tags.at].index < start) tags.at++;
        const end = most ? last < tags.at ? undefined : last : ends[tags.at], close = end === undefined ? undefined : marks[end];
        if (!close) return text.endsWith("…") ? {name,attributes,inner:text.slice(start),from,end:text.length} : undefined;
        return {name,attributes,inner:text.slice(start,close.index),from,end:close.index + close[0].length};
    };
}
/** The elements with these names, and what stands around them. */
function split(text: string, names: string[]) {
    const elements: Element[] = [], opening = new RegExp(`<(?:${names.join("|")})\\b`,"g"), elementAt = elementsIn(text);
    let rest = "", at = 0;
    for (let found; (found = opening.exec(text));) {
        const element = elementAt(found.index);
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

/** An app puts one envelope into another, but never so many. */
const deepest = 8;
function meaning({name,attributes,inner}: Element, proof: Proof | undefined, depth: number): Piece[] {
    const text = clean(inner), about = (what: "command" | "output"): Piece[] => text ? [{by:"machine",what,about:what === "command" ? text : "",text:what === "command" ? "" : text}] : [];
    if (name === "wake") {
        const {elements,rest} = split(inner,["message","system-note"]), isMessage = (e: Element) => e.name === "message", isTrigger = (e: Element) => isMessage(e) && e.attributes.trigger === "true";
        const isOwn = elements.some(isTrigger) ? isTrigger : isMessage;
        return [...elements.filter(isOwn).map((e): Piece => e.attributes.from === "human" ? {by:"user",text:clean(e.inner)} : {by:"session",who:e.attributes.author || e.attributes.from || "",text:clean(e.inner)}),
            ...fixed(elements.filter(e => !isOwn(e)).map(e => e.inner).join("\n") + rest.replace(/<\/?(?:project|thread)\b[^<>]*>/g,""))];
    }
    if (name === "relay") {
        const {elements,rest} = split(inner,["cited","note"]);
        return [...elements.map((e): Piece => e.name === "note" ? {by:"session",who:attributes.from ?? "",text:clean(e.inner)}
            : e.attributes.author === "user" ? {by:"user",text:clean(e.inner),passed:true} : {by:"session",who:e.attributes.author ?? "",text:clean(e.inner),quoted:true}),...fixed(rest)];
    }
    if (envelopes.includes(name)) return (depth < deepest ? walk(inner,proof,envelopes,depth + 1) : undefined) ?? fixed(inner);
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
function walk(text: string, proof: Proof | undefined, names: string[], depth = 0): Piece[] | undefined {
    const pieces: Piece[] = [], elementAt = elementsIn(text), fences = [...text.matchAll(/^[ \t]*(?:```|~~~)/gm)].map(m => m.index), opening = new RegExp(`(?:^[ \\t]*|(?<=</[\\w-]+>))(?=<(${names.join("|")})\\b)`,"gm");
    /** Where the next words begin that no element holds. */
    const wordsFrom = (from: number) => { const next = /\S/g; next.lastIndex = from; return next.exec(text)?.index ?? text.length; };
    let at = 0, words = wordsFrom(0), fenced = 0, found = false;
    const between = (to: number) => { const words = text.slice(at,to); if (words.trim()) pieces.push(...(proof === "given" ? fixed(words) : [{by:"user" as const,text:words.trim()}])); };
    for (let match; (match = opening.exec(text));) {
        const [lead,name] = match, start = match.index + lead.length;
        // The regular expression matches nothing where a line begins with the tag.
        opening.lastIndex = start + 1;
        while (fences[fenced] < start) fenced++;
        if (proof !== "given" && words < start && (!inside.includes(name) || fenced % 2)) continue;
        const element = elementAt(start,envelopes.includes(name));
        if (!element) continue;
        between(start);
        const last = pieces.at(-1);
        if (name === "command-args" && last?.by === "machine" && last.what === "command") { const more = clean(element.inner); last.about += (last.about && more && " ") + more; }
        // It says the name of the command again.
        else if (name !== "command-message") for (const piece of meaning(element,proof,depth)) pieces.push(piece);
        found = true;
        at = opening.lastIndex = element.end;
        words = wordsFrom(at);
    }
    if (!found) return undefined;
    between(text.length);
    return pieces;
}
/** The app of Codex puts the files that the user gave along above their words. */
function withNames(text: string): Piece[] | undefined {
    const heading = /^\s*# Files mentioned by the user:[ \t\r]*\n/.exec(text), below = heading ? text.slice(heading[0].length) : "", request = /\n## My request[^\n]*:[ \t\r]*\n/.exec(below);
    if (!request) return undefined;
    const above = below.slice(0,request.index), said = below.slice(request.index + request[0].length);
    const names = [...above.matchAll(/^## (.+?): \S/gm)].map(([,name]) => name);
    return [{by:"machine",what:"files",about:names.join(", "),text:""},...(said.trim() ? [{by:"user" as const,text:said.trim()}] : [])];
}
/** Undefined: it is what it looks like, words of the user. Tags that nobody knows stay in the text. */
export function piecesOf(raw: string, proof?: Proof): Piece[] | undefined {
    return walk(raw,proof,proof === "typed" ? typed : [...typed,...others]) ?? (proof === "given" ? [{by:"machine",what:"given",about:"",text:raw.trim()}] : withNames(raw));
}
/** What the user said in it themself. */
export const wordsIn = (raw: string, proof?: Proof) => (piecesOf(raw,proof) ?? [{by:"user" as const,text:raw}]).flatMap(p => p.by === "user" ? [p.text] : []).join("\n\n");
