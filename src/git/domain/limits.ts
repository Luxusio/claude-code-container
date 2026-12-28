import type { Layer } from "./model.js";

const layers: Record<Layer,true> = {staged:true,unstaged:true,untracked:true,conflict:true};
/** How many files of one layer the list of changes has. Per layer, so that many edited files never hide a staged one. */
export const rowLimit = 1000;
/** Everything that is listed can be chosen for one request. */
export const chosenLimit = rowLimit * Object.keys(layers).length;
