import type { App, Scope } from "./contract";
import { explain } from "./errors";
import { leaveDialog } from "../ui/molecules/dialog";
import { notice } from "../ui/molecules/notice";

/** A failure where it happened, inside a panel or a dialog. Nothing for what the user cancelled.
 *  `scope`: what the next step is about, for example the project whose container is missing. */
export function failure(app: Pick<App,"open">, error: unknown, {scope,...actions}: {again?(): unknown; check?(): unknown; scope?: Scope} = {}) {
    const shown = explain(error);
    if (!shown) return undefined;
    const {next} = shown;
    return notice(shown,{...actions,next:next && {label:next.label,run(pressed) {
        // The place where the user can do something is behind the dialog.
        if (leaveDialog(pressed)) app.open(next.panel,next.scope ?? scope);
    }}});
}
