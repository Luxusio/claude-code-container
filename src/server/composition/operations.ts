import { join } from "node:path";
import { z } from "zod";
import { readStableProcessStart } from "@ccc/device-lab/device-lab-process-identity.js";
import { refusal as startRefusal } from "../../automation/domain/index.js";
import { foreseen } from "../../failure/adapters/incidents.js";
import { CccError } from "../../failure/domain/index.js";
import { survivor } from "../../terminal/adapters/node-pty.js";
import { usedRequests } from "../../used-requests.js";
import { ServerError } from "../adapters/errors.js";
import { featureDirectory, jsonStore } from "../adapters/json-store.js";
import { createOperations, type OperationErrors, type OperationRecord } from "../application/operations.js";

const store = jsonStore<OperationRecord[]>({file:"operations/records.json",version:1,initial:() => [],schema:z.array(z.object({
    id:z.string().min(1),meaning:z.string(),state:z.enum(["started","done","failed"]),at:z.number(),result:z.unknown().optional(),
    code:z.string().optional(),message:z.string().optional(),kind:z.enum(["input","state","outside","unsure","defect"]).optional(),
    executor:z.object({pid:z.int().positive(),started:z.string().optional()}).optional()}))});
const dropped = usedRequests(() => join(featureDirectory("operations"),"used-requests"));

/** Throws if this version cannot read the records. Without them it refuses every write. */
export const readOperations = () => void store.read();
const unconfirmed = (cause?: unknown) => new ServerError("unconfirmed",
    "CCC cannot tell whether this was carried out. Check the current state before trying again.",undefined,{cause});
export const operationErrors: OperationErrors = {
    conflict:() => new ServerError("conflict","This request ID was already used for something else."),
    forgotten:() => new ServerError("request-used","This request was already answered, and CCC no longer keeps the answer. Nothing was done now."),
    unconfirmed,
    repeat:({code,message,kind}) => new ServerError(code ?? "failed",message ?? "",undefined,{kind}),
    // A full disk or a taken lock would be answered as a refusal, but here it came up in the middle of the write.
    unclear:error => !(error instanceof CccError) && foreseen(error) ? unconfirmed(error) : error as Error,
    passes:code => { const known = startRefusal(code); return known !== undefined && known.means !== "final"; },
    refusal(error) {
        const certain = error instanceof CccError && error.kind !== "unsure" && error.kind !== "defect";
        return certain ? {code:error.code,message:error.message,kind:error.kind} : undefined;
    },
};
export const nativeOperations = () => createOperations({update:store.update,dropped},Date.now,operationErrors,
    {pid:process.pid,started:readStableProcessStart(process.pid) ?? undefined},executor => survivor(executor) !== "gone",
    milliseconds => new Promise(next => setTimeout(next,milliseconds)));
