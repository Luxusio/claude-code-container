import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { z } from "zod";
import { maximumFields } from "../domain/assignment.js";
import { activityEvents, activityStates } from "../domain/activity.js";
import { origins } from "../../terminal/domain/index.js";
import { CccError } from "../../failure/domain/index.js";
import { AgentError, providers, type Beginning, type Place, type Provider, type SavedSession } from "../domain/session.js";
import { commitRule, firstTime, longestCommitRule } from "../domain/commits.js";
import type { SavedMessage } from "../domain/message.js";
import type { AgentFact, AgentHost, Finish, LaunchRequest, TerminalRequest } from "../ports/host.js";
import { createRegistry } from "../application/registry.js";
import { createAsks } from "../application/asks.js";
import { asWords, isCommand } from "../../slash/domain/index.js";
import { isEnd, wakingWords } from "../domain/message.js";
import { createSaid, type SaidOrder, type SaidStore } from "../application/said.js";
import { createTypist } from "../application/typist.js";
import { isCoordinatorHost } from "./launch.js";
import { fitsContext, promptContext } from "./native.js";
import { doingOf, dropStatus, statusEvent, statusOf } from "./status-line.js";
import { agentTools, send } from "./rpc.js";

const secret = () => randomBytes(32).toString("hex");
const digest = (key: string) => createHash("sha256").update(key).digest("hex");
export type Launch = (key: string, provider: Provider, prompt: string, finish: Finish, id: string, parent?: string, environment?: string, request?: LaunchRequest) => () => void;

const provider = z.enum(providers);
const permission = z.object({enabled:z.boolean(),depth:z.int().min(0).max(3),children:z.int().min(0).max(8),runtimes:z.array(provider).max(providers.length),environments:z.array(z.string().max(64)).max(16)});
export const createPermission = permission.strict();
const subagentEvent = z.object({event:z.enum(["SubagentStart","SubagentStop"]),id:z.string().regex(/^[\w.-]{1,128}$/),type:z.string().max(200).transform(t => t.slice(0,60))});
/** OpenCode has IDs of its own form. */
const conversationEvent = z.object({id:z.union([z.guid(),z.string().regex(/^ses_\w{1,100}$/)])});
/** The type of a notification is only compared, never kept. */
const activityEvent = z.object({event:z.enum(activityEvents),type:z.string().max(200),
    /** Of a tool. The key is a SHA-256 of its name and input. */ tool:z.object({key:z.string().regex(/^[a-f0-9]{64}$/),agent:z.string().max(256).optional(),took:z.number().min(0).optional()}).optional(),
    /** SHA-256 of a prompt. */ prompt:z.string().regex(/^[a-f0-9]{64}$/).optional()});
/** Of the status line of Claude, as its documentation describes it: the used part in percent, and the reset in seconds. A window can be missing. */
const limitWindow = z.object({used_percentage:z.number().min(0).max(100),resets_at:z.number().positive().optional()});
const limitsEvent = z.object({five_hour:limitWindow.optional(),seven_day:limitWindow.optional()});
/** Of the app server of Codex: the window in minutes, the reset in seconds. */
const codexLimitsEvent = z.object({windows:z.array(z.object({usedPercent:z.number().min(0).max(100),windowDurationMins:z.number().positive().optional(),
    resetsAt:z.number().positive().optional()})).max(10),email:z.string().max(254).optional()});
/** Each question starts a program. */
const codexLimitsPause = 3 * 60_000;
function windowName(minutes: number | undefined) {
    if (minutes === undefined) return "한도";
    if (minutes === 7 * 24 * 60) return "주간";
    return minutes % (24 * 60) === 0 ? minutes / (24 * 60) + "일" : minutes % 60 === 0 ? minutes / 60 + "시간" : minutes + "분";
}
const asking = z.object({id:z.uuid(),key:z.string().regex(/^[a-f0-9]{64}$/).optional(),use:z.string().max(200).optional(),tool:z.string().min(1).max(200),about:z.record(z.string().max(100),z.string().max(20000)),cut:z.boolean().optional(),agent:z.string().max(200).optional(),
    choices:z.array(z.object({question:z.string().min(1).max(4000),header:z.string().max(200).optional(),many:z.boolean().optional(),
        options:z.array(z.object({label:z.string().min(1).max(1000),description:z.string().max(4000).optional()})).max(12)})).min(1).max(8).optional()});
