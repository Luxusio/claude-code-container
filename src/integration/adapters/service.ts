import type { BuiltinKind, Connection, Issue, RemoteRepository, ReviewRequest } from "../domain/index.js";
import type { IssueChanges, IssuePage, MergeRequests } from "../ports/index.js";
import { github } from "./github.js";
import { gitlab } from "./gitlab.js";
import type { HttpOptions } from "./http.js";
import { jira } from "./jira.js";

/** What CCC uses of one outside service. */
export interface Service {
    /** Account of the token. A plugin does not tell it. */
    me?(signal?: AbortSignal): Promise<{id: string; name: string}>;
    /** `fields`: names or IDs that the mapping reads. */
    search(query: string, fields: string[], max: number, signal?: AbortSignal): Promise<IssuePage>;
    get(key: string, fields: string[], signal?: AbortSignal): Promise<Issue>;
    repositories?(query: string, signal?: AbortSignal): Promise<RemoteRepository[]>;
    /** Whether the account may push to this repository. Refused or not found if it cannot even see it. */
    mayWrite?(repository: string, signal?: AbortSignal): Promise<boolean>;
    mergeRequests?(signal?: AbortSignal): MergeRequests;
    /** What automations may change at an issue. */
    changes?(signal?: AbortSignal): IssueChanges;
    /** The first of those that wait for the review of the user. */
    reviews?(max: number, signal?: AbortSignal): Promise<ReviewRequest[]>;
}
const kinds = {"jira-cloud":jira,"jira-server":jira,github,gitlab};
/** `signal` of the options ends every call of this service. */
export function service(connection: Connection & {kind: BuiltinKind}, token: () => string, options: HttpOptions = {}): Service & Required<Pick<Service,"me">> {
    const made = kinds[connection.kind](connection,token,options);
    return {...made,search(query,fields,max,signal) {
        const deadline = AbortSignal.timeout(options.searchMs ?? 60000);
        return made.search(query,fields,max,signal ? AbortSignal.any([signal,deadline]) : deadline);
    }};
}
