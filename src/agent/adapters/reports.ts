import { rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { readPrivateJson } from "../../private-json.js";
import { featureDirectory } from "../../server/adapters/json-store.js";
import { maximumAnswer, type Report } from "../domain/assignment.js";

const content = z.object({version:z.literal(1),answer:z.string().max(maximumAnswer),fields:z.record(z.string(),z.union([z.string(),z.number(),z.boolean()]))});
const path = (session: string) => join(featureDirectory("reports"),z.uuid().parse(session) + ".json");

/** What agents reported about work of CCC. An automation may read it only after the next server start. A private file, gone with its session. */
export const reportFiles = {
    keep(session: string, {answer,fields}: Report) { writeJsonFileAtomically(path(session),{version:1,answer,fields}); },
    /** Undefined: there is none. Throws if it cannot be read. */
    read(session: string): Report | undefined {
        const found = readPrivateJson(path(session),1024 * 1024);
        if (found.kind === "missing") return undefined;
        if (found.kind !== "value") throw new Error("A report could not be read.");
        const {answer,fields} = content.parse(found.value);
        return {answer,fields};
    },
    drop(session: string) { rmSync(path(session),{force:true}); },
};
