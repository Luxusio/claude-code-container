import type { Connection, Issue, IssueRecord, MainSession, PreparedCheckout, StartPlan } from "../domain/issue.js";
import type { Mapping } from "../domain/mapping.js";
import type { MergeRequest, NewMergeRequest } from "../domain/remote.js";

export interface IssuePage { issues: Issue[]; /** False when the service has more than was read. */ complete: boolean }
export interface Trackers {
    connection(id: string): Connection;
    get(connection: string, key: string): Promise<Issue>;
}
export interface RecordStore { read(): IssueRecord[]; update<T>(change: (records: IssueRecord[]) => T): T }
export interface StartPorts {
    trackers: Trackers;
    records: RecordStore;
    config(): {mapping: Mapping; limit: number};
    /** Main sessions of a project by session ID. Undefined when nobody can tell now. */
    sessions(project: string): Promise<Map<string,MainSession> | undefined>;
    /** Both calls are safe to repeat with the same ID. */
    prepare(id: string, plan: StartPlan, branch: string): Promise<PreparedCheckout[]>;
    open(id: string, plan: StartPlan, checkout: string, prompt?: string): Promise<string>;
    capacity(plan: StartPlan): Promise<{available: true} | {available: false; reason: "limit" | "login"; retryAt?: number}>;
    /** Code of an expected refusal and a message for the user. */
    describe(error: unknown): {code?: string; message: string};
    changed(record: IssueRecord): void;
    report(error: unknown): void;
    now(): number;
    id(): string;
}
export interface MergeRequests {
    /** Newest first, all states. */
    list(repository: string, source: string, target?: string): Promise<MergeRequest[]>;
    create(request: NewMergeRequest): Promise<MergeRequest>;
}
