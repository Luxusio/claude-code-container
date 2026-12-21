import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import type { Connections } from "../domain/index.js";
import type { Binding } from "../ports/index.js";

const runtime = z.enum(["claude","codex","antigravity"]);
const identity = z.string().regex(/^[a-f0-9]{64}$/);
const text = z.string().min(1).max(200);
/** Which logins belong to which profile. Holds hashes and names, never a credential. */
export const connectionStore = jsonStore<Connections>({file:"account/connections.json",version:1,initial:() => ({accounts:[],profiles:[]}),schema:z.object({
    accounts:z.array(z.object({id:z.uuid(),runtime,alias:text,identity,sources:z.array(text)})),
    profiles:z.array(z.object({name:text,accounts:z.array(z.uuid()),separate:z.boolean()})),
})});
export const bindingStore = jsonStore<Binding[]>({file:"account/sessions.json",version:1,initial:() => [],schema:z.array(z.object({
    session:z.uuid(),account:z.uuid(),label:text,identity,runtime,profile:text,usable:z.enum(["host","cli"])}))});
