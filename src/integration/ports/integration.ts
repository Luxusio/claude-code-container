import type { Blocked } from "../../account/domain/index.js";
import type { Connection, Issue, IssueRecord, MainSession, PreparedCheckout, StartPlan, Watch } from "../domain/issue.js";
import type { Mapping } from "../domain/mapping.js";
import type { MergeRequest, NewMergeRequest } from "../domain/remote.js";

export interface IssuePage { issues: Issue[]; /** False when the service has more than was read. */ complete: boolean }
export interface Trackers {
    connection(id: string): Connection;
    get(connection: string, key: string): Promise<Issue>;
}
export interface RecordStore { read(): IssueRecord[]; update<T>(change: (records: IssueRecord[]) => T): T }
/** Without `after` the record was removed. `asked`: an automation asked for the issue and gets the answer itself.
 *  `moved`: another record goes on with the issue. */
export interface RecordChange { before?: IssueRecord; after?: IssueRecord; asked?: boolean; moved?: boolean }
export interface StartPorts {
    trackers: Trackers;
    records: RecordStore;
    config(): {connections: Connection[]; mapping: Mapping; limit: number; watches: Pick<Watch,"id" | "enabled" | "autoStart">[]};
    /** Sessions of a project. Undefined when nobody can tell now. */
    sessions(project: string): Promise<{id: string; requestId?: string; state: MainSession}[] | undefined>;
    /** Whether this folder still belongs to the project and can be used. */
    connected(project: string, checkout: string): boolean;
    /** What to tell the user while automations may not work in this project. */
    untrusted(project: string): string | undefined;
    /** Earlier work on this branch: connected folders that have it checked out, and repositories where only the branch exists. */
    continued(plan: StartPlan, branch: string): Promise<{checkouts: PreparedCheckout[]; existing: string[]}>;
    /** Both calls are safe to repeat with the same ID. `existing`: repositories that continue their branch without a base. */
    prepare(id: string, plan: StartPlan, branch: string, existing: string[]): Promise<PreparedCheckout[]>;
    /** The session starts in the first folder and may use the others. `title` tells the user which issue it is about. */
    open(id: string, plan: StartPlan, checkouts: string[], prompt: string | undefined, title: string): Promise<string>;
    /** Those of these issues (`issueId`) that work goes on for that was not started here. */
    elsewhere(issues: string[]): Promise<{has(issue: string): boolean}>;
    capacity(plan: StartPlan): Promise<{available: true} | ({available: false} & Blocked)>;
    /** Code and details of an expected refusal and a message for the user. */
    describe(error: unknown): {code?: string; message: string; details?: unknown};
    changed(changes: RecordChange[]): void;
    /** This server ends. Another one may already continue the work, so nothing is written any more. */
    ended(): boolean;
    report(error: unknown): void;
    now(): number;
    id(): string;
}
export interface MergeRequests {
    /** Newest first, all states. A service that can only tell the latest one of a branch may name another target. */
    list(repository: string, source: string, target?: string): Promise<MergeRequest[]>;
    create(request: NewMergeRequest): Promise<MergeRequest>;
    /** Asks these people for a review. Safe to repeat. */
    review?(repository: string, id: string, people: string[]): Promise<void>;
}
/** `status` and `assign` tell what is true afterwards, and change nothing if it is so already. */
export interface IssueChanges {
    /** The name of a status of the service, or `progress`, `done` or `open` for whatever the service calls that. */
    status(key: string, wanted: string): Promise<string>;
    /** Without a person it is the account of the connection. */
    assign(key: string, person?: string): Promise<string>;
    comment(key: string, body: string): Promise<void>;
    /** What the issue says below its title. Text of whoever wrote it. */
    text(key: string): Promise<string>;
    /** Whether the account of the connection wrote exactly this after `since`. */
    commented(key: string, body: string, since: number): Promise<boolean>;
}
