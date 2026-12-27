import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import { initial, limits, together, type State } from "../domain/index.js";

const key = z.string().max(200);
const state = z.object({
    main:z.object({session:key,tool:z.string().max(40),conversation:key.optional(),since:z.number()}).optional(),
    turns:z.int(),
    filled:z.number().optional(),
    stopped:z.literal(true).optional(),
    most:z.int().min(together.least).max(together.most),
    notes:z.array(z.object({key,byMain:z.literal(true).optional(),work:z.object({session:key,at:z.number(),told:z.string().max(1000).optional()}).optional(),
        done:z.object({is:z.boolean(),at:z.number()}).optional()})),
    decisions:z.array(z.object({id:key,topic:z.string().max(limits.topic),text:z.string().max(limits.decision),by:key,at:z.number(),over:z.literal(true).optional()})),
    heard:z.record(key,key),
});
/** One file for each project. No text of a conversation is in it, except the decisions. Without the file, every conversation is still there. */
export const threadStore = (project: string) => jsonStore<State>({file:"threads/" + project + ".json",version:1,schema:state,initial});
export type ThreadStore = ReturnType<typeof threadStore>;
