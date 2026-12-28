import type { App } from "../app/contract";
import { notice, toast } from "../ui";

let last: (() => void) | undefined;
/** The next change was told elsewhere, so what the message before it offers is over. */
export const archiveOver = () => { last?.(); };
/** What was archived leaves the list that the user looks at. So they hear where it went and can take it back at once.
 *  `open`: goes to what came back. */
export function archiveTold(app: App, text: string, {undo,open}: {undo?(): unknown; open?(): unknown}) {
    const step = (label: string, run: () => unknown) => ({label,run() { close(); void run(); }});
    const next = [...(undo ? [step("되돌리기",undo),step("보관한 대화 보기",() => app.open("archive"))] : []),...(open ? [step("열기",open)] : [])];
    const close = last = toast(notice({kind:"info",text},{next}),{key:"archive"});
}
