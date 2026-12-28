import { factsOf } from "../../agent/domain/index.js";
import type { FolderIdentity } from "../../project/domain/index.js";

/** Where new sessions run. Only a default: a running session keeps the environment it started with.
 *  `profile` is the one that Docker uses, also while the environment is another one, which uses none. */
export interface Choice { environment: string; profile: string }
/** What the user chose. `profile` is there only if the user picked one. It is for Docker, and stays while another environment is chosen. */
export interface Saved { environment: string; profile?: string }
/** A change of it. Without `profile` the picked one stays, `null` takes it back. */
export interface Wish { environment: string; profile?: string | null }
export interface Settings { standard: Saved; projects: Record<string,Saved> }
export const initialSettings = (): Settings => ({standard:{environment:"docker"},projects:{}});
/** Where new sessions of a project run, or of all projects. A profile that was left open is the one of all projects. */
export function usualChoice({standard,projects}: Settings, project?: string): Choice {
    const own = project === undefined ? undefined : projects[project], {environment} = own ?? standard;
    return {environment,profile:own?.profile ?? standard.profile ?? "default"};
}

/** Internal hand-over from the server to the `ccc` process of one agent: the ID of the container it joins. */
export const preparedContainerVariable = "CCC_PREPARED_CONTAINER";
/** For the `ccc` command of a session of the page: the program in the container that starts Codex so that CCC can add messages. */
export const linkedCodexVariable = "CCC_LINKED_CODEX";

/** One project folder with one profile. This pair is what a CCC container belongs to. */
export interface Place { project: string; checkout: string; profile: string; root: string; container: string;
    /** Recognises the folder after a move, whatever became of its connection. */
    identity?: FolderIdentity;
    /** The folder is gone or no longer connected. Its container can only be stopped. */
    left?: boolean;
}

/** A container that was not deleted with its folder. `used`: there is a folder again. `work`: it may hold the only copy of files of sessions.
 *  `failed`: nothing in it is lost, only Docker did not delete it. `unknown`: nobody can tell what became of it. */
export interface Undeleted { name: string; why: "used" | "runs" | "work" | "unverified" | "failed" | "unknown" }

export type Action = "prepare" | "stop" | "replace";
export type Phase = "waiting" | "checking" | "image" | "starting" | "setup" | "stopping" | "removing";
/** The latest operation of a container. Finished ones only explain what happened last. */
export interface Operation {
    id: string;
    container: string;
    project: string;
    checkout: string;
    profile: string;
    /** Finds the container again after its folder is gone. */
    root?: string;
    identity?: FolderIdentity;
    action: Action;
    state: "running" | "done" | "failed" | "unconfirmed";
    phase: Phase;
    at: number;
    updated: number;
    code?: string;
    message?: string;
    process?: {pid: number; startToken: string; commandHash: string; stable?: string};
}
/** What the separate process gets to do. `accepted` are the claims of the sessions that the user agreed to end. */
export interface Job { id: string; action: Action; root: string; profile: string; container: string; left?: boolean; expected?: string; accepted: string[] }

/** Why Docker cannot be used: not installed, not running, Podman was chosen instead, or one of the reasons in `engine-causes.ts`. */
export type EngineProblem = "engine-missing" | "engine-unavailable" | "engine-unsupported"
    | "engine-forbidden" | "engine-context-missing" | "engine-remote" | "engine-colima";

/** A CCC session that holds the container, whether it was opened in the page or in a terminal. */
export interface Claim { key: string; pid?: number; tool?: string; session?: string }
export interface Observation {
    state: "none" | "stopped" | "running" | "unavailable" | "unverified";
    /** Why the state is unavailable or unverified. A code, never engine output. For `unavailable` a start is refused with it. */
    reason?: string;
    id?: string;
    /** It runs, but the folder that is at the project's path today is not in it. The next preparation attaches that one. */
    empty?: true;
    outdated?: boolean;
    /** Processes inside can control the Docker of this computer. */
    socket?: boolean;
    /** The page prepared it, so it stays when its last session ends. CCC knows this from its own claims, also without an answer of Docker.
     *  Undefined with a state other than `none`: a claim is held whose owner cannot be read, and that may be the page's. */
    kept?: boolean;
    claims: Claim[];
}
/** The container may go on running without a session: CCC has no proof that it stands still or that nothing keeps it.
 *  Undefined: the look itself failed. */
export const mayRun = (seen?: Pick<Observation,"state" | "kept">) =>
    !seen || (seen.state !== "none" && seen.state !== "stopped" && seen.kept !== false);
