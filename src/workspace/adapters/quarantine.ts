import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
    assertDirectoryIdentity, assertEntryIdentity, captureDirectoryIdentity, type DirectoryIdentity, pathExistsStrict,
} from "./file-identity.js";
import { type Move, type Note, noteMove, quarantinePrefix } from "./moves.js";
import { terminalSafe, terminalSafeLiteral } from "./terminal-text.js";

export function assertQuarantinedIdentity(
    path: string,
    expected: DirectoryIdentity,
    kind: "directory" | "entry",
): void {
    const observed = lstatSync(path, { bigint: true });
    if ((kind === "directory" && !observed.isDirectory())
        || observed.dev.toString() !== expected.dev
        || observed.ino.toString() !== expected.ino) {
        throw new Error(`Workspace ${kind} identity changed after quarantine: ${path}`);
    }
}

/** Windows moves no folder that a program works in or has a file of open. Nothing was changed then. */
export function moveAside(path: string, aside: string, rename = renameSync, platform = process.platform): void {
    try { rename(path, aside); }
    catch (error) {
        if (platform !== "win32" || !["EACCES", "EBUSY", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
        throw new Error(`Another program uses ${terminalSafeLiteral(path)} or a file in it. It is complete. `
            + "Close that program, and terminals that are in this folder, then try again.", { cause: error });
    }
}

export type QuarantineLocation = {
    directory: string;
    directoryIdentity: DirectoryIdentity;
    path: string;
    /** Lets the next command finish or undo this move if this one is killed. */
    note: Note;
};

export function createPrivateQuarantine(
    originalPath: string,
    quarantineBase: string,
    details: Pick<Move, "checkout" | "foreign" | "links"> = {},
): QuarantineLocation {
    // The base is the workspace sibling directory, outside the project mount.
    const baseIdentity = captureDirectoryIdentity(quarantineBase);
    const directory = join(quarantineBase, quarantinePrefix + randomBytes(9).toString("hex"));
    const path = join(directory, basename(originalPath));
    const note = noteMove({
        original: resolve(originalPath), directory: resolve(directory), path: resolve(path),
        ino: lstatSync(originalPath, { bigint: true }).ino.toString(), ...details,
    });
    let made = false;
    try {
        mkdirSync(directory, { mode: 0o700 });
        made = true;
        chmodSync(directory, 0o700);
        assertDirectoryIdentity(quarantineBase, baseIdentity);
        return { directory, directoryIdentity: captureDirectoryIdentity(directory), path, note };
    } catch (error) {
        if (made) rmdirSync(directory);
        note.forget();
        throw error;
    }
}

/** `noted`: more has to be put back, so the caller deletes the note. */
export function removePrivateQuarantine(location: QuarantineLocation, noted = false): void {
    assertDirectoryIdentity(location.directory, location.directoryIdentity);
    const remaining = readdirSync(location.directory);
    if (remaining.length > 0) {
        throw new Error(`Private worktree quarantine is not empty: ${location.directory}`);
    }
    rmdirSync(location.directory);
    if (pathExistsStrict(location.directory)) {
        throw new Error(`Private worktree quarantine was not removed: ${location.directory}`);
    }
    if (!noted) location.note.forget();
}

export function rollbackQuarantinedPath(
    originalPath: string,
    location: QuarantineLocation,
    expectedIdentity: DirectoryIdentity,
    parentIdentity: DirectoryIdentity,
    kind: "directory" | "entry",
    noted = false,
): boolean {
    const quarantinedExists = pathExistsStrict(location.path);
    const originalExists = pathExistsStrict(originalPath);
    if (!quarantinedExists) {
        removePrivateQuarantine(location);
        return false;
    }
    if (originalExists) return false;
    assertDirectoryIdentity(dirname(originalPath), parentIdentity);
    assertDirectoryIdentity(location.directory, location.directoryIdentity);
    assertQuarantinedIdentity(location.path, expectedIdentity, kind);
    renameSync(location.path, originalPath);
    if (kind === "directory") {
        assertDirectoryIdentity(originalPath, expectedIdentity);
    } else {
        assertEntryIdentity(originalPath, expectedIdentity);
    }
    removePrivateQuarantine(location, noted);
    return true;
}

/** The worktree is gone, but some of its files could not be deleted. The next command for this workspace tries again. */
export class UndeletableRestError extends Error {
    constructor(readonly path: string, original: string, cause: unknown) {
        super(`${terminalSafe(original)} is removed, but some of its files could not be deleted: ${(cause as Error).message}\n`
            + `They are in ${terminalSafe(path)}\n`
            + "Close programs that use them, or delete that folder with administrator rights. ccc also tries again the next time you use this workspace.");
        this.name = "UndeletableRestError";
    }
}

export function deleteRest(path: string, original: string): void {
    try { rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
    catch (error) { throw new UndeletableRestError(path, original, error); }
}

export function removeDirectoryByQuarantine(
    path: string,
    expectedIdentity: DirectoryIdentity,
    quarantineBase = dirname(path),
    emptyOnly = false,
): void {
    const parentIdentity = captureDirectoryIdentity(dirname(path));
    assertDirectoryIdentity(path, expectedIdentity);
    assertDirectoryIdentity(dirname(path), parentIdentity);
    const quarantine = createPrivateQuarantine(path, quarantineBase);
    try {
        assertDirectoryIdentity(path, expectedIdentity);
        assertDirectoryIdentity(dirname(path), parentIdentity);
        moveAside(path, quarantine.path);
        assertDirectoryIdentity(quarantine.directory, quarantine.directoryIdentity);
        assertQuarantinedIdentity(quarantine.path, expectedIdentity, "directory");
        if (emptyOnly) {
            rmdirSync(quarantine.path);
        } else {
            quarantine.note.change({ state: "deleting" });
            rmSync(quarantine.path, { recursive: true, force: true });
        }
        if (pathExistsStrict(quarantine.path)) {
            throw new Error(`Quarantined workspace directory was not removed: ${quarantine.path}`);
        }
        if (pathExistsStrict(path)) {
            throw new Error(`Workspace path was recreated during deletion: ${path}`);
        }
        removePrivateQuarantine(quarantine);
    } catch (error) {
        try {
            rollbackQuarantinedPath(
                path,
                quarantine,
                expectedIdentity,
                parentIdentity,
                "directory",
            );
        } catch (rollbackError) {
            throw new Error(
                `${(error as Error).message}; quarantine rollback failed: ${(rollbackError as Error).message}`,
                { cause: error },
            );
        }
        throw error;
    }
}

/** Deletes a file, a folder or a link. A link itself, not what it leads to. */
export function removePathByQuarantine(
    path: string,
    expectedIdentity: DirectoryIdentity,
    quarantineBase = dirname(path),
): void {
    const parentIdentity = captureDirectoryIdentity(dirname(path));
    assertEntryIdentity(path, expectedIdentity);
    assertDirectoryIdentity(dirname(path), parentIdentity);
    const quarantine = createPrivateQuarantine(path, quarantineBase);
    try {
        assertEntryIdentity(path, expectedIdentity);
        assertDirectoryIdentity(dirname(path), parentIdentity);
        moveAside(path, quarantine.path);
        assertDirectoryIdentity(quarantine.directory, quarantine.directoryIdentity);
        assertQuarantinedIdentity(quarantine.path, expectedIdentity, "entry");
        quarantine.note.change({ state: "deleting" });
        rmSync(quarantine.path, { recursive: true, force: true });
        if (pathExistsStrict(quarantine.path)) {
            throw new Error(`Quarantined workspace entry was not removed: ${quarantine.path}`);
        }
        removePrivateQuarantine(quarantine);
    } catch (error) {
        try {
            rollbackQuarantinedPath(
                path,
                quarantine,
                expectedIdentity,
                parentIdentity,
                "entry",
            );
        } catch (rollbackError) {
            throw new Error(
                `${(error as Error).message}; quarantine rollback failed: ${(rollbackError as Error).message}`,
                { cause: error },
            );
        }
        throw error;
    }
}
