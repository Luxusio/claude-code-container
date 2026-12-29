import type { App, Scope } from "./contract";
import { canOpenNext, explain, placeOfNext, usableNext, type Next } from "./errors";
import { button } from "../ui/atoms/button";
import { leaveDialog } from "../ui/organisms/held";
import { notice } from "../ui/molecules/notice";

/** Leads to where the user can do something about it, for a place that says a failure in one line. Its text can name this button.
 *  `scope`: what it is about there. */
export const nextButton = (app: Pick<App,"open">, next: Next | undefined, scope: Scope | undefined) =>
    next && canOpenNext(next,undefined,scope) ? button(next.label,() => app.open(next.panel,placeOfNext(next,scope)),{kind:"quiet"}) : undefined;
/** A failure where it happened, inside a panel or a dialog. Nothing for what the user cancelled.
 *  `scope`: what the next step is about, for example the project whose container is missing. `why` replaces the text, like in `App.failed`.
 *  `here`: that text says what to do in this very place, so no button leads to another one. */
export function failure(app: Pick<App,"open">, error: unknown,
    {scope,why,here,...actions}: {again?(): unknown; check?(): unknown; scope?: Scope; why?: string; here?: boolean} = {}) {
    const raw = explain(error,"",why);
    if (!raw) return undefined;
    const shown = usableNext(raw,error,scope), {next} = shown;
    const made: HTMLElement = notice(shown,{...actions,next:here || !next ? undefined : {label:next.label,run() {
        // The place where the user can do something is behind the dialog.
        if (leaveDialog(made.querySelector("button")!)) app.open(next.panel,placeOfNext(next,scope));
    }}});
    return made;
}
