import { lstatSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { featureDirectory } from "../../server/adapters/json-store.js";

const content = z.object({version:z.literal(1),texts:z.array(z.object({id:z.string(),text:z.string().max(8192)})).max(4096)});

/** Texts of messages that nobody has read yet. The file is private and exists only while something waits.
 *  A damaged file costs its messages, which are then reported as lost. It must not block new ones. */
export function queueFile(project: string, report: (error: unknown) => void) {
    const path = () => join(featureDirectory("messages"),z.uuid().parse(project) + ".json");
    return {
        read(): z.infer<typeof content>["texts"] {
            try {
                const file = path(), stat = lstatSync(file);
                if (!stat.isFile() || stat.size > 4 * 1024 * 1024 || (process.platform !== "win32" && stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid())) throw new Error("not a private file");
                return content.parse(JSON.parse(readFileSync(file,"utf8"))).texts;
            } catch (error) {
                // Neither the cause nor the log may repeat a message text.
                if ((error as NodeJS.ErrnoException).code !== "ENOENT") report(new Error("Waiting messages of one project could not be read."));
                return [];
            }
        },
        keep(texts: {id: string; text: string}[]) {
            if (texts.length) writeJsonFileAtomically(path(),{version:1,texts});
            else rmSync(path(),{force:true});
        },
    };
}
