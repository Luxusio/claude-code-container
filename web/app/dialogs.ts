import { h, type Child } from "../ui/element";
import { notice } from "../ui/molecules/notice";
import { explain } from "./errors";
import { load } from "./page";

/** Only for the side bar, the session view and the file list, which do not use the parts of `web/ui` yet. Goes with the last of them. */
export function form(options: {title: string; action: string; danger?: boolean; body: Child[]; submit?(): Promise<void> | void}) {
    const back = document.activeElement;
    return load(() => import("./questions")).then(m => m.form({...options,back,failed(error) {
        const shown = explain(error);
        return shown && notice(shown);
    }}));
}
export function field(label: string, control: HTMLElement, note?: string) {
    control.classList.add("ui-input");
    return h("label",{class:"ui-field"},label,control,note && h("small",{class:"ui-quiet"},note));
}
export const choices = (values: {value: string; label: string; disabled?: boolean}[], value?: string) => {
    const select = h("select",{},...values.map(v => h("option",{value:v.value,disabled:v.disabled ?? false},v.label)));
    if (value !== undefined && values.some(v => v.value === value && !v.disabled)) select.value = value;
    return select;
};
