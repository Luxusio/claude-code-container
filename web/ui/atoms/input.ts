import { h } from "../element";

interface Common {
    value?: string;
    placeholder?: string;
    /** Only where no `field` around it names it. */
    label?: string;
    max?: number;
    /** Written so that neither the browser nor the keyboard corrects it: paths, names of branches, addresses. */
    code?: boolean;
    oninput?(value: string): void;
}
const common = ({value = "",placeholder = "",label,max,code,oninput}: Common) => ({class:"ui-input" + (code ? " code" : ""),value,placeholder,
    oninput:(event: Event) => oninput?.((event.target as HTMLInputElement | HTMLTextAreaElement).value),...(label ? {ariaLabel:label} : {}),
    ...(max ? {maxLength:max} : {}),
    ...(code ? {spellcheck:false,autocapitalize:"off"} : {})});

export const input = (options: Common & {type?: "text" | "password" | "search" | "number" | "url" | "time" | "email";
    /** Lowest and highest number. */
    range?: [number,number]} = {}) =>
    h("input",{type:options.type ?? "text",autocomplete:"off",...common(options),
        ...(options.range ? {min:String(options.range[0]),max:String(options.range[1])} : {})});
export function textarea({rows = 3,...options}: Common & {rows?: number} = {}) {
    const field = h("textarea",{rows,...common(options)});
    field.style.minHeight = rows * 20 + 12 + "px";
    return field;
}
