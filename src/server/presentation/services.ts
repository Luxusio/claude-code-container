import type { Blocked } from "../../account/domain/index.js";
import type { Registry } from "../../agent/application/registry.js";
import type { Field, FieldValue } from "../../agent/domain/assignment.js";
import type { Contributions, Contributed } from "@ccc/extension-sdk";

/** What features offer each other. The named feature sets its own field while it is created. */
export interface Services {
    extensions?: ExtensionService;
    accounts?: AccountService;
    repositories?: RepositoryService;
    git?: GitService;
    inbox?: InboxService;
    automations?: AutomationService;
    delegation?: DelegationService;
    environments?: EnvironmentService;
}

/** Work of a feature: one task with an answer. Claude and Codex do it in an ordinary terminal that the user can open, and report the answer to CCC.
 *  Antigravity runs without a terminal and ends with its answer. */
export interface Work {
    /** A UUID. The same request never starts a second job, also after a server change. */
    requestId: string;
    project: string;
    /** The folder it starts in. Default: the first one of the project. */
    checkout?: string;
    /** Further folders of the project it may use. Local only. */
    checkouts?: string[];
    /** Below `checkout`. */
    folder?: string;
    environment: "local" | "docker";
    runtime: "claude" | "codex" | "antigravity";
    /** Docker only, like `account`. Default there: the profile of the server. */
    profile?: string;
    account?: string;
    /** Reaches the CLI as one argument, with a line behind it that says how to report. Neither stored nor logged. */
    prompt: string;
    /** What it is about, shown in the session list before the name of its runtime. Not part of what a repeated request has to match. */
    title?: string;
    /** Values that the agent has to report besides its answer. Not for Antigravity. */
    fields?: Field[];
}
/** `answer`: the confirmed final answer, its last 32,768 characters. Missing although `completed`: its text is no longer kept.
 *  `reason`: why there is none. `unknown`: nobody can tell how it ended, so do not repeat it unasked.
 *  `waiting`: it needs the user, who can answer in its terminal. */
export interface WorkOutcome { state: "running" | "completed" | "failed" | "cancelled" | "unknown"; answer?: string; fields?: Record<string,FieldValue>; reason?: string; waiting?: boolean }
/** src/agent. Set by the server, which hosts the coordinators. */
export interface DelegationService {
    /** Sessions, links, permissions and messages of one project. Undefined while an earlier CCC server still serves it. */
    registry(project: string): Registry | undefined;
    /** Starts work that no session asked for. Resolves once its process exists, or CCC gave up looking for it after some seconds. If it throws, nothing was
     *  started and the same request may try again. A repetition of a started request returns the same session. */
    start(work: Work): Promise<{session: string}>;
    /** The session that a request started. For finding out what became of it after a crash. */
    find(project: string, requestId: string): Promise<string | undefined>;
    outcome(project: string, session: string): Promise<WorkOutcome>;
    /** Resolves when the work is over. Another server may ask again. This server's end does not settle it, so give a signal. */
    wait(project: string, session: string, signal?: AbortSignal): Promise<WorkOutcome>;
    /** Asks for the end. `wait` tells whether it came. Does nothing if the work is over. For `unknown` work: ends its process if it still runs, or throws. */
    cancel(project: string, session: string): Promise<void>;
}

interface EnvironmentChoice { environment: string; profile: string }
/** src/environment */
export interface EnvironmentService {
    /** Where new sessions of this project run if nobody chooses otherwise. Never a guess: the user's choice for the project, or for all projects.
     *  `profile` is the one for Docker, also while the environment is another one. Local takes none. */
    standard(project: string): EnvironmentChoice;
    /** Whether a session can start there now. Takes about a second for Docker, prepares and starts nothing. Without `environment` and `profile` it answers for `standard`.
     *  `busy`: the user is preparing, stopping or replacing the container. `environment.changed` reports the end.
     *  Throws like the start for a choice that never works: `invalid`, `unsupported` (Local with a CCC profile), `archived`, or a folder that is gone. */
    ready(request: {project: string; checkout?: string} & Partial<EnvironmentChoice>): Promise<EnvironmentChoice & ({ready: true}
        | {ready: false; reason: "none" | "stopped" | "busy" | "unavailable" | "unverified" | "profile-missing" | "replace-needed"; /** For `unavailable`: what a start would be refused with. */ code?: string})>;
}

/** src/extension */
export interface ExtensionService {
    /** Active contributions of one kind, built-in and external alike. */
    list<K extends keyof Contributions>(kind: K): Contributed<Contributions[K]>[];
    /** With the `revision` of an earlier answer: that exact copy, also after the extension was updated. Undefined once it is disabled or removed. */
    get<K extends keyof Contributions>(kind: K, id: string, revision?: string): Contributed<Contributions[K]> | undefined;
    /** Keeps a copy for work that still needs it, such as a waiting run. One copy per holder and extension. Survives a restart. */
    hold(holder: string, extension: string, revision: string): void;
    release(holder: string): void;
    /** Saved settings of one extension or built-in module, with defaults and secrets. For server code only, never for an answer to the page. */
    settings(extension: string): Readonly<Record<string, unknown>>;
    /** Built-in modules use the same registration as external ones. Returns the removal. */
    registerBuiltin(id: string, version: string, contributions: Partial<{[K in keyof Contributions]: Contributions[K][]}>): () => void;
    changed(listener: () => void): () => void;
}

/** `state` is that of the latest lookup. `windows` can be older if it failed. With `account` the row is a connected account and `profile` its alias.
 *  `blocked`: why a session cannot use that account now, whatever the numbers say. */
