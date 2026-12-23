import { openTerminal, type TerminalPorts, type TerminalView } from "./terminal";

/** Another one has to connect again when it is opened, and refuses what is typed until then. Three instead of six saved 22 MiB. */
const kept = 6;
const views = new Map<string,TerminalView>();

/** One view per session for the whole page, so a session has one cursor and one input queue.
 *  Terminals that have not been shown for a while are removed. They read their output again later. */
export function terminalFor(project: string, id: string, ports: TerminalPorts, interactive: boolean) {
    let view = views.get(id);
    if (view) views.delete(id);
    view ??= openTerminal({project,id},ports,interactive);
    views.set(id,view);
    for (const [old,other] of views) {
        if (views.size <= kept) break;
        if (old !== id && other.root.hidden && !other.busy()) { views.delete(old); other.dispose(); }
    }
    return view;
}
export function forget(id: string) {
    views.get(id)?.dispose();
    views.delete(id);
}
