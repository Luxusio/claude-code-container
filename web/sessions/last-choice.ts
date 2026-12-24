/** What the user started last, kept in this browser. `usual`: the saved defaults at that time. A default that was changed
 *  since then is the later wish, so it wins. The tool counts for every project, the place only for the project it was chosen in:
 *  "this computer" for one project must not take the container away from another. */
export interface Usual { tool: string; environment: string; profile: string }
export interface Place { environment: string; profile: string }
export interface Last { runtime?: string; place?: Place }
interface Kept { usual: Usual; runtime?: string; places?: Record<string, Place & {usual: Place}> }

const key = "ccc-last-start", many = 100, text = (value: unknown) => typeof value === "string";
function kept(): Kept | undefined {
    try { return JSON.parse(localStorage.getItem(key) ?? "null") as Kept | null ?? undefined; } catch { return undefined; }
}
export function rememberChoice(project: string, usual: Usual, last: {runtime: string; place: Place}) {
    const {[project]:_,...others} = kept()?.places ?? {}, {environment,profile} = usual;
    // The latest is the last entry, so the oldest go first.
    const places = Object.fromEntries([...Object.entries(others),[project,{...last.place,usual:{environment,profile}}] as const].slice(-many));
    try { localStorage.setItem(key,JSON.stringify({usual,runtime:last.runtime,places} satisfies Kept)); } catch { /* The defaults are offered again. */ }
}
export function lastChoice(project: string, usual: Usual): Last {
    try {
        const last = kept(), place = last?.places?.[project];
        return {
            ...(last?.usual.tool === usual.tool && text(last.runtime) ? {runtime:last.runtime} : {}),
            ...(place && place.usual.environment === usual.environment && place.usual.profile === usual.profile && text(place.environment) && text(place.profile)
                ? {place:{environment:place.environment,profile:place.profile}} : {}),
        };
    } catch { return {}; }
}
