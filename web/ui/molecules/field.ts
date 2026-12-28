import { h, mark, newId } from "../element";

export interface Field {
    root: HTMLElement;
    /** Shows what the user can correct, or takes it away. */
    error(text?: string): void;
}
/** A control with its name. What is wrong with it stands right below it, in the color of the text: a typing mistake is no alarm. */
export function field(label: string, control: HTMLInputElement | HTMLButtonElement | HTMLTextAreaElement,
    {hint,error,around = control}: {hint?: string; error?: string; /** What stands there, if the control is only a part of it. */ around?: HTMLElement} = {}): Field {
    control.id ||= newId();
    const note = h("small",{id:newId(),class:"ui-quiet"},hint), problem = h("small",{id:newId(),class:"ui-problem",attrs:{role:"status"}});
    const root = h("div",{class:"ui-field"},h("label",{htmlFor:control.id},label),around,problem,hint && note);
    function show(text = "") {
        problem.textContent = text;
        mark(control,"aria-invalid",text ? "true" : undefined);
        mark(control,"aria-describedby",[text && problem.id,hint && note.id].filter(Boolean).join(" ") || undefined);
    }
    show(error);
    return {root,error:show};
}
