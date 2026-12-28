import type { Json, JsonObject } from "../domain/json.js";
import type { OperationInfo } from "../domain/rule.js";
import type { Schema } from "../domain/schema.js";
import type { Answer, Fact, NewFact, Run, Target, Wait } from "../domain/run.js";

export interface StepCall {
    run: string;
    /** The rule of the run. A preview of an unsaved one has none. */
    automation?: string;
    /** What started the run, and when it came. */
    event: {id: string; at: number};
    step: string;
    requestId: string;
    project?: string;
    settings: Readonly<Record<string,unknown>>;
    signal: AbortSignal;
    answer?: Answer;
    /** Session that the step waited for under this request ID. */
    session?: string;
    /** A wait under this request ID said that its time is over. */
    late?: boolean;
    /** The last step of the same kind that this run has finished before this one. */
    previous?: {input: JsonObject; output: Json};
    call(operation: string, input: unknown): Promise<unknown>;
}
export type StepOutcome = {output: unknown} | {wait: Omit<Wait,"id" | "reason"> & {reason: Exclude<Wait["reason"],"unconfirmed">}};
/** A step of a plugin or of CCC itself, as the engine sees it. */
export interface Operation extends OperationInfo {
    version: string;
    /** Installed plugin that provides it. Built-in steps have no copies. */
    source?: {plugin: string; revision: string};
    preview?(input: unknown, context: StepCall): Promise<unknown>;
    execute(input: unknown, context: StepCall): Promise<StepOutcome>;
    reconcile?(input: unknown, context: StepCall): Promise<StepOutcome | "not-done" | undefined>;
    /** Takes back what a waiting step left queued. Called when the user cancels or pauses the run. Safe to repeat. */
    cancel?(input: unknown, context: StepCall): Promise<void>;
    /** What it started goes on while the run is paused. Only the end of the run ends it. */
    continues?: boolean;
    /** Folder and commit that the input names. Recorded before the step starts. */
    target?(input: unknown, context: StepCall): Promise<Target | undefined>;
    /** The same for a step whose folders only its result names. */
    results?(output: Json, context: StepCall): Promise<Target[]>;
}
/** Every change reads and writes one run under its lock, across processes. */
export interface RunStore {
    /** False if this ID exists. Decided by the storage, not by memory. */
    create(id: string, fact: NewFact): boolean;
    read(id: string): Run | undefined;
    facts(id: string): Fact[];
    change(id: string, decide: (run: Run) => NewFact[] | undefined): Run;
    /** Runs that have not ended, oldest first. Cheap while nothing changes. */
    open(): Run[];
    /** With the ended runs that are still kept. */
    list(): Run[];
    /** One living process drives a run. False while another one does. */
    claim(id: string): boolean;
    release(id: string): void;
    /** Runs `decide` with the open runs of this rule, while no other process admits one. */
    admission<T>(rule: string, decide: (runs: Run[]) => T): T;
}
export interface CodeRequest {
    source: string;
    input: Json;
    event: Json;
    now: number;
    signal: AbortSignal;
    call(operation: string, input: Json): Promise<Json>;
}
/** Separate process without files, environment or programs. */
export interface CodeRunner { run(request: CodeRequest): Promise<Json>; check(source: string): string | undefined }
export interface EnginePorts {
    runs: RunStore;
    code: CodeRunner;
    /** `revisions`: copies that a run is bound to. */
    operation(id: string, revisions?: Record<string,string>): Operation | undefined;
    settings(operation: string): Readonly<Record<string,unknown>>;
    /** Message if the value does not match. */
    invalid(schema: Schema, value: unknown): string | undefined;
    now(): number;
    /** The same text always gives the same UUID. */
    uuid(text: string): string;
    /** Limit of the version that is active now. Undefined: the rule is gone. */
    limit(rule: string): number | undefined;
    /** Lets other work of this process go first. */
    breathe(): Promise<void>;
    /** The user has to act, or no longer has to. False: it could not be stored. */
    raise(run: Run, notice: {key: string; id: string; about?: {automation: string}; kind: "question" | "approval" | "limit" | "completed" | "failed"; title: string; text?: string; choices?: {id: string; label: string}[]; reply?: boolean}): boolean;
    close(key: string): void;
    changed(run: Run): void;
    report(error: unknown): void;
    aborter(): AbortController;
}
export type { JsonObject };
