import { rmdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { treeOf } from "../../git/adapters/origins.js";
import { createProjects } from "../application/projects.js";
import { nativeFolders } from "../adapters/folders.js";
import { nativeProjectStore } from "../adapters/store.js";

const clock = {id:randomUUID as () => string,now:Date.now};
/** Removes no folder with something in it. */
const discard = (path: string) => { try { rmdirSync(path); } catch { /* An empty folder that stays does no harm. */ } };
const folders = {...nativeFolders,tree:treeOf,discard};
export const nativeProjects = () => createProjects(nativeProjectStore(),folders,clock);
