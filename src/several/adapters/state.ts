import { z } from "zod";
import { askable, type State } from "../domain/index.js";

const key = z.string().max(200), tool = z.enum(askable), text = z.string(), yes = z.literal(true).optional();
const merged = z.object({advice:text,same:z.array(text),different:z.array(z.object({about:text,stances:z.array(z.object({text,by:z.array(tool),advised:yes}))})),only:z.array(z.object({text,by:tool,advised:yes})),tool});
const place = z.object({environment:z.enum(["local","docker"]),profile:z.string().max(64)});
const question = z.object({id:key,title:text,place,talks:z.partialRecord(tool,key),
    rounds:z.array(z.object({text,at:z.number(),merged:merged.optional(),merging:z.object({tool,request:key,session:key.optional(),tries:z.int(),failed:yes}).optional(),
        parts:z.array(z.object({tool,request:key,session:key.optional(),answer:text.optional(),failure:z.object({code:key,text}).optional(),left:yes}))})).min(1)});
/** What is kept of a project. */
export const severalState: z.ZodType<State> = z.object({questions:z.array(question),opened:z.array(z.object({id:key,tool,title:text,at:z.number(),place}))});
