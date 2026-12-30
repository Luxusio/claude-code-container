import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import { fromFirst, initial, limits, together, type State } from "../domain/index.js";

const key = z.string().max(200), meaning = z.string().max(1000);
const state = z.object({
    main:z.object({session:key,tool:z.string().max(40),conversation:key.optional(),project:key.optional(),since:z.number(),reset:z.literal(true).optional()}).optional(),
    turns:z.int(),
    filled:z.number().optional(),
    stopped:z.literal(true).optional(),
    most:z.int().min(together.least).max(together.most),
    notes:z.array(z.object({key,byMain:z.literal(true).optional(),title:z.string().max(1000).optional(),request:key.optional(),
        work:z.object({session:key,at:z.number(),order:key.optional(),before:z.string().max(2000).optional(),told:meaning.optional(),
            news:z.object({id:key,to:key,meaning}).optional(),moved:z.number().optional(),rested:z.literal(true).optional(),old:z.literal(true).optional()}).optional(),
        done:z.object({is:z.boolean(),at:z.number()}).optional()})),
    decisions:z.array(z.object({id:key,topic:z.string().max(limits.topic),text:z.string().max(limits.decision),by:key,at:z.number(),over:z.literal(true).optional(),inside:z.literal(true).optional()})),
    heard:z.record(key,key),
    wishes:z.array(z.object({card:key,by:key,thread:key,title:z.string().max(1000),text:z.string().max(limits.task * 4),message:key})).optional(),
});
/** One file for each project. No text of a conversation is in it, except the decisions and work that waits for a yes of the user. Without the file, every conversation is still there. */
export const threadStore = (project: string) => jsonStore<State>({file:"threads/" + project + ".json",version:8,schema:state,initial,migrate:(content,version) => version === 1 ? fromFirst(content) : content});
export type ThreadStore = ReturnType<typeof threadStore>;
