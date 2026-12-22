import { button, setButton } from "../atoms";
import { h, newId, type Child } from "../element";
import "./dialog.css";

/** A modal dialog. `body` gets the way to close it. Resolves with the value it was closed with, and with nothing after Escape.
 *  `back` gets the focus at the end. Default: what has it now. */
export function dialog<T>(title: string, body: (close: (value?: T) => void) => Child[],
    {wide = false,back}: {wide?: boolean; back?: Element | null} = {}): Promise<T | undefined> {
    return new Promise(done => {
        let value: T | undefined;
        const before = back ?? document.activeElement, heading = h("h2",{id:newId()},title);
        const box = h("dialog",{class:"ui-dialog" + (wide ? " wide" : ""),attrs:{"aria-labelledby":heading.id},onclose:() => {
            box.remove();
            if (before instanceof HTMLElement && before.isConnected) before.focus();
            done(value);
        }},heading);
        for (const child of body(result => { value = result; box.close(); })) if (child) box.append(child);
        // Enter and Escape belong to the input method while a syllable is being composed. Nothing behind the dialog gets a key.
        box.addEventListener("keydown",event => { if (event.isComposing && event.key === "Escape") event.preventDefault(); event.stopPropagation(); });
        document.body.append(box);
        box.showModal();
        box.querySelector<HTMLElement>("[autofocus],input,select,textarea")?.focus();
    });
}
export interface FormOptions {
    title: string;
    action: string;
    danger?: boolean;
    wide?: boolean;
    back?: Element | null;
    body: Child[];
    /** Keeps the dialog open by throwing. */
    submit?(): unknown;
    /** What is shown inside when `submit` fails. Nothing if the field itself says it. */
    failed(error: unknown): Child;
    /** Gets the way to change the main button while the dialog is open. */
    opened?(main: (state: {label?: string; blocked?: string}) => void): void;
}
/** A dialog with one form. Resolves with true after `submit` went well. */
export function form({title,action,danger = false,wide = false,back,body,submit,failed,opened}: FormOptions): Promise<boolean> {
    return dialog<true>(title,close => {
        const problem = h("div",{class:"ui-stack"}), accept = button(action,undefined,{kind:danger ? "danger" : "main",submit:true});
        opened?.(state => setButton(accept,state));
        return [h("form",{method:"dialog",async onsubmit(event: SubmitEvent) {
            event.preventDefault();
            if (accept.ariaBusy === "true") return;
            setButton(accept,{busy:true});
            problem.replaceChildren();
            try { await submit?.(); close(true); }
            catch (error) { const shown = failed(error); if (shown) problem.append(shown); }
            finally { setButton(accept,{busy:false}); }
        }},h("div",{class:"ui-stack"},...body),problem,h("div",{class:"ui-actions end"},button("취소",() => close()),accept))];
    },{wide,back}).then(value => value === true);
}
/** For everything that cannot be undone or that others notice. The safe answer has the focus if the action destroys something. */
export function confirm({title,text,effects,action,danger = false,
    back}: {title: string; text?: string; effects?: Child; action: string; danger?: boolean; back?: Element | null}): Promise<boolean> {
    return dialog<true>(title,close => {
        const no = button("취소",() => close()), yes = button(action,() => close(true),{kind:danger ? "danger" : "main"});
        (danger ? no : yes).autofocus = true;
        return [text && h("p",{},text),effects,h("div",{class:"ui-actions end"},no,yes)];
    },{back}).then(value => value === true);
}
