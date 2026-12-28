/** Which keys the person has in front of them. The page is used on the computer of its server, or through the browser of another one. */
export const mac = /Mac|iPhone|iPad/.test(navigator.platform);
/** The name of a shortcut as the keyboard of the person has it. */
export const shortcut = (key: string) => mac ? "⌘ " + key : "Ctrl+" + key;
/** A phone has none, so there no text names a shortcut. */
export const hasKeys = () => typeof matchMedia !== "function" || !matchMedia("(hover:none)").matches;

/** Windows has one key, Ctrl, for the shortcuts of the page and for the control characters of a terminal. */
export const windows = /Win/.test(navigator.platform);
/** The key of a shortcut. With a Korean layout some systems name the letter on the key instead of the Latin one. */
export const shortcutKey = ({key,code}: KeyboardEvent) => /^Key[A-Z]$/.test(code) && (key.charCodeAt(0) > 127 || key === "Process") ? code[3].toLowerCase() : key;
/** Whether the key with this letter was pressed. */
export const isLetter = (event: KeyboardEvent, letter: string) => shortcutKey(event).toLowerCase() === letter;

/** Arrow keys, Home and End among a list of buttons. True if the key was used. */
export function moveFocus(event: KeyboardEvent, items: HTMLElement[]) {
    const at = items.indexOf(document.activeElement as HTMLElement), last = items.length - 1;
    const steps: Record<string,number> = {ArrowDown:Math.min(at + 1,last),ArrowUp:Math.max(at - 1,0),Home:0,End:last};
    if (last < 0 || event.isComposing || !Object.hasOwn(steps,event.key)) return false;
    event.preventDefault();
    items[steps[event.key]].focus();
    return true;
}
