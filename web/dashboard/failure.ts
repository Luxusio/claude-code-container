import { RequestError, type App } from "../app/contract";
import { explain } from "../app/errors";
import { notice } from "../ui";

/** A failure of reading, shown in the place that stays empty because of it. Reading again is always safe.
 *  Nothing for what was cancelled. */
export function readingFailure(app: App, error: unknown, read: () => unknown) {
    const shown = explain(error);
    if (!shown) return undefined;
    const {next} = shown;
    const step = next ? {label:next.label,run:() => app.open(next.panel,next.scope)} : {label:"다시 읽기",run:read};
    return notice(shown,{again:read,check:read,...(next || shown.kind === "state" ? {next:step} : {})});
}
/** What the user wrote or chose does not fit, found out by the page itself. */
export const refuse = (app: App, text: string) => app.failed(new RequestError("invalid",text,undefined,{kind:"input",original:text}));
