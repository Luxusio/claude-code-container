import type { ShownNow } from "../../talk/application/shown.js";
import type { RunState, SessionWork } from "../../board/domain/index.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Blocked } from "../../account/domain/index.js";
import type { Undeleted } from "../../environment/domain/environment.js";
import type { Registry } from "../../agent/application/registry.js";
import type { createAsks } from "../../agent/application/asks.js";
import type { SaidHere } from "../../agent/application/said.js";
import type { Field, FieldValue, SkillCall } from "../../agent/domain/assignment.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Contributions, Contributed } from "@ccc/plugin-sdk";

/** What features offer each other. The named feature sets its own field while it is created. */
export interface Services {
    contributions?: ContributionService;
    accounts?: AccountService;
    repositories?: RepositoryService;
    git?: GitService;
    inbox?: InboxService;
    automations?: AutomationService;
    delegation?: DelegationService;
    environments?: EnvironmentService;
    plugins?: PluginService;
    tasks?: TaskService;
    issues?: IssueService;
    board?: BoardService;
    assistant?: AssistantService;
    applets?: AppletService;
    threads?: ThreadService;
    talk?: TalkService;
    several?: SeveralService;
}

/** src/several. Questions that the user asked several AIs at once. */
export interface SeveralService {
    /** Conversations with one of them that the user goes on with alone. */
    opened(project: string): {id: string; at: number; title: string; runtime: "claude" | "codex" | "antigravity"; environment: "local" | "docker"; profile: string}[];
}

/** src/applet. The small apps on 홈. */
export interface AppletService {
    /** With these an agent designs an app that the user has asked for. */
    tools(server: McpServer, caller: {session: string; project: string}): void;
}

/** src/task. The tasks that sessions report and the user follows. */
export interface TaskService {
    /** Offers a session its tools for tasks. The caller has checked who asks. */
    tools(server: McpServer, project: string, session: string): void;
    /** What the session hears with its next prompt: how to report, if its conversation has not heard it, and its open tasks. "" if there is nothing to say. */
    briefing(project: string, session: string, first: boolean): string;
    /** What these sessions do now and the tasks that they reported, in the same order. A session that was opened again is given with its new ID. */
    work(project: string, sessions: string[]): Promise<SessionWork[]>;
}
/** src/assistant. The main agent of the user, as the coordinator of its session meets it. */
export interface AssistantService {
    is(session: string): Promise<boolean>;
    /** Instead of those that other sessions get. */
    tools(server: McpServer): void;
    /** For its next prompt: the conversation so far, if its CLI does not have it. */
    context(): string;
    link(path: string, session: string, data: unknown, signal: AbortSignal): Promise<unknown>;
}
/** src/talk. Files that sessions show the user beside their words. */
export interface TalkService {
    tools(server: McpServer, project: string, session: string): void;
    shown(project: string, of: {session?: string; conversation?: string}): ShownNow[];
    /** Paths of the copies that CCC keeps of what a session showed since then. */
    since(project: string, session: string, at: number): string[];
    /** Whether Claude Code of this computer still has this conversation. */
    isKept(conversation: string): Promise<boolean>;
}
/** src/thread. The main session of a project and its threads, as the coordinator meets them. */
export interface ThreadService {
    tools(server: McpServer, project: string, session: string): void;
    /** For the next prompt of a session: its part in the project, and decisions that it has not heard of. These count as heard, unless not even
     *  a short text `fits`, which gives undefined. */
    briefing(project: string, session: string, first: boolean, fits?: (text: string) => boolean): string | undefined;
    /** Whether CCC may begin a turn of this idle session for the messages that wait there. */
    wakes(project: string, session: string, waiting: {id: string; from: string}[]): boolean;
    /** Where the main conversation works, or where a new one would. `home`: the project that it belongs to. */
    place(project: string): Promise<{home: string; environment: string; profile: string}>;
}
/** src/integration. Issues of the connected services. `connection`: its name or ID, or "" if there is only one. */
export interface IssueService {
    search(connection: string, query: string): Promise<{connection: string; complete: boolean; issues: TrackedIssue[]}>;
    /** Read from the service now. `data` is what an automation gets about it. */
    get(connection: string, key: string): Promise<TrackedIssue & {data: unknown}>;
    /** Open merge requests that wait for the user, of every connection that can tell. One that gives no answer is listed with the failure. */
    reviews(): Promise<ReviewsOf[]>;
    /** The `item` of an issue. Asks nobody. */
    item(connection: string, key: string): Promise<string>;
    /** The services that the user has connected, without addresses and tokens. */
    connections?(): {id: string; name: string; kind: string; issues: boolean; mergeRequests: boolean}[];
    /** Those of these items that a start of the integration works on. `session` is missing while it is being opened. Asks no service. */
    working?(items: string[]): Promise<Map<string,IssueWork>>;
}
/** `auto`: nobody pressed a button. */
export interface IssueWork { session?: {project: string; session: string}; auto?: boolean; link?: {key: string; url: string} }
/** `item`: the same for the same issue, also through another connection. */
export interface TrackedIssue { item: string; key: string; title: string; status: string; url: string }

