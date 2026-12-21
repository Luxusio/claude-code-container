/** What an extension can add. Data only: an extension never receives keys, databases, locks or processes. */
export interface Setting { key: string; title: string; type: "text" | "number" | "boolean" | "choice" | "secret"; choices?: string[]; default?: string | number | boolean; description?: string }

export interface StepContext {
    run: string;
    step: string;
    /** Same value when this step is tried again. Pass it on to make outside writes repeatable. */
    requestId: string;
    project?: string;
    settings: Readonly<Record<string, unknown>>;
    signal: AbortSignal;
    /** Set when the step runs again because the user answered its `answer` or `approval` wait. */
    answer?: {choice?: string; text?: string};
    /** Only operations that the extension's permissions allow. */
    call(operation: string, input: unknown): Promise<unknown>;
}
/** `wait` ends the attempt without failing. The run continues when the wait is answered or due. */
export type StepResult = {output: unknown} | {wait: {reason: "answer" | "approval" | "limit" | "time" | "event"; key: string; question?: string; choices?: {id: string; label: string}[]; until?: number}};
export interface AutomationStep {
    id: string;
    title: string;
    /** JSON Schemas. The visual editor checks connections with them. */
    input: object;
    output: object;
    /** `write` steps are never executed by a preview. */
    effect: "read" | "write";
    preview?(input: unknown, context: StepContext): Promise<unknown>;
    execute(input: unknown, context: StepContext): Promise<StepResult>;
    /** After a lost response: what really happened. Undefined means nobody can tell, so the run waits for the user. */
    reconcile?(input: unknown, context: StepContext): Promise<StepResult | "not-done" | undefined>;
}
export interface AutomationTrigger {
    id: string;
    title: string;
    settings: Setting[];
    output: object;
    /** Emits facts with a stable event ID. Must not call a model. Returns the way to stop. */
    watch(settings: Readonly<Record<string, unknown>>, emit: (event: {id: string; data: unknown}) => void, signal: AbortSignal): void;
}
export interface Widget {
    id: string;
    title: string;
    minimum: [columns: number, rows: number];
    settings: Setting[];
    /** Name of a read action, or a page of the extension shown in an isolated frame. */
    source: {query: string} | {page: string};
}
export interface PanelView { id: string; title: string; place: "center" | "right" | "below"; page: string }
export interface Issue { key: string; title: string; url: string; status: string; fields: Record<string, unknown> }
export interface IssueTracker {
    id: string;
    title: string;
    settings: Setting[];
    search(settings: Readonly<Record<string, unknown>>, query: string, signal: AbortSignal): Promise<Issue[]>;
    get(settings: Readonly<Record<string, unknown>>, key: string, signal: AbortSignal): Promise<Issue>;
}
export interface RemoteRepository { id: string; name: string; cloneUrl: string; defaultBranch: string; url?: string }
export interface MergeRequest { id: string; url: string; state: "open" | "merged" | "closed"; source: string; target: string }
export interface RepositoryProvider {
    id: string;
    title: string;
    settings: Setting[];
    search(settings: Readonly<Record<string, unknown>>, query: string, signal: AbortSignal): Promise<RemoteRepository[]>;
    findMergeRequest?(settings: Readonly<Record<string, unknown>>, repository: string, source: string, signal: AbortSignal): Promise<MergeRequest | undefined>;
    createMergeRequest?(settings: Readonly<Record<string, unknown>>, request: {repository: string; source: string; target: string; title: string; body: string}, signal: AbortSignal): Promise<MergeRequest>;
}
export interface SessionListener { id: string; events: string[]; handle(event: {type: string; project?: string; session?: string; data?: object}): void | Promise<void> }

export interface Contributions {
    settings: Setting & {id: string};
    widgets: Widget;
    panels: PanelView;
    steps: AutomationStep;
    triggers: AutomationTrigger;
    issueTrackers: IssueTracker;
    repositoryProviders: RepositoryProvider;
    sessionListeners: SessionListener;
}
export type Contributed<T> = T & {extension: {id: string; version: string}};
