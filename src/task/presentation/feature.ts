import { randomUUID } from "node:crypto";
import { z } from "zod";
import { action, reading, typed, type FeatureFactory } from "../../server/presentation/feature.js";
import { lookAt } from "../adapters/sessions.js";
import { taskStore } from "../adapters/store.js";
import { createTasks, type ShownTask } from "../application/index.js";
import { limits, type Task } from "../domain/index.js";
import { registerTaskTools } from "./tools.js";

const user = {kind:"user"} as const;
const title = typed(z.string().trim().min(1).max(limits.title),"제목은 1자 이상 " + limits.title + "자까지 쓸 수 있습니다.");
const steps = z.array(z.strictObject({id:z.string().max(20).optional(),title,done:z.boolean().optional()})).max(limits.steps).optional();
const project = z.uuid(), one = {project,id:z.uuid(),revision:z.int().positive()};

export const createTaskFeature: FeatureFactory = context => {
    const {events,projects,report} = context;
    const tasks = createTasks({store:taskStore,now:Date.now,id:randomUUID,
        look:project => lookAt(context,project).catch(error => { report(error); return undefined; }),
        changed:(project,{id,state,session}: Task) => { events.publish({type:"task.changed",project,...(session ? {session} : {}),data:{id,state}}); }});
    context.services.tasks = {
        tools:(server,project,session) => registerTaskTools(server,tasks,project,session),
        briefing:tasks.briefing,
        work:tasks.work,
    };
    /** Without the history, which `taskRead` has. */
    const listed = ({log,request,asked,...task}: ShownTask, project: string) => ({...task,project});
    return {
        actions:{
            /** Of one project, or of all that are not archived. */
            taskList:reading(z.strictObject({project:project.optional()}),async ({project}) => {
                const wanted = project ? [project] : projects.list().map(p => p.id);
                return {tasks:(await Promise.all(wanted.map(async p => (await tasks.list(p)).map(t => listed(t,p))))).flat()};
            }),
            taskRead:reading(z.strictObject({project,id:z.uuid()}),async ({project,id}) => {
                const found = (await tasks.list(project)).find(t => t.id === id);
                return {task:found && {...listed(found,project),log:found.log}};
            }),
            taskAdd:action(z.strictObject({project,title,steps,requestId:z.uuid()}),async ({project,title,steps,requestId}) =>
                ({task:listed(await tasks.add(project,user,{title,steps,request:requestId}),project)})),
            taskChange:action(z.strictObject({...one,title:title.optional(),steps,state:z.enum(["todo","doing","done"]).optional()}),async ({project,id,revision,...change}) =>
                ({task:listed(await tasks.change(project,user,id,revision,change),project)})),
            taskRemove:action(z.strictObject(one),({project,id,revision}) => tasks.remove(project,id,revision)),
        },
    };
};
