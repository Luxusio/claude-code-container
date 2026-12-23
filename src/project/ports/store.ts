import type { Folder, FolderIdentity, Registry } from "../domain/registry.js";

export interface ProjectStore {
    read(): Registry;
    /** Exclusive across processes. Saves only if the operation returns. */
    update<T>(operation: (registry: Registry) => T): T;
}
export interface Folders {
    /** Follows links, so one directory has one path. Fails unless it is a directory. */
    canonical(path: string): Folder;
    /** Makes a new empty folder for a session without a project. Its name begins with the day. */
    fresh(at: number): string;
    /** Whether `fresh` makes its folders beside this one. */
    isFresh(path: string): boolean;
    /** Makes a new empty folder for a project that begins with nothing. */
    named(name: string): string;
    empty(path: string): boolean;
    observe(path: string): FolderIdentity | undefined;
    /** Resolves a relative folder. Fails if it leaves the root, including through a link. */
    within(root: string, relative: string): string;
}
export interface Clock { id(): string; now(): number }
