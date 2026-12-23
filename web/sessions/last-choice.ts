/** What the user started last, kept in this browser. `usual`: the saved defaults at that time. A default that was changed
 *  since then is the later wish, so it wins. */
export interface Usual { tool: string; environment: string; profile: string }
export interface Last { runtime?: string; place?: {environment: string; profile: string} }

const key = "ccc-last-start", text = (value: unknown) => typeof value === "string";
export function rememberChoice(usual: Usual, last: Required<Last>) {
    try { localStorage.setItem(key,JSON.stringify({usual,last})); } catch { /* The defaults are offered again. */ }
}
export function lastChoice(usual: Usual): Last {
    try {
        const {usual:then,last} = JSON.parse(localStorage.getItem(key) ?? "") as {usual: Usual; last: Required<Last>};
        const {environment,profile} = last.place;
        return {
            ...(then.tool === usual.tool && text(last.runtime) ? {runtime:last.runtime} : {}),
            ...(then.environment === usual.environment && then.profile === usual.profile && text(environment) && text(profile) ? {place:{environment,profile}} : {}),
        };
    } catch { return {}; }
}
