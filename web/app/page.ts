import type { Computers } from "./computers";
import type { Connection } from "./connection";
import { RequestError, type App } from "./contract";
import { setPlaces, textOf } from "./errors";
import type { Session, Store } from "./store";
import { scopeOf } from "./where";
import type { TerminalPorts } from "../terminal/terminal";

/** Parts of the page that belong to the session screen itself. Other panels use only `App`. */
export interface Page {
    app: App;
    store: Store;
    connection: Connection;
    /** Other computers of the user. */
    computers: Computers;
    terminal: TerminalPorts;
    newSession(project: string, like?: Session): void;
    /** Shows a panel of the session screen without changing the project. */
    open(panel: string): void;
    failed(error: unknown): void;
}
let current: Page | undefined;
export const setPage = (value: Page) => {
    current = value;
    setPlaces((project,id) => { const session = value.store.session(project,id); return session && scopeOf(session); });
};
export function page(): Page {
    if (!current) throw new Error("The page has not started.");
    return current;
}
/** Loads a part of the page. While another program has the port, it is not even asked for files. */
export async function load<T>(part: () => Promise<T>) {
    await page().connection.reachable();
    try { return await part(); }
    catch (error) {
        // Browsers have no other sign for a file that is gone. An error inside of the part is not meant.
        if (error instanceof TypeError && /dynamically imported module|module script/i.test(String(error)))
            throw new RequestError("page-missing",textOf(undefined,"page-missing","state",""),undefined,{kind:"state"});
        throw error;
    }
}
