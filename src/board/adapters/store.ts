import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import type { StartStore } from "../application/index.js";
import type { Start } from "../domain/index.js";

const start: z.ZodType<Start> = z.object({item:z.string(),attempt:z.int().positive(),rule:z.string(),run:z.string().optional(),
    sessions:z.array(z.object({project:z.string(),session:z.string()})),auto:z.literal(true).optional(),at:z.number()});
/** Oldest first. Holds no text of an issue. */
export const startStore = (): StartStore => jsonStore<Start[]>({file:"board/starts.json",version:1,initial:() => [],schema:z.array(start)});
