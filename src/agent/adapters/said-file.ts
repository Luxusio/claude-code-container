import { join } from "node:path";
import { z } from "zod";
import { writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { CccError } from "../../failure/domain/index.js";
import { readPrivateJson } from "../../private-json.js";
import { featureDirectory, keepEarlier } from "../../server/adapters/json-store.js";
import type { SavedSaid } from "../application/said.js";

export const content = z.object({version:z.literal(3),sessions:z.record(z.string(),z.object({
    said:z.array(z.object({id:z.string(),text:z.string(),at:z.number(),reach:z.enum(["waiting","handed","unsure","entered","refused","kept"])})),done:z.array(z.string()),stops:z.array(z.number()).optional()}))});

/** Version 1 knew no refused messages, and version 2 not when the user stopped a turn. */
const current = (value: unknown) => typeof value === "object" && value !== null && "version" in value && (value.version === 1 || value.version === 2) ? {...value,version:3} : value;

/** What the user wrote to sessions and their CLIs do not have yet. Private, and a text stays in it only until its CLI has it.
 *  What an earlier version left stays beside it for the time of a backup. */
export function saidFile(project: string, report: (error: unknown) => void) {
    const path = () => join(featureDirectory("said"),z.uuid().parse(project) + ".json");
    return {
        read(): SavedSaid {
            try {
                const found = readPrivateJson(path(),16 * 1024 * 1024);
                if (found.kind === "missing") return {};
                if (found.kind === "value") return content.parse(current(found.value)).sessions;
            } catch { /* Told below, without a text of the user. */ }
            report(new CccError("messages-unreadable","Waiting messages of one project could not be read."));
            return {};
        },
        keep(sessions: SavedSaid) {
            keepEarlier(path(),3);
            writeJsonFileAtomically(path(),{version:3,sessions});
        },
        later(run: () => void) { setTimeout(run,5000).unref(); },
    };
}
