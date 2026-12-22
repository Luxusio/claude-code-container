import type { Connection } from "./connection";
import { RequestError } from "./contract";
import { textOf } from "./errors";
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
    failed(error: unknown): void;
}
let current: Page | undefined;
export const setPage = (value: Page) => { current = value; };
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

type Questions = typeof import("./questions");
let questions: Questions | undefined, loading: Promise<void> | undefined, asking = false;
/** As soon as there is a server, so that a click opens its question at once and also while the server is away. */
export function loadQuestions() {
    loading ??= load(() => import("./questions")).then(parts => { questions = parts; }).catch(error => {
        loading = undefined;
        throw error;
    });
    return loading;
}
/** Opens a question of the page. False also if it cannot be shown. The page has said why then, and the caller goes on. */
export async function ask(open: (parts: Questions) => Promise<boolean>) {
    try {
        if (questions) return await open(questions);
        // Nothing covers the page until the question is there, so a second click would open another one.
        if (asking) return false;
        asking = true;
        try { await loadQuestions(); } finally { asking = false; }
        return await open(questions!);
    } catch (error) {
        page().failed(error);
        return false;
    }
}
