import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import { initialSettings, type Operation, type Settings } from "../domain/environment.js";

const profile = z.string().min(1).max(64), environment = z.string().min(1).max(200);
const choice = z.object({environment,profile:profile.optional()});
const settings = z.object({standard:choice,projects:z.record(z.uuid(),choice)});
/** Version 1 always had a profile. Beside this computer it was never picked by the user. */
const first = z.object({environment,profile}).transform(({environment,profile}) => environment === "docker" ? {environment,profile} : {environment});
const firstSettings = z.object({standard:first,projects:z.record(z.uuid(),first)});
export const settingsStore = () => jsonStore<Settings>({file:"environment/settings.json",version:2,initial:initialSettings,schema:settings,
    migrate:(content,version) => version === 1 ? firstSettings.safeParse(content).data : undefined});

/** Shared by the server and the process that does the work. */
export const operationStore = () => jsonStore<Operation[]>({file:"environment/operations.json",version:1,initial:() => [],schema:z.array(z.object({
    id:z.string(),container:z.string(),project:z.string(),checkout:z.string(),profile:z.string(),root:z.string().optional(),
    identity:z.object({device:z.string(),inode:z.string(),born:z.string()}).optional(),action:z.enum(["prepare","stop","replace"]),
    state:z.enum(["running","done","failed","unconfirmed"]),phase:z.enum(["waiting","checking","image","starting","setup","stopping","removing"]),
    at:z.number(),updated:z.number(),code:z.string().optional(),message:z.string().optional(),
    process:z.object({pid:z.int().positive(),startToken:z.string(),commandHash:z.string(),stable:z.string().optional()}).optional()}))});
