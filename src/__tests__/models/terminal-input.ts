/**
 * Every order of events for typed input: browser tabs (web/terminal/input.ts and terminal.ts), the web server
 * (src/terminal/adapters/owner-client.ts) and the process that owns the terminal (src/terminal/application/sessions.ts).
 * Each step names the code it stands for. The state is plain data, so a state that was seen before is not searched again.
 */
export type Verdict = "written" | "undelivered" | "unknown";
interface Doubt { lease: number; sequence: number; text: number }
interface Tab {
    /** What createInput keeps. */
    items: number[]; lease?: number; sequence: number; clock: number; since: number; doubt?: Doubt; ready: boolean;
    /** The newest claim that the tab knows of. */
    newest: number;
    /** `status.owner` of terminal.ts. Keys are ignored without it. */
    owner: boolean;
}
type Place = "server" | "owner" | "answer";
interface Input {
    kind: "input"; tab: number; text: number; lease: number; sequence: number; at: Place; waits: boolean;
    answer?: "ok" | "duplicate" | "refused";
}
interface Read { kind: "read"; tab: number; mark: number; at: Place; waits: boolean; answer?: {owner: boolean; lease: number; sequence: number} }
interface Claim { kind: "claim"; tab: number; at: Place; waits: boolean; answer?: number }
interface Fence { kind: "fence"; tab: number; doubt: Doubt; at: Place; waits: boolean; answer?: {lease?: number; arrived?: boolean} }
type Request = Input | Read | Claim | Fence;
export interface State {
    tabs: Tab[];
    /** In the order in which they were sent. `waits`: the tab still waits for the answer. */
    requests: Request[];
    terminal: {owner: number; lease: number; sequence: number; written: number[]};
    texts: {tab: number; verdict?: Verdict}[];
    faults: number; claims: number;
    /** The terminal took input of a tab that had lost the input right. */
    foreign: boolean;
}
/** `faults`: replaced servers and lost answers. */
export interface Bounds {
    tabs: number; texts: number; faults: number; claims: number;
    /** No tab has the input right at first. Otherwise the first one does. */
    nobody?: boolean;
}
export interface Rules {
    /** The owner carries out a request of an ended server after a request of the next server. Otherwise it keeps their order. */
    late: boolean;
    /** Mistakes to look for. Each one removes a rule that the code has. */
    broken?: "no-sequence" | "no-lease" | "sent-again" | "lost-is-undelivered" | "claim-counted-again" | "no-fence";
    /** The owner is of an earlier version and does not know the request `fence`. */
    older?: boolean;
}
export interface Violation { rule: string; steps: string[]; state: State }

const start = ({tabs,nobody = false}: Bounds): State => ({
    tabs:Array.from({length:tabs},(_,i) => ({items:[],sequence:0,clock:0,since:0,ready:true,
        ...(i === 0 && !nobody ? {newest:1,owner:true,lease:1} : {newest:0,owner:false})})),
    requests:[],terminal:{owner:nobody ? -1 : 0,lease:1,sequence:0,written:[]},texts:[],faults:0,claims:0,foreign:false});

/** ports.problem(): the note under the terminal. */
function tell(s: State, texts: number[], verdict: Verdict) { for (const text of texts) s.texts[text].verdict = verdict; }
const typing = (s: State, tab: number) => s.requests.some(r => r.waits && r.tab === tab && (r.kind === "input" || r.kind === "fence"));

