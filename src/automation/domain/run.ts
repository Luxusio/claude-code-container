import type { BlockedReason } from "../../account/domain/index.js";
import { canonical, isObject, type Json, type JsonObject } from "./json.js";
import { allSteps, type Definition, type Failure, type StepDefinition } from "./rule.js";

export const reasons = ["answer","approval","limit","time","event","unconfirmed"] as const;
export type Reason = typeof reasons[number];
/** What is missing. `setup`: a setting that the user has to change for this run alone. `trust`: the user has not let automations work in the project. `container`: nobody prepared it. `job`: the end of delegated work. */
export const causes = ["account","login","places","setup","trust","container","plugin","job"] as const;
export type Cause = typeof causes[number];
export interface Wait {
    /** One attempt to wait. An answer for an earlier one is refused. */
    id: string;
    reason: Reason;
    key: string;
    question?: string;
    choices?: {id: string; label: string}[];
    /** Only one of the choices is an answer. */
    fixed?: boolean;
    until?: number;
    cause?: Cause;
    /** Why the account cannot be used, if that is what is missing. */
    account?: BlockedReason;
    /** The session that it waits for, or that an open question is about. */
    session?: string;
    /** Its time is over, so the step ends what it waits for. */
    late?: boolean;
    /** Nothing was changed yet and only this run is held up, so another one may take its place. */
    yields?: boolean;
}
/** Waits that only the user can end. */
export const asks = (wait: Wait | undefined) => wait?.reason === "answer" || wait?.reason === "approval" || wait?.reason === "unconfirmed";
export interface Answer { choice?: string; text?: string }
export interface Target { checkout: string; head?: string; branch?: string }
export interface RunEvent { id: string; type: string; at: number; data: Json }
/** The issue that an event is about, whoever sent it, or what the user gave an app. */
export function subject({data}: Pick<RunEvent,"data">): {key: string; title?: string} | undefined {
    const issue = isObject(data) ? data.issue : undefined, app = isObject(data) ? data.app : undefined;
    if (isObject(app) && typeof app.about === "string" && app.about) return {key:app.about.slice(0,200)};
    if (!isObject(issue) || typeof issue.key !== "string" || !issue.key.trim()) return undefined;
    return {key:issue.key.trim().slice(0,200),...(typeof issue.title === "string" && issue.title.trim() ? {title:issue.title.trim().slice(0,300)} : {})};
}

