import { button } from "../atoms/button";
import { focusKeeper } from "../atoms/rest";
import { showTip } from "../atoms/tip";
import { h, newId, type Child } from "../element";
import { leave } from "../leave";
import { closePopoverSilently } from "../molecules/float";
import { held, leftFor, sendingNow } from "./held";
import { raiseToasts } from "./toast";
import "./dialog.css";

/** An own box above the page, for what is no form and no question. It is shown with `openBox`. */
export const box = (name: string, label: string | undefined, ...children: Child[]) => h("dialog",{class:"ui-dialog " + name,...(label ? {ariaLabel:label} : {})},...children);
/** A double click belongs to the box in which it began. If its first half closed the box, the second one is not meant for what
 *  stands behind it. The browser counts it as a second one only if it follows soon and at the same place. */
function keepDoubleClick(box: HTMLElement) {
    const names = ["mousedown","mouseup","click","dblclick"] as const;
    function drop(event: MouseEvent) {
        if (event.type === "mousedown" && event.detail < 2) for (const name of names) window.removeEventListener(name,drop,true);
        if (event.detail < 2 || event.target instanceof Node && box.contains(event.target)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
    }
    for (const name of names) window.addEventListener(name,drop,true);
}
/** Where the focus of a dialog begins: at the first focusable field. */
export const firstFields = "input:not([hidden],[type=hidden],:disabled,[aria-disabled=true]),.ui-select:not([hidden],:disabled,[aria-disabled=true]),textarea:not([hidden],:disabled,[aria-disabled=true])";
const tagOf = (el: Element) => (el.tagName ?? (el as unknown as {tag?: string}).tag ?? "").toLowerCase();
const firstChildTag = (parent: Element, tag: string) => [...(parent.children ?? [])].find(c => typeof c !== "string" && tagOf(c as Element) === tag);
function usableField(el: HTMLElement, within: Element): boolean {
    if (el.hidden || el.hasAttribute("hidden") || el.getAttribute("aria-disabled") === "true" || (el as HTMLInputElement).disabled || el.hasAttribute("disabled")) return false;
    if (tagOf(el) === "input" && (el as HTMLInputElement).type === "hidden") return false;
    for (let prev: Element | null = null, cur: Element | null = el; cur && cur !== within; prev = cur, cur = cur.parentElement) {
        if ((cur as HTMLElement).hidden || cur.hasAttribute("hidden") || (cur as HTMLElement).inert || cur.hasAttribute("inert")) return false;
        if (tagOf(cur) === "fieldset" && ((cur as HTMLFieldSetElement).disabled || cur.hasAttribute("disabled"))) {
            if (!prev || prev !== firstChildTag(cur,"legend")) return false;
        }
        const parent = cur.parentElement;
        if (parent && tagOf(parent) === "details" && !(parent as HTMLDetailsElement).open && !parent.hasAttribute("open") && cur !== firstChildTag(parent,"summary")) return false;
        const style = (cur as HTMLElement).style;
        if (style?.display === "none" || style?.visibility === "hidden") return false;
    }
    return true;
}
/** First genuinely focusable match inside `root`, skipping hidden/inert/disabled ancestors and closed `<details>`. */
export function firstField(root: Element, selector = firstFields): HTMLElement | undefined {
    const list = [...root.querySelectorAll<HTMLElement>(selector)];
    if (!list.length) {
        const one = root.querySelector<HTMLElement>(selector);
        if (one) list.push(one);
    }
    return list.find(el => usableField(el,root));
}
/** Whether the last thing that the user did was Enter in a dialog. */
let answered = false, listening = false;
function listen() {
    listening = true;
    const pressed = (event: Event) => {
        answered = event instanceof KeyboardEvent && !event.isComposing && event.keyCode !== 229
            && event.key === "Enter" && !!(event.target as Element | null)?.closest?.("dialog");
    };
    for (const event of ["keydown","pointerdown"]) document.addEventListener(event,pressed,{capture:true,passive:true});
}
/** Opens a box above the page. The one way to do that, so every dialog closes alike: with Escape and with a click beside it, but not
 *  when a press only ends there, for example after text was selected. `left` is true for these two and for `leaveDialog`. */
export function openBox(box: HTMLDialogElement, closed: (left: boolean) => void, initial?: HTMLElement) {
    let left = false, began = false;
    const beside = (event: MouseEvent) => {
        const {left,right,top,bottom} = box.getBoundingClientRect();
        return event.target === box && (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom);
    };
    // A press beside an open list only closes the list.
    box.addEventListener("pointerdown",event => { began = beside(event) && !box.querySelector(".ui-menu:popover-open"); });
    // The key that opened it is still held down. It answers nothing, and does not open it again.
    box.addEventListener("keydown",event => {
        if (event.isComposing || event.keyCode === 229) {
            if (event.key === "Escape") event.preventDefault();
            return;
        }
        if (event.repeat && event.key === "Enter" && !(event.target as Element).matches("textarea")) event.preventDefault();
        if (event.key === "Escape" && held(box)) {
            event.preventDefault();
            showTip(box.querySelector("[aria-busy=true]") ?? box,sendingNow);
        }
    });
    box.addEventListener("mousedown",event => { if (event.detail === 1) keepDoubleClick(box); });
    box.addEventListener("click",event => {
        // The second half of a double click that opened the dialog is not meant for it.
        if (!began || event.detail > 1 || !beside(event)) return;
        began = false;
        if (held(box)) return showTip(box.querySelector("[aria-busy=true]") ?? box,sendingNow);
        left = true;
        box.close();
    });
    box.addEventListener("cancel",event => {
        if (event.target !== box) return;
        if (held(box)) {
            event.preventDefault();
            showTip(box.querySelector("[aria-busy=true]") ?? box,sendingNow);
            return;
        }
        left = true;
    });
    box.addEventListener("close",event => {
        if (event.target !== box) return;
        for (const popover of box.querySelectorAll<HTMLElement>("[popover=auto]:popover-open")) closePopoverSilently(popover);
        leave(box);
        closed(left || box.returnValue === leftFor);
    });
    const prevAuto = initial ? [...box.querySelectorAll<HTMLElement>("[autofocus]")].filter(e => e !== initial) : [];
    for (const e of prevAuto) e.removeAttribute("autofocus");
    const hadAuto = initial?.hasAttribute("autofocus") ?? false;
    if (initial && !hadAuto) initial.setAttribute("autofocus","");
    if (!listening) listen();
    document.body.append(box);
    try { box.showModal(); }
    finally {
        if (initial && !hadAuto) initial.removeAttribute("autofocus");
        for (const e of prevAuto) e.setAttribute("autofocus","");
    }
    if (initial && document.activeElement !== initial) initial.focus({preventScroll:true});
    raiseToasts();
}
export interface DialogOptions {
    wide?: boolean;
    /** Closes it like Escape, for example when the user leaves the page that asked. Not while a change is being sent. */
    signal?: AbortSignal;
    /** Gets the focus at the end. Default: what has it now. */
    back?: Element | null;
    /** It comes while the user types, so their next Enter is not meant for it. By default so is every dialog that begins in a field or
     *  right after Enter in another one, because some press Enter there twice. */
    sudden?: boolean;
    /** For a dialog in which the user types: `draftOf`, so that leaving it by accident loses nothing. */
    draft?(title: string, box: Element): (keep: boolean) => void;
}
/** A modal dialog. `body` gets the way to close it. Resolves with the value it was closed with, and with nothing after Escape. */
export function dialog<T>(title: string, body: (close: (value?: T) => void) => Child[], {wide = false,signal,back,sudden,draft:drafted}: DialogOptions = {}): Promise<T | undefined> {
    const wasTyping = typing(), justEntered = answered;
    answered = false;
    if (signal?.aborted) return Promise.resolve(undefined);
    return new Promise(done => {
        let value: T | undefined, closed = false, opened = false;
        const giveBack = back === null ? () => {} : focusKeeper(back), heading = h("h2",{id:newId()},title);
        const box = h("dialog",{class:"ui-dialog" + (wide ? " wide" : ""),attrs:{"aria-labelledby":heading.id}},heading);
        for (const child of body(result => {
            if (closed) return;
            closed = true;
            value = result;
            if (opened) box.close();
        })) if (child) box.append(child);
        if (closed || signal?.aborted) {
            if (!listening) listen();
            done(closed ? value : undefined);
            return;
        }
        // Enter and Escape belong to the input method while a syllable is being composed. Nothing behind the dialog gets a key.
        box.addEventListener("keydown",event => { if ((event.isComposing || event.keyCode === 229) && event.key === "Escape") event.preventDefault(); event.stopPropagation(); });
        const onAbort = () => { if (!held(box)) box.close(leftFor); };
        signal?.addEventListener("abort",onAbort,{once:true});
        const draft = drafted?.(title,box);
        // What asks for it goes before the first field. A sudden dialog rests on its title so a stray Enter does not confirm or submit unread.
        const first = firstField(box,"[autofocus]") ?? firstField(box);
        const rest = sudden === true || (sudden === undefined && (wasTyping || justEntered && (!first || immediateAction(first))));
        const initial = rest ? heading : first ?? undefined;
        if (initial === heading && !heading.hasAttribute("tabindex")) heading.tabIndex = -1;
        const openerActive = document.activeElement;
        opened = true;
        openBox(box,left => {
            closed = true;
            signal?.removeEventListener("abort",onAbort);
            draft?.(left && value === undefined);
            const active = document.activeElement;
            if (!active || active === document.body || box.contains(active) || (back != null && back !== openerActive && active === openerActive)) giveBack();
            done(value);
        },initial);
        // The browser has scrolled to the button with the focus, and below a long text the title and the question would be out of sight.
        box.scrollTop = 0;
    });
}
/** Controls where a stray Enter would immediately confirm, navigate, or toggle. */
const immediateAction = (element: Element) =>
    element.matches("button:not(.ui-select),a[href],input[type=checkbox],input[type=radio],input[type=button],input[type=submit],input[type=reset]");
const typing = () => {
    const at = document.activeElement;
    return at instanceof HTMLElement && (at.isContentEditable || at.matches("input:not([type=checkbox],[type=radio]),textarea"));
};
/** For everything that cannot be undone or that others notice. The safe answer has the focus if the action destroys something. */
export function confirm({title,text,effects,action,keep = "취소",
    danger = false,sudden,signal,back}: {title: string; text?: string; effects?: Child; action: string; keep?: string; danger?: boolean; sudden?: boolean; signal?: AbortSignal;
    back?: Element | null}): Promise<boolean> {
    let actions: HTMLElement | undefined;
    const answer = dialog<true>(title,close => {
        const no = button(keep,() => close()), yes = button(action,() => close(true),{kind:danger ? "danger" : "main"});
        (danger ? no : yes).autofocus = true;
        return [text && h("p",{},text),effects,actions = h("div",{class:"ui-actions end"},no,yes)];
    },{signal,back,sudden}).then(value => value === true);
    // The browser shows the focus, and with a long text that is the end of it.
    const box = actions?.closest("dialog");
    if (box) box.scrollTop = 0;
    return answer;
}
