/** The look of the page. The user chooses it for this browser, and everything follows a change without a reload.
 *  A script in the head of the page (`themeScript` in src/web/presentation/page.ts) sets it before the first paint. */
export type Theme = "dark" | "light";
export type Choice = "system" | Theme;

const name = "ccc-theme";
const root = () => document.documentElement, bright = () => matchMedia("(prefers-color-scheme:light)");
const listeners = new Set<() => void>();
const known = (value: string | null): Choice => value === "dark" || value === "light" ? value : "system";
function saved(): Choice {
    // A browser that keeps nothing for this page follows the system.
    try { return known(localStorage.getItem(name)); }
    catch { return "system"; }
}
let chosen: Choice = "system";

export const themeChoice = () => chosen;
export const theme = (): Theme => root().dataset.theme === "light" ? "light" : "dark";
/** The value of a color of tokens.css, for libraries that do not read CSS. */
export const token = (color: `--${string}`) => getComputedStyle(root()).getPropertyValue(color).trim();
/** Called after the page has the other colors, and after the choice changed in another tab. Returns the removal. */
export function onTheme(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
function apply() {
    const next = chosen !== "system" ? chosen : bright().matches ? "light" : "dark", page = root();
    if (page.dataset.theme !== next) {
        // All at once. Buttons that fade while their ground has changed already cannot be read.
        page.dataset.recolor = "";
        page.dataset.theme = next;
        void page.offsetWidth;
        delete page.dataset.recolor;
    }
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
/** Once for a page, before anything is drawn. Only importing this file changes nothing. */
export function startTheme() {
    chosen = saved();
    apply();
    bright().addEventListener("change",apply);
    // Another tab of this browser. `key` is null when everything was removed.
    window.addEventListener("storage",event => {
        if (event.key !== name && event.key !== null) return;
        chosen = saved();
        apply();
    });
}
