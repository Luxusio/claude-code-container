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
/** For a failure of something that only reads. */
export interface Reading {
    /** What was read. Only its next success removes the message. */
    about?: string;
    /** Reads it again. */
    again?(): unknown;
    /** Nobody hears of a failure that does not matter any more, and its message goes with the next `settle`. */
    wanted?(): boolean;
    /** The panel tries again by itself. The user hears of that only the first time. */
    repeat?: boolean;
}
/** The one line of the panel that says how the last action went. */
export class Message {
    readonly root = h("div",{class:"git-notice",hidden:true});
    /** The reading that the shown failure is about. */
    private about = "";
    /** Reads that again. */
    private again: Reading["again"];
    /** Whether anybody still waits for it. */
    private wanted = () => true;
    private text = "";
    private code = "";
    /** Readings whose failure the user has heard of. */
    private readonly told = new Set<string>();
    constructor(private readonly app: App, private readonly check: () => unknown) {}
    private show(content: NoticeContent, actions: Parameters<typeof notice>[1], output?: Node) {
        this.about = "";
        this.text = content.text;
        this.code = "";
        this.root.hidden = false;
        this.root.replaceChildren(notice(content,{...actions,close:() => this.clear()}),...(output ? [output] : []));
    }
    say(text: string, {kind = "info",output,next}: More = {}) {
        this.show({kind,text},{next},output ? h("pre",{class:"git-output",tabIndex:0},output) : undefined);
    }
    fail(error: unknown, {about = "",again,wanted = () => true,repeat = false}: Reading = {}) {
        const shown = explain(error);
        if (!shown || (repeat && this.told.has(about))) return;
        // Drawn again, it would take the focus from its buttons.
        if (about && about === this.about && shown.text === this.text) return;
        const {next} = shown, repeated = again && (() => this.wanted() ? this.again?.() : this.done(about));
        this.again = again;
        this.wanted = wanted;
        this.show(shown,{check:repeated ?? this.check,...(repeated ? {again:repeated} : {}),
            ...(next ? {next:{label:next.label,run:() => this.app.open(next.panel,next.scope)}} : {})},outputOf(error));
        this.about = about;
        if (about) this.told.add(about);
        this.code = error instanceof RequestError ? error.code : "";
    }
    /** The user reads something else of the same kind. The button of an earlier failure must not bring the former one back. */
    reads(about: string, again: () => unknown, wanted = () => true) {
        if (this.about !== about) return;
        this.again = again;
        this.wanted = wanted;
    }
    /** The user may have left what the shown failure is about. Then there is nothing to try again. */
    settle() { if (this.about && !this.wanted()) this.done(this.about); }
    /** This was read, so its earlier failure is over. */
    done(about: string) {
        this.told.delete(about);
        if (this.about === about) this.clear();
    }
    /** Git ended, so nobody has to wait for it any more. */
    idle() { if (this.code === "running") this.clear(); }
    clear() {
        this.about = "";
        this.code = "";
        this.root.hidden = true;
    }
    /** Another folder is shown. */
    reset() {
        this.told.clear();
        this.clear();
    }
}
