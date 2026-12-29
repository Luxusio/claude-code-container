import type { Connection } from "./connection";
import { RequestError, type Scope } from "./contract";
import type { Events } from "./events";
import { continued } from "./drafts";
import { treeRows } from "./tree";
import type { Helper } from "../sessions/parts/state";
import type { ShownActivity } from "../../src/agent/domain/index.js";
import type { Origin } from "../../src/terminal/domain/index.js";

export interface Checkout { id: string; path: string; state: "ready" | "missing" | "replaced" | /** Its drive does not answer. */ "away"; /** Another working tree of the repository in this folder. */ origin?: string; branch?: string }
export interface Project { id: string; name: string; archived: boolean; /** Made for a session without a project. */ loose?: true; /** Automations may work in it. */ trusted?: true; checkouts: Checkout[] }
export interface Session {
    id: string;
    project: string;
    source: "ccc" | "external";
    /** The user's name, else the one from the first prompt, else what the session was started with. */
    title: string;
    /** Tool and number, for example `Claude 2`. */
    label?: string;
    /** What the agent said it does. Missing: it said nothing. */
    activity?: {state: ShownActivity; since: number};
    mode?: "pty" | "pipe";
    state: "running" | "exited" | "lost" | "unknown";
    exitCode?: number;
    completed?: boolean;
    /** When the user closed it. Its program goes on for a short time after that. */
    closed?: number;
    /** The session of before a restart that this one goes on with. */
    restored?: string;
    /** Ended, and CCC can continue its conversation in a new session. */
    resumable?: boolean;
    /** Ended, and this later session has taken up its conversation. */
    goesOnIn?: string;
    createdAt?: number;
    parent?: string;
    /** Who asked for it. Missing for sessions of an earlier version. */
    origin?: Origin;
    /** The session whose conversation the user copied into this one. */
    forkOf?: string;
    /** Whether the user can copy its conversation. Missing: it has none, or an agent started it. */
    fork?: "ready" | "unknown" | "unsupported";
    /** An agent started it, and the user wants it on the left. */
    pinned?: boolean;
    /** Agents inside its program. */
    subagents?: Helper[];
    refs: {runtime: string; environment?: string; profile?: string; cwdRef?: string; checkouts?: string[]; folder?: string; parent?: string; origin?: Origin; forkOf?: string};
    agent?: {phase: string; job?: boolean; queued: number; lost: number};
}
export type View = {page: string} | {project: string; session?: string};
export interface Options { profiles: {id: string; name: string}[]; defaultTool: string; /** Tools that a session on this computer would not find. */ missing: string[]; refreshSeconds: number; /** Of the computer where CCC runs. The page may be open on another one. */ platform?: string }

/** The home that the user looks at on this device, kept so that the first drawing is right. `web/home/homes.ts` decides it.
 *  `elsewhere`: projects that belong to other homes only. */
export interface Home { id?: string; title?: string; elsewhere: string[] }

