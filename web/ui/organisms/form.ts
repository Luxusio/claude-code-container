import { button, setButton } from "../atoms/button";
import { hideTipIf } from "../atoms/tip";
import { h, mark, type Child } from "../element";
import { dialog, firstField, type DialogOptions } from "./dialog";
import { draftOf } from "./draft";
import { leftFor, sendingNow } from "./held";

export interface FormOptions extends Omit<DialogOptions,"draft"> {
    title: string;
    /** ID of the thing that the dialog is about, so that what was typed for one never appears for another. Empty if there is only one such dialog. */
    about: string;
    action: string;
    danger?: boolean;
    body: Child[];
    /** What `submit` waits for, if that can take long. The dialog can be closed meanwhile, and then `submit` does not run. */
    prepare?(): unknown;
    /** Keeps the dialog open by throwing. */
    submit?(): unknown;
    /** The user has asked for it already: it goes on at once, and the button is for another try. */
    begin?: boolean;
    /** What is shown inside when `prepare` or `submit` fails. Nothing if the field itself says it. */
    failed(error: unknown): Child;
    /** Gets the way to change the main button while the dialog is open. */
    opened?(main: (state: {label?: string; blocked?: string}) => void): void;
}
/** A dialog with one form. Resolves with true after `submit` went well.
 *  It cannot be closed while `submit` runs: the change may already happen, and its failure has to be seen. */
export function form({title,about,action,danger = false,wide = false,body,submit,failed,prepare,opened,begin,signal,back,sudden}: FormOptions): Promise<boolean> {
    return dialog<true>(title,close => {
        const problem = h("div",{class:"ui-stack"}), accept = button(action,undefined,{kind:danger ? "danger" : "main",submit:true});
        const cancel = button("취소",() => close());
        const isOpen = () => !!accept.closest("dialog")?.open;
        const leave = () => accept.closest("dialog")?.close(leftFor);
        const isBusy = () => accept.getAttribute("aria-busy") === "true";
        const isBlocked = () => accept.getAttribute("aria-disabled") === "true";
        const sending = (on: boolean) => {
            setButton(cancel,{blocked:on ? sendingNow : ""});
            // Also keeps Escape from closing it. Refusing the `cancel` event does not stop a second Escape.
            const box = accept.closest("dialog");
            if (box) mark(box,"closedby",on ? "none" : undefined);
            if (!on && box) hideTipIf(box,sendingNow);
        };
        async function run() {
            if (prepare) {
                await prepare();
                if (!isOpen() || isBlocked()) return;
            } else if (isBlocked()) return;
            if (!isOpen()) return;
            sending(true);
            try { await submit?.(); }
            finally { sending(false); }
            if (isOpen()) close(true);
        }
        /** In a low window the end of a long form, or the field that is wrong, can be out of sight. */
        const seen = () => (problem.firstElementChild ?? accept.closest("dialog")?.querySelector("[aria-invalid=true]")?.closest(".ui-field"))?.scrollIntoView({block:"nearest"});
        opened?.(state => setButton(accept,state));
        const content = h("div",{class:"ui-stack"},...body);
        // Without a field the browser would take the first button of the text, which can lead away.
        if (!firstField(content,"[autofocus]") && !firstField(content)) (danger ? cancel : accept).autofocus = true;
        let starting = false;
        const whole = h("form",{method:"dialog",async onsubmit(event: SubmitEvent) {
            event.preventDefault();
            const auto = starting;
            starting = false;
            if (!isOpen() || isBusy() || isBlocked() && !(auto && prepare)) return;
            setButton(accept,{busy:true});
            problem.replaceChildren();
            try { await run(); }
            catch (error) {
                if (!isOpen()) return;
                if (signal?.aborted) { leave(); return; }
                const shown = failed(error);
                if (shown) problem.append(shown);
                seen();
            }
            finally { setButton(accept,{busy:false}); }
        }},content,problem,h("div",{class:"ui-actions end"},cancel,accept));
        if (begin) queueMicrotask(() => {
            if (!isOpen() || isBusy() || (!prepare && isBlocked())) return;
            starting = true;
            try { whole.requestSubmit(); }
            finally { starting = false; }
        });
        return [whole];
    },{wide,signal,back,sudden,draft:draftOf(about)}).then(value => value === true);
}
