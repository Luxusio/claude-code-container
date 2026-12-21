import type { Contributions, Contributed } from "@ccc/extension-sdk";

/** What features offer each other. The named feature sets its own field while it is created. */
export interface Services {
    extensions?: ExtensionService;
    accounts?: AccountService;
    repositories?: RepositoryService;
    git?: GitService;
    inbox?: InboxService;
    automations?: AutomationService;
    environments?: EnvironmentService;
}

export interface EnvironmentChoice { environment: string; profile: string }
/** src/environment */
export interface EnvironmentService {
    /** Where new sessions of this project run if nobody chooses otherwise. Never a guess: the user's choice for the project, or for all projects. */
    standard(project: string): EnvironmentChoice;
    /** Whether a session can start there now. Takes about a second for Docker, prepares and starts nothing. Without `environment` and `profile` it answers for `standard`.
     *  `busy`: the user is preparing, stopping or replacing the container. `environment.changed` reports the end.
     *  Throws like the start for a choice that never works: `invalid`, `unsupported` (Local with a CCC profile), `archived`, or a folder that is gone. */
    ready(request: {project: string; checkout?: string} & Partial<EnvironmentChoice>): Promise<EnvironmentChoice & ({ready: true}
        | {ready: false; reason: "none" | "stopped" | "busy" | "unavailable" | "unverified" | "profile-missing"; /** For `unavailable`: what a start would be refused with. */ code?: string})>;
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

/** `state` is that of the latest lookup. `windows` can be older if it failed. With `account` the row is a connected account and `profile` its alias. */
export interface UsageRow { provider: string; profile: string; state: string; account?: string; windows: {label: string; remaining: number; reset?: number}[] }
export interface AccountAssignment { account: string; label: string; env: Record<string, string>; started(pid: number): void; failed(): void }
/** src/account */
export interface AccountService {
    profiles(): {id: string; name: string}[];
    /** Undefined unless the account of this session is really known. Never a guess. */
    accountOf(session: string): {account: string; label: string; runtime: string} | undefined;
    /** Chooses and counts the account of a new agent session in Docker. Undefined: the profile's own login applies as before.
     *  Give `env` to its process, then report the process or the failure. Refuses with `account-login`, `account-renewal` or `account-limit`. `resumeOf` keeps the account of the conversation. */
    assign(request: {session: string; profile: string; runtime: "claude" | "codex" | "antigravity"; account?: string; resumeOf?: string; signIn?: boolean}): Promise<AccountAssignment | undefined>;
    /** A CLI reported the conversation it shows now. `place` says whose login may be in use: of a profile in Docker, or without one of this computer. */
    conversation?(session: string, id: string, place?: {profile?: string; runtime: string}): void;
    /** Before a conversation continues directly on this computer. Refuses with `other-account` if the login there is known to have changed since. */
    checkComputer?(resumeOf: string, runtime: string): void;
    /** Before a Docker shell of this profile opens. Renews the access that Codex inside it uses. Takes a few seconds at most and never fails. */
    freshen?(profile: string): Promise<void>;
    /** The conversation each session showed last. Sessions whose CLI never reported one are missing. */
    conversationsOf?(sessions: string[]): Map<string, string>;
    /** Room for one more session, or why work has to wait. Never calls a model. `login` with `retryAt`: only the renewal failed, which may pass. */
    capacity(profile: string, runtime: string): Promise<{available: true} | {available: false; reason: "limit" | "login"; retryAt?: number}>;
    /** Remaining limits of one connected account, as `accountOf` names it. Undefined if they cannot be read now. */
    usageOf?(account: string): Promise<Pick<UsageRow, "state" | "windows"> | undefined>;
    /** Remaining limits for the usage widget. Never calls a model. Without it the widget reads the default profiles. */
    usage?(): Promise<UsageRow[]>;
}

export interface PrepareWork {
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
