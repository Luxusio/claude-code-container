import type { Folder, FolderIdentity, Registry } from "../domain/registry.js";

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
/** The identity is missing for a folder that is only planned. */
export interface WatchedFolder { path: string; identity?: FolderIdentity }
/** Drives that do not answer. Looking at a folder there would stop the whole server until the system gives up. */
export interface Drives {
    /** Whether this path is one of the folders on them that were asked about, or below one. Also if it is to be asked about and never was: its question
     *  can wait behind others for long, and touching it could stop the server as well. */
    isAway(path: string): boolean;
    /** Whether it is being asked about again. Until then what was known about it counts. */
    isPending(path: string): boolean;
    /** Resolves as soon as each folder answered or counts as away, no more can be asked, or after a few seconds. Repeated by itself as long as one is away. */
    look(folders: readonly WatchedFolder[]): Promise<void>;
    /** More folders for every look. */
    include(source: () => readonly WatchedFolder[]): void;
    /** Somebody just opened or made this folder, so it needs no question before it is used. */
    answered(folder: WatchedFolder): void;
    /** One went away or is back. Answers with the way to end this. */
    onChange(listener: () => void): () => void;
}
export interface Clock { id(): string; now(): number }