export interface UsageRow { provider: string; profile: string; state: string; account?: string; blocked?: Blocked; windows: {label: string; remaining: number; reset?: number}[] }
export interface AccountAssignment { account: string; label: string; env: Record<string, string>; failed(): void }
/** src/account */
export interface AccountService {
    profiles(): {id: string; name: string}[];
    /** Undefined unless the account of this session is really known. Never a guess. */
    accountOf(session: string): {account: string; label: string; runtime: string} | undefined;
    /** Checks and notes the account of a new agent session in Docker. Undefined: the profile's own login applies as before.
     *  Give `env` to its process, then report a failure. Refuses with `account-<reason>` and the rest of `Blocked` in the details. `resumeOf` keeps the account of the conversation. */
    assign(request: {session: string; profile: string; runtime: "claude" | "codex" | "antigravity"; account?: string; resumeOf?: string; signIn?: boolean}): Promise<AccountAssignment | undefined>;
    /** A CLI reported the conversation it shows now. `place` says whose login may be in use: of a profile in Docker, or without one of this computer. */
    conversation?(session: string, id: string, place?: {profile?: string; runtime: string}): void;
    /** A CLI told in a session what is left of the account it uses there, and Codex also its address. */
    reported?(place: {profile?: string; runtime: string}, windows: UsageRow["windows"], email?: string): void;
    /** What is known about the account that is signed in at such a place, with its name for the user. Undefined if CCC cannot tell which one it is. */
    usageAt?(place: {profile?: string; runtime: string}): Promise<Pick<UsageRow, "state" | "windows"> & {label: string} | undefined>;
    /** Before a conversation continues directly on this computer. Refuses with `other-account` if the login there is known to have changed since. */
    checkComputer?(resumeOf: string, runtime: string): void;
    /** The conversation each session showed last. Sessions whose CLI never reported one are missing. */
    conversationsOf?(sessions: string[]): Map<string, string>;
    /** Room for one more session, or why work has to wait. Never calls a model. */
    capacity(profile: string, runtime: string): Promise<{available: true} | ({available: false} & Blocked)>;
    /** Remaining limits of one connected account, as `accountOf` names it. Undefined if they cannot be read now. */
    usageOf?(account: string): Promise<Pick<UsageRow, "state" | "windows"> | undefined>;
    /** Remaining limits for the usage widget. Never calls a model. Without it the widget has none. */
    usage?(): Promise<UsageRow[]>;
}

interface PrepareWork {
    requestId: string;
    project: string;
    /** `shared` uses the connected folder. `fork` adds a worktree only for the listed repositories. */
    repositories: {repository: string; mode: "shared" | "fork"; base?: string; branch?: string}[];
}
/** src/repository */
export interface RepositoryService {
    /** Safe to repeat with the same request ID. Checkout IDs belong to the project registry. */
    prepare(request: PrepareWork): Promise<{checkouts: {repository: string; checkout: string; path: string; branch: string; base: string}[]}>;
    list(project: string): {id: string; name: string; checkouts: string[]}[];
}

/** src/git */
export interface GitService {
    /** Read-only facts for graphs, notices and automation history. */
    summary(project: string, checkout: string): Promise<{head: string; branch?: string; dirty: boolean; operation?: "merge" | "rebase" | "cherry-pick" | "revert"}>;
    /** The unfinished operation of a checkout, whether files still conflict, and the commit it is applying or merging.
     *  Cheap enough to ask regularly. Undefined: nothing is unfinished. */
    unfinished?(project: string, checkout: string): Promise<{operation: "merge" | "rebase" | "cherry-pick" | "revert"; conflicted: boolean; current?: string} | undefined>;
}

export interface NewNotice {
    /** The same key while a notice is open updates it instead of adding another. */
    key: string;
    kind: "question" | "approval" | "conflict" | "limit" | "completed" | "failed";
    project?: string;
    session?: string;
    title: string;
    text?: string;
    /** Offered answers. Free text is allowed when `reply` is true. */
    choices?: {id: string; label: string}[];
    reply?: boolean;
    source: {feature: string; id: string};
    /** Who caused it, if that can be many times. One origin cannot push the notices of others out. */
    origin?: string;
}
export interface InboxAnswer { notice: string; id: string; choice?: string; text?: string }
/** src/inbox */
export interface InboxService {
    raise(notice: NewNotice): string;
    close(key: string): void;
    /** Each answer is delivered to the named feature once, also after a restart. Throw to try again later.
     *  Throw code `gone` if nobody can receive it any more, `unconfirmed` if its fate is unknown.
     *  If the server ended while `handle` was running, `reconcile` tells whether it took effect. Without a clear
     *  reply the user decides whether to send the answer again. `confirm` records the delivery before `handle` ends. */
    onAnswer(feature: string, handle: (answer: InboxAnswer, confirm: () => void) => Promise<void> | void,
        reconcile?: (answer: InboxAnswer) => Promise<"done" | "not-done" | undefined> | "done" | "not-done" | undefined): void;
}

/** src/automation */
export interface AutomationService {
    /** Feed an outside event. The same event ID starts at most one run per rule. */
    receive(event: {id: string; type: string; project?: string; data: unknown}): Promise<{runs: string[]}>;
    /** Start one rule by hand. The same request ID returns the same run. */
    start(rule: string, requestId: string, input?: unknown): Promise<{run: string}>;
    /** Rules with a version that can start by hand, also those that are switched off. */
    rules?(): {id: string; title: string; enabled: boolean; project?: string}[];
    /** Newest first. */
    runs?(limit: number, project?: string): {id: string; rule: string; title: string; state: string; at: number; project?: string}[];
}
