import type { CoreCall } from "./operations.js";

/** What an extension can add. Data only: an extension never receives keys, databases, locks or processes. */
export interface Setting {
    key: string;
    title: string;
    type: "text" | "number" | "boolean" | "choice" | "secret";
    choices?: string[];
    default?: string | number | boolean;
    description?: string;
    /** Whether this value decides which service is asked, for example an address or the name of a site. Saved secrets
     *  are never used with another value than the saved one, and issues with the same key are different ones there.
     *  `false` for a filter or a name. Without it CCC goes by the name of a text or choice and by a scheme such as
     *  `https:`, and asks the user about other texts of an automation. For secrets, a connection also goes by a value that
     *  looks like a host name, such as `a.example`. A number or a switch counts only with the mark. */
    address?: boolean;
}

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
    readonly call: CoreCall;
}
/** `wait` ends the attempt without failing. The run continues when the wait is answered or due.
 *  `cause` names what is missing: an account, a login, a free place, or a setting that the user has to change for this
 *  run alone (`setup`). With `setup`, a run that has changed nothing yet lets others go first. */
export type StepResult = {output: unknown} | {wait: {reason: "answer" | "approval" | "limit" | "time" | "event"; key: string; question?: string; choices?: {id: string; label: string}[]; until?: number; cause?: "account" | "login" | "places" | "setup"}};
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
    /** The user cancelled or paused the run. Take back what this step queued elsewhere, so that it does not start later.
     *  Leave alone what has already started. May be called while `execute` still works, and again. After a pause the step runs again. */
    cancel?(input: unknown, context: StepContext): Promise<void>;
}
export interface EarlierEvents {
    ids: string[];
    same(id: string, data: unknown): boolean;
    /** For IDs that cannot be told any more, because they held a login or a secret: whether this ID and data of a run mean this event. */
    was?(id: string, data: unknown): boolean;
}
export interface AutomationTrigger {
    id: string;
    title: string;
    settings: Setting[];
    output: object;
    /** Emits facts with a stable event ID, until `signal` ends it. Must not call a model.
     *  `earlier` and `told` exist only for triggers of CCC itself.
     *  `earlier`: other IDs that this event had before. A rule with a run of one of them starts none, if `same` agrees to that ID and the data of the run.
     *  `told`: what keeps the trigger from working now, or nothing when it works. `user`: it does not pass by itself. */
    watch(settings: Readonly<Record<string, unknown>>, emit: (event: {id: string; data: unknown; earlier?: EarlierEvents}) => void, signal: AbortSignal,
        told?: (problem?: {message: string; user?: boolean}) => void): void;
}
/** Saved in the layout, which can be exported. A secret belongs in the `settings` of the extension. */
export type WidgetSetting = Setting & {type: Exclude<Setting["type"], "secret">};
export interface Widget {
    id: string;
    title: string;
    minimum: [columns: number, rows: number];
    settings: WidgetSetting[];
    /** A query of this extension, or a page of it shown in an isolated frame. A query gets `{project?, settings}`.
     *  Its answer is a list, or an object with a list in `rows`: up to 100 rows, each with its first plain value as the
     *  title and the others beside it. Anything else is shown as text. */
    source: {query: string} | {page: string};
}
export interface PanelView { id: string; title: string; place: "center" | "right" | "below"; page: string }
export interface Issue { key: string; title: string; url: string; status: string; fields: Record<string, unknown> }
/** The user connects it under 연동, once or several times. `settings` are asked for each connection, saved values of the extension fill the rest.
 *  Throw an error with the code `not-found`, `login`, `limited` or `unreachable` to say what is wrong.
 *  After an error without a code CCC knows nothing. It asks again later and starts no issue that could be a moved one. */
export interface IssueTracker {
    id: string;
    title: string;
    settings: Setting[];
    /** All matches, at most 200 are used. A waiting issue that is missing here is not started any more. Keys may contain letters, digits and . _ - / #
     *  The same key at the same address (settings that start with http, and others that name the service, see `address` of
     *  `Setting`) is the same issue, whatever connection it comes from. */
    search(settings: Readonly<Record<string, unknown>>, query: string, signal: AbortSignal): Promise<Issue[]>;
    get(settings: Readonly<Record<string, unknown>>, key: string, signal: AbortSignal): Promise<Issue>;
}
export interface RemoteRepository { id: string; name: string; cloneUrl: string; defaultBranch: string; url?: string }
export interface MergeRequest { id: string; url: string; state: "open" | "merged" | "closed"; source: string; target: string }
/** Connected like an `IssueTracker`. With the same ID as a tracker, both are one connection. */
export interface RepositoryProvider {
    id: string;
    title: string;
    settings: Setting[];
    search(settings: Readonly<Record<string, unknown>>, query: string, signal: AbortSignal): Promise<RemoteRepository[]>;
    /** `repository` is the `name` of a search result. The open one of this branch, or else the latest. Without this function CCC creates no merge request. */
    findMergeRequest?(settings: Readonly<Record<string, unknown>>, repository: string, source: string, signal: AbortSignal): Promise<MergeRequest | undefined>;
    /** Throw the code `unconfirmed` if nobody can tell whether it was created. CCC then looks for it and does not send it again. */
    createMergeRequest?(settings: Readonly<Record<string, unknown>>, request: {repository: string; source: string; target: string; title: string; body: string}, signal: AbortSignal): Promise<MergeRequest>;
}
export interface SessionListener { id: string; events: string[]; handle(event: {type: string; project?: string; session?: string; data?: object}, signal: AbortSignal): void | Promise<void> }

/** Reads something for a page or widget of the same extension. Must not change anything.
 *  `context.project` is the `project` of `parameters`, if the page passes one. */
export interface ExtensionQuery { id: string; title?: string; run(parameters: unknown, context: {project?: string; signal: AbortSignal}): Promise<unknown> }
/** An extra command that the Git panel offers for a checkout or for selected commits. */
export interface GitAction {
    id: string;
    title: string;
    target: "checkout" | "commit";
    effect: "read" | "write";
    /** `path` is the folder of the checkout on this computer. The text is shown to the user. */
    run(target: {project: string; checkout: string; path: string; commits: string[]; requestId: string}, signal: AbortSignal): Promise<{text: string}>;
}
/** What a session starts. Literal arguments, never a shell string. */
export interface SessionCommand { argv: string[]; env?: Record<string, string> }
export interface SessionPlace { project: string; checkout: string; path: string }
export interface SessionRuntime { id: string; title: string; command(place: SessionPlace, signal: AbortSignal): Promise<SessionCommand> }
/** Wraps a command, so that it runs elsewhere through a program of this computer such as `ssh -t` or `podman exec -it`. */
export interface SessionEnvironment {
    id: string;
    title: string;
    command(place: SessionPlace, inner: SessionCommand, signal: AbortSignal): Promise<SessionCommand & {/** Ends what the direct child leaves behind. */ cleanup?: string[]}>;
}

export interface Contributions {
    settings: Setting & {id: string};
    widgets: Widget;
    panels: PanelView;
    steps: AutomationStep;
    triggers: AutomationTrigger;
    issueTrackers: IssueTracker;
    repositoryProviders: RepositoryProvider;
    sessionListeners: SessionListener;
    queries: ExtensionQuery;
    gitActions: GitAction;
    runtimes: SessionRuntime;
    environments: SessionEnvironment;
}
/** Contributions of an installed extension have the ID `<extension>/<id>`. Built-in IDs stay as written.
 *  `revision` names the exact copy. Pass it to `ExtensionService.get` to keep using the same code. */
export type Contributed<T> = T & {extension: {id: string; version: string; revision?: string}};
