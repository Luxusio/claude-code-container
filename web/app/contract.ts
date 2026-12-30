import type { Requests } from "./answers";
import type { Kind } from "../../src/failure/domain/index.js";
import type { NoticeContent, NoticeStep } from "../ui/molecules/notice";

/** What `Change.done` can leave as a persistent toast when the user has moved away. */
export type ChangeNotice = NoticeContent & { next?: NoticeStep };

/** What the page offers to every panel. Panels never talk to the server any other way. */
export interface Scope {
    project?: string;
    checkout?: string;
    session?: string;
    /** Only for the execution environments: the profile whose container is meant. */
    profile?: string;
    /** Only for the automations: the rule or the run that is meant. */
    automation?: string;
    run?: string;
    /** Only for the tasks: the one that is meant. */
    task?: string;
    /** Only for Git: the local branch that the user wants to merge into the one of this folder. */
    merge?: string;
    /** Only for `install`: the tool whose command is missing. */
    tool?: string;
    /** Only for the automations: starts with a new rule. */
    create?: true;
    /** Only for the automations: shows all of them, also while one is open. */
    list?: true;
}
interface Answered {
    /** The server decides it. An older server does not send it. */
    kind?: Kind;
    /** Number of a defect in the output of the server. */
    incident?: string;
    /** The defect happened while something was being changed. */
    uncertain?: boolean;
    /** The request that failed. */
    action?: string;
    /** What it was for. What helps leads there, and not to what another page shows. */
    about?: Scope;
    /** The message as the server wrote it. */
    original?: string;
}
/** The project that a request is for, with the session, the folder and the profile if it names them. */
export function aboutOf(params: object): Scope | undefined {
    const {project,session,checkout,profile} = params as Record<string,unknown>;
    return typeof project !== "string" ? undefined : {project,...(typeof session === "string" ? {session} : {}),...(typeof checkout === "string" ? {checkout} : {}),...(typeof profile === "string" ? {profile} : {})};
}
/** A request that was refused or got no answer. `web/app/errors.ts` turns it into words.
 *  `message` is shown where the page has no text of its own for the code, unless the server wrote another `original`. */
export class RequestError extends Error {
    readonly kind: Kind;
    readonly incident?: string;
    readonly uncertain: boolean;
    readonly action?: string;
    readonly about?: Scope;
    readonly original: string;
    constructor(readonly code: string, message: string, readonly details?: unknown,
        {kind = "state",incident,uncertain = false,action,about,original = message}: Answered = {}) {
        super(message);
        this.kind = kind;
        this.incident = incident;
        this.uncertain = uncertain;
        this.action = action;
        this.about = about;
        this.original = original;
    }
}
export interface ServerEvent { sequence: number; at: number; type: string; project?: string; session?: string; data?: Record<string, unknown> }

/** Something the user asked to be changed. It does not end with the panel that asked, so it says for itself what it is about. */
export interface Change<T> {
    /** Names the object for a user who looks at something else by then, for example the path of a folder. */
    about: string;
    /** Where the object belongs. The page adds the name of the project. */
    of?: Scope;
    /** Whether the panel still shows the object. Without it: as long as the page shows what `of` names. */
    shown?(): boolean;
    /** How it ended, for a user who looks at something else by then. A notice stays until it is closed. Nothing if they need not know. */
    done(value: T): string | ChangeNotice | undefined;
    /** Says better than the page why it failed, because it knows the object. Without an answer the page uses its own text. */
    why?(error: unknown): string | undefined;
    /** Everything that belongs to it, also what it has to read. `send` is not cancelled with the panel. */
    run(send: Send): Promise<T>;
    /** Only the page sets it: whether the panel is on screen. */
    visible?(): boolean;
    /** When true (or returning true), unseen completion or failure does not emit a page toast (e.g. best-effort cleanup or caller-aborted work). */
    quiet?: boolean | (() => boolean);
    /** Extra navigation step shown on the failure toast when the user moved away. */
    go?: NoticeStep;
    /** Stable toast key so a resend/retry replaces or closes the failure toast. */
    failedKey?: string;
    /** Called with the toast closer when a failure toast is shown. */
    onTold?(close: () => void): void;
}
export type Send = <T = unknown>(action: string, params?: object) => Promise<T>;

