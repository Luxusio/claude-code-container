import type { Json, JsonObject } from "../domain/json.js";
import type { OperationInfo } from "../domain/rule.js";
import type { Schema } from "../domain/schema.js";
import type { Answer, Fact, NewFact, Run, Target, Wait } from "../domain/run.js";

export interface StepCall {
    run: string;
    step: string;
    requestId: string;
    project?: string;
    settings: Readonly<Record<string,unknown>>;
    signal: AbortSignal;
    answer?: Answer;
    call(operation: string, input: unknown): Promise<unknown>;
}
export type StepOutcome = {output: unknown} | {wait: Omit<Wait,"id" | "reason"> & {reason: Exclude<Wait["reason"],"unconfirmed">}};
/** A step of an extension or of CCC itself, as the engine sees it. */
export interface Operation extends OperationInfo {
    version: string;
    /** Installed extension that provides it. Built-in steps have no copies. */
    source?: {extension: string; revision: string};
    preview?(input: unknown, context: StepCall): Promise<unknown>;
    execute(input: unknown, context: StepCall): Promise<StepOutcome>;
    reconcile?(input: unknown, context: StepCall): Promise<StepOutcome | "not-done" | undefined>;
    /** Folder and commit this step works on. Recorded before it starts. */
    target?(input: unknown, context: StepCall): Promise<Target | undefined>;
}
/** Every change reads and writes one run under its lock, across processes. */
export interface RunStore {
    /** False if this ID exists. Decided by the storage, not by memory. */
    create(id: string, fact: NewFact): boolean;
    read(id: string): Run | undefined;
    facts(id: string): Fact[];
    change(id: string, decide: (run: Run) => NewFact[] | undefined): Run;
    list(): Run[];
    /** One living process drives a run. False while another one does. */
    claim(id: string): boolean;
    release(id: string): void;
    /** Runs `decide` while no other process admits a run of this rule. */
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
    /** The user has to act, or no longer has to. */
    raise(run: Run, notice: {key: string; id: string; kind: "question" | "approval" | "failed"; title: string; text?: string; choices?: {id: string; label: string}[]; reply?: boolean}): void;
    close(key: string): void;
    changed(run: Run): void;
    report(error: unknown): void;
    aborter(): AbortController;
}
export type { JsonObject };
