import { rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { readPrivateJson } from "../../private-json.js";
import { featureDirectory } from "../../server/adapters/json-store.js";
import { maximumPrompt } from "../domain/message.js";
import { maximumAnswer, type Report } from "../domain/assignment.js";

export const content = z.object({version:z.literal(1),answer:z.string().max(maximumAnswer),fields:z.record(z.string(),z.union([z.string(),z.number(),z.boolean()]))});
export const task = z.object({version:z.literal(1),input:z.string().max(maximumPrompt)});
const path = (session: string) => join(featureDirectory("reports"),z.uuid().parse(session) + ".json"), inputPath = (session: string) => join(featureDirectory("reports"),z.uuid().parse(session) + ".input.json");

/** What agents reported about work of CCC. An automation may read it only after the next server start. A private file, gone with its session. */
export const reportFiles = {
    keep(session: string, {answer,fields}: Report) {
        writeJsonFileAtomically(path(session),{version:1,answer,fields});
        rmSync(inputPath(session),{force:true});
    },
    /** What the agent has to read before its work. */
    give(session: string, input: string) { writeJsonFileAtomically(inputPath(session),{version:1,input}); },
    given(session: string): string | undefined {
        const found = readPrivateJson(inputPath(session),1024 * 1024);
        if (found.kind === "missing") return undefined;
        if (found.kind !== "value") throw new Error("The input of a task could not be read.");
        return task.parse(found.value).input;
    },
    /** Undefined: there is none. Throws if it cannot be read. */
    read(session: string): Report | undefined {
        const found = readPrivateJson(path(session),1024 * 1024);
        if (found.kind === "missing") return undefined;
        if (found.kind !== "value") throw new Error("A report could not be read.");
        const {answer,fields} = content.parse(found.value);
        return {answer,fields};
    },
    drop(session: string) { for (const file of [path(session),inputPath(session)]) rmSync(file,{force:true}); },
};
