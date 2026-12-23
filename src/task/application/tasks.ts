import { admit, briefing, change, isOpen, mayChange, newTask, prune, shownState, TaskError, type Actor, type Change, type Look, type NewStep, type Shown, type Task } from "../domain/index.js";

export interface TaskStore { read(): Task[]; update<R>(change: (tasks: Task[]) => R): R }
interface Ports {
    /** One list for each project. */
    store(project: string): TaskStore;
    /** Undefined if the sessions cannot be read now. */
    look(project: string): Promise<Look | undefined>;
    now(): number;
    id(): string;
    changed(project: string, task: Task): void;
}
export interface Addition { title: string; steps?: NewStep[]; /** The session that adds it begins with it at once. */ start?: boolean; request?: string }
export type ShownTask = Task & {shown: Shown};

export function createTasks({store,look,now,id,changed}: Ports) {
    const find = (tasks: Task[], id: string) => {
        const task = tasks.find(t => t.id === id);
        if (!task) throw new TaskError("not-found","There is no such task. Read the list again.");
        return task;
    };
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
        remove(project: string, task: string, revision: number) {
            const gone = store(project).update(tasks => {
                const found = find(tasks,task);
                if (found.revision !== revision) throw new TaskError("changed","The task was changed meanwhile.");
                tasks.splice(tasks.indexOf(found),1);
                return found;
            });
            changed(project,gone);
        },
        briefing:(project: string, session: string, first: boolean) => briefing(store(project).read().filter(t => isOpen(t) && t.session === session),first),
    };
}
export type Tasks = ReturnType<typeof createTasks>;
