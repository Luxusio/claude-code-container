import type { App, Scope } from "./contract";
import { explain } from "./errors";
import { leaveDialog } from "../ui/molecules/dialog";
import { notice } from "../ui/molecules/notice";

/** A failure where it happened, inside a panel or a dialog. Nothing for what the user cancelled.
 *  `scope`: what the next step is about, for example the project whose container is missing. `why` replaces the text, like in `App.failed`. */
export function failure(app: Pick<App,"open">, error: unknown,
    {scope,why,...actions}: {again?(): unknown; check?(): unknown; scope?: Scope; why?: string} = {}) {
    const shown = explain(error,"",why);
    if (!shown) return undefined;
    const {next} = shown;
    const made: HTMLElement = notice(shown,{...actions,next:next && {label:next.label,run() {
        // The place where the user can do something is behind the dialog.
        if (leaveDialog(made.querySelector("button")!)) app.open(next.panel,next.scope ?? scope);
    }}});
    return made;
}
