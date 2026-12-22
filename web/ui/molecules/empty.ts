import { button } from "../atoms/button";
import { h } from "../element";

/** Nothing is there. Says what would be, and offers the way to get it. */
export const empty = (text: string, {title,action}: {title?: string; action?: {label: string; run(): unknown}} = {}) =>
    h("div",{class:"ui-empty"},title && h("strong",{},title),h("p",{},text),action && button(action.label,() => action.run()));
export const loading = (text = "불러오는 중") => h("div",{class:"ui-empty",attrs:{role:"status"}},h("i",{class:"ui-spinner",attrs:{"aria-hidden":"true"}}),
    h("p",{},text));
