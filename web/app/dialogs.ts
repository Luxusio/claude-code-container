import { h } from "./dom";
import { load } from "./page";

/** What the main button says, and why it cannot be pressed now. */
export interface Main { action: string; blocked?: string }
export interface FormOptions {
    title: string;
    action: string;
    danger?: boolean;
    body: (Node | string)[];
    submit?(): Promise<void> | void;
    /** For a main button that depends on what is chosen. Asked again whenever `opened` got its `update` called. */
    main?(): Main;
    opened?(update: () => void): void;
    /** What gets the focus at the end. Default: what has it now. */
    back?: Element | null;
}

/** For panels that are not migrated. The others use the parts of `web/ui`. Loaded with the first dialog. */
export const form = (options: FormOptions) => {
    const back = options.back ?? document.activeElement;
    return load(() => import("./old-form")).then(m => m.form({...options,back}));
};
export const field = (label: string, input: HTMLElement, note?: Node | string) => h("label",{class:"field"},h("span",{},label),input,note && h("small",{},note));
export const choices = (values: {value: string; label: string; disabled?: boolean}[], value?: string) => {
    const select = h("select",{},...values.map(v => h("option",{value:v.value,disabled:v.disabled ?? false},v.label)));
    if (value !== undefined && values.some(v => v.value === value && !v.disabled)) select.value = value;
    return select;
};
