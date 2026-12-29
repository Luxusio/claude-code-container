import type { Request, Status } from "../../src/git/domain/model";
import type { App } from "../app/contract";
import type { MenuItem, NoticeStep } from "../ui";
import type { BranchActions } from "./branch-actions";
import type { Branches } from "./branches";
import type { Changes } from "./changes";
import type { Choice, Choices } from "./choices";
import type { CommitBox } from "./commit";
import type { Compare } from "./compare";
import type { Detail } from "./detail";
import type { Drag } from "./drag";
import type { PluginActions } from "./plugin-actions";
import type { Folder, Step, Target } from "./folder";
import type { History } from "./history";
import type { Message, Reading } from "./message";
import type { Review } from "./review";
import type { SheetOptions } from "./sheet";
import type { Stashes } from "./stash";
import type { Undo } from "./undo";

/** On a narrow panel only one of them is in view. */
export type Tab = "work" | "graph" | "refs";
/** What the parts of the panel share. Each part does one thing the user does; what it needs from another part it asks here.
 *  `panel.ts` creates them all, so a part must not use another one before that. */
export interface Git {
    readonly app: App;
    readonly folder: Folder;
    readonly message: Message;
    readonly choices: Choices;
    readonly branches: Branches;
    readonly branchActions: BranchActions;
    readonly changes: Changes;
    readonly commit: CommitBox;
    readonly compare: Compare;
    readonly detail: Detail;
    readonly drag: Drag;
    readonly plugins: PluginActions;
    readonly history: History;
    readonly stashes: Stashes;
    /** Holds the parts. Its classes and data say which of them are in view. */
    readonly main: HTMLElement;
    /** The panel shows one part at a time, behind tabs. */
    readonly narrow: boolean;
    /** All of Git is shown. Otherwise the history of the work, one commit or the present changes to
     *  read and to comment on, in words for everybody, with saving and taking back. */
    readonly full: boolean;
    showFull(full: boolean): void;
    readonly undo: Undo;
    readonly review: Review;
    showTab(tab: Tab): void;
    /** Does what may take the button away that was just pressed. Then the keys go on in the list that is in view. */
    held(work: () => void): void;
    menu(at: HTMLElement, items: MenuItem[]): void;
    /** Shows what a request will do and runs it after the user agreed. With `quick` it asks only if there is something to read.
     *  Answers when it ran, or when the user is asked. */
    ask(options: SheetOptions): Promise<void>;
    /** Runs at once. True if it went well. */
    run(request: Request, seen: Record<string,string>, done?: string, target?: Target): Promise<boolean>;
    /** The same for several requests that belong together. They all run in `target` (default: the shown folder), one after the other,
     *  until one fails. `missed` adds to the failure what is said about the requests that did not go well. */
    runAll(steps: Step[], options?: {done?: string; missed?(left: Request[]): string; target?: Target; before?: Status}): Promise<boolean>;
    openFolder(checkout: string): void;
    /** Of a change. For what only reads there is `attempt`. Routes to page toast when the user left `target`. */
    failed(error: unknown, target?: Target, what?: string, why?: string): void;
    /** Tells the user something about `target`: in-panel when looking at it, or a page notice/toast when away. */
    tell(target: Target, what: string, text: string, options?: {kind?: "info" | "state"; open?: boolean; output?: string; stays?: boolean; next?: NoticeStep}): (() => void) | undefined;
    /** Reads something for the shown folder. A failure is shown with a way to read it again, by default the same `work`.
     *  `current` tells the work whether its answer still counts: nobody asked for the same again, and the user did not turn to
     *  something else than `choice`, by default the folder. False if it is still wanted and missing. */
    attempt(about: string, work: (current: Choice) => Promise<unknown>, options?: Omit<Reading,"about">): Promise<boolean>;
}
