/** What the Git requests answer. Types only, shared with the page. */
export type Layer = "staged" | "unstaged" | "untracked" | "conflict";
export type OperationKind = "merge" | "rebase" | "cherry-pick" | "revert" | "am";

export interface Row {
    /** Selects this file in this layer. Never a permission to read a path. */
    id: string;
    /** Changes whenever this side of the file changes. A write passes it back. */
    seen: string;
    path: string;
    /** Earlier path of a renamed file. */
    from?: string;
    code: string;
    layer: Layer;
    submodule?: boolean;
    /** The folder of this submodule is only not yet at the commit that is recorded for it. To record its present one would undo somebody's update. */
    behind?: boolean;
}
export interface Operation {
    kind: OperationKind;
    /** Rebase: branch that is being moved. Merge: current branch. */
    branch?: string;
    /** Merge: commit that is merged in. Rebase: new base. */
    other?: string;
    /** Commit that is applied at the moment. */
    current?: {sha: string; subject: string};
    step?: number;
    steps?: number;
    original?: string;
    /** A series of commits between two of them. `current` is the next one, and nothing is being applied. */
    waiting?: boolean;
    /** Nobody can tell whether `current` was applied: another program committed since Git stopped there. */
    unsure?: boolean;
}
/** What a branch follows, in the words of its settings: the remote, or `.` for this repository, and the name of the branch there. */
export interface Followed { remote: string; merge: string }
export interface Status {
    repository: string;
    /** Same value for all worktrees of one repository. */
    common: string;
    branch: string;
    detached: boolean;
    head: string;
    index: string;
    upstream?: string;
    /** The user said that the work of this branch goes on to its upstream, although that has another name. */
    meant?: boolean;
    ahead?: number;
    behind?: number;
    /** Where the user has told Git to send this branch, if not to the remote that it follows. */
    pushRemote?: string;
    changes: Row[];
    conflicts: number;
    /** The list ends at a limit. */
    truncated: boolean;
    /** Changes that are not in the list because their name is not UTF-8. */
    unlisted: number;
    operation?: Operation;
    /** Git still changes this folder, maybe since before a restart of the server. */
    running?: boolean;
    /** Commands in the configuration of the repository that the user has not allowed. Nothing is written until then. */
    untrusted?: {id: string; commands: string[]};
    /** Git had gone on with an operation when CCC was killed, and the repository was changed before CCC could put the result there. */
    kept?: {id: string; /** Where it had come to, unless a branch leads there. */ commit?: string};
    /** Changes with any branch, tag or stash. */
    refs: string;
    /** Changes with anything above. Pass it back to ask for news cheaply. */
    stamp: string;
}
export interface DiffResult {
    lines: string[];
    binary: boolean;
    truncated: boolean;
    /** Identifies both sides completely. Required to stage single lines. */
    patch: string;
    seen?: string;
    /** Single lines can be staged. */
    partial: boolean;
    note?: string;
    oldMode?: string;
    newMode?: string;
}
export interface FileChange { path: string; from?: string; code: string; added?: number; deleted?: number;
    /** Of a present change: the row, and what identifies its content. */
    id?: string; seen?: string }
export interface CommitInfo { sha: string; subject: string; author: string; at: number }
export interface CommitDetail extends CommitInfo { email: string; committer: string; committedAt: number; body: string; parents: string[]; files: FileChange[]; truncated: boolean }

export interface GraphRow extends CommitInfo {
    parents: string[];
    refs: {name: string; kind: "head" | "remote" | "tag" | "stash"; current?: boolean}[];
    lane: number;
    /** Lanes that pass by, end in, and leave this commit. */
    through: number[];
    into: number[];
    out: number[];
}
/** The first lane belongs to HEAD from the top on, so that the uncommitted changes above it lead there. `work` is the first
 *  line where another commit joins that lane, or the line of HEAD. Undefined if HEAD is not in this history. */
export interface GraphPage { graph: string; total: number; capped: boolean; from: number; rows: GraphRow[]; at?: number; work?: number; reset?: boolean;
    /** The commit that HEAD was at, if the history was read anew for this page. Empty before the first commit. */
    head?: string }

export interface Branch { name: string; ref: string; sha: string; at: number; subject: string; upstream?: string; track?: string; current: boolean; worktree?: string; published?: boolean;
    /** The branch that this one is only another name of. */
    alias?: string }
export interface Tag { name: string; ref: string; sha: string; annotated: boolean }
export interface Stash { sha: string; name: string; message: string; at: number }
export interface Worktree {
    id: string;
    path: string;
    name: string;
    main: boolean;
    here: boolean;
    head: string;
    branch?: string;
    locked?: string;
    missing: boolean;
    /** Its drive does not answer, so nobody knows whether the folder is there. */
    away?: true;
    /** `away` because it lies on another computer, which CCC does not contact unasked. */
    elsewhere?: true;
    /** Registered inside a container. Only that container knows whether the folder exists. */
    container: boolean;
    /** Branches that an unfinished rebase or bisect in this copy will still move. */
    holds?: string[];
    project?: string;
    checkout?: string;
    sessions: {id: string; title: string; project: string}[];
    /** Undefined: not looked at, or not readable. */
    changes?: number;
}
export interface References { branches: Branch[]; remotes: Branch[]; tags: Tag[]; stashes: Stash[]; worktrees: Worktree[]; remoteNames: string[]; truncated: boolean }
/** A commit that nothing leads to any more, such as the tip of a deleted branch or a deleted stash. */
export interface LostCommit extends CommitInfo { stash: boolean }
export interface ReflogEntry { sha: string; name: string; action: string; at: number; subject: string; lost: boolean }

