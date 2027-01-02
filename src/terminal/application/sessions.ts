import { Composer } from "../domain/composer.js";
import { ProgramStatus, reportAnswer, type ProgramState } from "../domain/program-status.js";
import { TerminalReplay } from "../domain/replay.js";
import { maxRunning, nobody, recovered, TerminalError, type SessionRecord, type SessionReferences } from "../domain/session.js";
import type { Command, Shell, TerminalHost, TerminalSize } from "../ports/host.js";

/** Without the archived ones, which stay until the user removes them. */
const maxRetained = 2 * maxRunning;
const maxTotal = 64;
/** Of all projects, also archived. The file that lists them holds 4096. */
const maxRecords = 2000;
/** Archived sessions whose output stays in memory. The records of the others stay without it, as after a restart. */
const maxOutputs = 64;
/** A holder that was silent for longer is taken for a closed window, unless it is known to be open. */
const silence = 20000;
/** A program can take Enter right after a pasted text for a part of it. */
const beforeEnter = 300;

interface StartRequest {
    project: string;
    client: string;
    size: TerminalSize;
    command: Command;
    refs: SessionReferences;
    label: string;
    id?: string;
    /** Repeating a request returns its first session instead of opening another. */
    requestId?: string;
}

interface Session {
    record: SessionRecord;
    owner: string;
    /** When the owner last asked for anything. */
    heard: number;
    lease: number;
    sequence: number;
    replay: TerminalReplay;
    status: ProgramStatus;
    composer: Composer;
    /** Something is being said to its program. What the user types meanwhile waits for the end of it. */
    waiting?: (() => void)[];
    /** What its program says now, and since when. Kept in memory only: it ends with the program. */
    program?: {state: ProgramState; since: number};
    /** When the user took it out of the archive. Its end can be long ago by then. Kept in memory only, like the output. */
    returnedAt?: number;
    /** An earlier owner held it. Output is kept in memory only, so it ended with that owner. */
    outputLost?: boolean;
    readers: Set<() => void>;
    shell?: Shell;
    ending?: Promise<void>;
}

function wake(s: Session) {
    for (const notify of s.readers) notify();
}
function describe(s: Session) {
    const {cleanup: _cleanup, started: _started, ...record} = s.record;
    return {...record, exited:record.state !== "running", ...(s.ending ? {ending:true} : {}), ...(s.shell && s.program ? {program:s.program} : {})};
}
function hear(s: Session, client: string, now: number) {
    if (s.owner === client) s.heard = now;
}
function writable(s: Session, client: string, lease?: number) {
    if (s.owner !== client) throw new TerminalError("not-owner","Claim terminal input first.");
    if (lease !== undefined && lease !== s.lease) throw new TerminalError("stale-lease","This input belongs to an earlier claim.");
}
/** A repeated start whose session is gone. Opening another one would do the same work twice. */
const alreadyEnded = () => new TerminalError("exited","This request already opened a session, which has ended or was removed. Start a new one instead.");
/** When it ended. A record of an earlier version does not tell, so its start stands in. */
const endOf = ({record}: Session) => record.endedAt ?? record.createdAt;
/** Since when it is one of the ended ones in the list. */
const listedSince = (s: Session) => Math.max(endOf(s),s.returnedAt ?? 0);
function active(s: Session) {
    if (!s.shell || s.ending) throw new TerminalError("exited","The shell has exited.");
    return s.shell;
}

