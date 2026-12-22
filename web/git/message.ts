import type { App } from "../app/contract";
import { explain } from "../app/errors";
import { h, notice, type NoticeContent } from "../ui";
import { RequestError } from "../app/contract";

/** What Git or a hook wrote, for the user to read and copy. */
export const outputOf = (error: unknown) => {
    const output = error instanceof RequestError ? (error.details as {output?: unknown} | undefined)?.output : undefined;
    return typeof output === "string" && output ? h("pre",{class:"git-output",tabIndex:0},output) : undefined;
};
interface More {
    /** `state` for what went differently than wanted. */
    kind?: "info" | "state";
    output?: string;
    next?: {label: string; run(): unknown};
}
/** The one line of the panel that says how the last action went. */
export class Message {
    readonly root = h("div",{class:"git-notice",hidden:true});
    /** Ends with the next answer, because it was only about reading. */
    private passing = false;
    private code = "";
    constructor(private readonly app: App, private readonly check: () => unknown) {}
    private show(content: NoticeContent, actions: Parameters<typeof notice>[1], output?: Node) {
        this.passing = false;
        this.code = "";
        this.root.hidden = false;
        this.root.replaceChildren(notice(content,{...actions,close:() => this.clear()}),...(output ? [output] : []));
    }
    say(text: string, {kind = "info",output,next}: More = {}) {
        this.show({kind,text},{next},output ? h("pre",{class:"git-output",tabIndex:0},output) : undefined);
    }
    /** `reading`: nothing was asked to change, and the panel reads again by itself. */
    fail(error: unknown, {reading = false}: {reading?: boolean} = {}) {
        const shown = explain(error);
        if (!shown) return;
        const {next} = shown;
        this.show(shown,{check:this.check,...(reading ? {again:this.check} : {}),
            ...(next ? {next:{label:next.label,run:() => this.app.open(next.panel,next.scope)}} : {})},outputOf(error));
        this.passing = reading;
        this.code = error instanceof RequestError ? error.code : "";
    }
    /** The folder was read again. */
    readable() { if (this.passing) this.clear(); }
    /** Git ended, so nobody has to wait for it any more. */
    idle() { if (this.code === "running") this.clear(); }
    clear() {
        this.passing = false;
        this.code = "";
        this.root.hidden = true;
    }
}
