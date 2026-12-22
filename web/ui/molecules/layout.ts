import { dot, type Tone } from "../atoms/badge";
import { button } from "../atoms/button";
import { h, newId, type Child } from "../element";

/** One entry of a list. With `open` the whole line is a button, with `href` a link to a page outside of CCC, which opens in a new tab.
 *  An address that is no web page is not linked. Other actions stand behind it, never inside it.
 *  `stacked`: the detail stands below the title and is never cut off, for a narrow list.
 *  `expanded`: it opens what is below it. The caller keeps `aria-expanded` right. `tip`: the whole text, if the line can cut it off. */
export function row({title,detail,lead,tone,state,selected,expanded,tip,data,open,href,stacked,actions = []}: {title: string; detail?: Child; lead?: Node;
    tone?: Tone; state?: string; selected?: boolean; expanded?: boolean; tip?: string; data?: Record<string,string>; open?(): unknown; href?: string;
    stacked?: boolean; actions?: Child[]}) {
    const content = [tone && dot(tone,state),lead,h("span",{class:"ui-row-text"},h("span",{class:"ui-clip"},title),
        detail && h("span",{class:"ui-quiet ui-clip"},detail))];
    const common = {class:"ui-row-main",...(tip ? {title:tip} : {}),...(data ? {data} : {})};
    const attrs = {...(selected ? {"aria-current":"true"} : {}),...(expanded === undefined ? {} : {"aria-expanded":String(expanded)})};
    const main = href && /^https?:\/\//i.test(href) ? h("a",{...common,href,target:"_blank",rel:"noopener noreferrer"},...content)
        : open ? h("button",{type:"button",...common,attrs,onclick:() => void open()},...content) : h("div",common,...content);
    return h("div",{class:"ui-row" + (stacked ? " stacked" : "")},main,...actions);
}
/** What an action will do, before the user agrees to it. */
export const effects = (items: {text: string; tone?: Tone}[], title = "이렇게 바뀝니다") =>
    h("div",{class:"ui-effects"},h("strong",{},title),h("ul",{},...items.map(({text,tone = "off"}) => h("li",{},dot(tone),h("span",{},text)))));
/** Nothing is there. Says what would be, and offers the way to get it. */
export const empty = (text: string, {title,action}: {title?: string; action?: {label: string; run(): unknown}} = {}) =>
    h("div",{class:"ui-empty"},title && h("strong",{},title),h("p",{},text),action && button(action.label,() => action.run()));
export const loading = (text = "불러오는 중") => h("div",{class:"ui-empty",attrs:{role:"status"}},h("i",{class:"ui-spinner",attrs:{"aria-hidden":"true"}}),
    h("p",{},text));
export function section(title: string, content: Child[], {hint,actions = []}: {hint?: string; actions?: Child[]} = {}) {
    const heading = h("h3",{id:newId()},title);
    return h("section",{class:"ui-section",attrs:{"aria-labelledby":heading.id}},h("header",{},heading,...actions),
        hint && h("p",{class:"ui-quiet"},hint),...content);
}
/** For what only some users need. */
export const details = (summary: string, content: Child[], open = false) => h("details",{class:"ui-details",open},h("summary",{},summary),...content);
/** Scrolls sideways inside itself, so the page never does. */
export const table = (columns: string[], rows: Child[][], label: string) => h("div",{class:"ui-table",tabIndex:0,attrs:{role:"region","aria-label":label}},
    h("table",{},h("thead",{},h("tr",{},...columns.map(c => h("th",{attrs:{scope:"col"}},c)))),
        h("tbody",{},...rows.map(cells => h("tr",{},...cells.map(c => h("td",{},c)))))));
