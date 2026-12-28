import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import { askable, type Question } from "../domain/index.js";

const key = z.string().max(200), tool = z.enum(askable), text = z.string(), yes = z.literal(true).optional();
const merged = z.object({advice:text,same:z.array(text),different:z.array(z.object({about:text,stances:z.array(z.object({text,by:z.array(tool),advised:yes}))})),only:z.array(z.object({text,by:tool,advised:yes})),tool});
const question = z.object({id:key,title:text,place:z.object({environment:z.enum(["local","docker"]),profile:z.string().max(64)}),talks:z.partialRecord(tool,key),opened:z.array(tool),
    rounds:z.array(z.object({text,at:z.number(),merged:merged.optional(),merging:z.object({tool,request:key,session:key.optional(),tries:z.int(),failed:yes}).optional(),
        parts:z.array(z.object({tool,request:key,session:key.optional(),answer:text.optional(),failure:z.object({code:key,text}).optional(),left:yes}))})).min(1)});
/** One file for each project, with the questions and the answers: the run that gave an answer is forgotten sooner than the user needs it. */
export const severalStore = (project: string) => jsonStore<{questions: Question[]}>({file:"several/" + project + ".json",version:1,schema:z.object({questions:z.array(question)}),initial:() => ({questions:[]})});
export type SeveralStore = ReturnType<typeof severalStore>;
