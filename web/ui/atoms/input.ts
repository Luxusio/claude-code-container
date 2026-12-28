import { h } from "../element";

interface Common {
    value?: string;
    placeholder?: string;
    /** Only where no `field` around it names it. */
    label?: string;
    max?: number;
    /** Written so that neither the browser nor the keyboard corrects it: paths, names of branches, addresses. */
    code?: boolean;
    /** Without a ground, for a field inside of something that already looks like one. */
    bare?: boolean;
    oninput?(value: string): void;
}
const common = ({value = "",placeholder = "",label,max,code,bare,oninput}: Common) => ({class:bare ? "" : "ui-input" + (code ? " code" : ""),value,placeholder,
    oninput:(event: Event) => oninput?.((event.target as HTMLInputElement | HTMLTextAreaElement).value),...(label ? {ariaLabel:label} : {}),
    ...(max ? {maxLength:max} : {}),
    ...(code ? {spellcheck:false,autocapitalize:"off"} : {})});

export const input = (options: Common & {type?: "text" | "password" | "search" | "number" | "url" | "time" | "email";
    /** Lowest and highest number. */
    range?: [number,number]} = {}) =>
    h("input",{type:options.type ?? "text",autocomplete:"off",...common(options),
        ...(options.range ? {min:String(options.range[0]),max:String(options.range[1])} : {})});
/** For a field where long text is pasted. With `max` the browser would cut it without a word. Counted as the server does, without the space around it. */
export function tooLong(text: string, max: number) {
    const more = text.trim().length - max;
    return more > 0 ? `한 번에 ${max.toLocaleString("ko-KR")}자까지 보낼 수 있습니다. ${more.toLocaleString("ko-KR")}자를 줄이거나 나누어 보내세요.` : "";
}
/** Why a text cannot be sent as it is: it is `missing`, or too long. */
export const unsendable = (text: string, max: number, missing: string) => tooLong(text,max) || (text.trim() ? "" : missing);
export function textarea({rows = 3,...options}: Common & {rows?: number} = {}) {
    const field = h("textarea",{rows,...common(options)});
    if (!options.bare) field.style.minHeight = rows * 20 + 12 + "px";
    return field;
}
