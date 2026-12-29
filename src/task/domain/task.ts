import { CccError } from "../../failure/domain/index.js";
import type { Piece } from "./piece.js";

/** Who changed something. A session is an agent that said so itself. */
export type Actor = {kind: "user"} | {kind: "agent"; session: string};
/** As it was reported. What the user sees also depends on the session, see `shownState`. */
export type TaskState = "todo" | "doing" | "blocked" | "done";
export interface Step { id: string; title: string; done: boolean }
/** One line of the history. `text`: the title of a step, the reason or the result. */
export interface Entry { at: number; by: Actor; what: "added" | "started" | "paused" | "step" | "step-open" | "blocked" | "done" | "reopened" | "edited" | "given"; text?: string }
export interface Task {
    id: string;
    title: string;
    state: TaskState;
    steps: Step[];
    by: Actor;
    /** The session that works on it. */
    session?: string;
    /** The task of the session that gave this work away. */
    parent?: string;
    /** Why it is blocked. */
    reason?: string;
    /** What came of it, in one line, and what shows it: a commit, a test run. */
    result?: string;
    evidence?: string[];
    /** What the agent put on the page of the task. */
    pieces?: Piece[];
    /** Questions to the user that were open when it was reported as done. */
    asked?: string[];
    /** Lets a repeated request find its task. */
    request?: string;
    /** Grows with every change. Whoever changes a task says which one was read. */
    revision: number;
    at: number;
    changed: number;
    log: Entry[];
}
export const limits = {title:200,steps:50,text:1000,evidence:10,open:300,ofSession:50,done:300,log:60} as const;

/** The message tells an agent what to do. */
export class TaskError extends CccError {
    constructor(code: "not-found" | "changed" | "invalid" | "not-owner" | "limit" | "owner-unresponsive", message: string) {
        super(code,message);
        this.name = "TaskError";
    }
}
export interface NewStep { id?: string; title: string; done?: boolean }
export interface Change {
    title?: string;
    /** All steps. One with the ID of an earlier step keeps what is known about it. */
    steps?: NewStep[];
    /** IDs of steps. */
    finished?: string[];
    state?: TaskState;
    reason?: string;
    result?: string;
    evidence?: string[];
}
export interface When { at: number; by: Actor; /** Questions of this session that the user has not answered. */ asked?: string[] }

const isSame = (a: Actor, b: Actor) => a.kind === b.kind && (a.kind === "user" || a.session === (b as typeof a).session);
function note(task: Task, {at,by}: When, what: Entry["what"], text?: string) {
    task.log.push({at,by,what,...(text ? {text} : {})});
    // How it began stays.
    if (task.log.length > limits.log) task.log.splice(1,task.log.length - limits.log);
}
function numbered(steps: NewStep[], earlier: Step[]): Step[] {
    if (steps.length > limits.steps) throw new TaskError("limit","A task has at most " + limits.steps + " steps.");
    const known = new Map(earlier.map(s => [s.id,s])), used = new Set<string>();
    let last = Math.max(0,...earlier.map(s => Number(s.id.slice(1))));
    return steps.map(({id,title,done}) => {
        if (id !== undefined && (!known.has(id) || used.has(id))) throw new TaskError("invalid","This task has no step " + id + ", or it was named twice.");
        const own = id ?? "s" + ++last;
        used.add(own);
        return {id:own,title,done:done ?? known.get(own)?.done ?? false};
    });
}
export function newTask({title,steps = [],start,parent,request}: {title: string; steps?: NewStep[]; start: boolean; parent?: string; request?: string}, id: string, when: When): Task {
    const {at,by} = when, started = start && by.kind === "agent";
    const task: Task = {id,title,state:started ? "doing" : "todo",steps:numbered(steps,[]),by,...(started ? {session:by.session} : {}),
        ...(parent ? {parent} : {}),...(request ? {request} : {}),revision:1,at,changed:at,log:[]};
    note(task,when,"added");
    return task;
}

