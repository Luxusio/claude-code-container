import { randomUUID } from "node:crypto";
import { treeOf } from "../../git/adapters/origins.js";
import { createProjects } from "../application/projects.js";
import { discard } from "../adapters/discard.js";
import { drives } from "../adapters/drives.js";
import { nativeFolders } from "../adapters/folders.js";
import { nativeProjectStore } from "../adapters/store.js";

const clock = {id:randomUUID as () => string,now:Date.now};
const folders = {...nativeFolders,tree:treeOf,discard};
export const nativeProjects = () => createProjects(nativeProjectStore(),folders,clock,drives);
