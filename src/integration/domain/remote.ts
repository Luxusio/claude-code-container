import type { Connection } from "./issue.js";

export interface MergeRequest { id: string; url: string; state: "open" | "merged" | "closed"; source: string; target: string }
export interface RemoteRepository { id: string; name: string; cloneUrl: string; defaultBranch: string; url?: string }
export interface NewMergeRequest { repository: string; source: string; target: string; title: string; body: string }

/** Finds the repository name of a git remote at one configured service, or nothing. */
export function repositoryAt(connection: Connection, remote: string): string | undefined {
    const base = /^https?:\/\/([^/]+)(\/.*)?$/.exec(connection.baseUrl);
    if (!base || connection.kind.startsWith("jira")) return undefined;
    const [,host,context = ""] = base, name = host.replace(/:\d+$/,"").toLowerCase();
    const web = /^https?:\/\/(?:[^@/]*@)?([^/]+)\/(.+)$/.exec(remote);
    const ssh = /^ssh:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/.exec(remote) ?? (remote.includes("://") ? null : /^(?:[^@/]*@)?([^/:]+):(.+)$/.exec(remote));
    let path: string;
    if (web) {
        if (web[1].toLowerCase() !== host.toLowerCase() || !("/" + web[2]).startsWith(context + "/")) return undefined;
        path = ("/" + web[2]).slice(context.length + 1);
    } else if (ssh && ssh[1].toLowerCase() === name) path = ssh[2];
    else return undefined;
    path = path.replace(/^\/+/,"").replace(/\/+$/,"").replace(/\.git$/,"");
    return validRepository(connection.kind,path) ? path : undefined;
}
export function validRepository(kind: Connection["kind"], path: string) {
    const parts = path.split("/");
    return parts.every(p => /^[\w][\w.-]{0,100}$|^\.[\w-][\w.-]{0,100}$/.test(p)) && (kind === "github" ? parts.length === 2 : parts.length >= 2);
}