function setSteps(task: Task, {steps,finished = []}: Change, when: When) {
    const before = task.steps, was = new Map(before.map(s => [s.id,s.done]));
    if (steps) task.steps = numbered(steps,before);
    for (const id of finished) {
        const step = task.steps.find(s => s.id === id);
        if (!step) throw new TaskError("invalid","This task has no step " + id + ".");
        step.done = true;
    }
    for (const s of task.steps) if (s.done !== (was.get(s.id) ?? false)) note(task,when,s.done ? "step" : "step-open",s.title);
    return JSON.stringify(before.map(({id,title}) => [id,title])) !== JSON.stringify(task.steps.map(({id,title}) => [id,title]));
}
function finish(task: Task, {result,evidence}: Change, when: When) {
    const {by,asked} = when;
    if (by.kind === "agent") {
        const open = task.steps.filter(s => !s.done);
        if (open.length) throw new TaskError("invalid","Not finished: " + open.map(s => s.id).join(", ") + ". Report these steps as finished, or give `steps` without those that are not needed.");
        if (!result) throw new TaskError("invalid","Say in `result` what came of it, in one line.");
        task.session = by.session;
    }
    task.state = "done";
    if (result) task.result = result;
    if (evidence?.length) task.evidence = evidence;
    if (asked?.length) task.asked = asked;
    note(task,when,"done",result);
}
/** Changes the task as one step, or throws and leaves it to the caller to drop the copy. */
export function change(task: Task, wanted: Change, when: When) {
    const {by} = when, {title,reason,result,evidence} = wanted, before = task.state;
    // Work on a step shows that the agent goes on.
    const state = wanted.state ?? (by.kind === "agent" && wanted.finished?.length && before !== "done" ? "doing" : before);
    if (by.kind === "agent" && before === "done" && state === "done") throw new TaskError("invalid","This task is done. Set `state` to doing to go on with it, or add another one.");
    if (state !== "done" && (result || evidence?.length)) throw new TaskError("invalid","`result` and `evidence` belong to `state` done.");
    // One that is blocked already keeps its reason while something else of it changes.
    const isBlocked = state === "blocked" && (before !== "blocked" || wanted.state === "blocked" || reason !== undefined);
    if (isBlocked && !reason) throw new TaskError("invalid","Say in `reason` what the user has to do or decide.");
    let edited = setSteps(task,wanted,when);
    if (title !== undefined && title !== task.title) { task.title = title; edited = true; }
    if (edited) note(task,when,"edited");
    if (state !== before || isBlocked) {
        for (const key of ["reason","result","evidence","asked"] as const) delete task[key];
        if (state === "done") finish(task,wanted,when);
        else {
            task.state = state;
            if (state === "blocked") task.reason = reason;
            note(task,when,state === "blocked" ? "blocked" : before === "done" ? "reopened" : state === "todo" ? "paused" : "started",state === "blocked" ? reason : undefined);
        }
    }
    if (by.kind === "agent" && (state === "doing" || state === "blocked")) task.session = by.session;
    task.revision++;
    task.changed = when.at;
}

/** The user gives the work to a session that was opened for it. */
export function give(task: Task, session: string, when: When) {
    for (const key of ["reason","result","evidence","asked"] as const) delete task[key];
    task.state = "doing";
    task.session = session;
    note(task,when,"given");
    task.revision++;
    task.changed = when.at;
}

/** What is known about the sessions of a project now. Nothing of it is stored with a task. */
export interface Look {
    /** `undefined`: nobody can tell. A session that is not listed has ended. */
    runs(session: string): boolean | undefined;
    /** Its program waits for an answer in the terminal. */
    waits(session: string): boolean;
    /** When the user last wrote to it. */
    /** When the user wrote in it last. */
    wrote(session: string): number | undefined;
    /** Its questions that the user has not answered. */
    questions(session: string): string[];
    /** The session that goes on with an earlier one. */
    now(session: string): string;
    parent(session: string): string | undefined;
}
/** `attention`: the user has to look. `why` says what for, and `blocked` comes with the reason of the agent. */
export interface Shown { state: "todo" | "doing" | "attention" | "done"; why?: "blocked" | "question" | "waiting" | "ended"; /** Whether its session runs is not known. */ unsure?: true }

export function shownState(task: Task, look: Look | undefined): Shown {
    const {state,session,asked} = task;
    if (state === "todo") return {state};
    if (state === "done") {
        const open = session && asked && look?.questions(look.now(session)).some(id => asked.includes(id));
        return open ? {state:"attention",why:"question"} : {state};
    }
    if (!session) return state === "blocked" ? {state:"attention",why:"blocked"} : {state:"doing"};
    if (!look) return state === "blocked" ? {state:"attention",why:"blocked"} : {state:"doing",unsure:true};
    const now = look.now(session), runs = look.runs(now);
    // The user wrote to the session after it said so.
    if (state === "blocked" && !(runs && (look.wrote(now) ?? 0) > (task.log.filter(e => e.what === "blocked").at(-1)?.at ?? task.changed))) return {state:"attention",why:"blocked"};
    if (runs === false) return {state:"attention",why:"ended"};
    if (look.questions(now).length) return {state:"attention",why:"question"};
    if (look.waits(now)) return {state:"attention",why:"waiting"};
    return {state:"doing",...(runs === undefined ? {unsure:true as const} : {})};
}
/** An agent leaves the work of others alone, unless nobody does it any more. */
export function mayChange(task: Task, session: string, look: Look | undefined) {
    const now = (id: string) => look?.now(id) ?? id;
    if (task.session === undefined || now(task.session) === session) return true;
    return task.by.kind === "agent" && now(task.by.session) === session || look?.runs(now(task.session)) === false;
}
export const isOpen = (task: Task) => task.state !== "done";
/** Refuses what would fill the list, and forgets the oldest finished tasks. */
export function admit(tasks: Task[], task: Task) {
    const open = tasks.filter(isOpen);
    if (open.length >= limits.open) throw new TaskError("limit","This project already has " + limits.open + " open tasks.");
    if (task.by.kind === "agent" && open.filter(t => isSame(t.by,task.by)).length >= limits.ofSession) throw new TaskError("limit","This session already has " + limits.ofSession + " open tasks. Finish or merge some.");
    tasks.push(task);
}
export function prune(tasks: Task[]) {
    const done = tasks.filter(t => !isOpen(t)).sort((a,b) => a.changed - b.changed), surplus = new Set(done.slice(0,Math.max(0,done.length - limits.done)));
    for (let i = tasks.length - 1; surplus.size && i >= 0; i--) if (surplus.delete(tasks[i])) tasks.splice(i,1);
}
