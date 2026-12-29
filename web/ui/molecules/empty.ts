import { button } from "../atoms/button";
import { h } from "../element";

/** Nothing is there. Says what would be, and offers the way to get it. */
export const empty = (text: string, {title,action}: {title?: string; action?: {label: string; main?: boolean; key?: string; run(): unknown}} = {}) =>
    h("div",{class:"ui-empty"},title && h("strong",{},title),h("p",{},text),action && button(action.label,() => action.run(),{...(action.main ? {kind:"main"} : {}),...(action.key ? {data:{key:action.key}} : {})}));
/** What stands where something comes, in the size that it will have:
 *  `rows`: a list, `tree`: the list on the left, `folders`: names with a mark, `text`: a file, `form`: fields, `choices`: four to pick from and what belongs to it, `talk`: messages, `fill`: a picture. */
export type Shape = "rows" | "tree" | "folders" | "text" | "form" | "choices" | "talk" | "fill";
const lines: Record<Shape,number> = {rows:4,tree:9,folders:7,text:12,form:3,choices:6,talk:5,fill:1};
/** The empty shape alone, which says nothing. */
export const skeleton = (shape: Shape = "rows", count = lines[shape]) => h("div",{class:"ui-skeleton",data:{shape},attrs:{"aria-hidden":"true"}},...Array.from({length:count},() => h("i")));
/** Something is read and will be here soon. The words appear only if it takes long, so that nobody takes a standstill for a page that still comes. */
export const loading = (text = "불러오는 중", shape: Shape = "rows", count?: number) => h("div",{class:"ui-loading",attrs:{role:"status"}},skeleton(shape,count),h("p",{},text));
/** Something is made, and nobody knows what it will look like. */
export const working = (text: string) => h("div",{class:"ui-empty",attrs:{role:"status"}},h("i",{class:"ui-spinner",attrs:{"aria-hidden":"true"}}),h("p",{},text));