/** input.ts flush() and deliver(): one request at a time. */
function flush(s: State, tab: number) {
    const t = s.tabs[tab];
    if (typing(s,tab) || t.lease === undefined || !t.items.length) return;
    s.requests.push({kind:"input",tab,text:t.items.shift()!,lease:t.lease,sequence:++t.sequence,at:"server",waits:true});
}
/** input.ts deliver(), after anything but a confirmation. */
function failed(s: State, tab: number, input: Input, verdict: Verdict, rules: Rules) {
    const t = s.tabs[tab];
    if (verdict === "unknown" && rules.broken === "sent-again") {
        t.items.unshift(input.text);
        return flush(s,tab);
    }
    const told = verdict === "unknown" && rules.broken === "lost-is-undelivered" ? "undelivered" : verdict;
    if (told === "unknown") t.doubt = {lease:input.lease,sequence:input.sequence,text:input.text};
    tell(s,[input.text],told);
    tell(s,t.items,"undelivered");
    t.items = [];
    t.lease = undefined;
    t.ready = false;
    t.since = ++t.clock;
    // ask(): the read that is on its way is aborted.
    for (const r of s.requests) if (r.kind === "read" && r.tab === tab) r.waits = false;
    // terminal.ts read() asks this first.
    if (rules.broken !== "no-fence" && t.doubt) s.requests.push({kind:"fence",tab,doubt:t.doubt,at:"server",waits:true});
}
/** terminal.ts read() begins with the doubt as long as there is one. */
function askAgain(s: State, fence: Fence) {
    if (s.tabs[fence.tab].doubt?.text === fence.doubt.text) s.requests.push({...fence,at:"server",waits:true,answer:undefined});
}
/** input.ts accept() */
function accept(s: State, tab: number, mark: number, current: number, seen: number, rules: Rules) {
    const t = s.tabs[tab];
    if (rules.broken !== "no-fence" && t.doubt) return;
    if (mark < t.since || typing(s,tab) || (t.lease === current && !t.doubt)) return;
    if (t.doubt?.lease === current) tell(s,[t.doubt.text],seen < t.doubt.sequence ? "undelivered" : "written");
    t.doubt = undefined;
    t.ready = true;
    t.lease = current;
    t.newest = Math.max(t.newest,current);
    t.sequence = seen;
    flush(s,tab);
}
/** input.ts revoke() */
function revoke(s: State, tab: number, mark: number) {
    const t = s.tabs[tab];
    if (mark < t.since) return;
    tell(s,t.items,"undelivered");
    Object.assign(t,{lease:undefined,items:[],doubt:undefined,ready:false});
    t.since = ++t.clock;
}
/** input.ts claimed() */
function claimed(s: State, tab: number, lease: number, rules: Rules) {
    const t = s.tabs[tab];
    if (rules.broken !== "claim-counted-again" && lease <= t.newest) return;
    t.newest = lease;
    t.since = ++t.clock;
    Object.assign(t,{lease,sequence:0,doubt:undefined,ready:true,owner:true});
    flush(s,tab);
}

/** src/terminal/application/sessions.ts: input(), read(), claim() and fence() run to their end without a pause. */
function carryOut(s: State, r: Request, rules: Rules) {
    const o = s.terminal;
    if (r.kind === "read") r.answer = {owner:o.owner === r.tab,lease:o.lease,sequence:o.sequence};
    else if (r.kind === "claim") {
        Object.assign(o,{owner:r.tab,lease:o.lease + 1,sequence:0});
        r.answer = o.lease;
    } else if (r.kind === "fence") {
        r.answer = {};
        // owner-client.ts fenceInput() answers the same for an owner that does not know the request.
        if (rules.older || o.owner !== r.tab || o.lease !== r.doubt.lease) return;
        r.answer = {arrived:o.sequence >= r.doubt.sequence,lease:o.lease + 1};
        Object.assign(o,{lease:o.lease + 1,sequence:0});
    } else if (rules.broken !== "no-lease" && (o.owner !== r.tab || o.lease !== r.lease)) r.answer = "refused";
    else if (rules.broken !== "no-sequence" && r.sequence <= o.sequence) r.answer = "duplicate";
    else if (rules.broken !== "no-sequence" && r.sequence !== o.sequence + 1) r.answer = "refused";
    else {
        if (o.owner !== r.tab || o.lease !== r.lease) s.foreign = true;
        o.sequence = r.sequence;
        o.written.push(r.text);
        r.answer = "ok";
    }
}
/** The answer reaches the tab: deliver(), read() and claim() of terminal.ts go on. */
function answered(s: State, r: Request, rules: Rules) {
    const t = s.tabs[r.tab];
    if (r.kind === "claim") claimed(s,r.tab,r.answer!,rules);
    else if (r.kind === "read") {
        const {owner,lease,sequence} = r.answer!, current = r.mark === t.clock;
        if (owner) accept(s,r.tab,r.mark,lease,sequence,rules); else revoke(s,r.tab,r.mark);
        if (current) t.owner = owner;
    } else if (r.kind === "fence") {
        // input.ts settle()
        const {lease,arrived} = r.answer!;
        if (t.doubt?.text !== r.doubt.text) return;
        t.doubt = undefined;
        // Somebody claimed meanwhile, so the count is gone and it stays unknown.
        if (lease === undefined) return;
        tell(s,[r.doubt.text],arrived ? "written" : "undelivered");
        claimed(s,r.tab,lease,rules);
    } else if (r.answer === "ok") {
        tell(s,[r.text],"written");
        flush(s,r.tab);
    } else failed(s,r.tab,r,"undelivered",rules);
}

