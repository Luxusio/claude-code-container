import { setTip } from "./atoms/tip";

type Props<K extends keyof HTMLElementTagNameMap> = Partial<Omit<HTMLElementTagNameMap[K],"style">> & {
    class?: string;
    data?: Record<string,string>;
    /** Attributes that have no property of the same name. */
    attrs?: Record<string,string>;
    /** Appears when the pointer rests there, see `setTip`. */
    tip?: string;
};
export type Child = Node | string | undefined | false | null;

/** Builds elements from data. Text always becomes a text node, never HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props<K> = {}, ...children: Child[]) {
    const element = document.createElement(tag);
    const {class:name,data,attrs,title,tip = title as string | undefined,...rest} = props;
    if (name) element.className = name;
    if (data) Object.assign(element.dataset,data);
    for (const [key,value] of Object.entries(attrs ?? {})) element.setAttribute(key,value);
    Object.assign(element,rest);
    for (const child of children) if (child) element.append(child);
    if (tip) setTip(element,tip);
    return element;
}
let last = 0;
/** For labels and descriptions that name another element. */
export const newId = () => "ui-" + ++last;
/** Sets or removes an attribute. */
export function mark(element: Element, name: string, value: string | undefined) {
    if (value === undefined) element.removeAttribute(name);
    else if (element.getAttribute(name) !== value) element.setAttribute(name,value);
}
