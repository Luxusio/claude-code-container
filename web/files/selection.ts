export interface FileTarget { project: string; checkout: string; path: string }
let last: FileTarget | undefined;
const listeners = new Set<(target: FileTarget) => void>();

/** The file list tells the editor what to open. Both name the project and the checkout with every path. */
export function openFile(target: FileTarget) {
    last = target;
    for (const listener of [...listeners]) listener(target);
}
export function onOpen(listener: (target: FileTarget) => void) {
    listeners.add(listener);
    // Opened before the editor was loaded.
    if (last) listener(last);
    return () => { listeners.delete(listener); };
}
/** The editor took the file over. */
export const taken = () => { last = undefined; };
