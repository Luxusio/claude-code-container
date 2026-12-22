/** The look of the page. The user chooses it for this browser, and everything follows a change without a reload.
 *  A script in the head of the page (`themeScript` in src/web/presentation/page.ts) sets it before the first paint. */
export type Theme = "dark" | "light";
export type Choice = "system" | Theme;

/** Panels that still have dark colors of their own. They keep the dark tokens until they use tokens only.
 *  `src/__tests__/web-theme.test.ts` says when one has to leave the list. */
export const staysDark: ReadonlySet<string> = new Set(["integrations"]);

const name = "ccc-theme";
const root = document.documentElement, bright = matchMedia("(prefers-color-scheme:light)");
const listeners = new Set<() => void>();
const known = (value: string | null): Choice => value === "dark" || value === "light" ? value : "system";
function saved(): Choice {
    // A browser that keeps nothing for this page follows the system.
    try { return known(localStorage.getItem(name)); }
    catch { return "system"; }
}
let chosen = saved();

export const themeChoice = () => chosen;
export const theme = (): Theme => root.dataset.theme === "light" ? "light" : "dark";
/** The value of a color of tokens.css, for libraries that do not read CSS. */
export const token = (color: `--${string}`) => getComputedStyle(root).getPropertyValue(color).trim();
/** Called after the page has the other colors, and after the choice changed in another tab. Returns the removal. */
export function onTheme(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
function apply() {
    root.dataset.theme = chosen !== "system" ? chosen : bright.matches ? "light" : "dark";
    for (const listener of [...listeners]) listener();
}
/** Whether the page would open with this choice again. If not, the browser refused to save it and it holds until the page is closed. */
export const themeKept = () => saved() === chosen;
export function chooseTheme(choice: Choice) {
    chosen = choice;
    try {
        if (choice === "system") localStorage.removeItem(name);
        else localStorage.setItem(name,choice);
    } catch { /* It still holds for this page, see `themeKept`. */ }
    apply();
}
apply();
bright.addEventListener("change",apply);
// Another tab of this browser. `key` is null when everything was removed.
window.addEventListener("storage",event => {
    if (event.key !== name && event.key !== null) return;
    chosen = saved();
    apply();
});
