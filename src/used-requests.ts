import { createHash } from "node:crypto";
import { closeSync, fsyncSync, openSync, readFileSync, writeSync } from "node:fs";

/** IDs of requests that were answered and whose own record is gone. An ID says nothing about its age, so none is ever dropped:
 *  otherwise a late repetition would look like a new request and do the work again. A line takes 33 bytes.
 *  `path` is asked each time and prepares its folder, because the user may delete the state at any time. */
export function usedRequests(path: () => string) {
    const line = (id: string) => "\n" + createHash("sha256").update(id).digest("hex").slice(0,32) + "\n";
    return {
        has(id: string) {
            try { return readFileSync(path(),"latin1").includes(line(id)); }
            catch (error) {
                if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
                throw error;
            }
        },
        /** On the disk when it returns. A line that a crash or a full disk cut off does not reach into the next one. */
        add(id: string) {
            const file = openSync(path(),"a",0o600);
            try {
                writeSync(file,line(id));
                fsyncSync(file);
            } finally { closeSync(file); }
        },
    };
}
