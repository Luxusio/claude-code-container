import type { Send } from "./contract";
import { page } from "./page";

/** The folder for a session without a project. It names this window, because another one gets a folder of its own, and the same window the
 *  same one again as long as it is unused. */
export const looseFolder = <T extends {id: string}>(send: Send) => send<T>("projectLoose",{client:page().terminal.client});
