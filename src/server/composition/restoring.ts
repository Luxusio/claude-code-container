import { setTimeout as pause } from "node:timers/promises";
import { ProjectError } from "../../project/domain/registry.js";
import { bootedAt } from "../../system/adapters/booted.js";
import type { RestoredSessions } from "../adapters/closed.js";
import type { SessionNames } from "../adapters/names.js";
import type { Sessions, StartSession } from "./sessions.js";
import { TerminalError } from "../../terminal/domain/session.js";

/** `first`: no server of this version was here before. */
interface Found { booted: number; unread: ReadonlySet<string>; first?: boolean }
type Listed = Extract<Awaited<ReturnType<Sessions["list"]>>["sessions"][number],{source: "ccc"}>;
interface Ports {
    projects(): string[];
    sessions: Pick<Sessions,"list" | "start" | "remove">;
    restored: RestoredSessions;
    names?: Pick<SessionNames,"expect" | "pin">;
    enabled(): boolean;
    /** From now on a lost session is a fault, except in the projects that could not be read: the next server tries those again. */
    finished?(found: Found): void;
    /** Hears of each lost session that another one goes on with, so nobody has to look after it. */
    goesOn?(session: string): void;
    /** Whether this server ends. */
    closing(): boolean;
    report(error: unknown): void;
    now?(): number;
    /** When the computer started. */
    booted?(): Promise<number>;
    /** Until the next look whether a full disk has room again. */
    roomMs?: number;
    /** Whether the disk takes a file. What the agents or the terminals say when they fail for a full disk does not always name it. */
    hasRoom?(): boolean;
}
const reported = ["claude","codex"];
/** A terminal of the user on this computer whose place is known, or whose CLI told its conversation. Work that an agent gave away
 *  is not repeated, and nothing is started in a container. */
const canReturn = (s: Listed) => s.state === "lost" && s.mode === "pty" && s.refs.environment === "local" && !s.completed && !s.closed && s.origin !== "agent"
    && (s.refs.runtime === "shell" || reported.includes(s.refs.runtime) && "resumable" in s && s.resumable === true);

/** The disk is full. That passes, so whatever failed for it is tried again. */
function isFull(error: unknown) {
    for (let e = error; e instanceof Error; e = e.cause) if (["ENOSPC","EDQUOT"].includes((e as NodeJS.ErrnoException).code ?? "")) return true;
    return false;
}

/** So long the next server still opens what this one could not read at its start. */
const waiting = 24 * 60 * 60000;

/** Notes what is lost while a server runs. In a project that could not be read at the start, what the first reading shows as lost was
 *  most likely lost before. It stays without a note for a day, so the next server tries it. Nobody expects it back later than that.
 *  Everything after that reading is a fault as elsewhere. */
export function lossesWhileRunning({sessions,restored,report,now = Date.now}: Pick<Ports,"restored" | "report" | "now"> & {sessions: Pick<Sessions,"list">}) {
    let running: Found | undefined;
    const before = new Map<string,{ids: ReadonlySet<string>; at: number}>();
    function settle(project: string, ids: Iterable<string>) {
        restored.note([...ids].map(id => ({id,project})),now());
        before.set(project,{ids:new Set(),at:now()});
    }
    return {
        /** Before that, a lost session is one that the start of this server may open again. */
        begin(found: Found) { running = found; },
        /** Every reading of a project calls it, also without a lost session. */
        lost(project: string, ids: string[]) {
            if (!running) return;
            if (running.unread.has(project) && !before.has(project)) {
                // As for the projects that the first start could read: nobody knows for how long these were lost.
                if (running.first) settle(project,ids);
                else before.set(project,{ids:new Set(ids),at:now()});
            }
            const known = before.get(project)?.ids, later = known ? ids.filter(id => !known.has(id)) : ids;
            if (later.length) restored.lost(project,later,now());
        },
        /** Now and then. Reads what could not be read yet, so that a later loss is not taken for an earlier one. */
        look() {
            if (!running) return;
            try {
                restored.stayed(now(),running.booted);
                for (const [project,{ids,at}] of before) if (ids.size && now() - at >= waiting) settle(project,ids);
            } catch (error) { report(error); }
            // The failure was reported at the start.
            for (const project of running.unread) if (!before.has(project)) void sessions.list(project).catch(() => undefined);
        },
    };
}