/** The same state for the same future. */
function plain(s: State) {
    // Nobody waits for it and it can no longer change anything.
    s.requests = s.requests.filter(r => r.waits || r.at === "owner" && r.kind !== "read");
    // Only the order of these numbers matters. Counting them up for ever would make every state a new one.
    for (const [tab,t] of s.tabs.entries()) {
        const reads = s.requests.filter(r => r.kind === "read" && r.tab === tab) as Read[];
        const order = [...new Set([t.clock,t.since,...reads.map(r => r.mark)])].sort((a,b) => a - b);
        t.clock = order.indexOf(t.clock);
        t.since = order.indexOf(t.since);
        for (const read of reads) read.mark = order.indexOf(read.mark);
    }
    return s;
}

function* next(s: State, bounds: Bounds, rules: Rules): Generator<{step: string; state: State}> {
    const change = (step: string, act: (copy: State) => void) => {
        const state = structuredClone(s);
        act(state);
        return {step,state:plain(state)};
    };
    const names = "ABC";
    for (let tab = 0; tab < bounds.tabs; tab++) {
        const t = s.tabs[tab];
        // terminal.ts onData, then input.ts push()
        if (s.texts.length < bounds.texts && t.owner) yield change(names[tab] + " types text " + s.texts.length,c => {
            const text = c.texts.push({tab}) - 1;
            if (!c.tabs[tab].ready) return tell(c,[text],"undelivered");
            c.tabs[tab].items.push(text);
            flush(c,tab);
        });
        // terminal.ts read(): one at a time
        if (!s.requests.some(r => r.kind === "read" && r.waits && r.tab === tab))
            yield change(names[tab] + " asks for output",c => { c.requests.push({kind:"read",tab,mark:c.tabs[tab].clock,at:"server",waits:true}); });
        // surface.ts shows the button only without the input right. A second press sends a second claim.
        if (s.claims < bounds.claims && !t.owner) yield change(names[tab] + " claims the input right",c => {
            c.claims++;
            c.requests.push({kind:"claim",tab,at:"server",waits:true});
        });
    }
    for (const [i,r] of s.requests.entries()) {
        const name = names[r.tab] + "'s " + r.kind + (r.kind === "input" ? " of text " + r.text : "");
        // owner-client.ts exchange(). Requests travel on connections of their own, so they can overtake each other.
        if (r.at === "server") yield change("server passes on " + name,c => { c.requests[i].at = "owner"; });
        // owner-server.ts call(). `waits` is false for a request whose server ended, or that the tab gave up.
        const before = !rules.late && s.requests.slice(0,i).some(o => o.at === "owner" && !o.waits);
        if (r.at === "owner" && !before) yield change("terminal carries out " + name + (r.waits ? "" : ", which nobody waits for"),c => {
            carryOut(c,c.requests[i],rules);
            c.requests[i].at = "answer";
        });
        if (r.at === "owner" && !r.waits && !before) yield change(name + " never arrives",c => { c.requests.splice(i,1); });
        if (r.at === "answer" && r.waits) yield change("answer to " + name + " arrives",c => {
            const [request] = c.requests.splice(i,1);
            answered(c,request,rules);
        });
    }
    // owner-client.ts exchange(): connected, but no answer in time. "unconfirmed" as well, and the server stays.
    if (s.faults < bounds.faults) for (const [i,r] of s.requests.entries()) if ((r.kind === "input" || r.kind === "fence") && r.waits && r.at !== "server")
        yield change("the answer to " + names[r.tab] + "'s " + r.kind + " of text " + (r.kind === "input" ? r.text : r.doubt.text) + " is lost",c => {
            c.faults++;
            const request = c.requests[i] as Input | Fence;
            request.waits = false;
            if (request.kind === "input") failed(c,r.tab,request,"unknown",rules);
            else askAgain(c,request);
        });
    // user-server.ts shut(): owner.close() and closeAllConnections() in one step. connection.ts reports "unconfirmed".
    // The next server is there at once. A request before that is refused as "offline" or fails like this one.
    if (s.faults < bounds.faults) yield change("the server is replaced",c => {
        c.faults++;
        const open = c.requests.filter(r => r.waits);
        for (const r of open) r.waits = false;
        c.requests = c.requests.filter(r => r.at === "owner");
        for (const r of open) {
            if (r.kind === "input") failed(c,r.tab,r,"unknown",rules);
            if (r.kind === "fence") askAgain(c,r);
        }
    });
}