/** The issue and the connection it was read through, as the trigger for assigned issues tells them. */
export function trackedIssue(data: Json): {connection: string; key: string; url?: string} | undefined {
    const {connection,issue} = isObject(data) ? data : {}, key = isObject(issue) ? subject({data:{issue}})?.key : undefined, url = isObject(issue) ? issue.url : undefined;
    return key && typeof connection === "string" ? {connection,key,...(typeof url === "string" && /^https?:\/\//i.test(url) ? {url} : {})} : undefined;
}

/** What is stored. The state of a run is only ever computed from this list. */
export type Fact = {at: number} & (
    | {type: "created"; rule: string; name: string; version: number; project?: string; event: RunEvent; definition: Definition; chain: string[]; revisions: Record<string,string>; backlog?: true}
    | {type: "admitted"}
    /** Stored before the step does anything. */
    | {type: "started"; path: string; operation: string; operationVersion?: string; requestId: string; input: JsonObject; target?: Target}
    | {type: "again"; path: string}
    | {type: "finished"; path: string; output: Json; how: "executed" | "reconciled" | "confirmed"; stop?: string; note?: string}
    /** Folders that only the result names, with their commits after the step. */
    | {type: "targets"; path: string; targets: Target[]}
    | {type: "skipped"; path: string}
    | {type: "failed"; path: string; code: string; message: string; details?: Json; operation: string; requestId: string}
    | {type: "waiting"; path: string; wait: Wait}
    /** The Inbox has it. `failed` instead of a wait: the notice about a failed step. */
    | {type: "raised"; wait: string}
    /** The step took back what it had queued outside. */
    | {type: "withdrawn"; path: string}
    | {type: "answered"; path: string; wait: string; choice?: string; text?: string}
    | {type: "woken"; path: string}
    | {type: "retry"; path: string; requestId: string}
    /** Forgets a step that failed before it could start. */
    | {type: "reset"; path: string}
    | {type: "paused"}
    | {type: "resumed"}
    | {type: "ended"; outcome: "done" | "stopped" | "cancelled"; message?: string});
export type NewFact = Fact extends infer F ? F extends Fact ? Omit<F,"at"> : never : never;

export interface Attempt { at: number; endedAt?: number; result?: "finished" | "failed" | "waiting"; message?: string }
export interface Activity {
    /** Step ID, or `<step>/<n>` for the n-th request of a code step. */
    path: string;
    operation: string;
    operationVersion?: string;
    /** Same for every attempt until the user asks for a new one. */
    requestId: string;
    group: number;
    /** Request ID of the group before. Its result may still turn up. */
    earlier?: string;
    input: JsonObject;
    target?: Target;
    targets?: Target[];
    /** started: the outcome is not known yet. ready: may run now. */
    state: "started" | "ready" | "waiting" | "done" | "failed" | "skipped";
    startedAt: number;
    attempts: Attempt[];
    /** Attempts in a row that did not say what they led to. */
    tries: number;
    waits: number;
    wait?: Wait;
    /** The wait for which the run gave its place away, until the step runs again. */
    gave?: Wait;
    raised?: boolean;
    withdrawn?: boolean;
    /** Question of the limit it waits for, also while it looks again. */
    limited?: string;
    /** Session of the current request, once a wait named it. */
    session?: string;
    /** A wait of the current request said that its time is over. */
    late?: boolean;
    /** It failed while its input was prepared, so it never started. */
    unprepared?: boolean;
    answer?: Answer;
    output?: Json;
    how?: "executed" | "reconciled" | "confirmed";
    note?: string;
    error?: {code: string; message: string; details?: Json};
}
export interface Run {
    id: string;
    rule: string;
    name: string;
    version: number;
    project?: string;
    event: RunEvent;
    definition: Definition;
    /** Rules whose sessions led to this event, so that rules cannot start each other forever. */
    chain: string[];
    /** Exact copy of each plugin whose steps this run uses, also after an update. */
    revisions: Record<string,string>;
    createdAt: number;
    /** Its event was there already when CCC began to watch, so it says nothing about how often such events come. */
    backlog?: true;
    admitted: boolean;
    paused: boolean;
    /** The user continued it after a failure. */
    retried: boolean;
    /** The user let it go on after a pause. */
    resumed?: true;
    ended?: {at: number; outcome: "done" | "stopped" | "cancelled"; message?: string};
    activities: Record<string,Activity>;
}

export function fold(id: string, facts: Fact[]): Run {
    const first = facts[0];
    if (first?.type !== "created") throw new Error("Damaged run: " + id);
    const {rule,name,version,project,event,definition,chain,revisions,backlog} = first;
    const run: Run = {id,rule,name,version,project,event,definition,chain,revisions,...(backlog ? {backlog} : {}),createdAt:first.at,admitted:false,paused:false,retried:false,activities:{}};
    for (const fact of facts.slice(1)) apply(run,fact);
    return run;
}
function apply(run: Run, fact: Fact) {
    const a = "path" in fact ? run.activities[fact.path] : undefined;
    const close = (result: Attempt["result"], message?: string) => {
        const last = a?.attempts.at(-1);
        if (last && !last.endedAt) Object.assign(last,{endedAt:fact.at,result,...(message ? {message} : {})});
    };
    switch (fact.type) {
        case "admitted": run.admitted = true; return;
        case "paused": run.paused = true; return;
        case "resumed": run.paused = false; run.resumed = true; return;
        case "ended": run.ended ??= {at:fact.at,outcome:fact.outcome,...(fact.message ? {message:fact.message} : {})}; return;
        case "raised": for (const item of Object.values(run.activities)) if (fact.wait === "failed" ? item.state === "failed" : item.wait?.id === fact.wait) item.raised = true; return;
        case "started": {
            const {path,operation,operationVersion,requestId,input,target} = fact;
            run.activities[path] = {path,operation,operationVersion,requestId,input,target,group:1,state:"started",startedAt:fact.at,attempts:[{at:fact.at}],tries:1,waits:0};
            return;
        }
        case "reset": delete run.activities[fact.path]; run.retried = true; run.admitted = false; return;
        case "skipped":
            run.activities[fact.path] = {path:fact.path,operation:"",requestId:"",group:1,input:{},state:"skipped",startedAt:fact.at,attempts:[],tries:0,waits:0};
            return;
        case "failed": {
            const error = {code:fact.code,message:fact.message,...(fact.details === undefined ? {} : {details:fact.details})};
            // A step whose input could not be prepared fails without ever having started.
            if (!a) run.activities[fact.path] = {path:fact.path,operation:fact.operation,requestId:fact.requestId,group:1,input:{},unprepared:true,state:"failed",startedAt:fact.at,
                attempts:[{at:fact.at,endedAt:fact.at,result:"failed",message:fact.message}],tries:1,waits:0,error};
            else { Object.assign(a,{state:"failed",error,raised:false,limited:undefined}); close("failed",fact.message); }
            return;
        }
    }
    if (!a) return;
    switch (fact.type) {
        case "again": a.state = "started"; a.tries++; a.attempts.push({at:fact.at}); a.gave = undefined; a.withdrawn = false; return;
        case "finished": a.state = "done"; a.output = fact.output; a.how = fact.how; a.note = fact.note; a.wait = undefined; a.limited = undefined; close("finished"); return;
        case "targets": a.targets = fact.targets; return;
        case "withdrawn": a.withdrawn = true; return;
        case "waiting": a.state = "waiting"; a.wait = fact.wait; a.session = fact.wait.session ?? a.session; a.late ||= fact.wait.late; a.waits++; a.raised = false; a.withdrawn = false; a.answer = undefined; a.tries = 0;
            a.limited = fact.wait.reason === "limit" ? fact.wait.question ?? "" : undefined; close("waiting"); return;
        case "answered":
            if (a.wait?.id !== fact.wait) return;
            // Looking again is the only answer to an unclear outcome that changes nothing by itself.
            a.state = a.wait.reason === "unconfirmed" ? "started" : "ready";
            a.answer = {...(fact.choice === undefined ? {} : {choice:fact.choice}),...(fact.text === undefined ? {} : {text:fact.text})};
            if (a.wait.reason === "unconfirmed") a.tries = 1;
            a.wait = undefined;
            return;
        case "woken":
            // Somebody else may have its place now.
            if (a.wait?.yields) { run.admitted = false; a.gave = a.wait; }
            a.state = "ready"; a.wait = undefined; a.withdrawn = false; return;
        case "retry":
            run.retried = true;
            // It gave its place up when it failed.
            if (a.state === "failed") run.admitted = false;
            Object.assign(a,{state:"ready",group:a.group + 1,earlier:a.requestId,requestId:fact.requestId,tries:0,error:undefined,session:undefined,late:undefined,wait:undefined,answer:undefined,raised:false});
            return;
    }
}

export const stepOf = (run: Run, id: string) => allSteps(run.definition).find(s => s.id === id);
/** It belongs to the steps that run after a failure. */
export const isAfter = ({definition:{failed = []}}: Run, {path}: Pick<Activity,"path">) => failed.some(s => s.id === path.split("/")[0]);
const mainOf = (run: Run) => Object.values(run.activities).filter(a => !isAfter(run,a));
export function failureOf(run: Run): Failure | undefined {
    const found = mainOf(run).find(a => a.state === "failed"), step = found && stepOf(run,found.path.split("/")[0]);
    return step && {step:step.id,title:step.title ?? step.id,message:found.error?.message ?? ""};
}
export const nested = (run: Run, step: string) => Object.values(run.activities).filter(a => a.path.startsWith(step + "/"));
export type Move = {type: "rest" | "admit" | "end"} | {type: "begin"; step: StepDefinition} | {type: "recover" | "run"; path: string} | {type: "wake"; path: string};

/** What comes next among these steps. Nothing when all of them are done. */
function follow(run: Run, steps: StepDefinition[], now: number): Move | "failed" | undefined {
    for (const step of steps) {
        const a = run.activities[step.id];
        if (!a) return {type:"begin",step};
        if (a.state === "done" || a.state === "skipped") continue;
        // A code step that failed stays so until the user continues it, also with a request that could go on. Otherwise it runs again at once, forever.
        if (a.state === "failed") return "failed";
        // The requests of a code step come first: the code itself only reads their recorded results.
        for (const item of [...nested(run,step.id),a]) {
            if (item.state === "done") continue;
            if (item.state === "failed") return "failed";
            if (item.state === "waiting") return item.wait?.until !== undefined && item.wait.until <= now ? {type:"wake",path:item.path} : {type:"rest"};
            if (item !== a && item.state === "ready") break;
            return {type:item.state === "ready" ? "run" : "recover",path:item.path};
        }
        return {type:"run",path:a.path};
    }
    return undefined;
}
/** The only place that decides what a run does next. */
export function next(run: Run, now: number): Move {
    if (run.ended || run.paused) return {type:"rest"};
    if (!run.admitted) return {type:"admit"};
    const {steps,failed = []} = run.definition, main = follow(run,steps,now);
    if (main && main !== "failed") return main;
    // Each of them runs once, also if the run fails again. What began before the user continued the run is finished before its end.
    const after = follow(run,main ? failed : failed.filter(s => run.activities[s.id]),now);
    return after && after !== "failed" ? after : {type:main ? "rest" : "end"};
}

export type Status = "queued" | "running" | "resumed" | "paused" | "failed" | "done" | "stopped" | "cancelled" | Reason;
export function status(run: Run): {status: Status; step?: string; wait?: Wait} {
    if (run.ended) return {status:run.ended.outcome};
    const main = mainOf(run), failed = main.find(a => a.state === "failed");
    // What followed a failure counts only while nothing else is left to do.
    const over = run.definition.steps.every(s => ["done","skipped"].includes(run.activities[s.id]?.state ?? ""));
    const all = over ? Object.values(run.activities) : main, waiting = all.find(a => a.state === "waiting");
    if (run.paused) return {status:"paused",...(waiting ? {step:waiting.path,wait:waiting.wait} : {})};
    if (failed) return {status:"failed",step:failed.path};
    if (waiting) return {status:waiting.wait!.reason,step:waiting.path,wait:waiting.wait};
    if (!run.admitted) return {status:"queued"};
    return {status:run.retried ? "resumed" : "running",step:all.find(a => a.state === "started" || a.state === "ready")?.path};
}
/** For whoever started the run: how it goes, and the sessions that its steps opened, oldest first. */
export function lookOf(run: Run) {
    const {status:now,step,wait} = status(run), all = Object.values(run.activities), sessions: {project: string; session: string}[] = [];
    for (const {output,session} of all) {
        const made = isObject(output) ? output : {}, id = typeof made.session === "string" ? made.session : session;
        const project = typeof made.project === "string" ? made.project : run.project;
        if (id && project && !sessions.some(s => s.session === id)) sessions.push({project,session:id});
    }
    const text = wait?.question ?? (step ? run.activities[step]?.error?.message : undefined) ?? run.ended?.message;
    return {rule:run.rule,status:now as string,ended:!!run.ended,asks:asks(wait),sessions,...(text ? {text} : {})};
}
/** Runs that hold one of the places of their rule. A failed run gives its place up until it is continued. */
export const occupies = (run: Run) => !run.ended && run.admitted && !mainOf(run).some(a => a.state === "failed" || a.state === "waiting" && a.wait?.yields);
/** Nothing of it has happened yet, and nobody wants it to go on. A run that has worked waits for a place again after an answer or another attempt. */
export const isUntouched = (run: Run) => !run.ended && !run.admitted && !run.paused && !run.resumed && !run.retried && !Object.keys(run.activities).length;
/** Open runs of one rule that may start now, oldest first. The caller holds the lock of the rule. */
export function admissible(runs: Run[], limit: number): Run[] {
    const free = limit - runs.filter(occupies).length;
    return free <= 0 ? [] : runs.filter(r => !r.ended && !r.admitted && !r.paused)
        .sort((a,b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1)).slice(0,free);
}
/** A step that looked again and still waits for the same thing adds nothing to the history. Without this, a run that waits overnight grows with every look. */
export function shortened(facts: Fact[]): Fact[] {
    const last = facts.at(-1);
    if (last?.type !== "waiting" || asks(last.wait)) return facts;
    let at = facts.length - 2;
    while (at >= 0 && ["woken","again","admitted"].includes(facts[at].type)) at--;
    const before = facts[at], meaning = ({reason,key,question,cause}: Wait) => canonical([reason,key,question ?? null,cause ?? null]);
    if (before?.type !== "waiting" || before.path !== last.path || meaning(before.wait) !== meaning(last.wait)) return facts;
    return [...facts.slice(0,at),{...last,at:before.at,wait:{...last.wait,id:before.wait.id}}];
}
