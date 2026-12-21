import { randomUUID } from "node:crypto";
import { createProjects } from "../application/projects.js";
import { nativeFolders } from "../adapters/folders.js";
import { nativeProjectStore } from "../adapters/store.js";

const clock = {id:randomUUID as () => string,now:Date.now};
export const nativeProjects = () => createProjects(nativeProjectStore(clock),nativeFolders,clock);
