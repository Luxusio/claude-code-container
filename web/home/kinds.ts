import type { Size, Tile } from "./order";

/** How a tile looks and which sizes it has. The color belongs to its icon alone. */
export interface Kind { title: string; icon: string; tint: "blue" | "green" | "orange" | "purple" | "teal" | "pink"; size: Size; sizes: readonly Size[] }
const all: readonly Size[] = ["small","medium","large"], wide: readonly Size[] = ["medium","large"];

/** The parts of the page, in the order in which a new home has them. */
export const partKinds: Record<string,Kind> = {
    work:{title:"진행 중",icon:"work",tint:"blue",size:"medium",sizes:all},
    notices:{title:"확인 필요",icon:"bell",tint:"orange",size:"medium",sizes:all},
    plan:{title:"자동화",icon:"automation",tint:"purple",size:"medium",sizes:all},
    todo:{title:"내 할 일",icon:"todo",tint:"pink",size:"medium",sizes:all},
    reviews:{title:"리뷰 요청",icon:"review",tint:"green",size:"small",sizes:all},
    issues:{title:"이슈",icon:"issues",tint:"blue",size:"small",sizes:["small"]},
};
const widgetKinds: Record<string,Omit<Kind,"title">> = {
    "ccc.issues":{icon:"issues",tint:"blue",size:"large",sizes:all},
    "ccc.recentSessions":{icon:"terminal",tint:"teal",size:"medium",sizes:all},
    "ccc.attention":{icon:"bell",tint:"orange",size:"medium",sizes:all},
    "ccc.sessionGraph":{icon:"graph",tint:"purple",size:"large",sizes:wide},
    "ccc.usage":{icon:"gauge",tint:"green",size:"small",sizes:all},
    "ccc.changedRepositories":{icon:"git",tint:"teal",size:"medium",sizes:all},
    "ccc.automationRuns":{icon:"automation",tint:"purple",size:"medium",sizes:wide},
    // One that is still being designed. Later the app itself says how it looks.
    "ccc.app":{icon:"spark",tint:"purple",size:"medium",sizes:wide},
    "ccc.action":{icon:"automation",tint:"pink",size:"small",sizes:["small","medium"]},
};
/** Every other widget is a view of a plugin. */
const pluginView: Omit<Kind,"title"> = {icon:"plugin",tint:"teal",size:"medium",sizes:wide};
export const widgetKind = (type: string) => Object.hasOwn(widgetKinds,type) ? widgetKinds[type] : pluginView;
export const standard: Tile[] = Object.entries(partKinds).map(([id,{size}]) => ({id,size}));
/** A size that the tile does not have can stand in the document of another version. */
export const fitting = (size: Size, {sizes,size:first}: Pick<Kind,"size" | "sizes">) => sizes.includes(size) ? size : first;
