import type { Preview, Status } from "../../src/git/domain/model";

/** What the user has read in a dialog and agreed to, kept in this browser for each repository: the address of a push, and that
 *  a branch goes to one of another name. A session can change the address, so the identity from the preview is kept and not the name. Hooks are allowed on the server, like commands in the settings. */
const key = "ccc-git-agreed", most = 200;
const termsOf = (common: string, {ids,facts}: Preview) => facts.remoteUrl ? [common + " address " + ids.address] : [];
let kept: string[] | undefined;
function all() {
    if (kept) return kept;
    try {
        const found: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
        kept = Array.isArray(found) ? found.filter(term => typeof term === "string") : [];
    } catch { kept = []; }
    return kept;
}
function keep(terms: string[]) {
    kept = [...all().filter(term => !terms.includes(term)),...terms].slice(-most);
    try { localStorage.setItem(key,JSON.stringify(kept)); } catch { /* Asked again after a reload. */ }
}
export const isAgreed = (common: string, preview: Preview) => termsOf(common,preview).every(term => all().includes(term));
export function agreedTo(common: string, preview: Preview) {
    const terms = termsOf(common,preview);
    if (terms.length) keep(terms);
}
type Followed = Pick<Status,"common" | "branch" | "upstream">;
const pairOf = ({common,branch,upstream}: Followed) => JSON.stringify([common,"follows",branch,upstream]);
/** The work of this branch belongs to the remote branch of another name that it follows. */
export const isMeant = (status: Followed) => all().includes(pairOf(status));
export const meant = (status: Followed) => { keep([pairOf(status)]); };
