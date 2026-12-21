import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import { initialSettings, type Operation, type Settings } from "../domain/environment.js";

const choice = z.object({environment:z.string().min(1).max(200),profile:z.string().min(1).max(64)});
export const settingsStore = () => jsonStore<Settings>({file:"environment/settings.json",version:1,initial:initialSettings,
    schema:z.object({standard:choice,projects:z.record(z.uuid(),choice)})});

/** Shared by the server and the process that does the work. */
export const operationStore = () => jsonStore<Operation[]>({file:"environment/operations.json",version:1,initial:() => [],schema:z.array(z.object({
    id:z.string(),container:z.string(),project:z.string(),checkout:z.string(),profile:z.string(),root:z.string().optional(),action:z.enum(["prepare","stop","replace"]),
    state:z.enum(["running","done","failed","unconfirmed"]),phase:z.enum(["waiting","checking","image","starting","setup","stopping","removing"]),
    at:z.number(),updated:z.number(),code:z.string().optional(),message:z.string().optional(),
    process:z.object({pid:z.int().positive(),startToken:z.string(),commandHash:z.string(),stable:z.string().optional()}).optional()}))});
