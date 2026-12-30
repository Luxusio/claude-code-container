import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { ServerError } from "../../server/adapters/errors.js";
import { endUnlessHeld } from "../../server/adapters/jobs.js";
import { action, reading, typed, type FeatureFactory } from "../../server/presentation/feature.js";
import { startWork } from "../../server/presentation/start-work.js";
import { taskImages } from "../adapters/images.js";
import { lookAt } from "../adapters/sessions.js";
import { taskStore } from "../adapters/store.js";
import { createTasks, type ShownTask } from "../application/index.js";
import { limits, type Task } from "../domain/index.js";
import { registerTaskTools } from "./tools.js";

const user = {kind:"user"} as const;
const title = typed(z.string().trim().min(1).max(limits.title),"제목은 1자 이상 " + limits.title + "자까지 쓸 수 있습니다.");
const steps = z.array(z.strictObject({id:z.string().max(20).optional(),title,done:z.boolean().optional()})).max(limits.steps).optional();
const project = z.uuid(), one = {project,id:z.uuid(),revision:z.int().positive()};

/** Made from the text, so pressing twice asks for the same session. */
function requestOf(text: string) {
    const h = createHash("sha256").update("ccc-task|" + text).digest("hex");
    return `${h.slice(0,8)}-${h.slice(8,12)}-8${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;
}
/** A CLI takes a text that begins like this for an order to itself. */
const isOrder = /^\s*[/!#]/;
export const workText = ({id,title,steps}: Pick<Task,"id" | "title" | "steps">) => `${isOrder.test(title) ? "Task: " : ""}${title}${steps.length ? "\n\n" + steps.map(s => "- " + s.title + (s.done ? " (done)" : "")).join("\n") : ""}

(The user gave you this task from their list in CCC. It is task ${id}, so add no new one: report on it with task_update, and set its steps if it has none. When it is done, give a result and evidence. If only the user can help, set it to blocked with the reason.)`;

export const createTaskFeature: FeatureFactory = context => {
    const {events,projects,sessions,owner,report} = context;
    async function foldersOf(project: string, session: string) {
        const refs = (await sessions.list(project)).sessions.find(s => s.id === session)?.refs, own = projects.list(true).find(p => p.id === project)?.checkouts ?? [];
        if (!refs || !("cwdRef" in refs)) return [];
        const at = (id: string, below?: string) => own.filter(c => c.id === id).map(c => ({root:c.path,below}));
        return [...at(refs.cwdRef,"folder" in refs ? refs.folder : undefined),...(refs.checkouts ?? []).flatMap(id => at(id))];
    }
    const tasks = createTasks({store:taskStore,now:Date.now,id:randomUUID,
        look:project => lookAt(context,project).catch(error => { report(error); return undefined; }),
        images:{copy:async (project,session,file) => taskImages.copy(project,await foldersOf(project,session),file),keep:taskImages.keep},
        begin:async (project,task,tool,request) => (await startWork(context,{project,title:task.title.slice(0,80),text:workText(task),tool,requestId:requestOf(request)})).session,
        // One that the user has begun to type in belongs to them, and is not ended.
        end:(project,id) => endUnlessHeld(owner,{project,id,client:randomUUID()}).then(() => undefined,report),
        changed:(project,{id,state,session}: Task) => { events.publish({type:"task.changed",project,...(session ? {session} : {}),data:{id,state}}); }});
    context.services.tasks = {
        tools:(server,project,session) => registerTaskTools(server,tasks,project,session),
        briefing:tasks.briefing,
        work:tasks.work,
    };
    /** Without the history, which `taskRead` has. */
    const listed = ({log,request,asked,pieces,...task}: ShownTask, project: string) => ({...task,project});
    return {
        needs(project) {
            try { return tasks.hasOpen(project); } catch (error) { report(error); return true; }
        },
        actions:{
            /** Of one project, or of all that are not archived. */
            taskList:reading(z.strictObject({project:project.optional()}),async ({project}) => {
                const wanted = project ? [project] : projects.list().map(p => p.id);
                const settled = await Promise.allSettled(wanted.map(async p => (await tasks.list(p)).map(t => listed(t,p))));
                const unread: string[] = [], reasons: unknown[] = [];
                settled.forEach((r,i) => { if (r.status === "rejected") { unread.push(wanted[i]); reasons.push(r.reason); } });
                if (reasons.length && reasons.length === settled.length) throw reasons[0];
                for (const reason of reasons) report(reason);
                return {tasks:settled.flatMap(r => r.status === "fulfilled" ? r.value : []),...(unread.length ? {unread} : {})};
            }),
            taskRead:reading(z.strictObject({project,id:z.uuid()}),async ({project,id}) => {
                const found = (await tasks.list(project)).find(t => t.id === id);
                return {task:found && {...listed(found,project),log:found.log,pieces:found.pieces ?? []}};
            }),
            taskAdd:action(z.strictObject({project,title,steps,requestId:z.uuid()}),async ({project,title,steps,requestId}) =>
                ({task:listed(await tasks.add(project,user,{title,steps,request:requestId}),project)})),
            taskChange:action(z.strictObject({...one,title:title.optional(),steps,state:z.enum(["todo","doing","done"]).optional()}),async ({project,id,revision,...change}) =>
                ({task:listed(await tasks.change(project,user,id,revision,change),project)})),
            /** Opens a session for a task of the list and gives it to that. */
            taskGive:action(z.strictObject({...one,/** Without it: the default tool of the user. */ tool:z.enum(["claude","codex"]).optional()}),async ({project,id,revision,tool}) =>
                ({task:listed(await tasks.give(project,id,revision,tool),project)})),
            taskImage:reading(z.strictObject({project,image:z.string().max(100)}),({project,image}) => {
                const found = taskImages.read(project,image);
                if (!found) throw new ServerError("not-found","그림이 더 이상 없습니다.");
                return found;
            }),
            taskRemove:action(z.strictObject(one),({project,id,revision}) => tasks.remove(project,id,revision)),
        },
    };
};
