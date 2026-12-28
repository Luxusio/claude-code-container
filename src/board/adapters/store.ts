import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import type { StartStore } from "../application/index.js";
import type { Start } from "../domain/index.js";

const start: z.ZodType<Start> = z.object({item:z.string(),attempt:z.int().positive(),rule:z.string(),run:z.string().optional(),
    sessions:z.array(z.object({project:z.string(),session:z.string()})),seed:z.string().optional(),auto:z.literal(true).optional(),reached:z.array(z.string()).optional(),link:z.object({key:z.string(),url:z.string()}).optional(),at:z.number()});
/** Oldest first. Holds no text of an issue, only its number and address. */
export const startStore = (): StartStore => jsonStore<Start[]>({file:"board/starts.json",version:2,initial:() => [],schema:z.array(start),migrate:content => content});
