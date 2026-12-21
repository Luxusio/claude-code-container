import type { App } from "./contract";
import { h } from "./dom";

/** A modal dialog with one form. `submit` keeps it open by throwing; the message is shown inside. */
export function form(options: {title: string; action: string; danger?: boolean; body: (Node | string)[]; submit?: () => Promise<void> | void}) {
    return new Promise<boolean>(done => {
        const problem = h("p",{class:"problem",hidden:true});
        problem.setAttribute("role","alert");
        const accept = h("button",{type:"submit",class:options.danger ? "danger" : "primary"},options.action);
        const back = document.activeElement;
        const content = h("form",{method:"dialog",onsubmit:async (event: SubmitEvent) => {
            event.preventDefault();
            if (accept.disabled) return;
            accept.disabled = true;
            problem.hidden = true;
            try { await options.submit?.(); dialog.returnValue = "yes"; dialog.close(); }
            catch (error) { problem.textContent = (error as Error).message; problem.hidden = false; }
            finally { accept.disabled = false; }
        }},h("h2",{},options.title),...options.body,problem,
            h("div",{class:"actions"},h("button",{type:"button",class:"plain",onclick:() => dialog.close()},"취소"),accept));
        const dialog = h("dialog",{class:"dialog",onclose:() => {
            dialog.remove();
            if (back instanceof HTMLElement && back.isConnected) back.focus();
            done(dialog.returnValue === "yes");
        }},content);
        // Enter and Escape belong to the input method while a syllable is being composed.
        dialog.addEventListener("keydown",event => { if (event.isComposing) event.stopPropagation(); });
        document.body.append(dialog);
        dialog.showModal();
        (content.querySelector<HTMLElement>("input,select") ?? accept).focus();
    });
}
export const confirm: App["confirm"] = ({title,text,action,danger}) => form({title,action,danger,body:[h("p",{},text)]});

export const field = (label: string, input: HTMLElement, note?: Node | string) => h("label",{class:"field"},h("span",{},label),input,note && h("small",{},note));
export const choices = (values: {value: string; label: string; disabled?: boolean}[], value?: string) => {
    const select = h("select",{},...values.map(v => h("option",{value:v.value,disabled:v.disabled ?? false},v.label)));
    if (value !== undefined && values.some(v => v.value === value && !v.disabled)) select.value = value;
    return select;
};