export interface Files {
    total: number;
    /** There is also work of connected accounts. CCC moves it out of the container before a replacement, so it is not in `total`. */
    moved: boolean;
    /** The largest ones. */
    groups: {path: string; count: number}[];
}

export interface PageSession { id: string; title: string; runtime: string; pid?: number }
export interface Affected { key: string; /** What the process that stops or replaces the container compares. */ claims: string[]; session?: string; title?: string; tool?: string; from: "page" | "terminal"; conversation: "kept" | "lost" | "unknown" }

/** Whether the conversation can be opened again. Every CLI keeps its own in a folder of this computer. */
function conversation(tool: string | undefined): Affected["conversation"] {
    if (tool === undefined) return "unknown";
    // Everything else ends with its process.
    return tool === "opencode" || factsOf(tool) ? "kept" : "lost";
}

/** One row per session. The claim of a page shell names the session, that of an agent only its `ccc` process. */
export function affected(claims: Claim[], sessions: PageSession[]): Affected[] {
    const own = sessions.map(s => ({s,held:claims.filter(c => c.session === s.id || (s.pid !== undefined && c.pid === s.pid))}));
    const page = new Set(own.flatMap(({held}) => held));
    return [
        ...own.map(({s,held}): Affected => ({key:s.id,claims:held.map(c => c.key),session:s.id,title:s.title,tool:s.runtime,from:"page",
            conversation:conversation(s.runtime)})),
        ...claims.filter(c => !page.has(c)).map(({key,tool}): Affected => ({key,claims:[key],...(tool ? {tool} : {}),from:"terminal",
            conversation:conversation(tool)})),
    ];
}
/** Sessions the user has not seen. Ones that ended meanwhile do not matter. */
export const unseen = <T extends {key: string}>(current: T[], accepted: string[]) => current.filter(c => !accepted.includes(c.key));

/** Written again by every CCC start or by Docker itself. Listing them would hide the user's own files. */
const recreated = /^\/(usr\/local\/bin\/(docker|xclip|xsel|wl-copy|wl-paste|pbpaste|ccc-[^/]+)$|usr\/local\/lib\/ccc\/|opt\/ccc\/dist\/[^/]+\/server\.mjs$|usr\/sbin\/docker-init$|run\/ccc-|home\/ccc\/\.ccc-agy-|home\/ccc\/\.local\/state\/mise\/(tracked-configs\/|incomplete-installs$)|home\/ccc\/\.cache\/mise$)/;
/** CCC keeps the conversations and the home of a connected account in such a folder. */
const ofAccount = /^\/home\/ccc\/\.ccc-mac-/;
/** Groups the output of `docker diff`. Folders, mounted paths and `copied` files, which CCC writes again here, are not lost. */
export function changedFiles(output: string, mounts: string[], copied: string[] = [], shown = 12): Files {
    const paths = output.split("\n").filter(line => /^[AC] \//.test(line)).map(line => line.slice(2));
    const parents = new Set<string>();
    for (const path of [...paths,...mounts]) for (let end = path.lastIndexOf("/"); end > 0; end = path.lastIndexOf("/",end - 1)) {
        const parent = path.slice(0,end);
        if (parents.has(parent)) break;
        parents.add(parent);
    }
    const changed = paths.filter(path => !parents.has(path) && !recreated.test(path) && !copied.includes(path)
        && !mounts.some(m => path === m || path.startsWith(m + "/")));
    const files = changed.filter(path => !ofAccount.test(path));
    const groups = new Map<string,number>();
    for (const path of files) {
        const parts = path.split("/").slice(1,-1);
        const group = "/" + parts.slice(0,parts[0] === "home" ? 3 : 2).join("/");
        groups.set(group,(groups.get(group) ?? 0) + 1);
    }
    return {total:files.length,moved:files.length < changed.length,
        groups:[...groups].map(([path,count]) => ({path,count})).sort((a,b) => b.count - a.count || (a.path < b.path ? -1 : 1)).slice(0,shown)};
}

/** An agent wants a folder of the computer, and the user has not decided yet. */
export interface FolderRequest { id: string; project: string; session: string; path: string; reason: string; readonly: boolean; at: number }
/** Opens or closes one folder of the computer in the running containers of `root`. */
export interface FolderChange { root: string; path: string; open: boolean; readonly?: boolean }

export const active = (operation?: Operation) => operation?.state === "running";
const kept = 200;
/** Keeps one operation per container. Running ones are never dropped. */
export function record(operations: Operation[], next: Operation) {
    const at = operations.findIndex(o => o.container === next.container);
    if (at >= 0) operations.splice(at,1);
    operations.push(next);
    for (let i = 0; operations.length > kept && i < operations.length;) if (active(operations[i])) i++; else operations.splice(i,1);
}