export interface App {
    /** Reads. It is cancelled when the panel is closed, so a change must not be sent this way: `web-change.test.ts` checks that.
     *  Rejects with RequestError, like `change`. Never repeated automatically. */
    request: Requests;
    /** Changes something. It goes on when the panel is closed. If the user does not see the end in the panel, the page tells it
     *  (`told`), and nothing says that failure again. */
    change<T>(change: Change<T>): Promise<{value: T; told: boolean}>;
    /** `gap` is true when events were missed. Read your state again. Returns the removal. */
    onEvents(types: string[], handle: (events: ServerEvent[], gap: boolean) => void): () => void;
    /** Shows a panel, by default for the current project. `install` is none, but the offer to install the tool of the scope. */
    open(panel: string, scope?: Scope, options?: {replace?: boolean}): void;
    /** Gives the panel the whole area, or its place back. Missing where a panel has the whole page anyway. */
    enlarge?(large: boolean): void;
    /** Selects a session in the sidebar and shows its terminal. */
    select(scope: Scope): void;
    /** The name a session has in the sidebar, if it is listed there. */
    sessionName?(project: string, session: string): string | undefined;
    /** Shows any failure, also an exception, the way its kind is shown everywhere. Nothing for what was cancelled.
     *  `again` repeats the same request and is offered only where that is safe. `check` reads the present state.
     *  `about` says first what failed, for something the user did not ask for. `why` replaces the text of the failure.
     *  `scope`: what the next step is about, by default what the user looks at. */
    failed(error: unknown, actions?: {again?(): unknown; check?(): unknown; about?: string; why?: string; scope?: Scope; go?: NoticeStep; key?: string; onTold?(close: () => void): void}): void;
    say(text: string, kind?: "info" | "error"): void;
    /** False also if the question cannot be shown. The page says why. Never rejects. `signal` closes an open question, which then counts as declined. */
    confirm(question: {title: string; text: string; action: string; /** The other answer, where “취소” could be taken for the action. */ keep?: string; danger?: boolean; sudden?: boolean; signal?: AbortSignal}): Promise<boolean>;
}
export interface Panel {
    /** While hidden a panel must not draw, poll or keep a request open, except low-frequency checks of covered open files needed to keep synchronous unload warnings accurate. */
    setVisible(visible: boolean): void;
    /** The user moved to another project or session. Drop answers for the earlier one. */
    setScope?(scope: Scope): void;
    /** The user gave the panel the whole area, or took that back. */
    enlarged?(large: boolean): void;
    /** Resolves when there is something to show for everything that the panel reads, a failure too. The page keeps the room empty until
     *  then, but not for long, and shows it at once: parts that arrive one after the other push each other around. */
    ready?: Promise<unknown>;
    /** Unsaved input. The page asks before it closes the panel. */
    dirty?(): boolean;
    /** The names of what would be lost, for that question. Not all of it has to be in sight. */
    unsaved?(): string[];
    /** Verifies disk/unsaved state before the panel tab closes (e.g. checking a covered open file). */
    beforeClose?(): Promise<void> | void;
    /** Optional custom confirmation wording when closing a dirty tab (e.g. last copy on disk vs unsaved edits). */
    closeQuestion?(): {title: string; text: string; action: string} | undefined;
    /** Remove listeners, timers and frames. */
    dispose(): void;
}
/** The page may move `root` in the document at any time, for example when the user drags a tab or changes the width.
 *  It keeps the element and does not call the panel. A panel must not take a move for a removal, and must not move
 *  its own parts with `insertBefore` if a frame may be inside: use `keepPut` from `dom.ts`. A frame can still load
 *  anew where the browser cannot move elements. `web/plugins/view.ts` is the only place that handles this. */
export interface PanelModule { mount(root: HTMLElement, app: App, scope: Scope): Panel }
export interface PanelEntry {
    id: string;
    title: string;
    place: "center" | "right" | "below" | "settings";
    /** `session`: listed in the session toolbar. `page`: listed in the sidebar. `settings`: a settings section. */
    entry: "session" | "page" | "settings";
    /** A page that another page leads to. The sidebar names only that one. */
    within?: string;
    /** A settings section that few people need. It stands folded away under one heading. */
    advanced?: true;
    /** Also a page of its own, about more than one session. No list names it: other panels lead there. */
    overview?: true;
    load(): Promise<PanelModule>;
}
