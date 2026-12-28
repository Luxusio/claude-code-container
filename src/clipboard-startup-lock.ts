import { constants, closeSync, fstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "fs";
import { dirname } from "path";
import { randomBytes } from "crypto";
import { withSharedMutationLock } from "@ccc/device-lab/device-lab-shared-state.js";
import { processStartToken, sessionLockLiveness } from "./session-lock-liveness.js";

interface LockSnapshot { dev: number; ino: number; content: string }
export interface ClipboardStartupLock extends LockSnapshot { path: string; fd: number }
/** The record is written right after the file was made. Older versions asked for the start of the process in between, which
 *  takes seconds on Windows. Whoever wrote none after this time ended before it could. */
const RECORD_MISSING_MS = 60_000;
const noFollow = constants.O_NOFOLLOW ?? 0;

function snapshot(path: string): LockSnapshot & { modified: number } | null {
    let fd: number | undefined;
    try {
        fd = openSync(path, constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0));
        const s = fstatSync(fd);
        if (!s.isFile() || s.nlink !== 1 || s.size > 4096 || (process.getuid && s.uid !== process.getuid())) return null;
        return { dev: s.dev, ino: s.ino, content: readFileSync(fd, "utf-8"), modified: s.mtimeMs };
    } catch { return null; }
    finally { if (fd !== undefined) closeSync(fd); }
}
function matches(path: string, expected: LockSnapshot): boolean {
    const current = snapshot(path);
    return current !== null && current.dev === expected.dev && current.ino === expected.ino && current.content === expected.content;
}

export function tryAcquireClipboardStartupLock(path: string): ClipboardStartupLock | null {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const content = JSON.stringify({ version: 2, pid: process.pid, startToken: processStartToken(process.pid), nonce: randomBytes(16).toString("hex") });
    let fd: number;
    try { fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow, 0o600); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return null;
        throw error;
    }
    try {
        const s = fstatSync(fd);
        writeFileSync(fd, content);
        return { path, fd, content, dev: s.dev, ino: s.ino };
    } catch (error) {
        closeSync(fd);
        throw error;
    }
}

export function releaseClipboardStartupLock(lock: ClipboardStartupLock): void {
    try { if (matches(lock.path, lock)) unlinkSync(lock.path); }
    finally { closeSync(lock.fd); }
}

function isAbandoned(existing: LockSnapshot & { modified: number }): boolean {
    const unowned = Date.now() - existing.modified > RECORD_MISSING_MS;
    let record: { version?: unknown; pid?: unknown; startToken?: unknown; nonce?: unknown };
    try { record = JSON.parse(existing.content); } catch { return unowned; }
    if (!record || record.version !== 2 || !Number.isSafeInteger(record.pid) || Number(record.pid) <= 0
        || typeof record.nonce !== "string" || !/^[a-f0-9]{32}$/.test(record.nonce)
        || (record.startToken !== null && typeof record.startToken !== "string")) return unowned;
    const ownership = typeof record.startToken === "string" ? existing.content : String(record.pid);
    return sessionLockLiveness(ownership) === "stale";
}

/** Removes the lock of a process that ended. False while somebody lives, or while another process does the same. */
export function recoverDeadClipboardStartupLock(path: string): boolean {
    const existing = snapshot(path);
    if (!existing || !isAbandoned(existing)) return false;
    let entered = false;
    try {
        // Two waiters must not delete each other's new lock.
        return withSharedMutationLock(`${path}.recovering`, () => {
            entered = true;
            if (!matches(path, existing) || !isAbandoned(existing)) return false;
            unlinkSync(path);
            return true;
        }, { waitMs: 0 });
    } catch (error) {
        if (!entered && (error as { code?: string }).code === "shared-mutation-lock-timeout") return false;
        throw error;
    }
}
