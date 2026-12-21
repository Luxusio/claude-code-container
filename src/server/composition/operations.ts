import { z } from "zod";
import { ServerError } from "../adapters/errors.js";
import { jsonStore } from "../adapters/json-store.js";
import { createOperations, type OperationRecord } from "../application/operations.js";

const store = jsonStore<OperationRecord[]>({file:"operations/records.json",version:1,initial:() => [],schema:z.array(z.object({
    id:z.string().min(1),meaning:z.string(),state:z.enum(["started","done","failed"]),at:z.number(),result:z.unknown().optional(),code:z.string().optional(),message:z.string().optional()}))});

export const nativeOperations = () => createOperations(store,Date.now,{
    conflict:() => new ServerError("conflict","This request ID was already used for something else."),
    unconfirmed:() => new ServerError("unconfirmed","CCC cannot tell whether this was carried out. Check the current state before trying again."),
    repeat:(code,message) => new ServerError(code ?? "failed",message),
    describe:error => ({code:(error as {code?: string}).code,message:(error as Error).message}),
});
