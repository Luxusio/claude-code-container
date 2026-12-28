import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readProcessStartToken, recordedStartEnded } from "@ccc/device-lab/providers/state/process-identity.mjs";

/**
 * The servers that use one broker, each with a file of its number and start. The broker that a server started
 * reads the same folder and ends itself some time after the last of them, also when that one was killed.
 * @param {string} directory
 */
export function brokerUsers(directory) {
    const own = `${process.pid}.lock`;
    let joined = false;
    return {
        join() {
            if (joined) return;
            mkdirSync(directory, { recursive: true, mode: 0o700 });
            writeFileSync(join(directory, own), JSON.stringify({ pid: process.pid, startToken: readProcessStartToken(process.pid) }), { mode: 0o600 });
            joined = true;
        },
        leave() {
            if (!joined) return;
            joined = false;
            try { unlinkSync(join(directory, own)); } catch { /* a left file is recognised by the end of its process */ }
        },
        /** Whether another server uses the broker. What cannot be read counts as one. */
        others() {
            let names;
            try { names = readdirSync(directory); }
            catch (error) { return error?.code !== "ENOENT"; }
            return names.some(name => {
                if (!name.endsWith(".lock") || name === own) return false;
                const file = join(directory, name);
                let user;
                try { user = JSON.parse(readFileSync(file, "utf8")); }
                catch (error) { return error?.code !== "ENOENT"; }
                if (!recordedStartEnded(user?.pid, user?.startToken)) return true;
                try { unlinkSync(file); } catch { /* the next one tries again */ }
                return false;
            });
        },
    };
}