/** Sessions of every project of one OS user. Each call names the project it may touch. */
export function terminalSessions(host: TerminalHost, earlier: SessionRecord[] = []) {
    const sessions = new Map<string,Session>();
    /** Sessions that were removed. They did exist. */
    const removed = new Set<string>();
    /** IDs of starts that somebody was told never happened. One that still arrives must not make that wrong. */
    const refused = new Set<string>();
    const closing = new Set<Promise<unknown>>();
    let disposed = false;

    for (const record of earlier) sessions.set(record.id,{record, owner:"", heard:0, lease:0, sequence:0,
        replay:new TerminalReplay(), status:new ProgramStatus(), composer:new Composer(), outputLost:true, readers:new Set()});

    function markEnded(record: SessionRecord, state: "exited" | "lost") {
        record.state = state;
        record.endedAt = host.now();
    }
    function follow(s: Session) {
        const {state} = s.status;
        if (state !== s.program?.state) s.program = state && {state,since:host.now()};
    }
    /** Before its session is removed. Repeating the request must not open another one, however late it comes. */
    function useUp({record}: Session) {
        if (record.requestId) host.requests.add(record.requestId);
    }
    function remove({record}: Session) {
        sessions.delete(record.id);
        removed.add(record.id);
    }
    /** Archived sessions have no other limit than the user, but the memory has one. */
    function forgetOutputs() {
        const kept = [...sessions.values()].filter(s => s.record.completed && !s.shell && !s.ending && !s.outputLost).sort((a,b) => endOf(b) - endOf(a));
        for (const s of kept.slice(maxOutputs)) {
            s.replay = new TerminalReplay();
            s.outputLost = true;
            wake(s);
        }
    }
    function get(project: string, id: string) {
        const session = sessions.get(id);
        // Do not reveal whether the ID exists in another project.
        if (!session || session.record.project !== project) throw new TerminalError("not-found","Refresh the terminal list.");
        return session;
    }
    /** Journaled as running until its end is confirmed. Afterwards it is like a session whose program ended by itself:
     *  its output and its conversation stay until the user removes it. */
    function end(s: Session): Promise<void> {
        if (s.ending) return s.ending;
        const work = s.shell ? s.shell.kill() : host.reclaim(s.record);
        const ending: Promise<void> = work.catch(() => false).then(confirmed => {
            closing.delete(ending);
            s.ending = undefined;
            s.shell = undefined;
            if (confirmed) markEnded(s.record,"exited");
            else s.record.state = "unknown";
            forgetOutputs();
            wake(s);
            host.changed();
            if (!confirmed) throw new TerminalError("unconfirmed","CCC could not confirm that this session ended. It stays in the list.");
        });
        s.ending = ending;
        closing.add(ending);
        ending.catch(() => undefined); // not every caller waits for the end
        wake(s);
        return ending;
    }
    /** A process without a terminal can end by itself. Containers cannot be judged from here. */
    function recheck(project: string) {
        for (const s of sessions.values()) if (s.record.project === project && s.record.state === "unknown" && !s.record.cleanup) {
            const now = recovered(s.record,host.survivor(s.record),host.now());
            if (now.state === "unknown") continue;
            s.record = now;
            host.changed();
        }
    }
    async function pause(s: Session, milliseconds: number) {
        if (s.readers.size >= 32) throw new TerminalError("limit","Too many readers.");
        await new Promise<void>(resolve => {
            const notify = () => {
                cancel();
                s.readers.delete(notify);
                resolve();
            };
            const cancel = host.timeout(notify, milliseconds);
            s.readers.add(notify);
        });
    }
    /** Every input of an earlier claim is refused from now on, also one that is still on its way. */
    function take(s: Session, client: string) {
        s.heard = host.now();
        s.owner = client;
        s.lease++;
        s.sequence = 0;
        wake(s);
        return {lease:s.lease};
    }
    return {
        list: (project: string) => { recheck(project); return {sessions: [...sessions.values()].filter(s => s.record.project === project).map(describe)}; },
        records: () => Array.from(sessions.values(), s => s.record),
        /** Keeps the owner alive: running shells and shells that are still being ended. */
        busy: () => closing.size > 0 || [...sessions.values()].some(s => s.shell),
        size: () => sessions.size,
        start(request: StartRequest) {
            if (disposed) throw new TerminalError("closing","The server is closing.");
            if (request.id && refused.has(request.id)) throw new TerminalError("conflict","CCC has already reported that this start did not happen.");
            const {project, client, size, command, refs} = request;
            const meaning = (r: Pick<SessionRecord,"project" | "refs" | "cwd">) => JSON.stringify([r.project,r.cwd,r.refs.cwdRef,r.refs.environment,
                r.refs.profile,r.refs.runtime,r.refs.parent,r.refs.folder]);
            const repeated = request.requestId && [...sessions.values()].find(s => s.record.requestId === request.requestId);
            if (repeated) {
                if (meaning(repeated.record) !== meaning({project,refs,cwd:command.cwd})) throw new TerminalError("conflict","This request ID already started a different session.");
                return describe(repeated);
            }
            if (request.requestId && host.requests.has(request.requestId)) throw alreadyEnded();
            if (request.id && sessions.has(request.id)) throw new TerminalError("conflict","The session already exists.");
            recheck(project);
            const all = [...sessions.values()];
            const own = all.filter(s => s.record.project === project && s.record.mode === command.mode);
            if (own.filter(s => s.shell).length >= maxRunning || all.filter(s => s.shell).length >= maxTotal)
                throw new TerminalError("limit","Stop an open terminal first.");
            // A process that may still run stays listed until the user ends it, and an archived session until the user removes it.
            const longestEnded = (list: Session[]) => list.filter(s => !s.shell && s.record.state !== "unknown" && !s.record.completed)
                // Of two that ended at the same time the lost one stays, because it may be about to open again.
                .sort((a,b) => listedSince(a) - listedSince(b) || Number(a.record.state === "lost") - Number(b.record.state === "lost"))[0];
            const isFull = own.filter(s => !s.record.completed).length >= maxRetained, tooMany = all.length >= maxRecords;
            const evicted = isFull ? longestEnded(own) : tooMany ? longestEnded(all) : undefined;
            if ((isFull || tooMany) && !evicted) throw new TerminalError("history-full","Remove unconfirmed or archived sessions first. CCC keeps "
                + (isFull ? maxRetained + " per project that are not archived." : maxRecords + " in total."));
            const numbers = own.map(s => Number(s.record.title.split(" ").pop())).filter(n => n > 0);
            const s: Session = {owner:client === nobody ? "" : client, heard:host.now(), lease:1, sequence:0, replay:new TerminalReplay(size,at => host.screen(at,command.mode === "pipe")), status:new ProgramStatus(), composer:new Composer(), readers:new Set(),
                record:{id:request.id ?? host.id(), project, title:request.label + " " + (Math.max(0,...numbers) + 1), mode:command.mode, refs,
                    cwd:command.cwd, cols:size.cols, rows:size.rows, pid:0, createdAt:host.now(), state:"running", completed:false,
                    ...(request.requestId ? {requestId:request.requestId} : {}), ...(command.cleanup ? {cleanup:command.cleanup} : {})}};
            if (evicted) useUp(evicted);
            const shell = host.open(command, size, chunk => {
                const full = s.replay.append(chunk);
                const {asked} = s.status.read(chunk), {shell} = s;
                follow(s);
                wake(s);
                if (asked && !s.ending) shell?.write(reportAnswer);
                if (!full || !shell || s.ending) return;
                shell.pause();
                void full.then(() => shell.resume());
            }, code => {
                s.replay.close();
                // Its cleanup may still be running. The end is reported once. The code would only tell that the user ended it.
                // Windows tells the end of the process a moment after its console was closed.
                if (s.ending || s.record.state === "exited") return;
                if (code !== undefined && s.record.state === "running") s.record.exitCode = code;
                s.shell = undefined;
                // Ending the owner is not the user ending the session.
                markEnded(s.record,disposed ? "lost" : "exited");
                forgetOutputs();
                wake(s);
                if (sessions.get(s.record.id) === s) host.changed();
            });
            s.shell = shell;
            s.record.pid = shell.pid;
            if (typeof shell.started === "string") s.record.started = shell.started;
            else void shell.started?.then(started => {
                if (!started || s.record.pid !== shell.pid) return;
                s.record.started = started;
                host.changed();
            });
            if (evicted) remove(evicted);
            sessions.set(s.record.id,s);
            host.changed();
            return describe(s);
        },
        /** What became of a start. A start is one step here, so it has happened or it never will. */
        opened(project: string, id: string): {opened: boolean; session?: TerminalSummary} {
            if (sessions.has(id)) return {opened:true,session:describe(get(project,id))};
            if (removed.has(id)) return {opened:true};
            refused.add(id);
            return {opened:false};
        },
        async read(project: string, id: string, after: number, client: string, wait = 250) {
            const s = get(project,id);
            hear(s,client,host.now());
            let snapshot = s.replay.read(after);
            if (s.shell && !snapshot.gap && !snapshot.data && snapshot.caughtUp) {
                await pause(s,wait);
                hear(s,client,host.now());
                snapshot = s.replay.read(after);
            }
            const {data, cursor, gap, missing, sizes, end, caughtUp} = snapshot, picture = await snapshot.picture;
            const owner = s.owner === client;
            return {data, cursor, gap:gap || s.outputLost === true, ...(missing ? {missing} : {}), ...(picture ? {picture} : {}), sizes, end, ...(host.console !== undefined && s.record.mode !== "pipe" ? {console:host.console} : {}), owner, exited:!s.shell && caughtUp, state:s.record.state,
                cols:s.record.cols, rows:s.record.rows, ...(owner ? {lease:s.lease, sequence:s.sequence} : {})};
        },
        /** Resolves when the process ends or the wait elapses, without reading output. */
        async settled(project: string, id: string, wait: number) {
            const s = get(project,id);
            let elapsed = false;
            const cancel = host.timeout(() => { elapsed = true; wake(s); }, wait);
            try { while ((s.shell || s.ending) && !elapsed) await pause(s,wait); }
            finally { cancel(); }
            return {state:s.record.state, ...(s.record.exitCode === undefined ? {} : {exitCode:s.record.exitCode})};
        },
        /** `open`: a window asks by itself and names the windows it knows to be open. It gets the input only if the holder is gone. */
        claim(project: string, id: string, client: string, open?: string[]) {
            const s = get(project,id);
            const held = s.owner !== "" && s.owner !== client && (open?.includes(s.owner) || host.now() - s.heard < silence);
            if (open && held) throw new TerminalError("not-owner","Another window holds the input.");
            return take(s,client);
        },
        /** A window got no answer to its input. Tells whether that has arrived, and makes sure that it no longer can.
         *  Empty if the claim of that input is not the current one: nobody knows it any more, and nothing is taken from anyone. */
        fence(project: string, id: string, client: string, lease: number, sequence: number): {lease?: number; arrived?: boolean} {
            const s = get(project,id);
            if (s.owner !== client || s.lease !== lease) return {};
            const arrived = s.sequence >= sequence;
            return {...take(s,client),arrived};
        },
        input(project: string, id: string, client: string, data: string, lease?: number, sequence?: number, bytes?: boolean) {
            const s = get(project,id);
            writable(s,client,lease);
            hear(s,client,host.now());
            const shell = active(s);
            if (sequence !== undefined) {
                // A retry of something already written is acknowledged, never typed twice.
                if (sequence <= s.sequence) return {duplicate:true};
                if (sequence !== s.sequence + 1) throw new TerminalError("input-order","Earlier input has not arrived.");
                s.sequence = sequence;
            }
            if (!bytes) s.composer.read(data,host.now());
            if (s.waiting) s.waiting.push(() => s.shell?.write(data,bytes)); else shell.write(data,bytes);
            return {};
        },
        /** Says something to the program as if the user had typed it, whoever has the input: at once and whole, so that nothing the user types comes between.
         *  `since`: when its last turn began, or when the user last answered it. Not free: the user has begun to write or choose something there after that, so nothing was typed. Without a text it only looks. */
        async say(project: string, id: string, text: string | undefined, since: number): Promise<{free: boolean}> {
            const s = get(project,id), shell = active(s);
            // Remembered, because a later server may not know that time any more.
            if (s.composer.at < since) s.composer.clear();
            if (s.waiting || s.composer.holds) return {free:false};
            if (text === undefined) return {free:true};
            s.composer.clear();
            const waiting: (() => void)[] = s.waiting = [];
            // Without the marks every line would be sent by itself.
            shell.write(s.status.pastes ? "\x1b[200~" + text + "\x1b[201~" : text);
            await new Promise<void>(done => { host.timeout(done,beforeEnter); });
            s.shell?.write("\r");
            s.waiting = undefined;
            for (const write of waiting) write();
            return {free:true};
        },
        /** The key with which the user ends a turn, whoever has the input. */
        interrupt(project: string, id: string) { active(get(project,id)).write("\x03"); return {}; },
        resize(project: string, id: string, client: string, size: TerminalSize, lease?: number) {
            const s = get(project,id);
            writable(s,client,lease);
            hear(s,client,host.now());
            active(s).resize(size.cols,size.rows);
            s.replay.resize(size);
            if (s.record.cols === size.cols && s.record.rows === size.rows) return;
            s.record.cols = size.cols;
            s.record.rows = size.rows;
            host.changed();
        },
        /** Ends the process and keeps the session. Never touches files or children. */
        async stop(project: string, id: string, client: string, lease?: number) {
            const s = get(project,id);
            writable(s,client,lease);
            if (s.shell || s.ending || s.record.state === "unknown") await end(s);
        },
        /** Removes an ended session with its output, or the record of one that CCC can neither reach nor end. Ends nothing. */
        forget(project: string, id: string) {
            const s = get(project,id);
            if (s.shell || s.ending) throw new TerminalError("invalid","End this session first.");
            useUp(s);
            remove(s);
            wake(s);
            host.changed();
        },
        /** The user looked at it, so how its program ended is no longer news. */
        seen(project: string, id: string) {
            const s = get(project,id);
            s.status.seen();
            follow(s);
        },
        /** The user's judgement about the work. Independent of the process. */
        complete(project: string, id: string, completed: boolean) {
            const s = get(project,id);
            if (s.record.completed && !completed) s.returnedAt = host.now();
            s.record.completed = completed;
            forgetOutputs();
            host.changed();
            return describe(s);
        },
        async dispose() {
            disposed = true;
            // Keep the records: they show later that these sessions did not survive.
            for (const s of sessions.values()) {
                if (s.shell && !s.ending) closing.add(s.shell.kill().catch(() => false).then(confirmed => {
                    if (confirmed) markEnded(s.record,"lost");
                    else s.record.state = "unknown";
                }));
            }
            await Promise.allSettled(closing);
        },
    };
}
export type TerminalSessions = ReturnType<typeof terminalSessions>;
export type TerminalSummary = ReturnType<typeof describe>;
