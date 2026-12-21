import type { Connection } from "./connection";
import type { Session, Store } from "./store";
import type { TerminalPorts } from "../terminal/terminal";

/** Parts of the page that belong to the session screen itself. Other panels use only `App`. */
export interface Page {
    store: Store;
    connection: Connection;
    terminal: TerminalPorts;
    newSession(project: string, like?: Session): void;
    /** Shows a panel of the session screen without changing the project. */
    open(panel: string): void;
}
let current: Page | undefined;
export const setPage = (value: Page) => { current = value; };
export function page(): Page {
    if (!current) throw new Error("The page has not started.");
    return current;
}