/** What must hold in every state. */
function broken(s: State): string | undefined {
    const {written} = s.terminal;
    if (s.foreign) return "Only the tab with the current claim writes.";
    if (new Set(written).size !== written.length) return "A text is written at most once.";
    for (const [i,tab] of s.tabs.entries()) {
        const own = written.filter(text => s.texts[text].tab === i);
        if (own.some((text,n) => n > 0 && text < own[n - 1])) return "The texts of a tab are written in the order in which they were typed.";
        for (const [text,{tab:by,verdict}] of s.texts.entries()) {
            if (by !== i || verdict) continue;
            const sending = s.requests.some(r => r.kind === "input" && r.waits && r.text === text);
            if (!sending && !tab.items.includes(text)) return "No text disappears without a word.";
        }
    }
    for (const [text,{verdict}] of s.texts.entries()) {
        if (verdict === "undelivered" && written.includes(text)) return "A text that was called undelivered is not written.";
        if (verdict === "written" && !written.includes(text)) return "A text that was called written is written.";
    }
    if (!s.faults && s.requests.some(r => r.answer === "duplicate")) return "Nothing counts as a repetition before an answer was lost.";
    return undefined;
}

/** Breadth first, so the steps to a violation are as few as possible. */
export function explore(bounds: Bounds, rules: Rules) {
    const first = start(bounds), from = new Map<string,{key?: string; step: string}>([[JSON.stringify(first),{step:"start"}]]);
    const violations = new Map<string,Violation>();
    let layer = [first], depth = 0, transitions = 0;
    while (layer.length) {
        const following: State[] = [];
        for (const state of layer) {
            const key = JSON.stringify(state);
            for (const {step,state:after} of next(state,bounds,rules)) {
                transitions++;
                const name = JSON.stringify(after);
                if (from.has(name)) continue;
                from.set(name,{key,step});
                const rule = broken(after);
                if (!rule) { following.push(after); continue; }
                if (violations.has(rule)) continue;
                const steps: string[] = [];
                for (let at: string | undefined = name; at !== undefined;) {
                    const reached: {key?: string; step: string} = from.get(at)!;
                    if (reached.key !== undefined) steps.unshift(reached.step);
                    at = reached.key;
                }
                violations.set(rule,{rule,steps,state:after});
            }
        }
        layer = following;
        if (layer.length) depth++;
    }
    return {states:from.size,transitions,depth,violations:[...violations.values()]};
}
