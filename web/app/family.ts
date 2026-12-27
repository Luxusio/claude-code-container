import { homeOf, homeOfFolder, type HomeOf, type PlacedFolder } from "../../src/project/domain/home.js";
import { folderName } from "./dom";
import type { Place } from "../sessions/parts/state";
import type { Checkout, Project } from "./store";

export type Placed = PlacedFolder;
export type Home = HomeOf<Project>;
export { homeOf, homeOfFolder };
export const keyOf = (home: Home) => "project" in home ? "p:" + home.project.id : "f:" + home.path;

/** Without the name of the project, which stands above it: `shop--pay` of `shop` is `pay`, as in `ccc @pay`. */
const shortName = (name: string, main: string) => (name.startsWith(main) && /^[-_.]+(.+)$/.exec(name.slice(main.length))?.[1]) || name;
/** What tells something in another working tree, or in a folder inside of the project, from the rest of it. */
export function placeIn({path,origin,tree,branch}: Placed): Place | undefined {
    if (origin === undefined) return undefined;
    if (tree) return {icon:"git",text:shortName(folderName(path),folderName(origin)),...(branch === undefined ? {} : {branch}),tip:(branch ? "브랜치 " + branch + "\n" : "") + path};
    return {icon:"folder",text:path.slice(origin.length).replace(/^[\\/]/,""),tip:path};
}
/** The same for a folder that is connected. */
export function placeOfCheckout(project: Pick<Project,"checkouts"> | undefined, id?: string) {
    const c: Checkout | undefined = project?.checkouts.find(c => c.id === id);
    if (!c) return undefined;
    if (c.origin !== undefined) return placeIn({path:c.path,origin:c.origin,tree:true,branch:c.branch});
    const around = project!.checkouts.find(o => o !== c && c.path.startsWith(o.path) && /^[\\/]/.test(c.path.slice(o.path.length)));
    return around && placeIn({path:c.path,origin:around.path});
}
