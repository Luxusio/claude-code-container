import { RepositoryError, type Base } from "./records.js";

/** Picks the one commit a name stands for. Two different commits under one name are never decided here. */
export function chooseBase(name: string, found: Base[], managed: boolean, repository?: string): Base {
    // Local branches of a managed original hold work in progress of somebody. They are a base only under their full name.
    const local = managed && !name.startsWith("refs/") ? found.filter(f => f.ref.startsWith("refs/heads/")) : [];
    found = found.filter(f => !local.includes(f));
    if (!found.length) throw new RepositoryError("base-missing","The base " + name + " does not exist in this repository. Fetch it or choose another one.",{base:name,candidates:local});
    if (new Set(found.map(f => f.sha)).size > 1)
        throw new RepositoryError("base-ambiguous","The base " + name + " stands for different commits. Choose one of them.",{base:name,candidates:found,...(repository ? {repository} : {})});
    const rank = (ref: string) => ref.startsWith("refs/heads/") ? 0 : ref.startsWith("refs/remotes/") ? 1 : 2;
    return [...found].sort((a,b) => rank(a.ref) - rank(b.ref))[0];
}
/** The branch that finished work goes back to. Undefined for a tag or a plain commit. */
export const targetBranch = (ref: string) => /^refs\/(?:heads|remotes\/[^/]+)\/(.+)$/.exec(ref)?.[1];
