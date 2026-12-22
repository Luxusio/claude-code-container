export interface Version {
    revision: string; version: string; at: number; approved: boolean; ran: boolean; permissions: string[]; added: string[]; capabilities: string[];
    commit?: string;
}
/** `doubtful`: the name may stand for a secret value. */
export interface FileChange { path: string; change: "added" | "changed" | "removed"; doubtful: boolean }
/** `from` and `base` are the version and the revision that the files are compared with. Without `files` nothing could be compared. */
export interface Waiting extends Version { from?: string; base?: string; files?: FileChange[] }
export interface PackageContent { files: {path: string; size: number; doubtful: boolean}[]; omitted: string[] }
export interface Setting {
    key: string; title: string; type: "text" | "number" | "boolean" | "choice" | "secret"; choices?: string[]; description?: string;
    value?: string | number | boolean; saved?: boolean;
}
interface Contribution { kind: string; id: string; title: string }
export interface Extension {
    id: string; name: string; description: string; follow: boolean; active?: string; state: "running" | "disabled" | "review" | "failed";
    source: {type: "folder"; path: string} | {type: "git"; url: string; ref?: string; commit: string} | {type: "file"; name: string};
    waiting?: Waiting; versions: Version[]; problem?: {code: string; message: string; at: number; revision?: string; output?: string};
    settings: Setting[]; contributions: Contribution[]; output: string; inUse: number;
    /** Private files of the source that are not in the copy. */
    omitted: string[];
    /** Files in the copy whose names may stand for secret values. */
    doubtful: string[];
}
export interface List {
    kit?: string;
    builtin: {id: string; version: string; contributions: Contribution[]; settings: Setting[]}[];
    extensions: Extension[];
}
