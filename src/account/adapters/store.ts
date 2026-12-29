import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import type { Connections } from "../domain/index.js";
import type { Binding, Conversation } from "../ports/index.js";

const runtime = z.enum(["claude","codex","antigravity"]);
const identity = z.string().regex(/^[a-f0-9]{64}$/);
const text = z.string().min(1).max(200);
/** Which logins belong to which profile. Holds hashes and names, never a credential. */
export const connectionStore = jsonStore<Connections>({file:"account/connections.json",version:1,initial:() => ({accounts:[],profiles:[]}),schema:z.object({
    accounts:z.array(z.object({id:z.uuid(),runtime,alias:text,identity})),
    profiles:z.array(z.object({name:text,accounts:z.array(z.uuid()),separate:z.boolean()})),
})});
/** IDs of conversations that CLIs reported. Never their content. Only OpenCode has some of another form, since version 2. */
export const conversationStore = jsonStore<Conversation[]>({file:"account/conversations.json",version:2,migrate:content => content,initial:() => [],schema:z.array(z.object({session:z.uuid(),conversation:z.union([z.guid(),z.string().regex(/^ses_\w{1,100}$/)]),identity:identity.optional()}))});
/** Names of the MCP servers that the last start copied from the home folder into each profile. */
export const copiedStore = jsonStore<Record<string, string[]>>({file:"account/copied-servers.json",version:1,initial:() => ({}),schema:z.record(z.string(),z.array(z.string()))});
/** What Claude and Codex told about the limits of each login, by its hash, and the address that Codex names. */
export const reportedUsageStore = jsonStore<Record<string, {windows: {label: string; remaining: number; reset?: number}[]; at: number; email?: string}>>({file:"account/usage.json",version:1,initial:() => ({}),
    schema:z.record(identity,z.object({windows:z.array(z.object({label:text,remaining:z.number().min(0).max(100),reset:z.number().optional()})).max(10),at:z.number(),email:z.string().max(254).optional()}))});
export const bindingStore = jsonStore<Binding[]>({file:"account/sessions.json",version:1,initial:() => [],schema:z.array(z.object({
    session:z.uuid(),account:z.uuid(),label:text,identity,runtime,profile:text,usable:z.enum(["host","cli"]).optional()}))});
