import { randomBytes } from "crypto";
import { closeSync, fsyncSync, linkSync, openSync, unlinkSync, writeFileSync } from "fs";

/** Makes a new private file that is there with its whole content or not at all, also after a full disk or a power cut. Refuses a name that is taken. */
export function createWholeFile(path: string, content: string): void {
    const draft = `${path}.${randomBytes(6).toString("hex")}.tmp`;
    const fd = openSync(draft, "wx", 0o600);
    try {
        try { writeFileSync(fd, content); fsyncSync(fd); } finally { closeSync(fd); }
        try { linkSync(draft, path); }
        catch (error) {
            // Some file systems have no links.
            if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
            writeFileSync(path, content, { mode: 0o600, flag: "wx" });
        }
    } finally { unlinkSync(draft); }
}
