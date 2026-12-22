import { RequestError, type App } from "../app/contract";
import { explain } from "../app/errors";
import { notice } from "../ui";

const shownAs = new WeakMap<Element,string>();
/** Shows a failure of reading in the place that stays empty because of it. Reading again is always safe.
 *  Returns false for what was cancelled. */
export function showReadingFailure(place: HTMLElement, app: App, error: unknown, read: () => unknown) {
    const shown = explain(error);
    if (!shown) return false;
    const {kind,title,text,incident} = shown, key = JSON.stringify([kind,title,text,incident]);
    const former = place.firstElementChild, known = former ? shownAs.get(former) : undefined;
    // It is read again all the time. The same notice stays, with the focus, and is not read out again.
    if (known === key) return true;
    const {next} = shown;
    const step = next ? {label:next.label,run:() => app.open(next.panel,next.scope)} : {label:"다시 읽기",run:read};
    const made = notice(shown,{again:read,check:read,...(next || shown.kind === "state" ? {next:step} : {})});
    const focused = known === undefined ? undefined : [...former!.querySelectorAll("button")].find(b => b === document.activeElement);
    shownAs.set(made,key);
    place.replaceChildren(made);
    // A defect gets a new number each time. Its notice is new, but the user is still at the same button.
    if (focused) [...made.querySelectorAll("button")].find(b => b.textContent === focused.textContent)?.focus();
    return true;
}
/** What the user wrote or chose does not fit, found out by the page itself. */
export const refuse = (app: App, text: string) => app.failed(new RequestError("invalid",text,undefined,{kind:"input",original:text}));
