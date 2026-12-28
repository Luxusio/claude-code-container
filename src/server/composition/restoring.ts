import { bootedAt } from "../../system/adapters/booted.js";
import type { RestoredSessions } from "../adapters/closed.js";
import type { SessionNames } from "../adapters/names.js";
import type { Sessions, StartSession } from "./sessions.js";
import { TerminalError } from "../../terminal/domain/session.js";

type Listed = Extract<Awaited<ReturnType<Sessions["list"]>>["sessions"][number],{source: "ccc"}>;
interface Ports {
    projects(): string[];
    sessions: Pick<Sessions,"list" | "start" | "remove">;
    restored: RestoredSessions;
    names?: Pick<SessionNames,"expect" | "pin">;
    client: string;
    enabled(): boolean;
    /** From now on a lost session is a fault, except in the projects that could not be read: the next server tries those again. */
    finished?(found: {booted: number; unread: ReadonlySet<string>}): void;
    /** Whether this server ends. */
    closing(): boolean;
    report(error: unknown): void;
    now?(): number;
    /** When the computer started. */
    booted?(): Promise<number>;
}
const reported = ["claude","codex"];
/** A terminal of the user on this computer whose place is known, or whose CLI told its conversation. Work that an agent gave away
 *  is not repeated, and nothing is started in a container. */
const canReturn = (s: Listed) => s.state === "lost" && s.mode === "pty" && s.refs.environment === "local" && !s.completed && !s.closed && s.origin !== "agent"
    && (s.refs.runtime === "shell" || reported.includes(s.refs.runtime) && "resumable" in s && s.resumable === true);

/** Opens again what ran when the computer, or the process that holds the terminals, stopped: a CLI with its conversation, a shell in its
 *  folder. Called once when a server starts, so a process that dies later repeats nothing. */
export async function restoreSessions({projects,sessions,restored,names,client,enabled,closing,report,finished,now = Date.now,booted = bootedAt}: Ports) {
    const started = await booted(), unread = new Set<string>(), over = () => finished?.({booted:started,unread});
    async function lostOf(project: string) {
        const own = (await sessions.list(project)).sessions, listed = new Set(own.map(s => s.id)), known = restored.settled(started);
        restored.prune(project,listed,now());
        return {listed,lost:own.filter((s): s is Listed => s.source === "ccc" && s.state === "lost" && !known.has(s.id))};
    }
    const note = (project: string, some: Listed[]) => restored.note(some.map(({id}) => ({id,project})),now());
    if (restored.fresh()) {
        // Without a record nobody can tell for how long an earlier version has shown them as lost. All at once, because the record itself
        // tells the next server that this version was here, also if there is nothing to note.
        const all: {id: string; project: string}[] = [];
        for (const project of projects()) try { all.push(...(await lostOf(project)).lost.map(({id}) => ({id,project}))); }
            catch (error) { unread.add(project); report(error); }
        restored.note(all,now());
        return over();
    }
    const wanted = enabled();
    for (const project of projects()) try {
        const {listed,lost} = await lostOf(project);
        // The others get their one attempt below, each noted right before it. This server can end in between, and the next one goes on.
        note(project,wanted ? lost.filter(s => !canReturn(s)) : lost);
        if (!wanted) continue;
        const next = new Map(restored.followed(project));
        // Whoever started another one comes first.
        for (const s of lost.filter(canReturn).sort((a,b) => a.createdAt - b.createdAt)) {
            if (closing()) return;
            note(project,[s]);
            const {refs} = s, others = refs.checkouts.filter(c => c !== refs.cwdRef), above = s.parent && (next.get(s.parent) ?? s.parent);
            try {
                const opened = await sessions.start({project,checkout:refs.cwdRef,...(others.length ? {checkouts:others} : {}),...(refs.folder ? {folder:refs.folder} : {}),
                    environment:"local",runtime:refs.runtime as StartSession["runtime"],profile:refs.profile,...(above && (listed.has(above) || next.has(s.parent!)) ? {parent:above} : {}),
                    ...(refs.runtime === "shell" ? {} : {resumeOf:s.id}),origin:s.origin ?? "user",client,cols:s.cols,rows:s.rows,
                    // The same for every attempt, so that a repeated one finds the first.
                    requestId:s.id});
                next.set(s.id,opened.id);
                restored.by(s.id,opened.id);
                if (refs.runtime === "shell") names?.expect(project,opened.id,s.id,true);
                if ("pinned" in s && s.pinned) names?.pin(project,opened.id,true);
                await sessions.remove({project,id:s.id});
            } catch (error) {
                // This server ends, which can fail any step. The start has the ID of the session, so the next server finds it if it took place after all.
                if (closing() || error instanceof TerminalError && error.code === "closing") return restored.untried(s.id);
                report(error);
            }
        }
    } catch (error) { unread.add(project); report(error); }
    over();
}
