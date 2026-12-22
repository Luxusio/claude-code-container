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
const common = ({value = "",placeholder = "",label,max,code}: Common) => ({value,placeholder,...(label ? {ariaLabel:label} : {}),
    ...(max ? {maxLength:max} : {}),
    ...(code ? {spellcheck:false,autocapitalize:"off"} : {})});

export const input = (options: Common & {type?: "text" | "password" | "search" | "number" | "url" | "time";
    /** Lowest and highest number. */
    range?: [number,number]} = {}) =>
    h("input",{class:"ui-input" + (options.code ? " code" : ""),type:options.type ?? "text",autocomplete:"off",...common(options),
        ...(options.range ? {min:String(options.range[0]),max:String(options.range[1])} : {}),
        oninput:event => options.oninput?.((event.target as HTMLInputElement).value)});
export const textarea = (options: Common & {rows?: number} = {}) =>
    h("textarea",{class:"ui-input" + (options.code ? " code" : ""),rows:options.rows ?? 3,...common(options),
        oninput:event => options.oninput?.((event.target as HTMLTextAreaElement).value)});
