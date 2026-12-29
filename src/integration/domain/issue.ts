import type { BlockedReason } from "../../account/domain/index.js";
import { CccError } from "../../failure/domain/index.js";

export type BuiltinKind = "jira-cloud" | "jira-server" | "github" | "gitlab";
/** `<plugin>/<id>` of an issue tracker or repository provider that an installed plugin adds. */
export type PluginKind = `${string}/${string}`;
export type ConnectionKind = BuiltinKind | PluginKind;
export const isPlugin = (kind: ConnectionKind): kind is PluginKind => kind.includes("/");
type Value = string | number | boolean;
/** The values of a connection to a plugin. `source` is what its assignments are named after. */
export interface Source { source: string; settings: Record<string, Value> }
/** Never holds the token. `settings` and the addresses in `baseUrl` of a plugin come from what the plugin asks for, without its secrets. */
export interface Connection { id: string; kind: ConnectionKind; name: string; baseUrl: string; email?: string; settings?: Record<string, Value>;
    /** The other settings of a plugin that decide where the service is. The secrets are bound to them and to `baseUrl`. */
    place?: string;
    /** Hash of what certainly names the service of a plugin: its addresses and, for example, a marked tenant. Follows what the plugin
     *  declares now. Absent when nothing names it. */
    service?: string;
    /** Names the events of a plugin. Unlike `service` it stays while the user leads the connection nowhere else, also when an update
     *  of the plugin declares other settings. So an update runs no automation again. */
    source?: string;
    /** Where the user led it before. Going back there is no new assignment either. */
    past?: Source[];
    /** Whether its plugin offered repositories when it was on. Absent when nobody knows. */
    repositories?: boolean }
/** Text of an outside service. Untrusted: shown as text, never used as a command, a path or a link. */
export interface Issue { key: string; title: string; url: string; status: string; fields: Record<string, string[]>;
    /** Missing if the service does not tell it. */
    created?: number;
    /** What the service itself calls this issue, wherever it is moved. */
    uid?: string;
    /** `uid` of the issue that took its place, when the service does not tell the new key. */
    movedTo?: string }
export interface Watch { id: string; connection: string; query: string; everySeconds: number; enabled: boolean; autoStart: boolean }

/** `refused`: the service said no. `failed`: it gave no usable answer, so nobody knows anything. */
export type IntegrationCode = "not-configured" | "login" | "limited" | "not-found" | "refused" | "failed" | "unreachable" | "redirected"
    | "exists" | "unconfirmed" | "invalid" | "changed" | "unsupported" | "in-use";
export class IntegrationError extends CccError {
    declare readonly code: IntegrationCode;
    /** `field`: what the user entered and has to correct. `name`, `baseUrl`, `email`, or `settings.` and the name of the setting. */
    constructor(code: IntegrationCode, message: string, readonly retryAt?: number, field?: string) {
        super(code,message,{details:retryAt === undefined && field === undefined ? undefined : {retryAt,field}});
        this.name = "IntegrationError";
    }
}