const firstLine = z.object({line:z.string().min(1).max(200)});
const clientPlace = z.object({checkout:z.uuid(),profile:z.string().max(64).optional()});
const clientProcess = z.object({pid:z.int().positive(),started:z.string().min(1).max(256)});
export const savedState = z.object({
    port:z.int().min(1).max(65535),
    keys:z.array(z.object({hash:z.string().regex(/^[a-f0-9]{64}$/),id:z.uuid()})),
    sessions:z.array(z.object({id:z.uuid(),parent:z.uuid().optional(),provider,
        phase:z.enum(["open","running","completed","failed","cancelling","cancelled","unknown"]),retrieved:z.int(),peers:z.array(z.uuid()),
        job:z.boolean().optional(),lost:z.int().optional(),removed:z.boolean().optional(),over:z.boolean().optional(),
        unlinked:z.boolean().optional(),create:permission.optional(),environment:z.string().max(64).optional(),
        place:z.object({checkout:z.uuid().optional(),checkouts:z.array(z.uuid()).optional(),folder:z.string().optional(),profile:z.string().optional()}).optional(),
        request:z.object({id:z.string(),meaning:z.string()}).optional(),reads:z.boolean().optional(),question:z.string().max(64).optional(),heard:z.boolean().optional(),origin:z.enum(origins).optional(),forkOf:z.uuid().optional(),
        /** Missing for the agents of an earlier version, which report none. */
        assigned:z.object({fields:z.array(z.object({name:z.string(),title:z.string(),type:z.enum(["text","number","boolean","choice"]),choices:z.array(z.string()).optional()})).max(maximumFields),
            at:z.number(),asked:z.boolean().optional(),quiet:z.number().optional(),question:z.string().optional(), asking: z.string().optional(),wrong:z.number().optional(),reported:z.number().optional(),cancelled:z.boolean().optional()}).optional(),
        activity:z.object({state:z.enum(activityStates),since:z.number()}).optional(),prompted:z.number().optional(),wrote:z.number().optional(),turn:z.enum(["given","user","other"]).optional(),starting:z.boolean().optional()})).max(256),
    /** States without texts. Missing in the state of earlier versions. */
    messages:z.array(z.object({id:z.string(),from:z.string(),to:z.string(),state:z.enum(["queued","received","processed","failed","undeliverable","unconfirmed"]),
        reason:z.enum(["ended","unlinked","expired","lost"]).optional(),at:z.number(),changed:z.number(),meaning:z.string(),handed:z.boolean().optional()})).default([]),
    /** Terminals the user opened with `ccc agent open`. null: an older client that did not say. */
    external:z.record(z.uuid(),clientProcess.nullable()),
    /** Sessions that know the rule for commits, see `commitRule`. Missing in the state of earlier versions. */
    commitRule:z.record(z.uuid(),z.string().max(64)).default({}),
});
/** Key hashes, relations and message states. Never a usable key, a message text, a task or a result. */
export type SavedCoordinator = z.infer<typeof savedState>;
export const parseCoordinator = (value: unknown): SavedCoordinator => savedState.parse(value);
export interface Continuity {
    saved?: SavedCoordinator;
    /** What the user wrote to sessions and their CLIs do not have yet. */
    said?: SaidStore;
    /** Throws if the state could not be stored. */
    save(state: SavedCoordinator): void;
    /** Told once per failure of `save`, which is then tried again. */
    report?(error: unknown): void;
    /** Texts of messages that still wait. `keep` replaces them all and throws if it could not. */
    texts?: {read(): {id: string; text: string}[]; keep(texts: {id: string; text: string}[]): void};
    resume(id: string, provider: Provider, finish: Finish): () => void;
}

