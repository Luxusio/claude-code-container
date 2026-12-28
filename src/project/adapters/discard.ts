import { rmdirSync } from "node:fs";

/** Removes no folder with something in it. */
export const discard = (path: string) => { try { rmdirSync(path); } catch { /* An empty folder that stays does no harm. */ } };
