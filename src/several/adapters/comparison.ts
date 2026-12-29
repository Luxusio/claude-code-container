import { z } from "zod";
import type { Comparison } from "../domain/index.js";

const line = z.string().trim().min(1).max(2000), advised = z.boolean().nullish();
const schema: z.ZodType<Comparison> = z.object({advice:line,same:z.array(line).max(20).default([]),
    different:z.array(z.object({about:line,stances:z.array(z.object({text:line,by:z.array(z.string()).min(1),advised})).min(2).max(8)})).max(12).default([]),
    only:z.array(z.object({text:line,by:z.string(),advised})).max(20).default([])});
/** What an AI wrote as its comparison. Undefined: it is not what was asked for. */
export function comparisonIn(answer: string): Comparison | undefined {
    try { return schema.safeParse(JSON.parse(answer.slice(answer.indexOf("{"),answer.lastIndexOf("}") + 1))).data; } catch { return undefined; }
}
