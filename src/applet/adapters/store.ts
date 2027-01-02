import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import type { AppletStore, ProposalStore } from "../application/applets.js";
import { icons, longestValue, maximumInputs, type Applet, type AppletDraft, type AppletInput, type AppletWork } from "../domain/index.js";

const line = (most: number) => z.string().trim().min(1).max(most);
const input: z.ZodType<AppletInput> = z.strictObject({name:line(60),kind:z.enum(["text","long","choice"]),choices:z.array(line(100)).max(30).optional(),
    hint:z.string().max(200).optional(),optional:z.literal(true).optional(),bare:z.literal(true).optional()});
const work: z.ZodType<AppletWork> = z.union([
    z.strictObject({skill:z.strictObject({plugin:z.string().regex(/^[a-z0-9][a-z0-9.-]{0,63}$/).optional(),skill:z.string().regex(/^[^\s/:$"'`<>-][^\s/:$"'`<>]{0,63}$/)})}),
    z.strictObject({task:line(16000)})]);
const fields = {name:line(60),icon:z.enum(icons),action:line(20).optional(),project:z.uuid(),runtime:z.enum(["claude","codex"]),work,inputs:z.array(input).max(maximumInputs)};
export const draft: z.ZodType<AppletDraft> = z.strictObject(fields);
/** What an agent suggests. The project is that of its session. */
export const suggestion = {name:fields.name,icon:fields.icon,action:fields.action,work,inputs:fields.inputs};
export const values = z.record(z.string().max(60),z.string().trim().max(longestValue));
const applet: z.ZodType<Applet> = z.strictObject({...fields,id:z.uuid(),revision:z.int(),rule:z.string(),at:z.number(),values:values.optional()});
export const appletStore = (): AppletStore => jsonStore<Applet[]>({file:"applet/applets.json",version:1,initial:() => [],schema:z.array(applet)});
export const proposalStore = (): ProposalStore => jsonStore({file:"applet/proposals.json",version:1,initial:() => [],
    schema:z.array(z.strictObject({session:z.uuid(),draft,at:z.number()}))});