/** A damaged link opens the first page. */
export function parse(hash: string): View {
    let parts: string[] = [];
    try { parts = hash.replace(/^#/,"").split("/").map(decodeURIComponent); } catch { /* cut inside a character */ }
    const [kind,a,b] = parts;
    return kind === "p" && a ? {project:a,...(b ? {session:b} : {})} : {page:kind === "v" && a ? a : "home"};
}
const format = (view: View) => "page" in view ? "#v/" + encodeURIComponent(view.page) : "#p/" + view.project + (view.session ? "/" + view.session : "");

/** An answer that never comes must not keep the page from asking again. */
const readLimitMs = 60_000;

/** Projects, sessions and what the user looks at. Panels keep everything else themselves. */
export function createStore(connection: Connection, events: Events, failed: (error: unknown) => void) {
    const listeners = new Set<() => void>();
    const sessions = new Map<string,Session[]>();
    const loading = new Map<string,{again: boolean; task: Promise<void>}>();
    /** What the last attempt to read the sessions of a project, or under "" the projects, came to. */
    const reads = new Map<string,"read" | "failed">();
    /** What has been read at least once. A later attempt that fails takes nothing of that away. */
    const known = new Set<string>();
    /** What was made here since a list was asked for. Its answer can be older and does not name them yet. */
    const newProjects = new Map<string,Project>(), newSessions = new Map<string,Map<string,Session>>();
    let home: Home = {elsewhere:[]};
    try { home = {...home,...JSON.parse(localStorage.getItem("ccc-home") ?? "{}")}; } catch { /* no storage */ }
    let projects: Project[] = [], view = parse(location.hash), loaded = false, last = "", visits = 0;
    let options: Options = {profiles:[{id:"default",name:"default"}],defaultTool:"claude",missing:[],refreshSeconds:10};

    /** Nobody has said yet what to look at. This is not the same as 홈, although both have its view. */
    const isFresh = () => location.hash.length < 2;
    function changed() {
        const now = JSON.stringify([isFresh(),projects,[...sessions],[...reads],view,loaded,visits,home,options]);
        if (now === last) return;
        last = now;
        for (const listener of [...listeners]) listener();
    }
    /** One request per subject at a time. A change during a request is read once more afterwards. */
    function once(key: string, read: () => Promise<void>): Promise<void> {
        const current = loading.get(key);
        if (current) { current.again = true; return current.task; }
        const entry = {again:false,task:Promise.resolve()};
        entry.task = (async () => {
            try {
                do {
                    entry.again = false;
                    await read();
                    reads.set(key,"read");
                    known.add(key);
                } while (entry.again);
            } catch (error) {
                reads.set(key,"failed");
                // The lists say themselves that they are read again.
                if (!(error instanceof RequestError && error.code === "aborted")) failed(error);
            }
            finally {
                loading.delete(key);
                changed();
            }
        })();
        loading.set(key,entry);
        return entry.task;
    }
    /** A notice, a saved link or going back can name a session that was opened again under a new ID since. */
    function followed(to: View): View {
        if (!("project" in to) || to.session === undefined) return to;
        const own = sessions.get(to.project) ?? [], next = own.some(s => s.id === to.session) ? undefined : own.find(s => s.restored === to.session);
        return next ? {project:to.project,session:next.id} : to;
    }
    function mergeProject(base: Project, incoming: Project): Project {
        const byId = new Map(base.checkouts.map(c => [c.id,c]));
        return {
            ...incoming,
            checkouts:incoming.checkouts.map(c => {
                const prev = byId.get(c.id);
                return prev ? {
                    ...c,
                    ...(c.origin === undefined && prev.origin !== undefined ? {origin:prev.origin} : {}),
                    ...(c.branch === undefined && prev.branch !== undefined ? {branch:prev.branch} : {}),
                } : c;
            }),
        };
    }
    const loadSessions = (project: string) => once(project,async () => {
        newSessions.delete(project);
        const answer = await connection.request<{sessions: Session[]}>("sessionList",{project},AbortSignal.timeout(readLimitMs));
        const added = newSessions.get(project);
        const merged = answer.sessions.map(o => {
            const newer = added?.get(o.id);
            return newer && o.source !== "ccc" ? newer : o;
        });
        const extra = [...added?.values() ?? []].filter(s => !answer.sessions.some(o => o.id === s.id));
        sessions.set(project,[...merged,...extra]);
        for (const s of answer.sessions) if (s.restored !== undefined) continued(s.restored,s.id);
        // The session that the user looks at was opened again under a new ID.
        // Nobody chose this, so it is no visit.
        const next = followed(view);
        if (next !== view) { view = next; history.replaceState(null,"",format(view)); }
    });
    /** Whether its sessions are read with every poll. */
    const polled = (id: string) => projects.some(p => p.id === id && (!p.archived || "project" in view && view.project === id));
    const loadProjects = () => once("",async () => {
        newProjects.clear();
        const read: Project[] = (await connection.request("projectList",{archived:true},AbortSignal.timeout(readLimitMs))).projects;
        const added = newProjects;
        projects = [
            ...read.map(p => added.has(p.id) ? mergeProject(p,added.get(p.id)!) : p),
            ...[...added.values()].filter(p => !read.some(o => o.id === p.id)),
        ];
        for (const id of sessions.keys()) if (!projects.some(p => p.id === id)) sessions.delete(id);
        // Nobody reads these again, so nothing would take the failure back.
        for (const [id,came] of reads) if (id && came === "failed" && !polled(id)) reads.delete(id);
        changed();
    });
    /** The sessions can take longer, for example while the terminal owner does not answer. New projects appear meanwhile. */
    async function load() {
        await loadProjects();
        if (reads.get("") === "failed") return;
        await Promise.all(projects.filter(p => polled(p.id)).map(p => loadSessions(p.id)));
        loaded = true;
        changed();
    }
    events.on(["session.*","project.*","message.*","delegate.*","agent.*"],(list,gap) => {
        if (gap || list.some(e => e.type.startsWith("project."))) return void load();
        for (const id of new Set(list.map(e => e.project))) if (id && polled(id)) void loadSessions(id);
    });
    /** Ensures sessions are fetched when navigating directly (e.g. Back/Forward or link) to an archived project whose sessions were not polled. */
    let ensuring = false;
    function ensureSessions() {
        if (ensuring) return;
        ensuring = true;
        queueMicrotask(() => {
            ensuring = false;
            if (!("project" in view) || !connection.online()) return;
            const id = view.project;
            if (!projects.some(p => p.id === id) || reads.has(id) || loading.has(id) || reads.get("") === "failed") return;
            void loadSessions(id);
        });
    }
    // Going back can also bring the path of an earlier server, which the connection corrects. No `hashchange` follows that.
    // Both events come for one step.
    for (const moved of ["hashchange","popstate"]) window.addEventListener(moved,() => {
        const asked = parse(location.hash), next = followed(asked);
        if (next !== asked) history.replaceState(null,"",format(next));
        if (format(next) !== format(view)) visits++;
        view = next;
        ensureSessions();
        changed();
    });
    let timer = 0;
    function poll() {
        clearTimeout(timer);
        // Sessions opened in another terminal report no event to this server.
        timer = window.setTimeout(() => { if (!document.hidden && connection.online()) void load(); poll(); },options.refreshSeconds * 1000);
    }
    poll();
    return {
        on(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
        load, loadSessions,
        async loadOptions() { options = await connection.request("pageOptions"); poll(); changed(); return options; },
        options: () => options,
        home: () => home,
        setHome(next: Home) {
            home = next;
            try { localStorage.setItem("ccc-home",JSON.stringify(next)); } catch { /* no storage */ }
            changed();
        },
        ready: () => loaded,
        view: () => view,
        isFresh,
        /** Counts choices of the user. Choosing the same session again moves the focus there. */
        visits: () => visits,
        projects: () => projects,
        project: (id?: string) => projects.find(p => p.id === id),
        sessions: (project: string) => sessions.get(project) ?? [],
        session: (project?: string, id?: string) => project && id ? sessions.get(project)?.find(s => s.id === id) : undefined,
        /** Whether an empty place in the lists means anything. Without a project it is about the projects. */
        listed: (project = ""): "loading" | "read" | "failed" => reads.get(project) ?? (reads.get("") === "failed" ? "failed" : "loading"),
        /** Whether the lists tell anything, however the last attempt to read them went. */
        known: (project = "") => known.has(project),
        /** Whether anything could not be read at the last attempt. */
        failing: () => [...reads.values()].includes("failed"),
        rows: (project: string) => treeRows(sessions.get(project) ?? []),
        /** What a panel of the current view works on. */
        scope(): Scope {
            if ("page" in view) return {};
            const {project,session} = view, refs = sessions.get(project)?.find(s => s.id === session)?.refs;
            const checkout = refs?.cwdRef ?? projects.find(p => p.id === project)?.checkouts[0]?.id;
            return {project,...(checkout ? {checkout} : {}),...(session ? {session} : {})};
        },
        /** `instead`: nobody chose this. It takes the place of the address that led here, so that going back does not come here again. */
        show(next: View, instead = false, state: unknown = null) {
            visits++;
            view = followed(next);
            // The address is what counts: after it changes, the event for that comes only later.
            // Going back to an empty one would only choose a place again.
            if (instead || isFresh()) history.replaceState(state,"",format(view));
            else if (format(parse(location.hash)) !== format(view)) history.pushState(state,"",format(view));
            ensureSessions();
            changed();
        },
        /** A project that the server has just made, so that work in it does not wait for the list. */
        put(project: Project) {
            const existing = projects.find(p => p.id === project.id);
            const merged = existing ? mergeProject(existing,project) : project;
            newProjects.set(project.id,merged);
            projects = existing ? projects.map(p => p.id === project.id ? merged : p) : [...projects,merged];
            changed();
        },
        add(session: Session) {
            // It may have been listed before its terminal was there.
            const own: Session = {...session,source:"ccc",parent:session.refs.parent,origin:session.refs.origin,forkOf:session.refs.forkOf};
            const current = sessions.get(session.project) ?? [];
            const existing = current.find(s => s.id === own.id && s.source === "ccc");
            const kept = existing ?? own;
            if (!newSessions.has(session.project)) newSessions.set(session.project,new Map());
            newSessions.get(session.project)!.set(own.id,kept);
            if (!existing) sessions.set(session.project,[...current.filter(s => s.id !== own.id),own]);
            changed();
        },
    };
}
export type Store = ReturnType<typeof createStore>;
