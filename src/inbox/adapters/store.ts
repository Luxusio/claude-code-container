import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import type { Notice } from "../domain/index.js";

const text = z.string();
const notice: z.ZodType<Notice> = z.object({
    id:text,key:text,kind:z.enum(["question","approval","conflict","limit","completed","failed","unknown"]),project:text.optional(),session:text.optional(),
    title:text,text:text.optional(),choices:z.array(z.object({id:text,label:text})).optional(),reply:z.boolean().optional(),
    source:z.object({feature:text,id:text}),about:z.object({automation:text.optional(),run:text.optional()}).optional(),origin:text.optional(),at:z.number(),revision:z.int(),read:z.boolean(),
    state:z.enum(["open","answered","delivering","delivered","unconfirmed","undelivered","closed"]),
    answer:z.object({request:text,choice:text.optional(),text:text.optional()}).optional(),
});
/** Private to the OS user. Oldest first. */
export const noticeStore = () => jsonStore<Notice[]>({file:"inbox/notices.json",version:2,initial:() => [],schema:z.array(notice),migrate:content => content});
