import { admit, briefing, change, isOpen, mayChange, give, imagesOf, newTask, prune, shownState, TaskError, type Actor, type Change, type Look, type NewPiece, type NewStep, type Piece, type Shown, type Task } from "../domain/index.js";

export interface TaskStore { read(): Task[]; update<R>(change: (tasks: Task[]) => R): R }
interface Ports {
    /** One list for each project. */
    store(project: string): TaskStore;
    /** Undefined if the sessions cannot be read now. */
    look(project: string): Promise<Look | undefined>;
    now(): number;
    id(): string;
    changed(project: string, task: Task): void;
    images: {
        /** Copies a file of the session and gives it a name. Throws if it is no picture of its folders. */
        copy(project: string, session: string, file: string): Promise<string>;
        /** Forgets every other one. */
        keep(project: string, used: ReadonlySet<string>): void;
    };
    /** Opens a session with this work. The same request gives the same session. */
    begin(project: string, task: Task, tool: "claude" | "codex" | undefined, request: string): Promise<string>;
    /** Ends a session that `begin` opened. */
    end(project: string, session: string): Promise<void>;
}
export interface Addition { title: string; steps?: NewStep[]; /** The session that adds it begins with it at once. */ start?: boolean; request?: string }
export type ShownTask = Task & {shown: Shown};

