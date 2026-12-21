export type ConnectionKind = "jira-cloud" | "jira-server" | "github" | "gitlab";
/** Never holds the token. */
export interface Connection { id: string; kind: ConnectionKind; name: string; baseUrl: string; email?: string }
/** Text of an outside service. Untrusted: shown as text, never used as a command, a path or a link. */
export interface Issue { key: string; title: string; url: string; status: string; fields: Record<string, string[]> }
export interface Watch { id: string; connection: string; query: string; everySeconds: number; enabled: boolean; autoStart: boolean }

export type IntegrationCode = "not-configured" | "login" | "limited" | "not-found" | "refused" | "unreachable" | "redirected"
    | "exists" | "unconfirmed" | "invalid" | "changed" | "unsupported" | "in-use";
export class IntegrationError extends Error {
    constructor(readonly code: IntegrationCode, message: string, readonly retryAt?: number) {
        super(message);
        this.name = "IntegrationError";
    }
}

const keys: Record<ConnectionKind, RegExp> = {
    "jira-cloud":/^[A-Z][A-Z0-9_]{0,60}-\d{1,12}$/, "jira-server":/^[A-Z][A-Z0-9_]{0,60}-\d{1,12}$/,
    // A managed Enterprise user has an underscore in the login.
    github:/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}\/(?!\.{1,2}#)[\w.-]{1,100}#\d{1,12}$/,
    gitlab:/^[A-Za-z0-9_][\w.-]{0,100}(\/[A-Za-z0-9_][\w.-]{0,100}){1,12}#\d{1,12}$/,
};
/** Only a key of this exact form is ever passed on to a CLI, a branch name or an address. */
export function issueKey(kind: ConnectionKind, value: unknown) {
    const key = typeof value === "string" ? kind.startsWith("jira") ? value.trim().toUpperCase() : value.trim() : "";
    if (!keys[kind].test(key)) throw new IntegrationError("invalid","이슈 키 형식이 올바르지 않습니다.");
    return key;
}
/** Built from the configured address. An address in an answer could lead anywhere. */
export function issueUrl(connection: Connection, key: string) {
    if (connection.kind.startsWith("jira")) return connection.baseUrl + "/browse/" + key;
    const [project,number] = key.split("#");
    return connection.baseUrl + "/" + project + (connection.kind === "gitlab" ? "/-/issues/" : "/issues/") + number;
}
/** The same issue seen through two connections stays one issue. */
export const issueId = (connection: Pick<Connection,"kind" | "baseUrl">, key: string) => connection.baseUrl + " " + (connection.kind.startsWith("jira") ? key : key.toLowerCase());

/** One ID for one assignment, computed only from the issue, so a restart produces the same event. */
export function assignmentId(connection: Connection, issue: Issue, me: string | undefined) {
    const people = issue.fields.assignee ?? [];
    const who = me !== undefined && people.includes(me) ? me : [...people].sort().join(",") || "none";
    return "issue-assigned:" + issueId(connection,issue.key) + ":" + who;
}

/** Pause before the next look at a tracker. `random` is 0 to 1. */
export function nextDelay(watch: {everySeconds: number}, failures: number, random: number, now: number, retryAt?: number) {
    const base = Math.min(watch.everySeconds * 1000 * 2 ** Math.min(failures,10),Math.max(30 * 60000,watch.everySeconds * 1000));
    const jittered = Math.round(base * (0.9 + random * 0.2));
    return retryAt === undefined ? jittered : Math.max(jittered,retryAt - now);
}

/** `base` is the branch that the work goes back to on the service. Absent when nobody named one. */
export interface PreparedCheckout { repository: string; checkout: string; branch?: string; base?: string }
/** `copy`: earlier work does not fit the mapping any more, so the user chooses. `environment`: something on this computer or on the way to a remote repository is not ready. */
export type WaitReason = "mapping" | "copy" | "limit" | "account" | "environment" | "service" | "unconfirmed";
export type CopyChoice = "keep" | "new";
/** The lasting link between an issue and its only main session. Written before anything is started. */
export interface IssueRecord {
    id: string;
    connection: string;
    key: string;
    origin: "manual" | "auto";
    watch?: string;
    state: "waiting" | "starting" | "started" | "failed" | "dismissed";
    /** Place in the queue. */
    at: number;
    reason?: WaitReason;
    text?: string;
    until?: number;
    /** Same IDs on every retry, so neither a checkout nor a session appears twice. */
    prepareId?: string;
    startId?: string;
    /** Plan of the last attempt. Its repositories describe how `checkouts` were made. */
    plan?: StartPlan;
    checkouts?: PreparedCheckout[];
    /** Number of the working copy when the user asked for another one. Part of the branch name. */
    copy?: number;
    /** What the user chose while the issue still waits for its place. */
    choice?: CopyChoice;
    /** Repositories whose existing branch of this issue is continued as it is. */
    existing?: string[];
    /** One mapped name that stands for several commits, and the exact names to choose from. */
    bases?: {base: string; choices: string[]};
    session?: string;
    /** The automation that wanted it was cancelled or paused, or first needs a place of its own. It is `dismissed` until an automation asks again.
     *  With `starting`: the start that is under way ends without a session. */
    withdrawn?: boolean;
}
export type Runtime = "shell" | "claude" | "codex" | "antigravity";
export interface PlannedRepository { repository: string; mode: "shared" | "fork"; base?: string }
export interface StartPlan { solution: string; project: string; repositories: PlannedRepository[]; runtime: Runtime; profile: string; environment: "local" | "docker" }

/** `running` takes one place of the limit. `completed` means the user is done, but the CLI still runs. */
export type MainSession = "running" | "completed" | "ended";
export const takesPlace = (record: IssueRecord, session: MainSession | undefined) =>
    record.state === "starting" || (record.state === "started" && session === "running");
