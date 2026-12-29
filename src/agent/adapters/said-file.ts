import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { CccError } from "../../failure/domain/index.js";
import { readPrivateJson } from "../../private-json.js";
import { featureDirectory, keepEarlier } from "../../server/adapters/json-store.js";
import type { SavedSaid } from "../application/said.js";

export const content = z.object({version:z.literal(4),sessions:z.record(z.string(),z.object({
    said:z.array(z.object({id:z.string(),text:z.string(),at:z.number(),reach:z.enum(["waiting","handed","unsure","entered","refused","kept"])})),done:z.array(z.string()),stops:z.array(z.object({at:z.number(),conversation:z.string().optional()})).optional()}))});

/** Version 1 knew no refused messages, version 2 not when the user stopped a turn, and version 3 not in which conversation. */
const earlier = z.object({version:z.int().min(1).max(3),sessions:z.record(z.string(),z.object({stops:z.array(z.number().transform(at => ({at}))).optional()}).loose())}).transform(value => ({...value,version:4}));

/** What the user wrote to sessions and their CLIs do not have yet. Private, and a text stays in it only until its CLI has it.
 *  What an earlier version left stays beside it for the time of a backup. */
export function saidFile(project: string, report: (error: unknown) => void) {
    const path = () => join(featureDirectory("said"),z.uuid().parse(project) + ".json");
    /** A later CCC wrote it, or it is damaged. */
    let isForeign = false;
    return {
        read(): SavedSaid {
            isForeign = false;
            try {
                const found = readPrivateJson(path(),16 * 1024 * 1024);
                if (found.kind === "missing") return {};
                if (found.kind === "value") return content.parse(earlier.safeParse(found.value).data ?? found.value).sessions;
            } catch { /* Told below, without a text of the user. */ }
            isForeign = true;
            report(new CccError("messages-unreadable","Waiting messages of one project could not be read."));
            return {};
        },
        keep(sessions: SavedSaid) {
            // It can hold the only copy of what the user wrote.
            if (isForeign && existsSync(path())) renameSync(path(),path() + "." + Date.now() + ".unreadable");
            isForeign = false;
            keepEarlier(path(),4);
            writeJsonFileAtomically(path(),{version:4,sessions});
        },
        later(run: () => void) { setTimeout(run,5000).unref(); },
    };
}
