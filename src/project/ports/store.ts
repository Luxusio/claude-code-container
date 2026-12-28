import type { Folder, FolderIdentity, KnownFolder, Registry } from "../domain/registry.js";

export interface ProjectStore {
    /** Only to look at. */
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
    /** Set for another working tree of a repository, as Git recorded it. `origin`: the folder it was made from. `sure`: that knows it too. */
    tree(path: string): {origin: string; branch?: string; sure: boolean} | undefined;
    observe(path: string): FolderIdentity | undefined;
    /** Resolves a relative folder. Fails if it leaves the root, including through a link. */
    within(root: string, relative: string): string;
}
export interface ProjectFolders extends Folders {
    /** Takes a folder away that `fresh` or `named` just made, unless something is in it. */
    discard(path: string): void;
}
/** Drives that do not answer. Looking at a folder there would stop the whole server until the system gives up. */
export interface Drives {
    /** Whether this path is on one, by the folders that were asked about or by its identity. */
    isAway(path: string, identity?: FolderIdentity): boolean;
    /** Resolves as soon as each drive answered or is known to be away. */
    look(folders: readonly KnownFolder[]): Promise<void>;
    /** One went away or is back. Answers with the way to end this. */
    onChange(listener: () => void): () => void;
}
export interface Clock { id(): string; now(): number }
