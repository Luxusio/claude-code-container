import type { Connection, Issue, RemoteRepository } from "../domain/index.js";
import type { IssuePage, MergeRequests } from "../ports/index.js";
import { github } from "./github.js";
import { gitlab } from "./gitlab.js";
import type { HttpOptions } from "./http.js";
import { jira } from "./jira.js";

/** What CCC uses of one outside service. */
export interface Service {
    /** Account of the token. */
    me(signal?: AbortSignal): Promise<{id: string; name: string}>;
    /** `fields`: names or IDs that the mapping reads. */
    search(query: string, fields: string[], max: number, signal?: AbortSignal): Promise<IssuePage>;
    get(key: string, fields: string[], signal?: AbortSignal): Promise<Issue>;
    repositories?(query: string, signal?: AbortSignal): Promise<RemoteRepository[]>;
    mergeRequests?(signal?: AbortSignal): MergeRequests;
}
export function service(connection: Connection, token: () => string, options?: HttpOptions): Service {
    if (connection.kind === "github") return github(connection,token,options);
    if (connection.kind === "gitlab") return gitlab(connection,token,options);
    return jira(connection,token,options);
}
