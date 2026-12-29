import { CccError } from "../../failure/domain/index.js";

/** `folder` belongs to the user and is never deleted. `managed` is an original that CCC cloned once for this computer. */
export interface Repository {
    id: string;
    kind: "folder" | "managed";
    name: string;
    /** Shared Git directory. Updated when a connected folder is found at a new place. */
    common: string;
    /** Only for managed originals. */
    key?: string;
    url?: string;
    defaultBranch?: string;
}
export interface Base { ref: string; sha: string }
export interface FolderIdentity { device: string; inode: string; born: string }
/** A worktree that CCC made. Written before Git runs, so an interrupted request can be continued. */
export interface Copy {
    id: string;
    request: string;
    project: string;
    repository: string;
    path: string;
    branch: string;
    /** The commit the worktree starts from. Differs from the base when an existing branch is continued. */
    start: string;
    base: Base;
    /** CCC created the branch, so it may delete it with the copy. */
    newBranch: boolean;
    upstream?: string;
    /** Made for the sessions of the project to share. Every other copy belongs to one task. */
    shared?: boolean;
    state: "planned" | "ready" | "removing";
    /** Its connection. Kept when it ends. */
    checkout?: string;
    /** Where it was before it was moved. */
    earlier?: string[];
    /** Commit that was checked as safe when its removal began. */
    last?: string;
    identity?: FolderIdentity;
    /** Identity of its entry in .git/worktrees. Stays the same when the folder is moved to another volume. */
    registration?: FolderIdentity;
    at: number;
}
/** The same directory. The device number of an external volume changes when it is mounted again. */
export const isSame = (a?: FolderIdentity, b?: FolderIdentity) => a !== undefined && a.inode === b?.inode && a.born === b.born;
export interface Member {
    repository: string;
    /** The latest commit that CCC saw. */
    head?: string;
    /** The first commit of its history. */
    root?: string;
}
export interface Records {
    repositories: Repository[];
    copies: Copy[];
    /** Checkout ID to repository. Keeps the repository ID when a folder is missing or has moved. */
    members: Record<string, Member>;
}
export type GitLink = {kind: "none"} | {kind: "repository" | "worktree"; common: string; directory: string}
    | {kind: "broken"; reason: "source-missing" | "path-mismatch"};

export class RepositoryError extends CccError {
    constructor(code: string, message: string, details?: unknown) {
        super(code,message,{details});
        this.name = "RepositoryError";
    }
}

/** Systems and Git count bytes, and most letters outside of English have more than one. */
export const tooLong = () => new RepositoryError("branch-invalid","This branch name is too long. Use a shorter one.",{long:true});

const localName = (common: string) => {
    const parts = common.split(/[\\/]/).filter(Boolean);
    const last = parts.pop() ?? "repository";
    return last === ".git" ? parts.pop() ?? "repository" : last.replace(/\.git$/,"");
};
/** Which repository a connected folder belongs to. Mutates the records. `exists` tells whether a path is still there. */
export function assign(records: Records, checkout: string, link: GitLink, id: () => string, exists: (path: string) => boolean): Repository | undefined {
    const known = records.repositories.find(r => r.id === records.members[checkout]?.repository);
    if (link.kind === "none" || link.kind === "broken") return known;
    let found = records.repositories.find(r => r.common === link.common);
    // The repository has moved, unless others still use it where it was. Then this folder was connected to another clone.
    const isShared = () => records.copies.some(c => c.repository === known?.id) || Object.entries(records.members).some(([other,m]) => other !== checkout && m.repository === known?.id);
    if (!found && known?.kind === "folder" && !(exists(known.common) && isShared())) {
        known.common = link.common;
        known.name = localName(link.common);
        found = known;
    }
    if (!found) {
        found = {id:id(),kind:"folder",name:localName(link.common),common:link.common};
        records.repositories.push(found);
    }
    if (records.members[checkout]?.repository !== found.id) records.members[checkout] = {repository:found.id};
    return found;
}
