import { rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { CccError } from "../../failure/domain/index.js";
import { readPrivateJson } from "../../private-json.js";
import { featureDirectory } from "../../server/adapters/json-store.js";

export const content = z.object({version:z.literal(1),texts:z.array(z.object({id:z.string(),text:z.string().max(8192)}))});

/** Texts of messages that nobody has read yet. The file is private and exists only while something waits.
 *  A damaged file costs its messages, which are then reported as lost. It must not block new ones. */
export function queueFile(project: string, report: (error: unknown) => void) {
    const path = () => join(featureDirectory("messages"),z.uuid().parse(project) + ".json");
    return {
        read(): z.infer<typeof content>["texts"] {
            try {
                const found = readPrivateJson(path(),8 * 1024 * 1024);
                if (found.kind === "missing") return [];
                if (found.kind === "value") return content.parse(found.value).texts;
            } catch { /* Told below, by a code because the log shows no message. Neither the cause nor the log may repeat a message text. */ }
            report(new CccError("messages-unreadable","Waiting messages of one project could not be read."));
            return [];
        },
        keep(texts: {id: string; text: string}[]) {
            if (texts.length) writeJsonFileAtomically(path(),{version:1,texts});
            else rmSync(path(),{force:true});
        },
    };
}
