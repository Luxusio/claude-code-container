/** What the user wrote and has not sent, by the id of the thing it is for. It is never kept anywhere else: a panel that turns to another
 *  thing shows the draft of that one, and what comes late changes the draft it was started for, not the one on screen. */
export interface Drafts<T> {
    /** The draft of this thing, to be changed in place. A new one if there is none. */
    of(id: string): T;
    /** The same, without making one. */
    known(id: string): T | undefined;
    set(id: string, draft: T): void;
    /** The user has sent it or thrown it away. */
    forget(id: string): void;
    /** Forgets those of all other things. */
    keep(which: (id: string, draft: T) => boolean): void;
    /** The thing has another id from now on. */
    move(from: string, to: string): void;
    /** Whether anything would be lost with the page. `counts`: leaves out what nobody can reach any more. */
    written(counts?: (id: string, draft: T) => boolean): boolean;
    each(run: (draft: T) => void): void;
    /** The panel is gone. */
    end(): void;
}
interface Kind<T> {
    fresh(): T;
    /** Whether there is something of the user in it. */
    written(draft: T): boolean;
    /** Both things had one, and they are one thing now. */
    join(earlier: T, later: T): T;
    /** After the draft of a thing got another id. */
    moved?(from: string, to: string): void;
}
const everywhere = new Set<Pick<Drafts<unknown>,"move">>();

export function createDrafts<T>({fresh,written,join,moved}: Kind<T>): Drafts<T> {
    const all = new Map<string,T>();
    const drafts: Drafts<T> = {
        of(id) {
            const found = all.get(id) ?? fresh();
            all.set(id,found);
            return found;
        },
        known:id => all.get(id),
        set(id,draft) { all.set(id,draft); },
        forget(id) { all.delete(id); },
        keep(which) { for (const [id,draft] of all) if (!which(id,draft)) all.delete(id); },
        move(from,to) {
            const mine = all.get(from), there = all.get(to);
            if (mine === undefined || from === to) return;
            all.delete(from);
            all.set(to,there === undefined ? mine : join(mine,there));
            moved?.(from,to);
        },
        written:(counts = () => true) => [...all].some(([id,draft]) => written(draft) && counts(id,draft)),
        each(run) { all.forEach(draft => { run(draft); }); },
        end() { everywhere.delete(drafts); },
    };
    everywhere.add(drafts);
    return drafts;
}
/** Plain text, for a panel with one field per thing. */
export const joinTexts = (...texts: string[]) => texts.filter(text => text.trim()).join("\n\n");
export const createTexts = (moved?: Kind<string>["moved"]) =>
    createDrafts<string>({fresh:() => "",written:text => !!text.trim(),join:joinTexts,moved});

/** Another session goes on with what this one was about, so everything that was written for it is for that one now. */
export function continued(from: string, to: string) { for (const drafts of everywhere) drafts.move(from,to); }
