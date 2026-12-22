import { CccError } from "../../failure/domain/index.js";

export type BuiltinKind = "jira-cloud" | "jira-server" | "github" | "gitlab";
/** `<extension>/<id>` of an issue tracker or repository provider that an installed extension adds. */
export type ExtensionKind = `${string}/${string}`;
export type ConnectionKind = BuiltinKind | ExtensionKind;
export const isExtension = (kind: ConnectionKind): kind is ExtensionKind => kind.includes("/");
/** What the ID of an issue says about the service of an extension. */
export type Told = Pick<Connection,"baseUrl" | "service">;
/** Never holds the token. `settings` and the addresses in `baseUrl` of an extension come from what the extension asks for, without its secrets. */
export interface Connection { id: string; kind: ConnectionKind; name: string; baseUrl: string; email?: string; settings?: Record<string, string | number | boolean>;
    /** The other settings of an extension that decide where the service is. The secrets are bound to them and to `baseUrl`. */
    place?: string;
    /** The part of `place` that certainly names the service, such as a marked tenant. Tells apart the issues of two services at one address. */
    service?: string;
    /** How its service was told before an update of the extension marked other settings. No value changed, so its assignments are no new ones. */
    earlier?: Told[];
    /** Whether its extension offered repositories when it was on. Absent when nobody knows. */
    repositories?: boolean }
/** Text of an outside service. Untrusted: shown as text, never used as a command, a path or a link. */
export interface Issue { key: string; title: string; url: string; status: string; fields: Record<string, string[]>;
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
    constructor(code: IntegrationCode, message: string, readonly retryAt?: number) {
        super(code,message,{details:retryAt === undefined ? undefined : {retryAt}});
        this.name = "IntegrationError";
    }
}

const keys: Record<BuiltinKind, RegExp> = {
    "jira-cloud":/^[A-Z][A-Z0-9_]{0,60}-\d{1,12}$/, "jira-server":/^[A-Z][A-Z0-9_]{0,60}-\d{1,12}$/,
    // A managed Enterprise user has an underscore in the login.
    github:/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}\/(?!\.{1,2}#)[\w.-]{1,100}#\d{1,12}$/,
    gitlab:/^[A-Za-z0-9_][\w.-]{0,100}(\/[A-Za-z0-9_][\w.-]{0,100}){1,12}#\d{1,12}$/,
};
/** Whatever an extension calls its issues: it must be harmless as an argument, a branch name and a path. */
const foreignKey = /^(?=.{1,200}$)(?!.*\.lock(?:[/#]|$))[A-Za-z0-9](?:[\w-]|[./#](?=\w))*$/i;
/** Only a key of this exact form is ever passed on to a CLI, a branch name or an address. */
export function issueKey(kind: ConnectionKind, value: unknown) {
    const key = typeof value === "string" ? kind.startsWith("jira") ? value.trim().toUpperCase() : value.trim() : "";
    if (!(isExtension(kind) ? foreignKey : keys[kind]).test(key)) throw new IntegrationError("invalid","이슈 키 형식이 올바르지 않습니다.");
    return key;
}
/** Built from the configured address. An address in an answer could lead anywhere. Only an extension knows its own addresses. */
export function issueUrl(connection: Connection, key: string) {
    if (isExtension(connection.kind)) return "";
    if (connection.kind.startsWith("jira")) return connection.baseUrl + "/browse/" + key;
    const [project,number] = key.split("#");
    return connection.baseUrl + "/" + project + (connection.kind === "gitlab" ? "/-/issues/" : "/issues/") + number;
}
/** The same issue seen through two connections of one service stays one issue, also after its connection was removed and added again.
 *  An extension whose settings name no service tells nothing, so there each connection counts for itself. */
export function issueId({id,kind,baseUrl,service}: Pick<Connection,"id" | "kind" | "baseUrl" | "service">, key: string) {
    if (!isExtension(kind)) return baseUrl + " " + (kind.startsWith("jira") ? key : key.toLowerCase());
    return [kind,[baseUrl,service].filter(Boolean).join(" ") || id,key].join(" ");
}

/** One ID for one assignment, computed only from the issue, so a restart produces the same event. */
export function assignmentId(connection: Connection, issue: Issue, me: string | undefined) {
    const people = issue.fields.assignee ?? [];
    const who = me !== undefined && people.includes(me) ? me : [...people].sort().join(",") || "none";
    return "issue-assigned:" + issueId(connection,issue.key) + ":" + who;
}
/** The IDs that the same assignment had before an update of the extension. */
export const earlierAssignments = (connection: Connection, issue: Issue, me: string | undefined) =>
    (connection.earlier ?? []).map(told => assignmentId({...connection,service:undefined,...told},issue,me));
/** For `Connection.earlier`, when `next` has the values of `before` and only the extension tells the service differently. */
export function earlierServices(before: Connection, next: Connection): Told[] | undefined {
    const {baseUrl,service} = before, all = new Map<string,Told>();
    for (const told of [...before.earlier ?? [],{baseUrl,...(service === undefined ? {} : {service})}])
        all.set(JSON.stringify([told.baseUrl,told.service]),told);
    all.delete(JSON.stringify([next.baseUrl,next.service]));
    return all.size ? [...all.values()] : undefined;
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
export type WaitReason = "mapping" | "copy" | "limit" | "account" | "environment" | "service" | "unconfirmed";
export type CopyChoice = "keep" | "new";
/** The lasting link between an issue and its only main session. Written before anything is started. */
export interface IssueRecord {
    id: string;
    connection: string;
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
    /** Address of an issue of an extension. Others are built from the connection. */
    url?: string;
    /** Place in the queue. An issue that was withdrawn gets it back. */
    at: number;
    reason?: WaitReason;
    text?: string;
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
    bases?: {base: string; choices: string[]};
    session?: string;
    /** The automation that wanted it was cancelled or paused, or first needs a place of its own. It is `dismissed` until an automation asks again.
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