export interface ConflictSide { label: string; exists: boolean; text?: string; binary?: boolean; tooLarge?: boolean }
export interface Conflict { id: string; seen: string; path: string; kind: string; /** How many characters the marks have, if not 7. */ markers?: number; base: ConflictSide; ours: ConflictSide; theirs: ConflictSide; result: ConflictSide & {editable: boolean; crlf: boolean} }

/** One thing the user can ask for. Commits are named by their full ID, branches by their full ref. */
export type Request =
    | {kind: "stage" | "unstage"; files: string[]}
    | {kind: "stage-lines" | "unstage-lines"; file: string; lines: number[]}
    | {kind: "commit"; message: string; amend?: boolean; rewrite?: boolean}
    | {kind: "fetch"; remote: string; /** A branch there that the user wants to have. */ branch?: string}
    /** `unattended`: nobody looks at it. No hook of this repository runs then, because a session can write hooks. The page cannot ask for it. */
    | {kind: "push"; remote: string; target: string; upstream?: boolean; rewrite?: boolean; unattended?: boolean}
    /** `track`: begins at this remote branch and follows it. `follow`: begins at `from` and follows this remote branch. `restore`: what
     *  the deleted branch followed. The branch comes back even if that is not there any more. */
    | {kind: "branch-create"; name: string; from: string; track?: string; follow?: string; restore?: Followed; switch?: boolean; loose?: boolean}
    | {kind: "branch-rename"; branch: string; name: string}
    | {kind: "branch-delete"; branch: string; unmerged?: boolean}
    | {kind: "switch"; branch: string; loose?: boolean}
    | {kind: "merge"; source: string; mode: "ff" | "no-ff" | "ff-only"}
    | {kind: "rebase"; onto: string; published?: boolean}
    | {kind: "cherry-pick" | "revert"; commit: string}
    /** Takes back the last commit. Its content stays staged. */
    | {kind: "uncommit"; commit: string; published?: boolean}
    | {kind: "tag-create"; name: string; from: string}
    | {kind: "continue" | "skip" | "abort"; hidden?: boolean}
    | {kind: "resolve"; file: string; choice: "ours" | "theirs" | "file" | "content" | "delete"; content?: string; markers?: boolean}
    | {kind: "worktree-add"; from: string; branch?: string; detach?: boolean}
    | {kind: "worktree-remove"; worktree: string; ignored?: boolean; missing?: boolean}
    | {kind: "worktree-lock"; worktree: string; locked: boolean}
    | {kind: "worktree-connect"; worktree: string}
    | {kind: "stash"; message: string; untracked: boolean; files?: string[]}
    /** `drop`: the stash goes once it was applied completely. */
    | {kind: "stash-apply"; stash: string; drop?: boolean}
    | {kind: "stash-drop"; stash: string};
export type RequestKind = Request["kind"];

/** What a request would do. `ids` go back with the request. If one of them differs by then, nothing is written. */
export interface Preview {
    ids: Record<string,string>;
    /** The request would be refused for this reason. */
    blocked?: {code: string; message: string};
    /** It is only blocked until the user allows this. The answer goes to `gitTrust` together with the request. */
    untrusted?: {id: string; commands: string[]};
    /** Name of the request field that must be true, and why. */
    confirm?: {field: string; message: string};
    warnings: string[];
    facts: {
        branch?: string;
        head?: string;
        target?: string;
        targetSha?: string;
        base?: string;
        fastForward?: boolean;
        author?: string;
        commits?: CommitInfo[];
        commitCount?: number;
        /** Commits that disappear from the target. */
        lost?: CommitInfo[];
        files?: FileChange[];
        /** All of them, if `files` is only a part. */
        fileCount?: number;
        /** Hooks of this repository that will run. */
        hooks?: string[];
        conflicts?: string[];
        path?: string;
        remoteUrl?: string;
        /** Files that are lost: staged ones that Git ignores as soon as they are not staged, ignored ones of a working copy, or edits that Git was told to hide. */
        ignored?: string[];
        /** Tags in submodules and clones of a working copy that alone hold commits. */
        tags?: string[];
    };
}
export interface Outcome {
    state: "done" | "conflict";
    head?: string;
    branch?: string;
    /** What a deleted branch followed. */
    upstream?: Followed;
    checkout?: string;
    /** The commit holds something else than the confirmed index, for example after a hook. */
    altered?: FileChange[];
    note?: string;
}
export interface PointState { checkout: string; name: string; head?: string; branch?: string; changes?: number; more?: boolean; operation?: OperationKind; problem?: string;
    submodules: {path: string; recorded: string; actual?: string; state: "same" | "different" | "missing" | "unreadable" | "skipped"}[] }
/** Git state that the user recorded at a moment of a conversation. */
export interface Point { id: string; project: string; session: string; at: number; note: string; states: PointState[] }
export interface RepositorySummary { checkout: string; name: string; path: string; problem?: string; common?: string; branch?: string; detached?: boolean; head?: string; changes?: number; truncated?: boolean; ahead?: number; behind?: number; operation?: OperationKind; sessions: number;
    /** CCC made this branch for a shared copy, because another folder has the one that it stands for. Its work belongs to `upstream`. */
    standIn?: {branch: string; upstream: string} }