export function createTasks({store,look,now,id,changed,images,begin,end}: Ports) {
    const find = (tasks: Task[], id: string) => {
        const task = tasks.find(t => t.id === id);
        if (!task) throw new TaskError("not-found","There is no such task. Read the list again.");
        return task;
    };
    /** Copies pictures and removes unused ones one after the other. Until its task is stored, a new picture looks unused. */
    const turns = new Map<string,Promise<unknown>>();
    function inTurn<T>(project: string, run: () => T | Promise<T>): Promise<T> {
        const own = (turns.get(project) ?? Promise.resolve()).catch(() => { /* Its caller heard of it. */ }).then(run);
        turns.set(project,own);
        void own.catch(() => undefined).then(() => { if (turns.get(project) === own) turns.delete(project); });
        return own;
    }
    const shown = (task: Task, seen: Look | undefined): ShownTask => ({...task,...(task.session && seen ? {session:seen.now(task.session)} : {}),shown:shownState(task,seen)});
    /** The only task that the session which gave this work away is busy with. With several nobody can tell which one it belongs to. */
    function above(tasks: Task[], by: Actor, seen: Look | undefined) {
        const parent = by.kind === "agent" && seen?.parent(by.session);
        const own = parent ? tasks.filter(t => isOpen(t) && t.session && seen!.now(t.session) === parent) : [];
        return own.length === 1 ? own[0].id : undefined;
    }
    /** A session that was opened again after a restart has another ID. The task goes with it before the earlier one is forgotten. */
    function followed(project: string, seen: Look | undefined) {
        const own = store(project), moved = (t: Task) => t.session && seen && seen.now(t.session) !== t.session, tasks = own.read();
        if (!tasks.some(moved)) return tasks;
        return own.update(tasks => {
            for (const t of tasks) if (moved(t)) t.session = seen!.now(t.session!);
            return structuredClone(tasks);
        });
    }
    return {
        async list(project: string) {
            const seen = await look(project);
            return followed(project,seen).map(t => shown(t,seen));
        },
        /** What the sessions do now, and their tasks. */
        async work(project: string, sessions: string[]) {
            const seen = await look(project), tasks = followed(project,seen).map(t => shown(t,seen));
            return sessions.map(id => {
                const session = seen?.now(id) ?? id;
                return {session,project,runs:seen?.runs(session),asks:!!seen && (seen.waits(session) || seen.questions(session).length > 0),tasks:tasks.filter(t => t.session === session)};
            });
        },
        async add(project: string, by: Actor, {start = true,request,...content}: Addition) {
            const seen = await look(project);
            const {task,fresh} = store(project).update(tasks => {
                const earlier = request === undefined ? undefined : tasks.find(t => t.request === request);
                if (earlier) return {task:earlier,fresh:false};
                const task = newTask({...content,start,parent:above(tasks,by,seen),request},id(),{at:now(),by});
                admit(tasks,task);
                prune(tasks);
                return {task,fresh:true};
            });
            if (fresh) changed(project,task);
            return shown(task,seen);
        },
        async change(project: string, by: Actor, task: string, revision: number, wanted: Change) {
            const seen = await look(project);
            const done = store(project).update(tasks => {
                const found = find(tasks,task);
                if (by.kind === "agent" && !mayChange(found,by.session,seen)) throw new TaskError("not-owner","Another session works on this task. Send that session a message instead.");
                if (found.revision !== revision) throw new TaskError("changed","The task was changed meanwhile and has revision " + found.revision + ". Read it again with task_list.");
                change(found,wanted,{at:now(),by,...(by.kind === "agent" && seen ? {asked:seen.questions(by.session)} : {})});
                prune(tasks);
                return structuredClone(found);
            });
            changed(project,done);
            return shown(done,seen);
        },
        /** Replaces everything that the agent put on the page of its task. */
        show:(project: string, session: string, task: string, revision: number, pieces: NewPiece[]) => inTurn(project,async () => {
            const seen = await look(project);
            const own = (tasks: Task[]) => {
                const found = find(tasks,task);
                if (!mayChange(found,session,seen)) throw new TaskError("not-owner","Another session works on this task.");
                if (found.revision !== revision) throw new TaskError("changed","The task was changed meanwhile and has revision " + found.revision + ". Read it again with task_list.");
                return found;
            };
            own(store(project).read());
            const ready: Piece[] = [];
            for (const p of pieces) ready.push(p.type !== "images" ? p : {...p,images:await Promise.all(p.images.map(async ({file,...i}) => ({...i,image:await images.copy(project,session,file)})))});
            const {done,used} = store(project).update(tasks => {
                const found = own(tasks);
                if (ready.length) found.pieces = ready; else delete found.pieces;
                found.revision++;
                found.changed = now();
                return {done:structuredClone(found),used:new Set(tasks.flatMap(t => imagesOf(t.pieces)))};
            });
            images.keep(project,used);
            changed(project,done);
            return shown(done,seen);
        }),
        /** Gives a task to a session of its own. Pressing twice finds the same one. */
        async give(project: string, task: string, revision: number, tool?: "claude" | "codex") {
            const seen = await look(project), before = find(store(project).read(),task);
            if (before.state === "done") throw new TaskError("invalid","This task is done. Reopen it first.");
            const runs = before.session ? seen?.runs(seen.now(before.session)) : false;
            if (before.session && runs === true && before.state === "doing") return shown(before,seen);
            if (before.session && runs === undefined) throw new TaskError("owner-unresponsive","Cannot tell whether the session of this task is still running. Try again shortly.");
            if (before.session && runs === true) throw new TaskError("changed","The session of this task is still running.");
            if (before.revision !== revision) throw new TaskError("changed","The task was changed meanwhile.");
            const session = await begin(project,before,tool,task + "|" + revision);
            const given = () => store(project).update(tasks => {
                const found = find(tasks,task);
                // Its agent may have reported already.
                if (found.session === session) return structuredClone(found);
                // The user finished it meanwhile, or another session took it.
                if (found.state !== before.state || found.session !== before.session) throw new TaskError("changed","The task was changed meanwhile.");
                give(found,session,{at:now(),by:{kind:"user"}});
                return structuredClone(found);
            });
            let done: Task;
            try { done = given(); }
            catch (error) {
                // Its agent would work on what is finished or taken, and open the task again with its first report.
                if (error instanceof TaskError) await end(project,session);
                throw error;
            }
            changed(project,done);
            return shown(done,await look(project));
        },
        async remove(project: string, task: string, revision: number) {
            const gone = store(project).update(tasks => {
                const found = find(tasks,task);
                if (found.revision !== revision) throw new TaskError("changed","The task was changed meanwhile.");
                tasks.splice(tasks.indexOf(found),1);
                return found;
            });
            changed(project,gone);
            // Pictures that are being copied belong to no task yet.
            if (gone.pieces) await inTurn(project,() => { images.keep(project,new Set(store(project).read().flatMap(t => imagesOf(t.pieces)))); });
        },
        hasOpen:(project: string) => store(project).read().some(isOpen),
        briefing:(project: string, session: string, first: boolean) => briefing(store(project).read().filter(t => isOpen(t) && t.session === session),first),
    };
}
export type Tasks = ReturnType<typeof createTasks>;
