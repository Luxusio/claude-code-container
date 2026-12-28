import { randomBytes } from "crypto";
import { closeSync, constants as fsConstants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, unlinkSync } from "fs";
import { join } from "path";

function deviceBrokerLogDirectoryChain(root: string): string[] {
    return [root, join(root, "broker"), join(root, "broker", "logs")];
}

function ensureDeviceBrokerLogDirectory(root: string): void {
    try {
        mkdirSync(root, { recursive: true, mode: 0o700 });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw new Error("host-broker-log-directory-create-failed");
    }
    for (const directory of deviceBrokerLogDirectoryChain(root)) {
        if (directory !== root) {
            try {
                mkdirSync(directory, { mode: 0o700 });
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw new Error("host-broker-log-directory-create-failed");
            }
        }
        try {
            const stat = lstatSync(directory);
            if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("host-broker-log-directory-invalid");
        } catch (error) {
            if (error instanceof Error && error.message === "host-broker-log-directory-invalid") throw error;
            throw new Error("host-broker-log-directory-read-failed");
        }
    }
}

const KEPT_LOGS = 20, KEPT_LOG_MS = 30 * 24 * 60 * 60 * 1000;

/** Removes logs that are neither among the newest nor were written to for a month. A broker without an answer for so long has ended. */
function removeOldLogs(root: string): void {
    const directory = join(root, "broker", "logs");
    try {
        const names = readdirSync(directory).filter(name => /^host-broker-\d{1,16}-[0-9a-f]{16}\.log$/.test(name))
            .sort((one, other) => Number(other.split("-")[2]) - Number(one.split("-")[2]));
        for (const name of names.slice(KEPT_LOGS)) {
            const path = join(directory, name), found = lstatSync(path);
            if (found.isFile() && Date.now() - found.mtimeMs > KEPT_LOG_MS) unlinkSync(path);
        }
    } catch { /* they are removed at the next start */ }
}

export function createHostBrokerLogFile(root: string) {
    ensureDeviceBrokerLogDirectory(root);
    removeOldLogs(root);
    const noFollow = typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0;
    for (let attempt = 0; attempt < 8; attempt += 1) {
        const path = join(root, "broker", "logs", `host-broker-${Date.now()}-${randomBytes(8).toString("hex")}.log`);
        let descriptor: number | null = null;
        try {
            descriptor = openSync(path, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow, 0o600);
            const opened = fstatSync(descriptor);
            const current = lstatSync(path);
            if (!opened.isFile() || !current.isFile() || current.isSymbolicLink() || opened.nlink !== 1 || current.nlink !== 1
                || (opened.dev !== 0 && current.dev !== 0 && opened.dev !== current.dev)
                || (opened.ino !== 0 && current.ino !== 0 && opened.ino !== current.ino)) {
                throw new Error("host-broker-log-file-invalid");
            }
            try { fchmodSync(descriptor, 0o600); } catch { /* best effort on non-POSIX filesystems */ }
            return { path, descriptor, discardEmpty() {
                // Only the launch that created this file can retire it this early.
                try {
                    if (!opened.ino || !opened.dev || !opened.birthtimeMs) return;
                    if (!deviceBrokerLogDirectoryChain(root).every(dir => lstatSync(dir).isDirectory())) return;
                    const live = lstatSync(path);
                    if (live.isFile() && live.nlink === 1 && live.size === 0
                        && live.dev === opened.dev && live.ino === opened.ino
                        && live.birthtimeMs === opened.birthtimeMs) unlinkSync(path);
                } catch { /* losing cleanup authority must not fail the launch */ }
            } };
        } catch (error) {
            if (descriptor !== null) closeSync(descriptor);
            if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
            if (error instanceof Error && error.message === "host-broker-log-file-invalid") throw error;
            throw new Error("host-broker-log-file-create-failed");
        }
    }
    throw new Error("host-broker-log-file-create-failed");
}
