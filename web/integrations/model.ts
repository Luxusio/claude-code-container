import type { App } from "../app/contract";
import type { Option, Tone } from "../ui";

export type BuiltinKind = "jira-cloud" | "jira-server" | "github" | "gitlab";
/** `<plugin>/<id>` for a service that a plugin adds. */
export type Kind = BuiltinKind | `${string}/${string}`;
export interface Setting { key: string; title: string; type: "text" | "number" | "boolean" | "choice" | "secret"; choices?: string[]; default?: string | number | boolean; required?: boolean; description?: string }
export interface AddedKind { kind: `${string}/${string}`; title: string; settings: Setting[] }
export type Runtime = "shell" | "claude" | "codex" | "antigravity";
export type Place = "local" | "docker";
/** `token`: it can be used. `saved`: names of the stored secrets of a plugin. `tracks`: it has issues. */
export interface Connection { id: string; kind: Kind; name: string; baseUrl: string; place?: string; email?: string;
    settings?: Record<string,string | number | boolean>; token: boolean; saved?: string[]; common?: string[]; tracks: boolean }
export interface Watch { id: string; connection: string; query: string; everySeconds: number; enabled: boolean; autoStart: boolean; status?: {at: number; count?: number; complete?: boolean; error?: string; nextAt?: number} }
export interface RepositoryRule { repository: string; mode: "shared" | "fork"; bases: {cycle?: string; branch: string}[] }
export interface Solution { id: string; name: string; match: string[]; project: string; repositories: RepositoryRule[]; runtime?: Runtime; profile?: string; environment?: Place; prompt?: string }
export interface Fields { solutionField: string; cycleField: string }
export interface Mapping extends Fields { fields?: (Fields & {connection: string})[]; runtime: Runtime; profile: string; environment: Place; prompt: string; solutions: Solution[] }
export interface Plan { solution: string; project: string; repositories: {repository: string; mode: "shared" | "fork"; base?: string}[]; runtime: Runtime; profile: string; environment: Place }
export type Decision = {state: "ready"; plan: Plan; prompt?: string; explanation: string[]} | {state: "waiting"; problem: string; about: string; explanation: string[]};
/** `record`: the ID of its record when the list was read. */
/** `elsewhere`: 홈 works on it. */
export interface Issue { elsewhere?: Elsewhere; record?: string; key: string; title: string; url: string; status: string; fields: Record<string,string[]>; decision: Decision }
export interface Elsewhere { session?: {project: string; session: string} }
export interface Found { issues: Issue[]; complete: boolean }
export interface IssueRecord { id: string; connection: string; key: string; title?: string; origin: "manual" | "auto"; watch?: string; state: "waiting" | "starting" | "started" | "failed" | "dismissed" | "left"; at: number;
    reason?: "mapping" | "copy" | "trust" | "limit" | "account" | "environment" | "service" | "unconfirmed"; checkouts?: {repository: string; checkout: string; branch?: string; base?: string}[]; bases?: {base: string; choices: string[]; repository?: string}; onlyNew?: boolean; url?: string; text?: string; until?: number; plan?: Plan; session?: string; main?: "running" | "completed" | "ended" }
export interface State { connections: Connection[]; kinds: AddedKind[]; watches: Watch[]; limit: number; mapping: Mapping; revision: number; records: IssueRecord[] }
export interface Project { id: string; name: string; loose?: true; checkouts?: {id: string; path: string}[] }
export interface Repositories { fork: boolean; repositories: {id: string; name: string; checkouts: string[]}[] }
export interface MergeRequest { id: string; url: string; state: "open" | "merged" | "closed"; source: string; target: string }
export interface Linked { checkout: string; repository?: string; source?: string; target?: string; connection?: string; service?: string; kind?: Kind; note?: string; requests?: MergeRequest[] }

export const fieldsOf = (mapping: Mapping, connection: string): Fields => {
    const {solutionField,cycleField} = mapping.fields?.find(f => f.connection === connection) ?? mapping;
    return {solutionField,cycleField};
};
export const kindNames: Record<BuiltinKind,string> = {"jira-cloud":"Jira Cloud","jira-server":"Jira Server / Data Center",github:"GitHub",gitlab:"GitLab"};
export const isAdded = (kind: Kind): kind is AddedKind["kind"] => kind.includes("/");
export const kindName = (kind: Kind, added: AddedKind[]) => isAdded(kind) ? added.find(k => k.kind === kind)?.title ?? "꺼진 플러그인" : kindNames[kind];
export const queryHelp = (kind: Kind) => isAdded(kind) ? {label:"검색 조건",initial:""} : queries[kind];
const queries: Record<BuiltinKind,{label: string; initial: string}> = {
    "jira-cloud":{label:"JQL",initial:"assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC"},
    "jira-server":{label:"JQL",initial:"assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC"},
    github:{label:"GitHub 검색식",initial:"is:issue is:open assignee:@me"},
    gitlab:{label:"GitLab 조건",initial:"scope=assigned_to_me&state=opened"},
};
export function describe(r: IssueRecord): {text: string; tone: Tone} {
    if (r.state === "started" && r.main === "ended") return {text:"세션 끝남",tone:"off"};
    if (r.state === "started") return {text:r.main === "completed" ? "완료로 표시함" : "개발 중",tone:"good"};
    if (r.state === "starting") return r.reason === "unconfirmed" ? {text:"시작 확인 필요",tone:"wait"} : {text:"시작하는 중",tone:"off"};
    if (r.state === "failed") return {text:"시작 실패",tone:"bad"};
    if (r.state === "left") return {text:"대기 끝남",tone:"off"};
    if (r.state === "dismissed") return {text:"취소함",tone:"off"};
    return {text:{mapping:"매핑 필요",trust:"프로젝트 허용 대기",copy:"사본 선택 필요",environment:"준비 대기",limit:"자리 대기",account:"계정 대기",service:"이슈 서비스 대기",unconfirmed:"확인 대기"}[r.reason ?? "limit"],tone:"wait"};
}
/** A value that no longer exists stays visible instead of silently becoming the first one. */
export const withValue = (options: Option[], value: string) => options.some(o => o.value === value) ? options : [{value,label:"없어진 항목"},...options];

export type Tracker = Pick<Connection,"id" | "kind" | "name" | "token" | "tracks">;
export interface Trackers { connections: Tracker[]; watches: {connection: string; query: string; enabled: boolean}[] }

/** Connections whose issues can be read now. `locked`: without a token, or of a plugin that is turned off. */
export async function trackers(app: App, signal?: AbortSignal) {
    const {connections,watches} = await app.request<Trackers>("integrationState",{},signal);
    return {connections:connections.filter(c => c.token && c.tracks),locked:connections.filter(c => !c.token),watches:watches.filter(w => w.enabled)};
}
/** The issue widget exists only for users who connected a tracker. */
export const issuesConnected = (app: App, signal: AbortSignal) => trackers(app,signal).then(t => t.connections.length > 0,() => false);
