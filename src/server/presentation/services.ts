import type { Contributions, Contributed } from "@ccc/extension-sdk";

/** What features offer each other. The named feature sets its own field while it is created. */
export interface Services {
    extensions?: ExtensionService;
    accounts?: AccountService;
    repositories?: RepositoryService;
    git?: GitService;
    inbox?: InboxService;
    automations?: AutomationService;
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

/** src/account */
export interface AccountService {
    profiles(): {id: string; name: string}[];
    /** Undefined unless the account of this session is really known. Never a guess. */
    accountOf(session: string): {account: string; label: string; runtime: string} | undefined;
    /** Room for one more session, or why work has to wait. Never calls a model. */
    capacity(profile: string, runtime: string): Promise<{available: true} | {available: false; reason: "limit" | "login"; retryAt?: number}>;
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
/** src/inbox */
export interface InboxService {
    raise(notice: NewNotice): string;
    close(key: string): void;
    /** Each answer is delivered to the named feature once, also after a restart. Throw to try again later. */
    onAnswer(feature: string, handle: (answer: {notice: string; id: string; choice?: string; text?: string}) => Promise<void> | void): void;
}

/** src/automation */
export interface AutomationService {
    /** Feed an outside event. The same event ID starts at most one run per rule. */
    receive(event: {id: string; type: string; project?: string; data: unknown}): Promise<{runs: string[]}>;
    /** Start one rule by hand. The same request ID returns the same run. */
    start(rule: string, requestId: string, input?: unknown): Promise<{run: string}>;
}
