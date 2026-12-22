import type { ITheme } from "@xterm/xterm";

/** xterm draws with colors, not with variables of the page. */
export function terminalTheme(): ITheme {
    const style = getComputedStyle(document.documentElement), color = (name: string) => style.getPropertyValue(name).trim();
    return {background:color("--terminal"),foreground:color("--terminal-text"),cursor:color("--terminal-cursor"),cursorAccent:color("--terminal"),
        selectionBackground:color("--terminal-selection")};
}
const listeners = new Set<() => void>();
let watching = false;
/** Calls when the page gets another theme, from the system or from its own setting. */
export function onTheme(listener: () => void) {
    if (!watching) {
        watching = true;
        const tell = () => { for (const each of [...listeners]) each(); };
        matchMedia("(prefers-color-scheme: light)").addEventListener("change",tell);
        new MutationObserver(tell).observe(document.documentElement,{attributes:true});
    }
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
