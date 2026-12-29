import type { App } from "../app/contract";
import { explain } from "../app/errors";
import type { Choice } from "./choices";
import { h, notice, type NoticeContent } from "../ui";
import { RequestError } from "../app/contract";

interface More {
    /** `state` for what went differently than wanted. */
    kind?: "info" | "state";
    /** Text for the user to read and copy. */
    output?: string;
    next?: {label: string; run(): unknown};
    /** What was read, if this is said after every reading. It is said once and goes when `done` is called for it. */
    about?: string;
    /** There is nothing else in the panel and no other way on. It cannot be closed, and comes back after what else is said here. */
    stays?: boolean;
    /** What it was said for. The message goes together with it. */
    choice?: Choice;
}
/** For a failure of something that only reads. */
export interface Reading {
    /** What was read. Its next success removes the message. */
    about?: string;
    /** Reads it again. */
    again?(): unknown;
    /** What it was read for. The message goes together with it. */
    choice?: Choice;
    /** The panel tries again by itself. The user hears of that only the first time. */
    repeat?: boolean;
    /** Replaces the text, for a place that knows more. */
    why?: string;
    /** What the user can do, unless the failure itself says it. */
    next?: More["next"];
}
/** The one line of the panel that says how the last action went. */
export class Message {
    readonly root = h("div",{class:"git-notice",hidden:true});
    /** Words of the user that went into no file. They stay until the user closes them, whatever else is said and whichever folder is shown. */
    readonly returned = h("div",{class:"git-returned",hidden:true});
    /** The reading that the shown failure is about. */
    private about = "";
    /** Reads that again. */
    private again: Reading["again"];
    /** What it was read for. */
    private choice: Choice = () => true;
    private text = "";
    private code = "";
    /** How often something was said. */
    private count = 0;
    /** Readings whose failure the user has heard of. */
    private readonly told = new Set<string>();
    /** What was said about a reading. */
    private readonly said = new Map<string,string>();
    /** Says again what stays as long as nothing else is said. */
    private standing: {about: string; show(): void} | undefined;
    /** `held`: does what may take a button away that has the focus. */
    constructor(private readonly app: App, private readonly check: () => unknown, private readonly held: (work: () => void) => void = work => { work(); }) {}
    private show(content: NoticeContent, actions: Parameters<typeof notice>[1], output?: Node, stays = false) {
        this.count++;
        this.about = "";
        this.text = content.text;
        this.code = "";
        this.root.hidden = false;
        this.held(() => this.root.replaceChildren(notice(content,{...actions,...(stays ? {} : {close:() => this.clear()})}),...(output ? [output] : [])));
    }
    say(text: string, {kind = "info",output,next,about = "",stays = false,choice = () => true}: More = {}) {
        if (about) {
            // Drawn again after every reading, it would push away what else is said here, and come back after the user closed it.
            if (this.said.get(about) === text) return;
            this.said.set(about,text);
        }
        const show = () => {
            this.show({kind,text},{next},output ? h("pre",{class:"git-output",tabIndex:0},output) : undefined,stays);
            this.about = about;
            this.choice = choice;
        };
        if (stays) this.standing = {about,show};
        show();
    }
    /** Keeps a state notice visible until closed, surviving poll failures, reconnects, and folder switches. */
    keep(text: string, next?: More["next"]) {
        const close = () => this.held(() => {
            one.remove();
            this.returned.hidden = !this.returned.childElementCount;
        });
        const one = h("div",{},notice({kind:"state",text},{close,next}));
        this.returned.prepend(one);
        this.returned.hidden = false;
        return close;
    }
    /** Hands back what the user wrote, with the reason. This is the last place that has it. */
    giveBack(text: string, words: string) {
        // It was said that this edit cannot be saved, and now it is here.
        this.done("edit");
        const one = h("div",{},notice({kind:"state",text},{close:() => this.held(() => {
            one.remove();
            this.returned.hidden = !this.returned.childElementCount;
        })}),h("pre",{class:"git-output",tabIndex:0},words));
        this.returned.prepend(one);
        this.returned.hidden = false;
    }
    /** Says what is running. Returns the end of that, for a result that is not shown here. */
    progress(text: string) {
        this.say(text);
        return this.present();
    }
    /** Clears what is said here now, but nothing that is said later. */
    present() {
        const {count} = this;
        return () => { if (this.count === count) this.clear(); };
    }
    fail(error: unknown, {about = "",again,choice = () => true,repeat = false,why,next:step}: Reading = {}) {
        const shown = explain(error,"",why);
        if (!shown || (repeat && this.told.has(about))) return;
        const same = about && about === this.about && shown.text === this.text;
        this.again = again;
        this.choice = choice;
        // Drawn again, it would take the focus from its buttons.
        if (same) return;
        const {next} = shown, repeated = again && (() => this.again?.());
        this.show(shown,{check:repeated ?? this.check,...(repeated ? {again:repeated} : {}),
            next:next ? {label:next.label,run:() => this.app.open(next.panel,next.scope)} : step});
        this.about = about;
        this.forget(about);
        if (about) this.told.add(about);
        this.code = error instanceof RequestError ? error.code : "";
    }
    /** The user turned to something else. */
    settle() { if (this.about && !this.choice()) this.done(this.about); }
    /** What was said about this does not hold any more. */
    private forget(about: string) {
        this.said.delete(about);
        if (about && this.standing?.about === about) this.standing = undefined;
    }
    /** This was read, so its earlier failure is over. */
    done(about: string) {
        this.told.delete(about);
        this.forget(about);
        if (this.about === about) this.clear();
    }
    /** Git ended, so nobody has to wait for it any more. */
    idle() { if (this.code === "running") this.clear(); }
    clear() {
        this.about = "";
        this.code = "";
        if (this.standing) this.standing.show();
        else this.held(() => { this.root.hidden = true; });
    }
    /** Another folder is shown. */
    reset() {
        this.count++;
        this.told.clear();
        this.said.clear();
        this.standing = undefined;
        this.clear();
    }
}
