import type { CheckoutState, LeavingFolder } from "../../project/domain/index.js";
import type { Base, FolderIdentity, GitLink, Records } from "../domain/records.js";
import type { LeftContainer } from "../domain/removal.js";

export interface Status {
    head?: string;
    branch?: string;
    upstream?: string;
    ahead?: number;
    behind?: number;
    changes: number;
    /** Changes other than files that are merely absent. */
    edits: number;
}
export interface Leftovers {
    unpushed: number;
    commits: {sha: string; subject: string}[];
    /** All names, folders as a whole. */
    ignored: string[];
    submodules: boolean;
    submoduleWork: string[];
    /** Folders that stay and use a repository in this one. They would break without it. */
    users: string[];
    /** Commits in submodules and nested clones that exist nowhere else, each with its repository and the names that lead to it. */
    lost: string[];
    /** Submodules and nested clones that Git cannot read, so nobody knows what is in them. */
    unreadable: string[];
    /** Edited files that Git was told to skip. */
    hidden: string[];
    /** Repositories in ignored directories that hold work of their own. */
    nested: string[];
}
/** Real Git state. Nothing here repairs links, prunes registrations, touches the folder of a user or runs a program that a repository names. */
export interface Git {
    link(path: string): GitLink;
    /** The working tree that this folder without a Git marker lies in. */
    enclosing(path: string): string | undefined;
    /** `except`: names of working trees below it that are looked at on their own. */
    status(path: string, except?: readonly string[]): Promise<Status>;
    /** Changed files that another program keeps from everyone, so that nobody can tell what is in them. Only Windows has them. */
    open(path: string): Promise<string[]>;
    /** Submodules without files, as Git leaves them in a new worktree. */
    emptySubmodules(path: string): Promise<number>;
    operation(directory: string): string | undefined;
    locked(directory: string): boolean;
    /** What would be lost with this folder. `branch` is deleted with it and does not count as another place. */
    leftovers(path: string, branch?: string, except?: readonly string[]): Promise<Leftovers>;
    /** What only the registration of a worktree still holds of its submodules, for a folder that is gone. */
    registeredWork(common: string, path: string): Promise<{work: string[]; users: string[]; lost: string[]; unreadable: string[]}>;
    /** Files that are not as in the commit, also for a checkout that broke off. A new checkout would keep those that were added and overwrite the changed ones. */
    foreign(path: string, commit: string): Promise<{added: string[]; changed: string[]}>;
    /** Git holds the index of this worktree, as during its first checkout. */
    preparing(directory: string): boolean;
    contains(path: string, commit: string): Promise<boolean>;
    /** The first commit that the current one goes back to. Every clone has the same. */
    firstCommit(path: string): Promise<string | undefined>;
    /** Clones into a new folder. Answers `false` for the branch if the remote has no commits. */
    clone(url: string, directory: string): Promise<{defaultBranch?: string}>;
    origin(common: string): Promise<{url?: string; defaultBranch?: string}>;
    /** Fetches from this address, whatever the settings of the repository say now. */
    refresh(common: string, url: string): Promise<{defaultBranch?: string}>;
    /** Whether the default branch at this address has the same history as what is here. Changes no branch and no setting. */
    serves(common: string, url: string): Promise<boolean>;
    /** Where Git itself fetches and pushes from now on. An address of its own for Push stays, unless it is a `former` one. */
    setOrigin(common: string, url: string, former: (url: string) => boolean): Promise<void>;
    /** Every ref or commit that a name can stand for. */
    candidates(common: string, name: string): Promise<Base[]>;
    /** Local branches with this name, or that follow origin/<name>. `path` is the folder that uses the branch. */
    followers(common: string, name: string): Promise<(Base & {path?: string})[]>;
    /** A local branch that leaves no room for this name: Git keeps `a` and `a/b` as a file and a folder, so only one of them can exist. */
    obstacle(common: string, name: string): Promise<string | undefined>;
    ancestor(common: string, older: string, newer: string): Promise<boolean>;
    /** `away`: on another computer, so nothing may open it unasked. */
    worktrees(common: string): Promise<{path: string; branch?: string; away?: true}[]>;
    /** The commit of a local branch. Undefined only if there is none: a damaged one is refused. */
    branch(common: string, name: string): Promise<string | undefined>;
    /** Whether another branch, a remote branch or a tag holds this commit of the branch too. Refused if any of them cannot be read. */
    heldElsewhere(common: string, name: string, commit: string): Promise<boolean>;
    createBranch(common: string, name: string, start: string): Promise<void>;
    follow(common: string, name: string, upstream: string): Promise<void>;
    /** Only if the branch still points at `at`. */
    deleteBranch(common: string, name: string, at: string): Promise<boolean>;
    addWorktree(common: string, path: string, branch: string): Promise<void>;
    /** `false` until the files of a new worktree are complete. */
    complete(directory: string): Promise<boolean>;
    fill(path: string, branch: string): Promise<void>;
    removeWorktree(common: string, path: string, force: boolean): Promise<void>;
}
export interface Places {
    exists(path: string): boolean;
    /** Whether its drive does not answer. Then `exists` says nothing. */
    isAway(path: string): boolean;
    canonical(path: string): string;
    identity(path: string): FolderIdentity | undefined;
    /** Whether `path` lies below `folder`. Not true for the folder itself. */
    below(folder: string, path: string): boolean;
    /** Folder for a new worktree, beside its source. */
    beside(common: string, branch: string): string;
    branchName(name: string): string;
    /** Whether the file system has no room for a name in it. */
    isTooLong(path: string): boolean;
    /** Where a managed original lives. One place per repository. */
    original(key: string, name: string): string;
    /** Runs `fill` on a new folder and moves the finished result into place. Removes what earlier attempts left. */
    publish(directory: string, fill: (partial: string) => Promise<void>): Promise<void>;
    digest(text: string): string;
}
/** A session of CCC, in the words of the page. */
export interface SessionView { id: string; title: string; projectName: string; /** The user has closed it, and its program ends by itself in a moment. */ closing?: boolean }
export interface Store { read(): Records; update<T>(change: (records: Records) => T): T }
export interface ProjectView { id: string; name: string; archived: boolean; checkouts: {id: string; path: string; state: CheckoutState}[] }
/** `path` is where the folder really is, `recorded` where the project has it, `earlier` where the project had it before. */
export interface LocatedCheckout { recorded: string; earlier: string[]; identity: FolderIdentity }
export interface LocatedProject extends ProjectView { checkouts: (ProjectView["checkouts"][number] & LocatedCheckout)[] }
export interface Registry {
    list(archived?: boolean): ProjectView[];
    /** All projects. A folder that was moved and not connected again is found if it is at or below one of `places`. */
    located(places: readonly string[]): LocatedProject[];
    connect(project: string, path: string): ProjectView;
    relink(project: string, checkout: string, path: string): ProjectView;
    /** Ends the connection only if it still leads to the folder with this identity. `last`: the project has no other folder. */
    release(project: string, checkout: string, identity: FolderIdentity): "done" | "changed" | "last";
}
/** Removals of folders that run right now, whichever panel began them. */
export interface Removals {
    during<T>(path: string, work: () => Promise<T>): Promise<T>;
    /** Also true while a Git process goes on that outlived its server. */
    isRunning(path: string): boolean;
}
export interface Ports {
    git: Git;
    places: Places;
    store: Store;
    projects: Registry;
    /** Exclusive across processes, by name. */
    exclusive<T>(name: string, work: () => Promise<T>): Promise<T>;
    /** The lock that every CCC change of this shared Git directory takes, also from the Git panel. */
    guard<T>(common: string, work: () => Promise<T>): Promise<T>;
    operations: {run<T>(id: string, meaning: string, write: () => Promise<T>, reconcile: () => Promise<{result: T} | "not-done" | undefined>): Promise<T>};
    /** Checkout IDs of sessions that may still run. */
    busy(project: string): Promise<string[]>;
    /** `here`: sessions that may still run in this folder or below it, wherever they were started from, or that name one
     *  of these connections.
     *  `unlocated`: others that may work here too, because a folder they were started with cannot be found.
     *  `known`: folders where a connected one may be now, if it was moved. */
    sessionsIn(path: string, known: readonly string[], connections: {project: string; id: string}[]): Promise<{here: SessionView[]; unlocated: SessionView[]}>;
    /** Sessions of the ccc command and running containers that use this folder. `unknown`: no session, but the containers cannot be asked. */
    outsideUsers(path: string): Promise<number | "unknown">;
    /** Containers that stand still. Without this port nobody looks for them. */
    containers?: {
        /** By path, only of those that have any. */
        stopped(paths: string[]): Promise<Map<string,string[]>>;
        /** Deletes them after their folder. Answers those that stay. */
        discard(path: string, names: string[]): Promise<LeftContainer[]>;
    };
    /** Throws while something else of CCC still needs this folder or one below it, whether a project has it or not. */
    beforeRemove?(folder: LeavingFolder): Promise<void>;
    /** Keeps sessions from starting in this folder or below it until the returned function is called. Throws while one is starting. */
    holdFolder?(path: string): () => void;
    removals: Removals;
    changed(project: string): void;
    clock: {id(): string; now(): number};
}
