import { isPlugin, type Connection } from "./issue.js";

export interface MergeRequest { id: string; url: string; state: "open" | "merged" | "closed"; source: string; target: string }
/** An open merge request that waits for the review of the user. `files`: how many it changes, if the service told. */
export interface ReviewRequest { repository: string; number: number; title: string; author: string; url: string; files?: number }
export interface RemoteRepository { id: string; name: string; cloneUrl: string; defaultBranch: string; url?: string }
export interface NewMergeRequest { repository: string; source: string; target: string; title: string; body: string }

/** Servers that take SSH at another name, for networks that let only port 443 through. */
const elsewhere: Record<string,string> = {"ssh.github.com":"github.com","altssh.gitlab.com":"gitlab.com"};
const known = (host: string) => { const name = host.toLowerCase(); return Object.hasOwn(elsewhere,name) ? elsewhere[name] : name; };
/** The server that a remote names. With SSH it can also be an alias of the settings of SSH. */
export const hostOf = (remote: string) => /^(?:[a-z]+:\/\/)?(?:[^@/]*@)?([^/:]+)[/:]/.exec(remote.slice(0,2048))?.[1];
/** Finds the repository name of a git remote at one configured service, or nothing. */
export function repositoryAt(connection: Connection, remote: string): string | undefined {
    const base = /^https?:\/\/([^/]+)(\/.*)?$/.exec(connection.baseUrl);
    // Whoever may write to the folder chooses this text.
    if (!base || isPlugin(connection.kind) || connection.kind.startsWith("jira") || remote.length > 2048) return undefined;
    const [,host,context = ""] = base, name = host.replace(/:\d+$/,"").toLowerCase();
    const web = /^https?:\/\/(?:[^@/]*@)?([^/]+)\/(.+)$/.exec(remote);
    const ssh = /^ssh:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/.exec(remote) ?? (remote.includes("://") ? null : /^(?:[^@/]*@)?([^/:]+):(.+)$/.exec(remote));
    let path: string;
    if (web) {
        if (web[1].toLowerCase() !== host.toLowerCase() || !("/" + web[2]).startsWith(context + "/")) return undefined;
        path = ("/" + web[2]).slice(context.length + 1);
    } else if (ssh && known(ssh[1]) === name) path = ssh[2];
    else return undefined;
    path = path.replace(/^\/+/,"").replace(/\/+$/,"").replace(/\.git$/,"");
    return validRepository(connection.kind,path) ? path : undefined;
}
/** Whether a remote lies at the server of this address. */
export function sameHost(address: string, remote: string) {
    const [,host] = /^https?:\/\/([^/:]+)/.exec(address) ?? [], at = hostOf(remote);
    return host !== undefined && at !== undefined && host.toLowerCase() === known(at);
}
/** Whether an address that a service offers for cloning and the remote of a folder name the same repository. */
export function sameRepository(cloneUrl: string, remote: string) {
    if (cloneUrl === remote) return true;
    const web = /^(https?:\/\/)(?:[^@/]*@)?([^/]+)\//.exec(cloneUrl);
    if (!web) return false;
    const at = {id:"",kind:"gitlab" as const,name:"",baseUrl:web[1] + web[2]}, path = repositoryAt(at,cloneUrl);
    return path !== undefined && path === repositoryAt(at,remote);
}
export function validRepository(kind: Connection["kind"], path: string) {
    const parts = path.split("/");
    return parts.every(p => /^[\w][\w.-]{0,100}$|^\.[\w-][\w.-]{0,100}$/.test(p)) && (kind === "github" ? parts.length === 2 : parts.length >= 2);
}
/** Branch of the service that a mapped base stands for. `refs` are the full names that the folder knows for it. Nothing for a tag or a commit. */
export function targetBranch(base: string, refs: string[]): string | undefined {
    if (base.startsWith("refs/")) return /^refs\/(?:heads|remotes\/[^/]+)\/(.+)$/.exec(base)?.[1];
    if (refs.some(r => r === "refs/heads/" + base || (r.startsWith("refs/remotes/") && r.split("/").slice(3).join("/") === base))) return base;
    if (refs.includes("refs/remotes/" + base)) return base.slice(base.indexOf("/") + 1);
    return refs.includes("refs/tags/" + base) || /^[0-9a-f]{7,64}$/.test(base) ? undefined : base;
}