/** Sessions that take their name from their first prompt. */
export interface Naming {
    /** A session that has no name yet was opened. */
    expect(session: string): void;
    wanted(session: string): boolean;
    /** The first line of a prompt. It is untrusted and may hold a secret. */
    offer(session: string, line: string): void;
}
/** What is left of one limit, in percent. */
export interface LimitWindow { label: string; remaining: number; reset?: number }
/** What the server around a coordinator offers. `conversation` hears which conversation the CLI of a session shows. */
export interface Surroundings {
    terminal?(request: TerminalRequest): Promise<string>;
    place?(parent?: string, wanted?: string): Promise<string>;
    checkProject?(): void;
    fact?(fact: AgentFact): void;
    others?: AgentHost["others"];
    stop?(session: string): void;
    reports?: AgentHost["reports"];
    conversation?(session: string, id: string): void;
    /** Hears what Claude and Codex say about the limits of their account. Codex also names its address. */
    limits?(session: string, windows: LimitWindow[], email?: string): void;
    naming?: Naming;
    plugins?: {
        /** Names of the plugin servers that a new session can reach. */
        names(): string[];
        /** Answers a request of a session. False: its project has no plugin of this name. */
        answer(name: string, session: string, req: IncomingMessage, res: ServerResponse, body: unknown): Promise<boolean>;
    };
    tasks?: {
        tools(server: McpServer, session: string): void;
        /** For the next prompt of a session. `first`: its conversation has heard nothing yet. */
        briefing(session: string, first: boolean): string;
    };
    /** The main agent of the user is a session like any other, but it hears and does something else. */
    main?: {
        is(session: string): Promise<boolean>;
        tools(server: McpServer, session: string): void;
        /** For its next prompt: the conversation, if its CLI does not have it. */
        context(): string;
        /** What its CLI asks through the link: `next` waits for an order, the others report. */
        link(path: string, session: string, data: unknown, signal: AbortSignal): Promise<unknown>;
    };
    /** The threads of the project. */
    threads?: {
        tools(server: McpServer, session: string): void;
        /** Undefined: it has something to say that did not fit. */
        briefing(session: string, first: boolean, fits: (text: string) => boolean): string | undefined;
        /** Whether CCC may begin a turn of this idle session for messages that wait there. It counts the turn. */
        wakes(session: string, waiting: {id: string; from: string}[]): boolean;
        /** Whether that is possible at all now. */
        goesOn(session: string): boolean;
    };
    /** The terminals of sessions, for a CLI that takes words nowhere else. */
    terminals?: {
        /** Types this as the user would. Without a text it only looks. False: the user has begun something there since that time. */
        type(session: string, text: string | undefined, since: number): Promise<boolean>;
        interrupt(session: string): Promise<void>;
    };
    /** With them the agent sets up automations for the user. */
    automations?: { tools(server: McpServer, session: string, main: boolean): void };
    /** Whether agents commit each finished piece of their work. Missing: they are told nothing about it. */
    commits?(): boolean;
}

const saveRetryMs = 2000;
/** Refused only for now. */
const passing = new Set(["unavailable","busy","locked","held"]);
/** The same request would be refused again. Anything else, such as a full disk, may pass, so whoever asks may try again. */
const isRefusal = (error: unknown) => error instanceof z.ZodError || error instanceof SyntaxError || error instanceof CccError && (error.kind === "input" || error.kind === "state") && !passing.has(error.code);
/** How long a linked CLI waits for an answer without one. Shorter than its own limit. */
const linkMs = 20000;

