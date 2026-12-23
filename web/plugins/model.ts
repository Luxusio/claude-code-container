import type { Added, Permission, Provided } from "../../src/plugin/domain/index.js";

/** Everything a version does, as its `plugin.json` says it. */
export interface Content {
    permissions: Permission[]; provides: Provided[]; main?: string; domains: string[]; skills: string[];
    servers: {name: string; runs: string}[]; automations: string[]; needs: {plugin: string; from?: string}[]; views: {title: string; place: ("panel" | "widget")[]}[];
}
export interface Version extends Content {
    revision: string; version: string; at: number; approved: boolean; ran: boolean; added: Added; commit?: string;
}
/** `doubtful`: the name may stand for a secret value. */
export interface FileChange { path: string; change: "added" | "changed" | "removed"; doubtful: boolean }
/** `from` and `base` are the version and the revision that the files are compared with. Without `files` nothing could be compared. */
export interface Waiting extends Version { from?: string; base?: string; files?: FileChange[] }
export interface PackageContent { files: {path: string; size: number; doubtful: boolean}[] }
export interface Setting {
    key: string; title: string; type: "text" | "number" | "boolean" | "choice" | "secret"; choices?: string[]; description?: string;
    value?: string | number | boolean; saved?: boolean;
}
interface Contribution { kind: string; id: string; title: string }
export type Projects = "all" | string[];
export interface Plugin {
    id: string; name: string; description: string; follow: boolean; active?: string; state: "running" | "disabled" | "review" | "failed";
    projects: Projects;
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
    /** Plugins that come with CCC and are not installed. */
    shipped: {id: string; title: string; description: string; path: string}[];
    builtin: {id: string; version: string; contributions: Contribution[]; settings: Setting[]}[];
    plugins: Plugin[];
    projects: {id: string; name: string}[];
}
/** Skills, tools and views are offered in projects. What `main` adds works everywhere. */
export const isPerProject = ({skills,servers,views}: Content) => skills.length + servers.length + views.length > 0;