/** `mark`: how its service writes the number. `project`: a project with a folder of this repository. */
export interface WaitingReview { item: string; repository: string; mark: string; title: string; author: string; url: string; files?: number; project?: string }

/** `from`: what every `item` of this service starts with. `failed`: why it gave no answer. */
export interface ReviewsOf { connection: string; name: string; from: string; failed?: string; reviews: WaitingReview[] }

/** src/board. What was started for the items of the lists. */
export interface BoardService {
    /** An automation wants to start work on this issue by itself. `start` is not called while work goes on that the user has started, nor for
     *  an issue that they have started if the event was `there` already when CCC began to watch, nor again for an event that came before.
     *  `since`: the event was not there at that time, or the user agreed to it then, so a start before does not count for it. Unknown: it counts as new.
     *  The run that it returns is then what the lists show for the issue, unless there is one already. */
    automatic(rule: string, issue: {connection: string; key: string; url?: string}, event: {id: string; there?: boolean; since?: number}, start: () => string | undefined): Promise<void>;
    /** Those of these items that something started from a list works on. */
    working?(items: string[]): Promise<Map<string,IssueWork>>;
}

/** Connects agents to the servers of the plugins that are on in their project. */
export interface PluginService {
    /** Names under which a new agent of this project finds them. */
    names(project: string): string[];
    /** False if the project has no plugin server of this name. The caller has checked who asks. */
    answer(name: string, caller: {session: string; project: string}, req: IncomingMessage, res: ServerResponse, body: unknown): Promise<boolean>;
    /** Puts the skills of the plugins where this CLI finds them, and returns how to name them to it. Their files stay until the session ends or `release`. */
    skills(project: string, session: string, place: {provider: "claude" | "codex"; environment: "local" | "docker"; profile: string}): Promise<string[]>;
    /** The skills that a session of this project gets. `skill` names one in what CCC keeps, `command` is its name after `<plugin>:` in a CLI. */
    skillList(project: string): Promise<{plugin: string; skill: string; command: string; description: string; hint?: string; callable: boolean; automatic: boolean}[]>;
    release(session: string): void;
    /** All views of the plugins that are on, whatever the project. */
    views(): {plugin: string; id: string; title: string; place: ("panel" | "widget")[]}[];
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
    /** `prompt` is the input of this skill, which the first message calls. Not for Antigravity. The caller has checked that the session gets it. */
    skill?: SkillCall;
    /** The conversation of this ended session goes on in the new one. Same CLI, place and account. Not for Antigravity. */
    continues?: string;
    /** The user wrote `prompt` on the page just now. The session counts as theirs. */
    said?: boolean;
    /** Only an answer is wanted. Every CLI then runs without a terminal and may change no files, and neither lists nor the inbox show it: that is up to
     *  whoever asked. `conversation`: goes on in this one of its CLI, refused as `conversation-gone` if that no longer has it. */
    answers?: {conversation?: string};
    /** What it is about, shown in the session list before the name of its runtime. Not part of what a repeated request has to match. */
    title?: string;
    /** Values that the agent has to report besides its answer. Not for Antigravity. */
    fields?: Field[];
}
/** `answer`: the confirmed final answer, its last 32,768 characters. Missing although `completed`: its text is no longer kept.
 *  `reason`: why there is none. `unknown`: nobody can tell how it ended, so do not repeat it unasked.
 *  `waiting`: it needs the user, who can answer in its terminal. */
