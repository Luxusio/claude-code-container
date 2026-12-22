import { z } from "zod";
import { readStableProcessStart } from "@ccc/device-lab/device-lab-process-identity.js";
import { refusal } from "../../automation/domain/index.js";
import { ProjectError } from "../../project/domain/registry.js";
import { survivor } from "../../terminal/adapters/node-pty.js";
import { TerminalError } from "../../terminal/domain/session.js";
import { ServerError } from "../adapters/errors.js";
import { jsonStore } from "../adapters/json-store.js";
import { createOperations, type OperationRecord } from "../application/operations.js";

const store = jsonStore<OperationRecord[]>({file:"operations/records.json",version:1,initial:() => [],schema:z.array(z.object({
    id:z.string().min(1),meaning:z.string(),state:z.enum(["started","done","failed"]),at:z.number(),result:z.unknown().optional(),code:z.string().optional(),message:z.string().optional(),executor:z.object({pid:z.int().positive(),started:z.string().optional()}).optional()}))});

/** Throws if this version cannot read the records. Without them it refuses every write. */
export const readOperations = () => void store.read();
export const nativeOperations = () => createOperations(store,Date.now,{
    conflict:() => new ServerError("conflict","This request ID was already used for something else."),
    unconfirmed:() => new ServerError("unconfirmed","CCC cannot tell whether this was carried out. Check the current state before trying again."),
    repeat:(code,message) => new ServerError(code ?? "failed",message),
    passes:code => { const known = refusal(code); return known !== undefined && known.means !== "final"; },
    // The text of an unexpected error can contain an address with a password.
    describe:error => error instanceof ServerError || error instanceof ProjectError || error instanceof TerminalError
        ? {code:error.code,message:error.message} : {code:"failed",message:"The request could not be completed."},
},{pid:process.pid,started:readStableProcessStart(process.pid) ?? undefined},executor => survivor(executor) !== "gone",
    milliseconds => new Promise(next => setTimeout(next,milliseconds)));
