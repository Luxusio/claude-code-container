import { button, setButton } from "../atoms/button";
import { showTip } from "../atoms/tip";
import { h, mark, newId, type Child } from "../element";
import "./dialog.css";

/** Remembers `before`, by default what has the focus. If it was drawn again meanwhile, the element with the same `data-key` in the same place gets it. */
function focusKeeper(before = document.activeElement): () => void {
    const around: Element[] = [];
    for (let e = before; e; e = e.parentElement) around.push(e);
    return () => {
        const near = around.find(e => e.isConnected);
        if (!(before instanceof HTMLElement) || !near) return;
        const key = before.dataset.key;
        const target = near === before ? before : key && near.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
        if (target) target.focus();
    };
}

const sendingNow = "처리가 끝날 때까지 닫을 수 없습니다.", held = (box: Element) => box.getAttribute("closedby") === "none";
/** Closes the dialog around `pressed`, for an action that leads to something behind it. While a change is being sent it stays
 *  open like for Escape, says why, and the answer is false. True also without a dialog. */
export function leaveDialog(pressed: Element): boolean {
    const box = pressed.closest("dialog");
    if (box && held(box)) {
        showTip(pressed,sendingNow);
        return false;
    }
    box?.close();
    return true;
}
interface DialogOptions {
    wide?: boolean;
    /** Closes it like Escape, for example when the user leaves the page that asked. Not while a change is being sent. */
    signal?: AbortSignal;
    /** Gets the focus at the end. Default: what has it now. */
    back?: Element | null;
}
/** A modal dialog. `body` gets the way to close it. Resolves with the value it was closed with, and with nothing after Escape. */
export function dialog<T>(title: string, body: (close: (value?: T) => void) => Child[], {wide = false,signal,back}: DialogOptions = {}): Promise<T | undefined> {
    if (signal?.aborted) return Promise.resolve(undefined);
    return new Promise(done => {
        let value: T | undefined;
        const giveBack = focusKeeper(back ?? undefined), heading = h("h2",{id:newId()},title);
        const box = h("dialog",{class:"ui-dialog" + (wide ? " wide" : ""),attrs:{"aria-labelledby":heading.id},onclose:() => {
            box.remove();
            giveBack();
            done(value);
        }},heading);
        for (const child of body(result => { value = result; box.close(); })) if (child) box.append(child);
        // Enter and Escape belong to the input method while a syllable is being composed. Nothing behind the dialog gets a key.
        box.addEventListener("keydown",event => { if (event.isComposing && event.key === "Escape") event.preventDefault(); event.stopPropagation(); });
        signal?.addEventListener("abort",() => { if (!held(box)) box.close(); },{once:true});
        document.body.append(box);
        box.showModal();
        box.querySelector<HTMLElement>("[autofocus],input,select,textarea")?.focus();
    });
}
export interface FormOptions extends DialogOptions {
    title: string;
    action: string;
    danger?: boolean;
    body: Child[];
    /** What `submit` waits for, if that can take long. The dialog can be closed meanwhile, and then `submit` does not run. */
    prepare?(): unknown;
    /** Keeps the dialog open by throwing. */
    submit?(): unknown;
    /** What is shown inside when `prepare` or `submit` fails. Nothing if the field itself says it. */
    failed(error: unknown): Child;
    /** Gets the way to change the main button while the dialog is open. */
    opened?(main: (state: {label?: string; blocked?: string}) => void): void;
}
/** A dialog with one form. Resolves with true after `submit` went well.
 *  It cannot be closed while `submit` runs: the change may already happen, and its failure has to be seen. */
export function form({title,action,danger = false,wide = false,body,submit,failed,prepare,opened,signal,back}: FormOptions): Promise<boolean> {
    return dialog<true>(title,close => {
        const problem = h("div",{class:"ui-stack"}), accept = button(action,undefined,{kind:danger ? "danger" : "main",submit:true});
        const cancel = button("취소",() => close());
        const sending = (on: boolean) => {
            setButton(cancel,{blocked:on ? sendingNow : ""});
            // Also keeps Escape from closing it. Refusing the `cancel` event does not stop a second Escape.
            mark(accept.closest("dialog")!,"closedby",on ? "none" : undefined);
        };
        async function run() {
            if (prepare) {
                await prepare();
                if (!accept.closest("dialog")!.open) return;
            }
            sending(true);
            try { await submit?.(); }
            finally { sending(false); }
            close(true);
        }
        opened?.(state => setButton(accept,state));
        return [h("form",{method:"dialog",async onsubmit(event: SubmitEvent) {
            event.preventDefault();
            if (accept.ariaBusy === "true") return;
            setButton(accept,{busy:true});
            problem.replaceChildren();
            try { await run(); }
            catch (error) { const shown = failed(error); if (shown) problem.append(shown); }
            finally { setButton(accept,{busy:false}); }
        }},h("div",{class:"ui-stack"},...body),problem,h("div",{class:"ui-actions end"},cancel,accept))];
    },{wide,signal,back}).then(value => value === true);
}
/** For everything that cannot be undone or that others notice. The safe answer has the focus if the action destroys something. */
export function confirm({title,text,effects,action,
    danger = false,signal,back}: {title: string; text?: string; effects?: Child; action: string; danger?: boolean; signal?: AbortSignal;
    back?: Element | null}): Promise<boolean> {
    return dialog<true>(title,close => {
        const no = button("취소",() => close()), yes = button(action,() => close(true),{kind:danger ? "danger" : "main"});
        (danger ? no : yes).autofocus = true;
        return [text && h("p",{},text),effects,h("div",{class:"ui-actions end"},no,yes)];
    },{signal,back}).then(value => value === true);
}