export function coordinator(launch: Launch, heartbeatMs = 20000, continuity?: Continuity, {conversation,limits,naming,plugins,tasks,threads,main,terminals,automations,commits = () => false,...around}: Surroundings = {}) {
    const admin = secret(), saving = commitRule(commits, continuity?.saved?.commitRule), told = firstTime();
    const keys = new Map<string, string>((continuity?.saved?.keys ?? []).map(k => [k.hash,k.id]));
    const external = new Map(Object.entries(continuity?.saved?.external ?? {}));
    const signals = new Map<string, () => void>();
    /** When each session was last asked for the limits of Codex. */
    const askedLimits = new Map<string, number>();
    /** Linked CLIs that wait for a message. */
    const links = new Map<string, () => void>();
    const said = createSaid(Date.now, id => links.get(id)?.(), continuity?.said, id => continuity?.saved?.sessions.some(s => s.id === id && s.phase === "open") === true,
        (id, text) => {
            const provider = registry.list().find(s => s.id === id)?.provider;
            // Antigravity gets them typed, where a command begins the same way.
            if (provider !== "claude" && provider !== "antigravity") return text;
            if (isCommand(text)) throw new AgentError("is-command","Only the terminal of this session runs commands.");
            return asWords(text);
        });
    /** The last turns whose end each main agent reported. */
    const ended = new Map<string, string[]>();
    /** What CLIs ask the user in their terminals and here. */
    const asks = createAsks(Date.now, id => around.fact?.({kind:"session",id}));
    /** Prompts that CCC sent through the link, and whether the user wrote them. */
    const sent = new Map<string, Map<string, boolean>>();
    function noted(id: string, order: unknown) {
        const {op,text,asUser} = (order ?? {}) as {op?: string; text?: string; asUser?: boolean};
        if (op !== "prompt" || typeof text !== "string") return order;
        const known = sent.get(id) ?? new Map<string, boolean>();
        known.set(digest(text), asUser === true);
        for (const old of [...known.keys()].slice(0,-20)) known.delete(old);
        sent.set(id, known);
        return order;
    }
    /** In tenths of a percent, rounded down. Only a limit that is used up completely has nothing left. */
    const left = (used: number) => used >= 100 ? 0 : Math.max(0.1,Math.floor((100 - used) * 10) / 10);
    /** Nobody types into the main agent, so there only a prompt that CCC knows is from the user. Agents of an earlier version do not send what tells it. */
    const wrote = (id: string, prompt: string | undefined, isMain: boolean) => prompt !== undefined && (sent.get(id)?.get(prompt) ?? !isMain);
    /** The port that agents know, if another process holds it for this server. */
    let held: number | undefined;
    const portNow = () => { const address = server.address(); return held ?? (address && typeof address === "object" ? address.port : undefined); };
    /** The state that is stored for certain. */
    let previous = "";
    let retry: ReturnType<typeof setTimeout> | undefined;
    let failing = false;
    let detached = false;
    let ready = false;
    /** Texts that could not be stored yet. */
    let unkept: {id: string; text: string}[] | undefined;
    function later() {
        clearTimeout(retry);
        retry = setTimeout(save,saveRetryMs);
        retry.unref();
    }
    function keep(texts: {id: string; text: string}[]) {
        if (detached) return;
        try { continuity?.texts?.keep(texts); }
        catch (error) {
            unkept = texts;
            later();
            throw error;
        }
        unkept = undefined;
    }
    /** `again`: the stored copy is gone, so write it although nothing changed. False: it could not be stored and is tried again soon. */
    function save(again = false): boolean {
        if (!ready) return true;
        const port = portNow();
        if (!continuity || detached || port === undefined) return true;
        // Before the records, which would otherwise wait without their texts after a restart.
        if (unkept) try { keep(unkept); } catch { /* It is tried again. */ }
        const state: SavedCoordinator = {port, keys:Array.from(keys,([hash,id]) => ({hash,id})),
            sessions:registry.saved() as SavedSession[], messages:registry.savedMessages() as SavedMessage[], external:Object.fromEntries(external), commitRule:saving.saved()};
        const text = JSON.stringify(state);
        if (text === previous && !again) return true;
        try { continuity.save(state); }
        catch (error) {
            // Whatever was stored before is no longer what this server knows.
            previous = "";
            if (!failing) continuity.report?.(new CccError("links-not-saved","Agent links of one project could not be saved.",{cause:error}));
            failing = true;
            later();
            return false;
        }
        failing = false;
        previous = text;
        return true;
    }
    function grant(id: string) {
        const key = secret();
        keys.set(digest(key), id);
        return key;
    }
    function revoke(id: string) {
        for (const [hash,owner] of keys) if (owner === id) keys.delete(hash);
    }
    /** The job is over: its key must stop working before anyone hears about it. */
    const settle = (id: string, finish: Finish): Finish => (ok, result) => { revoke(id); finish(ok, result); save(); };
    const registry = createRegistry({
        id: randomUUID,
        now: Date.now,
        notify(id) { signals.get(id)?.(); links.get(id)?.(); },
        changed: () => save(),
        keep,
        ...around,
        launch(id, provider, task, finish, parent, environment, request) {
            const key = grant(id);
            try {
                return launch(key, provider, task, settle(id, finish), id, parent, environment, request);
            } catch (error) { revoke(id); throw error; }
        },
        ...(continuity ? {resume: (id: string, provider: Provider, finish: Finish) => continuity.resume(id, provider, settle(id, finish))} : {}),
    }, continuity?.saved?.sessions, {records:continuity?.saved?.messages ?? [], texts:continuity?.saved ? continuity.texts?.read() ?? [] : []});
    ready = true;
    // Texts do not outlive their time, even if nobody asks.
    const housekeeping = setInterval(registry.expire, 600000);
    housekeeping.unref();
    /** How a CLI says which conversation it shows. */
    function shows(id: string, shown: string) {
        saving.conversation(id, shown);
        told.conversation(id, shown);
        conversation?.(id, shown);
    }
    const keyOf = (id: string) => [...keys].find(([,owner]) => owner === id)?.[0];
    /** For Antigravity in a terminal. It has no way in for others, but its status line says at every change what it does. */
    const typist = createTypist({
        now: Date.now,
        pause: ms => new Promise(done => { setTimeout(done, ms).unref(); }),
        next: async (id, busy, signal, free) => noted(id, await nextOf(id, busy, signal, free)) as SaidOrder | {op: "none"},
        entered: said.entered,
        refused: said.refused,
        back: said.back,
        heard(id, event, byUser) { registry.heard(id, event, "", byUser); },
        shows,
        before(id) {
            const {activity, prompted} = registry.turnOf(id);
            if (activity === "ready" || activity === "idle") return "rests";
            return prompted ? activity === "waiting" ? "asks" : "works" : undefined;
        },
        isStarting: id => registry.turnOf(id).isStarting,
        messages(id) {
            forAnswers.delete(id);
            const {messages} = registry.inbox(id, true, (list, provider) => fitsContext(provider, promptContext(list, 0, false)));
            return messages.length ? {text: [saving.text(id), promptContext(messages, 0, false)].filter(Boolean).join("\n"), ids: messages.map(m => m.id)} : undefined;
        },
        received: registry.received,
        last(id) { const {environment, profile} = registry.place(id) ?? {}, key = keyOf(id); return key === undefined ? undefined : statusOf(environment, profile, key); },
        // Whatever could move the cursor or end the text stays out.
        async type(id, text, since) {
            const isTyped = await terminals?.type(id, text?.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, ""), since) ?? false;
            // It tells no prompt, so only the first words of the page can name its session.
            const line = isTyped && !text?.startsWith(wakingWords) && naming?.wanted(id) ? text?.split("\n").find(l => l.trim()) : undefined;
            if (line) naming?.offer(id, line.trim().slice(0, 200));
            return isTyped;
        },
        interrupt: async id => { await terminals?.interrupt(id); },
        report: error => continuity?.report?.(error),
    });
    /** A run without a terminal has no status line, and CCC types nothing into a terminal that it does not hold. */
    const isTyped = (id: string) => terminals !== undefined && !external.has(id) && registry.list().some(s => s.id === id && s.provider === "antigravity" && s.mode === "terminal" && s.phase === "open");
    function close(id: string, end?: "closed" | "never" | "unknown") {
        typist.end(id);
        const {environment, profile} = registry.place(id) ?? {}, key = keyOf(id);
        if (key !== undefined && registry.list().some(s => s.id === id && s.provider === "antigravity")) dropStatus(environment, profile, key);
        registry.close(id, end);
        askedLimits.delete(id);
        ended.delete(id);
        resumed.delete(id);
        wakings.delete(id);
        forAnswers.delete(id);
        sent.delete(id);
        said.end(id);
        asks.forget(id);
        revoke(id);
        external.delete(id);
        save();
    }
    /** A list of tasks that cannot be read must not keep a prompt from its messages, and each part goes without the other. */
    function brief(id: string, fits: (text: string) => boolean) {
        const first = told.first(id);
        let text = "", isWhole = true;
        const add = (part: (fits: (more: string) => boolean) => string | undefined) => {
            const joined = (more: string) => [text, more].filter(Boolean).join("\n");
            try {
                const more = part(own => fits(joined(own)));
                if (more !== undefined && fits(joined(more))) text = joined(more); else isWhole = false;
            } catch (error) { isWhole = false; continuity?.report?.(error); }
        };
        add(() => tasks?.briefing(id, first) ?? "");
        // It notes what the session has heard, so it learns before that whether there is room.
        add(room => threads ? threads.briefing(id, first, room) : "");
        // Messages go first. The rule comes with the next prompt that has room for it.
        if (first && !isWhole) told.forget(id);
        return text;
    }
    /** A helper goes on, and waits for its answers, while the agent that started it is between two turns. */
    const helps = (id: string, helper: string) => registry.list().find(s => s.id === id)?.subagents?.some(a => a.id === helper && a.state === "running") === true;
    /** Each turn costs the user something. If the hook of the prompt does not bring the messages, another turn does not either. */
    /** How long the first answer waits for the others. */
    const patience = 90_000;
    /** So often a session goes on by itself for the ends of its jobs before the user writes there again. */
    const mostResumed = 20, resumed = new Map<string, {wrote: number; times: number}>();
    const wakings = new Map<string, {waits: string; times: number}>();
    /** Sessions whose next prompt CCC begins because answers of other AIs are there. */
    const forAnswers = new Set<string>();
    /** Such answers get a turn of their own, where they are all that is asked for. Beside other words of the user they would be passed over. */
    const comesLater = (id: string) => said.read(id).listens && goesOn(id) && (wakings.get(id)?.times ?? 0) < 2;
    /** Whether it may go on by itself. Threads that cannot be read must not keep a prompt from its messages. */
    function goesOn(id: string) {
        if (goneOn(id) >= mostResumed) return false;
        try { return threads?.goesOn(id) === true; } catch (error) { continuity?.report?.(error); return false; }
    }
    /** How often it went on so since the user wrote there. */
    function goneOn(id: string) {
        const ends = resumed.get(id);
        return ends?.wrote === (registry.wrote(id) ?? 0) ? ends.times : 0;
    }
    function mayWake(id: string) {
        const waits = registry.waiting(id);
        if (!waits.length) { wakings.delete(id); return false; }
        // Answers of several jobs are worth one turn, not one each.
        // The user has the question of a task that goes no further: it stands since the last turn ended without a result.
        const areReady = registry.rests(id, patience) && goneOn(id) < mostResumed, worth = areReady ? waits : waits.filter(m => !isEnd(m.id));
        if (!worth.length) return false;
        // Another first message: a turn took some. Another last one: there is a new one.
        const now = waits[0].id + " " + waits[waits.length - 1].id, before = wakings.get(id), times = before?.waits === now ? before.times : 0;
        if (times >= 2) return false;
        let may = false;
        try { may = threads?.wakes(id, worth) === true; } catch (error) { continuity?.report?.(error); }
        may ||= registry.list().some(s => s.id === id && s.origin === "automation");
        if (may && areReady) resumed.set(id, {wrote: registry.wrote(id) ?? 0, times: goneOn(id) + 1});
        if (may && areReady) forAnswers.add(id);
        if (may) wakings.set(id, {waits: now, times: times + 1});
        return may;
    }
    /** Wakes an idle CLI for its messages. The hook of the prompt brings their texts, so they are confirmed as always. */
    async function nextOf(id: string, busy: boolean, signal: AbortSignal, /** For a terminal in which the user may be typing. */ free?: () => Promise<boolean>) {
        for (let isFirst = true;; isFirst = false) {
            // The words of the user go before what other sessions sent.
            const isNew = isFirst && !signal.aborted && !said.read(id).listens;
            const drafts = !busy && !signal.aborted && free !== undefined && (said.read(id).said.some(s => s.reach === "waiting") || registry.waiting(id).length > 0) && !await free();
            const own = signal.aborted ? undefined : said.asked(id, busy, drafts);
            if (isNew) registry.listens(id);
            // Between two turns nothing is asked. Only just now the CLI said that it is: later it may have begun a turn by itself, whose question stays.
            if (!busy && isFirst && !signal.aborted) asks.settle(id, ask => ask.agent === undefined || !helps(id, ask.agent));
            if (own) return own;
            // A session that the user opened answers other sessions only when the user goes on with it. In a project with a main session that one and its threads work together.
            if (!busy && !drafts && !signal.aborted && mayWake(id)) return {op: "prompt", ids: [], text: wakingWords, asUser: false};
            if (signal.aborted) return {op: "none"};
            let woken = () => { /* set below */ };
            const release = said.holds(id);
            await new Promise<void>(done => {
                woken = done;
                links.set(id, done);
                signal.addEventListener("abort", () => done(), {once: true});
                // Nobody says when the user has sent it.
                if (drafts) setTimeout(done, 2000).unref();
            });
            release();
            // The CLI may have asked again already, and that question must stay awake.
            if (links.get(id) === woken) links.delete(id);
            // It asks again when its turn is over, or at once if one has begun meanwhile.
            if (busy || said.read(id).busy) return {op: "none"};
        }
    }
    /** The key of a new session. Refused if the next server would not know the session. */
    function admit(id: string) {
        const key = grant(id);
        if (save()) return {id, key};
        close(id, "never");
        throw new AgentError("unavailable","CCC could not store this session, so it was not started.");
    }
    const server = createServer(async (req, res) => {
        const authorization = req.headers.authorization ?? "";
        const key = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
        const caller = keys.get(digest(key));
        if ((!caller && key !== admin) || req.headers.origin || !isCoordinatorHost(req.headers.host, held ?? req.socket.localPort) || req.method !== "POST") {
            res.writeHead(403).end();
            return;
        }
        const reply = (data: unknown) => {
            // Stored first: an answer must not claim what the next server would not know.
            save();
            res.writeHead(200, {"Content-Type": "application/json", "Cache-Control": "no-store"});
            res.end(JSON.stringify(data));
        };
        try {
            const pluginName = caller && /^\/plugin\/([A-Za-z0-9_-]{1,129})$/.exec(req.url ?? "")?.[1];
            // A tool of a plugin may take a whole document, and a report of CCC's own tools has a long answer with many fields.
            const bodyLimit = pluginName || caller && req.url === "/mcp" ? 1024 * 1024 : 65536;
            let body = "";
            req.setEncoding("utf8");
            for await (const chunk of req) {
                body += chunk;
                if (body.length > bodyLimit) return void res.writeHead(400).end("Invalid or unavailable operation");
            }
            const data = JSON.parse(body);
            if (caller && pluginName) {
                if (!await plugins?.answer(pluginName,caller,req,res,data)) res.writeHead(404).end();
                return;
            }
            if (caller && req.url === "/mcp") {
                const isMain = await main?.is(caller) === true;
                await agentTools(registry, caller, req, res, data, save, server => {
                    (isMain ? main! : tasks)?.tools(server, caller);
                    if (!isMain) threads?.tools(server, caller);
                    if (isMain || registry.mayAutomate(caller)) automations?.tools(server, caller, isMain);
                }, isMain, said.read(caller).listens && goesOn(caller));
                return save();
            }
            if (caller && req.url?.startsWith("/link/")) {
                const gone = new AbortController();
                res.on("close", () => gone.abort());
                const path = req.url.slice(6), signal = AbortSignal.any([gone.signal, AbortSignal.timeout(linkMs)]);
                // A CLI reports the end of a turn again if it got no answer.
                const turn = path === "ended" && typeof data?.turn === "string" ? data.turn as string : undefined;
                if (turn !== undefined && ended.get(caller)?.includes(turn)) return reply({});
                if (await main?.is(caller)) {
                    const answer = noted(caller, await main!.link(path, caller, data, signal));
                    if (turn !== undefined) ended.set(caller, [...ended.get(caller) ?? [], turn].slice(-20));
                    return reply(answer ?? {});
                }
                if (path === "next") return reply(noted(caller, await nextOf(caller, data?.busy === true, signal)));
                if (path === "begun") said.begun(caller);
                if (path === "entered") said.entered(caller, z.array(z.string()).max(64).parse(data?.ids));
                if (path === "refused") said.refused(caller, z.array(z.string()).max(64).parse(data?.ids), data?.unsure === true);
                reply({});
                // What waits comes with its next question.
                return links.get(caller)?.();
            }
            if (caller && req.url === "/inbox") {
                if (await main?.is(caller)) return reply({context: main!.context(), ids: []});
                const isLater = !forAnswers.delete(caller) && comesLater(caller);
                const {messages, left, provider} = registry.inbox(caller, data?.confirm === true, (list, provider) => fitsContext(provider, promptContext(list, 99) + " ".repeat(longestCommitRule)), isLater);
                // The hook of an agent that an earlier version started expects only the messages.
                if (data?.confirm !== true) return reply(messages);
                const delivered = promptContext(messages, left);
                const tasksNow = brief(caller, text => fitsContext(provider, delivered + " ".repeat(longestCommitRule) + text + "\n"));
                return reply({context: [saving.text(caller),tasksNow,delivered].filter(Boolean).join("\n"), ids: messages.map(m => m.id)});
            }
            if (caller && req.url === "/received") {
                registry.received(caller, z.array(z.string()).max(64).parse(data.ids));
                return reply({});
            }
            if (caller && req.url === "/subagent") {
                const {event, id, type} = subagentEvent.parse(data);
                registry.subagent(caller, id, type, event === "SubagentStart" ? "running" : "ended");
                if (event !== "SubagentStart") asks.settle(caller, ask => ask.agent === id);
                return reply({});
            }
            if (caller && req.url === "/activity") {
                const {event, type, prompt, tool} = activityEvent.parse(data);
                registry.heard(caller, event, type, event === "UserPromptSubmit" && prompt !== undefined ? wrote(caller, prompt, await main?.is(caller) === true) : undefined, tool);
                // The hook sends the first line of a prompt only if a name is still missing.
                return reply(event === "UserPromptSubmit" && naming?.wanted(caller) ? {name: true} : {});
            }
            if (caller && req.url === "/asking") {
                const {key: use, ...ask} = asking.parse(data), gone = new AbortController();
                let answered = false;
                res.on("close", () => { gone.abort(); if (!answered) setImmediate(() => { asks.gone(caller, ask.id); }); });
                const answer = await asks.wait(caller, ask, AbortSignal.any([gone.signal, AbortSignal.timeout(linkMs)]));
                if (gone.signal.aborted) return;
                answered = true;
                if (answer.decision || answer.over) registry.answered(caller, use);
                return reply(answer);
            }
            if (caller && req.url === "/stopping") {
                const waiting = typeof data?.waiting === "string" ? data.waiting : undefined;
                const {messages, left, ...answer} = registry.stopping(caller, data?.busy === true, waiting, (list, provider) => fitsContext(provider, promptContext(list, 99)));
                return reply(messages ? {reason: promptContext(messages, left ?? 0), ids: messages.map(m => m.id)} : answer);
            }
            if (caller && req.url === "/name") {
                naming?.offer(caller, firstLine.parse(data).line);
                return reply({});
            }
            if (caller && req.url === "/conversation") {
                shows(caller, conversationEvent.parse(data).id);
                return reply({});
            }
            if (caller && req.url === "/status") {
                typist.hear(caller, doingOf(statusEvent.parse(data)));
                return reply({});
            }
            if (caller && req.url === "/limits" && registry.list().find(s => s.id === caller)?.provider === "codex") {
                const told = codexLimitsEvent.safeParse(data);
                if (!told.success) {
                    const now = Date.now(), wanted = limits !== undefined && now - (askedLimits.get(caller) ?? 0) >= codexLimitsPause;
                    if (wanted) askedLimits.set(caller, now);
                    return reply({wanted});
                }
                const windows = told.data.windows.map(w => ({label:windowName(w.windowDurationMins),remaining:100 - w.usedPercent,
                    ...(w.resetsAt === undefined ? {} : {reset:w.resetsAt * 1000})}));
                if (windows.length) limits?.(caller, windows, told.data.email);
                return reply({});
            }
            if (caller && req.url === "/limits") {
                const {five_hour,seven_day} = limitsEvent.parse(data);
                const windows = [{label:"5시간",of:five_hour},{label:"주간",of:seven_day}].flatMap(({label,of}) => of
                    ? [{label,remaining:left(of.used_percentage),...(of.resets_at === undefined ? {} : {reset:of.resets_at * 1000})}] : []);
                if (windows.length) limits?.(caller, windows);
                return reply({});
            }
            if (caller && req.url === "/notify") {
                if (signals.has(caller)) throw new Error("Already subscribed");
                res.writeHead(200, {"Content-Type": "text/event-stream"});
                res.write(": ready\n\n");
                const notify = () => res.write("data: inbox\n\n");
                signals.set(caller, notify);
                // A silent fetch stream can time out during long stretches of typing.
                // SSE comments keep it open without triggering the terminal bell.
                const timer = setInterval(() => res.write(": keepalive\n\n"), heartbeatMs);
                timer.unref();
                res.on("close", () => {
                    clearInterval(timer);
                    signals.delete(caller);
                });
                if (registry.list(caller).some(s => s.id === caller && s.queued)) notify();
                return;
            }
            if (req.url === "/a2a" && data.jsonrpc === "2.0" && data.method === "SendMessage") {
                return reply({jsonrpc: "2.0", id: data.id, result: send(registry, caller, data.params)});
            }
            if (!caller) {
                switch (req.url) {
                    case "/open": {
                        // The user chose where it runs. An older client does not say it, and then its children use the defaults of the project.
                        const connected = plugins?.names() ?? [];
                        const id = registry.open(data.provider, undefined, "docker", undefined, clientPlace.safeParse(data).data ?? {}, {origin: "user"});
                        external.set(id, clientProcess.safeParse(data.process).data ?? null);
                        const admitted = admit(id);
                        naming?.expect(id);
                        return reply({...admitted, plugins: connected});
                    }
                    case "/close": {
                        const id = keys.get(digest(String(data.key)));
                        if (!id) throw new Error("Session expired");
                        close(id);
                        return reply({closed: true});
                    }
                    case "/spawn": return reply({id: await registry.adopt(undefined, {provider: data.provider, task: data.text})});
                    case "/link":
                    case "/unlink":
                        if (req.url === "/link" && (await main?.is(data.id) || await main?.is(data.peer))) throw new AgentError("no-channel","The main agent takes no messages of other sessions.");
                        registry.link(data.id, data.peer, req.url === "/link");
                        return reply({linked: req.url === "/link"});
                    case "/overview": return reply({notices:registry.notifications(), sessions:registry.list()});
                    case "/notifications": return reply(registry.notifications());
                    case "/respond": return reply(registry.respond(data.id, data.reply));
                    case "/list": return reply(registry.list());
                    case "/preview": return reply(registry.preview(data.id));
                    case "/result": return reply(registry.result(undefined, data.id));
                    case "/cancel": registry.cancel(undefined, data.id); return reply({state: "cancelling"});
                }
            }
            res.writeHead(403).end();
        } catch (error) {
            if (!res.headersSent) res.writeHead(isRefusal(error) ? 400 : 503);
            res.end(error instanceof CccError ? error.message : "Invalid or unavailable operation");
        }
    });
    function end() {
        clearInterval(housekeeping);
        clearTimeout(retry);
        typist.close();
        server.close();
        server.closeAllConnections();
    }
    // Only now is all there that this asks.
    for (const {id} of registry.saved()) if (isTyped(id)) typist.begin(id);
    return {server, admin, registry, /** What the user writes to a session outside of its terminal. */ said, asks, external: () => Array.from(external), close, save,
        /** Terminals of the user whose `ccc agent open` does not listen now. It may be reconnecting, or it was ended without saying so. */
        silent: () => Array.from(external).filter(([id]) => !signals.has(id)),
        /** Agents reach this server through a port that another process holds. */
        behind(port: number) { held = port; },
        /** Identity for a terminal that this server starts itself. */
        open(provider: Provider, parent?: string, environment?: string, request?: string, place?: Place, beginning?: Beginning) {
            const opened = admit(registry.open(provider, parent, environment, request, place, beginning));
            if (isTyped(opened.id)) typist.begin(opened.id);
            return opened;
        },
        /** Ends the delegated work together with the coordinator. */
        shutdown() {
            for (const job of registry.list()) if (job.phase === "running") registry.cancel(undefined, job.id);
            keys.clear();
            end();
        },
        /** Only this server ends. Jobs and keys stay valid for the next one. */
        detach() {
            save();
            detached = true;
            end();
        },
    };
}
export type Coordinator = ReturnType<typeof coordinator>;