export interface WorkOutcome { state: "running" | "completed" | "failed" | "cancelled" | "unknown"; answer?: string; /** A yes or no may be `unknown`. */ fields?: Record<string,FieldValue>; reason?: string; waiting?: boolean; /** Of a run without a terminal: the one it had. */ conversation?: string }
/** src/agent. Set by the server, which hosts the coordinators. */
export interface DelegationService {
    /** Sessions, links, permissions and messages of one project. Undefined while an earlier CCC server still serves it. */
    registry(project: string): Registry | undefined;
    /** What the user writes to its sessions outside of their terminals. Undefined like `registry`. */
    said(project: string): SaidHere | undefined;
    /** What CLIs ask the user in their terminals and on the page. */
    asks(project: string): ReturnType<typeof createAsks> | undefined;
    /** Starts work that no session asked for. Resolves once its process exists, or CCC gave up looking for it after some seconds. If it throws, nothing was
     *  started and the same request may try again. A repetition of a started request returns the same session. */
    start(work: Work): Promise<{session: string}>;
    /** The session that a request started. For finding out what became of it after a crash. */
    find(project: string, requestId: string): Promise<string | undefined>;
    outcome(project: string, session: string): Promise<WorkOutcome>;
    /** The user's own answer to a yes or no that the agent reported as `unknown`. */
    decide(project: string, session: string, field: string, value: boolean): Promise<void>;
    /** Resolves when the work is over. Another server may ask again. This server's end does not settle it, so give a signal. */
    wait(project: string, session: string, signal?: AbortSignal): Promise<WorkOutcome>;
    /** Asks for the end. `wait` tells whether it came. Does nothing if the work is over. For `unknown` work: ends its process if it still runs, or throws. */
    cancel(project: string, session: string): Promise<void>;
    /** Ends the program of an idle session. False if a window holds its terminal, or if it is gone. */
    rest(project: string, session: string): Promise<boolean>;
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
    /** Deletes containers of a folder that was removed, unless one runs again. Work of connected accounts moves to the profile first.
     *  Answers those that stay. */
    discard(path: string, names: string[]): Promise<Undeleted[]>;
    /** Offers a session its tool to ask for a folder of the computer. The caller has checked who asks. */
    tools(server: McpServer, project: string, session: string): void;
}

/** src/plugin */
export interface ContributionService {
    /** Active contributions of one kind, built-in and external alike. */
    list<K extends keyof Contributions>(kind: K): Contributed<Contributions[K]>[];
    /** With the `revision` of an earlier answer: that exact copy, also after the plugin was updated. Undefined once it is disabled or removed. */
    get<K extends keyof Contributions>(kind: K, id: string, revision?: string): Contributed<Contributions[K]> | undefined;
    /** Keeps a copy for work that still needs it, such as a waiting run. One copy per holder and plugin. Survives a restart. */
    hold(holder: string, plugin: string, revision: string): void;
    release(holder: string): void;
    /** Saved settings of one plugin or built-in module, with defaults and secrets. For server code only, never for an answer to the page. */
    settings(plugin: string): Readonly<Record<string, unknown>>;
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
    usageOf?(account: string): Promise<Pick<UsageRow, "state" | "windows"> & {/** When its CLI told this. */ checkedAt?: number} | undefined>;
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
    /** Sends the branch of a checkout to its remote, for a merge request into `base`. Never the default branch and never over commits of others.
     *  `dirty`: some changes are in no commit and stay here. Harmless to repeat. */
    publish?(project: string, checkout: string): Promise<{checkout: string; branch: string; base: string; head: string; dirty: boolean}>;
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
    /** Only of the automations: what it is about, so that the page opens exactly this. */
    about?: {automation?: string; run?: string};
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
    /** The tools with which an agent sets up automations for the user. `asked`: whether the user began the present turn of its session.
     *  With `project` it can only look at and change those of that project. `confined`: it works in a container and may not leave it. */
    tools?(server: McpServer, caller: {session: string; main: boolean; project?: string; asked(): boolean; confined(): boolean}): void;
    /** Feed an outside event. The same event ID starts at most one run per rule. */
    receive(event: {id: string; type: string; project?: string; data: unknown}): Promise<{runs: string[]}>;
    /** Start one rule by hand. The same request ID returns the same run. */
    start(rule: string, requestId: string, input?: unknown): Promise<{run: string}>;
    /** The run that this request already led to. */
    made?(rule: string, requestId: string): string | undefined;
    /** How a run goes and the sessions it opened. Undefined if it is not known any more. */
    look?(run: string): RunState & {/** The automation it belongs to. */ rule?: string} | undefined;
    /** Rules with a version that can start by hand, also those that are switched off. */
    rules?(): {id: string; title: string; enabled: boolean; project?: string}[];
    /** What an agent of this session made or changed since then. */
    madeBy?(session: string, since: number): {rule: string; name: string}[];
    /** Refuses with `trust-needed` until the user lets automations work in this project. */
    allowed?(project: string): Promise<void>;
    /** Makes a rule that belongs to something else, or gives it this content, and applies it. The same request makes one. One that the user turned off stays off. */
    put?(requestId: string, content: {name: string; project: string; draft: unknown}, rule?: string): Promise<string>;
    drop?(rule: string): Promise<void>;
    /** Undefined: there is no such rule any more. */
    enabled?(rule: string): boolean | undefined;
    /** Newest first. */
    runs?(limit: number, project?: string): {id: string; rule: string; title: string; state: string; at: number; project?: string}[];
}