/** Opens again what ran when the computer, or the process that holds the terminals, stopped: a CLI with its conversation, a shell in its
 *  folder. Called once when a server starts, so a process that dies later repeats nothing. */
export async function restoreSessions({projects,sessions,restored,names,enabled,closing,report,finished,goesOn,now = Date.now,booted = bootedAt,roomMs = 5000,hasRoom = () => true}: Ports) {
    const started = await booted(), unread = new Set<string>(), over = (first = false) => finished?.({booted:started,unread,first});
    /** Those whose attempt had no room on the disk. */
    const owed = new Set<string>();
    let isShort = false;
    async function lostOf(project: string) {
        const own = (await sessions.list(project)).sessions, listed = new Set(own.map(s => s.id)), known = restored.settled(started);
        restored.prune(project,listed,now());
        return {listed,lost:own.filter((s): s is Listed => s.source === "ccc" && s.state === "lost" && (!known.has(s.id) || owed.has(s.id)))};
    }
    const note = (project: string, some: Listed[]) => restored.note(some.map(({id}) => ({id,project})),now());
    if (restored.fresh()) {
        // Without a record nobody can tell for how long an earlier version has shown them as lost. All at once, because the record itself
        // tells the next server that this version was here, also if there is nothing to note.
        const all: {id: string; project: string}[] = [];
        for (const project of projects()) try { all.push(...(await lostOf(project)).lost.map(({id}) => ({id,project}))); }
            catch (error) { unread.add(project); report(error); }
        restored.note(all,now());
        return over(true);
    }
    const wanted = enabled();
    /** Whether this server goes on. */
    async function openAgain(project: string) {
        const {listed,lost} = await lostOf(project);
        // The others get their one attempt below, each noted right before it. This server can end in between, and the next one goes on.
        note(project,wanted ? lost.filter(s => !canReturn(s)) : lost);
        if (!wanted) return true;
        const next = new Map(restored.followed(project));
        // Whoever started another one comes first.
        for (const s of lost.filter(canReturn).sort((a,b) => a.createdAt - b.createdAt)) {
            if (closing()) return false;
            note(project,[s]);
            const {refs} = s, others = refs.checkouts.filter(c => c !== refs.cwdRef), above = s.parent && (next.get(s.parent) ?? s.parent);
            try {
                const opened = await sessions.start({project,checkout:refs.cwdRef,...(others.length ? {checkouts:others} : {}),...(refs.folder ? {folder:refs.folder} : {}),
                    environment:"local",runtime:refs.runtime as StartSession["runtime"],profile:refs.profile,...(above && (listed.has(above) || next.has(s.parent!)) ? {parent:above} : {}),
                    ...(refs.runtime === "shell" ? {} : {resumeOf:s.id}),origin:s.origin ?? "user",cols:s.cols,rows:s.rows,
                    // The same for every attempt, so that a repeated one finds the first.
                    requestId:s.id});
                next.set(s.id,opened.id);
                restored.by(s.id,opened.id);
                if (refs.runtime === "shell") names?.expect(project,opened.id,s.id,true);
                if ("pinned" in s && s.pinned) names?.pin(project,opened.id,true);
                await sessions.remove({project,id:s.id});
                goesOn?.(s.id);
            } catch (error) {
                // This server ends, which can fail any step. The start has the ID of the session, so the next server finds it if it took place after all.
                if (closing() || error instanceof TerminalError && error.code === "closing") { restored.untried(s.id); return false; }
                if (isShort = isFull(error) || !hasRoom()) { owed.add(s.id); throw error; }
                // The page says so of the project, and the conversation goes on once the folder is connected.
                if (!(error instanceof ProjectError && (error.code === "folder-missing" || error.code === "folder-replaced"))) report(error);
                // Its drive may come back, and then the next server opens it.
                if (error instanceof ProjectError && error.code === "folder-away") {
                    restored.untried(s.id);
                    unread.add(project);
                }
            }
        }
        return true;
    }
    for (const project of projects()) for (let isTold = false;;) try {
        if (!await openAgain(project)) return;
        break;
    } catch (error) {
        if (!isTold) report(error);
        if (!isShort && !isFull(error)) { unread.add(project); break; }
        isTold = true;
        isShort = false;
        do {
            await pause(roomMs,undefined,{ref:false});
            if (closing()) return;
        } while (!hasRoom());
    }
    over();
}