const keys: Record<BuiltinKind, RegExp> = {
    "jira-cloud":/^[A-Z][A-Z0-9_]{0,60}-\d{1,12}$/, "jira-server":/^[A-Z][A-Z0-9_]{0,60}-\d{1,12}$/,
    // A managed Enterprise user has an underscore in the login.
    github:/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}\/(?!\.{1,2}#)[\w.-]{1,100}#\d{1,12}$/,
    gitlab:/^[A-Za-z0-9_][\w.-]{0,100}(\/[A-Za-z0-9_][\w.-]{0,100}){1,12}#\d{1,12}$/,
};
/** Whatever a plugin calls its issues: it must be harmless as an argument, a branch name and a path. */
const foreignKey = /^(?=.{1,200}$)(?!.*\.lock(?:[/#]|$))[A-Za-z0-9](?:[\w-]|[./#](?=\w))*$/i;
/** Only a key of this exact form is ever passed on to a CLI, a branch name or an address. */
export function issueKey(kind: ConnectionKind, value: unknown) {
    const key = typeof value === "string" ? kind.startsWith("jira") ? value.trim().toUpperCase() : value.trim() : "";
    if (!(isPlugin(kind) ? foreignKey : keys[kind]).test(key)) throw new IntegrationError("invalid","이슈 키 형식이 올바르지 않습니다.");
    return key;
}
/** Built from the configured address. An address in an answer could lead anywhere. Only a plugin knows its own addresses. */
export function issueUrl(connection: Connection, key: string) {
    if (isPlugin(connection.kind)) return "";
    if (connection.kind.startsWith("jira")) return connection.baseUrl + "/browse/" + key;
    const [project,number] = key.split("#");
    return connection.baseUrl + "/" + project + (connection.kind === "gitlab" ? "/-/issues/" : "/issues/") + number;
}
/** The service of a connection. A plugin whose settings name none tells nothing, so there each connection counts for itself. */
export const serviceOf = ({id,kind,baseUrl,service}: Pick<Connection,"id" | "kind" | "baseUrl" | "service">) =>
    isPlugin(kind) ? kind + " " + (service ?? id) : baseUrl;
/** The same issue seen through two connections of one service stays one issue, also after its connection was removed and added again. */
export const issueId = (connection: Connection, key: string) =>
    serviceOf(connection) + " " + (connection.kind === "github" || connection.kind === "gitlab" ? key.toLowerCase() : key);

/** One ID for one assignment, computed only from the issue, so a restart produces the same event. */
export function assignmentId(connection: Connection, issue: Issue, me: string | undefined) {
    const {kind,id,source = id} = connection, named = isPlugin(kind) ? [kind,source,issue.key].join(" ") : issueId(connection,issue.key);
    return "issue-assigned:" + named + ":" + assignee(issue,me);
}
/** One ID for one issue of the service, whoever sees it. */
export const creationId = (connection: Connection, issue: Issue) => "issue-created:" + (issue.uid ? serviceOf(connection) + " " + issue.uid : issueId(connection,issue.key));
function assignee(issue: Issue, me: string | undefined) {
    const people = issue.fields.assignee ?? [];
    return me !== undefined && people.includes(me) ? me : [...people].sort().join(",") || "none";
}
/** What only the user can repair at a connection. Anything else may pass. */
export type Repair = "login" | "setup";
export const repairOf = (code: IntegrationCode | undefined): Repair | undefined => code === "login" ? "login" : code === "not-configured" ? "setup" : undefined;

/** After these a later attempt may work by itself. After any other one a watch goes on only when the user changed something. */
const passing: ReadonlySet<IntegrationCode> = new Set<IntegrationCode>(["limited","unreachable","failed","changed","in-use","exists","unconfirmed"]);
export const needsRepair = (error: unknown) => error instanceof IntegrationError && !passing.has(error.code);

/** Pause before the next look at a tracker. `random` is 0 to 1. */
export function nextDelay(watch: {everySeconds: number}, failures: number, random: number, now: number, retryAt?: number) {
    const base = Math.min(watch.everySeconds * 1000 * 2 ** Math.min(failures,10),Math.max(30 * 60000,watch.everySeconds * 1000));
    const jittered = Math.round(base * (0.9 + random * 0.2));
    return retryAt === undefined ? jittered : Math.max(jittered,retryAt - now);
}

/** `base` is the branch that the work goes back to on the service. Absent when nobody named one. */
export interface PreparedCheckout { repository: string; checkout: string; branch?: string; base?: string }
/** `copy`: earlier work does not fit the mapping any more, so the user chooses. `environment`: something on this computer or on the way to a remote repository is not ready. */
/** Kinds of status that every service has, whatever it calls them. */
export const statusKinds = ["open","progress","done"] as const;
export type StatusKind = typeof statusKinds[number];
export const isStatusKind = (text: string): text is StatusKind => statusKinds.some(k => k === text);
/** Whether two texts say the same, however a service changed the spaces and line ends. */
export const sameText = (a: string, b: string) => a.replace(/\s+/g," ").trim() === b.replace(/\s+/g," ").trim();
/** `trust`: automations may not work in the project yet. */
export type WaitReason = "mapping" | "copy" | "trust" | "limit" | "account" | "environment" | "service" | "unconfirmed";
export type CopyChoice = "keep" | "new";
/** The lasting link between an issue and its only main session. Written before anything is started. */
export interface IssueRecord {
    /** Stays, whatever happens to the address of the connection or to the key. */
    id: string;
    connection: string;
    /** `serviceOf` its connection, once that one was removed. Another connection to the same service goes on with the issue. */
    service?: string;
    key: string;
    /** From the service. Names its session. */
    title?: string;
    /** Other keys of the same issue, because it was moved to another project. Others may still use them. */
    earlier?: string[];
    /** Who wants it. What the user asked for is his, unless a watch put it into the queue. */
    origin: "manual" | "auto";
    watch?: string;
    /** `left`: it left the queue by itself, but folders were made for it. A watch may take it up again. */
    state: "waiting" | "starting" | "started" | "failed" | "dismissed" | "left";
    /** Address of an issue of a plugin. Others are built from the connection. */
    url?: string;
    /** Place in the queue. An issue that was withdrawn gets it back. */
    at: number;
    reason?: WaitReason;
    text?: string;
    /** With reason `account`: why the account cannot be used. */
    account?: BlockedReason;
    until?: number;
    /** With reason `service`: the queue goes on only after the user repaired the connection. */
    repair?: Repair;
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
    /** With reason `copy`: the earlier work is in a place that CCC cannot use, so only a new copy helps. */
    onlyNew?: boolean;
    /** Repositories whose existing branch of this issue is continued as it is. */
    existing?: string[];
    /** One mapped name that stands for several commits, and the exact names to choose from. */
    bases?: {base: string; choices: string[]; /** Where it does. Missing in records of older versions. */ repository?: string};
    session?: string;
    /** The automation that wanted it was cancelled or paused, or first needs a place of its own, or 홈 works on the issue. It is `dismissed` until an automation asks again.
     *  With `starting`: the start that is under way ends without a session, unless somebody asks again before. */
    withdrawn?: boolean;
}
export type Runtime = "shell" | "claude" | "codex" | "antigravity";
export interface PlannedRepository { repository: string; mode: "shared" | "fork"; base?: string }
export interface StartPlan { solution: string; project: string; repositories: PlannedRepository[]; runtime: Runtime; profile: string; environment: "local" | "docker" }

/** `running` takes one place of the limit. `completed` means the user is done, but the CLI still runs. */
export type MainSession = "running" | "completed" | "ended";
export const takesPlace = (record: IssueRecord, session: MainSession | undefined) =>
    record.state === "starting" || (record.state === "started" && session === "running");
