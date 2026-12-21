import { RepositoryError, type Base } from "./records.js";

/** Picks the one commit a name stands for. Two different commits under one name are never decided here. */
export function chooseBase(name: string, found: Base[], managed: boolean): Base {
    // Local branches of a managed original only hold work in progress. Its base is the remote.
    const remote = managed ? found.find(f => f.ref === "refs/remotes/origin/" + name) : undefined;
    if (remote) return remote;
    if (!found.length) throw new RepositoryError("base-missing","The base " + name + " does not exist in this repository. Fetch it or choose another one.",{base:name});
    if (new Set(found.map(f => f.sha)).size > 1)
        throw new RepositoryError("base-ambiguous","The base " + name + " stands for different commits. Choose one of them.",{base:name,candidates:found});
    const rank = (ref: string) => ref.startsWith("refs/heads/") ? 0 : ref.startsWith("refs/remotes/") ? 1 : 2;
    return [...found].sort((a,b) => rank(a.ref) - rank(b.ref))[0];
}
/** The branch that finished work goes back to. Undefined for a tag or a plain commit. */
export const targetBranch = (ref: string) => /^refs\/(?:heads|remotes\/[^/]+)\/(.+)$/.exec(ref)?.[1];
