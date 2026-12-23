import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import type { TaskStore } from "../application/index.js";
import type { Task } from "../domain/index.js";

const text = z.string(), actor = z.discriminatedUnion("kind",[z.object({kind:z.literal("user")}),z.object({kind:z.literal("agent"),session:text})]);
const task: z.ZodType<Task> = z.object({
    id:text,title:text,state:z.enum(["todo","doing","blocked","done"]),steps:z.array(z.object({id:text,title:text,done:z.boolean()})),by:actor,
    session:text.optional(),parent:text.optional(),reason:text.optional(),result:text.optional(),evidence:z.array(text).optional(),asked:z.array(text).optional(),
    request:text.optional(),revision:z.int(),at:z.number(),changed:z.number(),
    log:z.array(z.object({at:z.number(),by:actor,what:z.enum(["added","started","paused","step","step-open","blocked","done","reopened","edited"]),text:text.optional()})),
});
/** Private to the OS user. Oldest first. One file for each project, so that a damaged one does not hide the others. */
export function taskStore(project: string): TaskStore {
    if (!/^[0-9a-f-]{36}$/.test(project)) throw new Error("Invalid project.");
    return jsonStore<Task[]>({file:"tasks/" + project + ".json",version:1,initial:() => [],schema:z.array(task)});
}
