import { load, page } from "./page";

type Acting = typeof import("./acting");
let part: Promise<Acting> | undefined;
/** Loads what answers the user. `main.ts` asks for it before a click needs it. */
export function prepare(): Promise<Acting> {
    part ??= load(() => import("./acting")).catch(error => { part = undefined; throw error; });
    return part;
}
let waiting = false;
/** Undefined if another question is still on its way, for example after a double click right after the page was opened. */
async function acting(): Promise<Acting | undefined> {
    if (waiting) return;
    waiting = true;
    try { return await prepare(); }
    catch (error) { page().failed(error); }
    finally { waiting = false; }
}
export async function ask(...question: Parameters<Acting["confirm"]>) { return await (await acting())?.confirm(...question) ?? false; }
export async function rename(...question: Parameters<Acting["rename"]>) { return await (await acting())?.rename(...question) ?? false; }
