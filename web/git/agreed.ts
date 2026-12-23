import type { Preview } from "../../src/git/domain/model";

/** What the user has read in a dialog and agreed to, kept in this browser for each repository: the hooks of a commit and the address
 *  of a push. A session can change both, so the identity from the preview is kept and not the name. */
const key = "ccc-git-agreed", most = 200;
const termsOf = (common: string, {ids,facts}: Preview) => [facts.hooks?.length && "hooks " + ids.hooks,facts.remoteUrl && "address " + ids.address]
    .filter(term => typeof term === "string").map(term => common + " " + term);
let kept: string[] | undefined;
function all() {
    if (kept) return kept;
    try {
        const found: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
        kept = Array.isArray(found) ? found.filter(term => typeof term === "string") : [];
    } catch { kept = []; }
    return kept;
}
export const isAgreed = (common: string, preview: Preview) => termsOf(common,preview).every(term => all().includes(term));
export function agreedTo(common: string, preview: Preview) {
    const terms = termsOf(common,preview);
    if (!terms.length) return;
    kept = [...all().filter(term => !terms.includes(term)),...terms].slice(-most);
    try { localStorage.setItem(key,JSON.stringify(kept)); } catch { /* Asked again after a reload. */ }
}
