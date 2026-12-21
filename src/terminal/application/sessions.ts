import { TerminalReplay } from "../domain/replay.js";
import { recovered, TerminalError, type SessionRecord, type SessionReferences } from "../domain/session.js";
import type { Command, Shell, TerminalHost, TerminalSize } from "../ports/host.js";

const maxRunning = 8;
const maxRetained = 16;
const maxTotal = 64;

export interface StartRequest {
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
    lease: number;
    sequence: number;
    replay: TerminalReplay;
    readers: Set<() => void>;
    shell?: Shell;
}

function wake(s: Session) {
    for (const notify of s.readers) notify();
}
function describe(s: Session) {
    const {cleanup: _cleanup, started: _started, ...record} = s.record;
    return {...record, exited:record.state !== "running"};
}
function writable(s: Session, client: string, lease?: number) {
    if (s.owner !== client) throw new TerminalError("not-owner","Claim terminal input first.");
    if (lease !== undefined && lease !== s.lease) throw new TerminalError("stale-lease","This input belongs to an earlier claim.");
}
function active(s: Session) {
    if (!s.shell) throw new TerminalError("exited","The shell has exited.");
    return s.shell;
}

/** Sessions of every project of one OS user. Each call names the project it may touch. */
export function terminalSessions(host: TerminalHost, earlier: SessionRecord[] = []) {
    const sessions = new Map<string,Session>();
    const stopped = new Map<string,string>();
    const closing = new Set<Promise<unknown>>();
    let disposed = false;

    for (const record of earlier) sessions.set(record.id,{record, owner:"", lease:0, sequence:0,
        replay:new TerminalReplay(), readers:new Set()});

    function get(project: string, id: string) {
        const session = sessions.get(id);
        // Do not reveal whether the ID exists in another project.
        if (!session || session.record.project !== project) throw new TerminalError("not-found","Refresh the terminal list.");
        return session;
    }
    function remove(s: Session) {
        sessions.delete(s.record.id);
        const shell = s.shell;
        s.shell = undefined;
        if (s.record.state === "running") s.record.state = "exited";
        const ending = shell ? shell.kill() : s.record.state === "unknown" ? host.reclaim(s.record) : Promise.resolve(true);
        const settled = ending.catch(() => false).then(confirmed => {
            closing.delete(settled);
            if (confirmed) return;
            // Do not lose sight of something that may still run.
            s.record.state = "unknown";
            sessions.set(s.record.id,s);
            stopped.delete(s.record.id);
            host.changed();
            throw new TerminalError("unconfirmed","CCC could not confirm that this session ended. It stays in the list.");
        });
        closing.add(settled);
        settled.catch(() => undefined); // not every caller waits for the end
        wake(s);
        host.changed();
        return settled;
    }
    /** A process without a terminal can end by itself. Containers cannot be judged from here. */
    function recheck(project: string) {
        for (const s of sessions.values()) if (s.record.project === project && s.record.state === "unknown" && !s.record.cleanup) {
            const now = recovered(s.record,host.survivor(s.record));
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
    return {
        list: (project: string) => { recheck(project); return {sessions: [...sessions.values()].filter(s => s.record.project === project).map(describe)}; },
        records: () => Array.from(sessions.values(), s => s.record),
        /** Keeps the owner alive: running shells and shells that are still being ended. */
        busy: () => closing.size > 0 || [...sessions.values()].some(s => s.shell),
        size: () => sessions.size,
        start(request: StartRequest) {
            if (disposed) throw new TerminalError("closing","The server is closing.");
            const {project, client, size, command, refs} = request;
            const meaning = (r: Pick<SessionRecord,"project" | "refs" | "cwd">) => JSON.stringify([r.project,r.cwd,r.refs.cwdRef,r.refs.environment,
                r.refs.profile,r.refs.runtime,r.refs.parent,r.refs.folder]);
            const repeated = request.requestId && [...sessions.values()].find(s => s.record.requestId === request.requestId);
            if (repeated) {
                if (meaning(repeated.record) !== meaning({project,refs,cwd:command.cwd})) throw new TerminalError("conflict","This request ID already started a different session.");
                return describe(repeated);
            }
            if (request.id && sessions.has(request.id)) throw new TerminalError("conflict","The session already exists.");
            recheck(project);
            const all = [...sessions.values()];
            const own = all.filter(s => s.record.project === project && s.record.mode === command.mode);
            if (own.filter(s => s.shell).length >= maxRunning || all.filter(s => s.shell).length >= maxTotal)
                throw new TerminalError("limit","Stop an open terminal first.");
            // A process that may still run stays listed until the user ends it.
            const evicted = own.length >= maxRetained ? own.find(s => !s.shell && s.record.state !== "unknown") : undefined;
            if (own.length >= maxRetained && !evicted) throw new TerminalError("limit","Review the unconfirmed sessions first.");
            const numbers = own.map(s => Number(s.record.title.split(" ").pop())).filter(n => n > 0);
            const s: Session = {owner:client, lease:1, sequence:0, replay:new TerminalReplay(), readers:new Set(),
                record:{id:request.id ?? host.id(), project, title:request.label + " " + (Math.max(0,...numbers) + 1), mode:command.mode, refs,
                    cwd:command.cwd, cols:size.cols, rows:size.rows, pid:0, createdAt:host.now(), state:"running", completed:false,
                    ...(request.requestId ? {requestId:request.requestId} : {}), ...(command.cleanup ? {cleanup:command.cleanup} : {})}};
            const shell = host.open(command, size, chunk => {
                s.replay.append(chunk);
                wake(s);
            }, code => {
                s.shell = undefined;
                // Ending the owner is not the user ending the session.
                s.record.state = disposed ? "lost" : "exited";
                if (code !== undefined) s.record.exitCode = code;
                wake(s);
                if (sessions.get(s.record.id) === s) host.changed();
            });
            s.shell = shell;
            s.record.pid = shell.pid;
            if (shell.started) s.record.started = shell.started;
            if (evicted) void remove(evicted);
            sessions.set(s.record.id,s);
            host.changed();
            return describe(s);
        },
        async read(project: string, id: string, after: number, client: string, wait = 250) {
            const s = get(project,id);
            let snapshot = s.replay.read(after);
            if (s.shell && !snapshot.gap && !snapshot.data && snapshot.caughtUp) {
                await pause(s,wait);
                snapshot = s.replay.read(after);
            }
            const {data, cursor, gap, missing, caughtUp} = snapshot;
            const owner = s.owner === client;
            return {data, cursor, gap, ...(missing ? {missing} : {}), owner, exited:!s.shell && caughtUp, state:s.record.state,
                cols:s.record.cols, rows:s.record.rows, ...(owner ? {lease:s.lease, sequence:s.sequence} : {})};
        },
        /** Resolves when the process ends or the wait elapses, without reading output. */
        async settled(project: string, id: string, wait: number) {
            const s = get(project,id);
            let elapsed = false;
            const cancel = host.timeout(() => { elapsed = true; wake(s); }, wait);
            try { while (s.shell && !elapsed) await pause(s,wait); }
            finally { cancel(); }
            return {state:s.record.state, ...(s.record.exitCode === undefined ? {} : {exitCode:s.record.exitCode})};
        },
        claim(project: string, id: string, client: string) {
            const s = get(project,id);
            s.owner = client;
            s.lease++;
            s.sequence = 0;
            wake(s);
            return {lease:s.lease};
        },
        input(project: string, id: string, client: string, data: string, lease?: number, sequence?: number) {
            const s = get(project,id);
            writable(s,client,lease);
            const shell = active(s);
            if (sequence !== undefined) {
                // A retry of something already written is acknowledged, never typed twice.
                if (sequence <= s.sequence) return {duplicate:true};
                if (sequence !== s.sequence + 1) throw new TerminalError("input-order","Earlier input has not arrived.");
                s.sequence = sequence;
            }
            shell.write(data);
            return {};
        },
        resize(project: string, id: string, client: string, size: TerminalSize, lease?: number) {
            const s = get(project,id);
            writable(s,client,lease);
            active(s).resize(size.cols,size.rows);
            if (s.record.cols === size.cols && s.record.rows === size.rows) return;
            s.record.cols = size.cols;
            s.record.rows = size.rows;
            host.changed();
        },
        /** Ends the process and forgets the session. Never touches files or children. */
        stop(project: string, id: string, client: string, lease?: number) {
            if (!sessions.has(id) && stopped.get(id) === project + "\0" + client) return Promise.resolve();
            const s = get(project,id);
            writable(s,client,lease);
            stopped.set(id,project + "\0" + client);
            for (const old of stopped.keys()) {
                if (stopped.size <= 64) break;
                stopped.delete(old);
            }
            return remove(s);
        },
        /** The user's judgement about the work. Independent of the process. */
        complete(project: string, id: string, completed: boolean) {
            const s = get(project,id);
            s.record.completed = completed;
            host.changed();
            return describe(s);
        },
        async dispose() {
            disposed = true;
            // Keep the records: they show later that these sessions did not survive.
            for (const s of sessions.values()) {
                const ending = s.shell?.kill();
                if (ending) closing.add(ending.catch(() => undefined));
            }
            await Promise.allSettled(closing);
        },
    };
}
export type TerminalSessions = ReturnType<typeof terminalSessions>;
export type TerminalSummary = ReturnType<TerminalSessions["start"]>;
