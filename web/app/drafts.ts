import { claim, dropLeftIf, isSafe, keep as keepWritten, leave, leaveValue, onLeft, rename, take } from "./written";

/** What the user wrote and has not sent, by the id of the thing it is for. It is never kept anywhere else in the page: a panel that turns to another
 *  thing shows the draft of that one, and what comes late changes the draft it was started for, not the one on screen. */
export interface Drafts<T> {
    /** The draft of this thing, to be changed in place. A new one if there is none. */
    of(id: string): T;
    /** The same, without making one. */
    known(id: string): T | undefined;
    /** The same with what a closed window left for it, for who can wait. `known` has that only later, and then `moved` tells. */
    fetched(id: string): Promise<T | undefined>;
    /** The draft of this thing for who works on it for longer. Ask each time: when two turn out to be one, it is the joined one from then on. */
    hold(id: string): () => T;
    set(id: string, draft: T): void;
    /** The user has sent it or thrown it away. With `same`, only forgets if the current draft still matches (including in a living store of the same kind after `end()`). */
    forget(id: string, same?: (draft: T) => boolean): void;
    /** Forgets those of all other things. */
    keep(which: (id: string, draft: T) => boolean): void;
    /** The thing has another id from now on. */
    move(from: string, to: string): void;
    /** Call it after a draft was changed in place, so that it outlives the page. Only for a kind with `kept`. */
    save(): void;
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
    /** After the draft of a thing got another id, or words of an earlier page came in for it. The two ids are the same then. */
    moved?(from: string, to: string): void;
    /** With this, drafts outlive the page. */
    kept?: {
        /** Of all kinds, only this one has it. */
        name: string;
        /** Undefined if nothing in it is worth keeping. */
        out(draft: T): unknown;
        in(value: unknown): T | undefined;
        /** Whether something in it would be lost all the same. */
        unkept?(draft: T): boolean;
    };
}
interface Live {
    move(from: string, to: string): void;
    kind?: string;
    dropIf(id: string, same: (draft: unknown) => boolean): void;
}
const everywhere = new Set<Live>();
/** What goes on under another id, from the old to the new one. Panels load later than the list that tells it, and the words of an earlier page may
 *  come even later, so it is remembered for them. */
const goesOn = new Map<string,string>();
function latest(id: string) {
    for (const seen = new Set<string>(); goesOn.has(id) && !seen.has(id); id = goesOn.get(id)!) seen.add(id);
    return id;
}

export function createDrafts<T>({fresh,written,join,moved,kept}: Kind<T>): Drafts<T> {
    /** `asked`: the things somebody has looked at. `came`: those that got words of an earlier page since the last look.
     *  `own`: what these drafts have kept. Another part of the page may have written something for the same thing. */
    const all = new Map<string,T>(), own = new Set<string>(), handed = new Map<string,string>(), asked = new Set<string>(), came = new Set<string>(), nameOf = (id: string) => kept!.name + " " + id;
    let ended = false;
    function keepOne(id: string, value: unknown) {
        if (value === undefined && !own.has(id)) return;
        if (value === undefined) own.delete(id); else own.add(id);
        keepWritten(nameOf(id),value);
    }
    /** What became of a draft that was joined with another one. */
    const became = new WeakMap<object,T>();
    function joined(earlier: T, later: T) {
        const one = join(earlier,later);
        for (const draft of [earlier,later]) if (draft !== one && typeof draft === "object" && draft) became.set(draft,one);
        return one;
    }
    function now(draft: T): T { return typeof draft === "object" && draft && became.has(draft) ? now(became.get(draft)!) : draft; }
    /** With what an earlier page left for it. */
    function found(id: string): T | undefined {
        if (ended) return all.get(id);
        let draft = all.get(id);
        asked.add(id);
        const left = kept ? take(nameOf(id)).reverse() : [];
        for (const value of left) {
            const earlier = kept!.in(value);
            if (earlier !== undefined) draft = draft === undefined ? earlier : joined(earlier,draft);
        }
        if (draft !== undefined) all.set(id,draft);
        // From now on it is in the record only if it is kept here.
        if (left.length) {
            own.add(id);
            keepOne(id,draft === undefined ? undefined : kept!.out(draft));
            came.add(id);
        }
        return draft;
    }
    function save() {
        if (!kept) return;
        if (ended) {
            for (const [id,draft] of all) {
                const value = kept.out(draft), text = value === undefined ? undefined : JSON.stringify(value);
                const had = handed.has(id);
                if (text === handed.get(id)) continue;
                if (text === undefined) handed.delete(id); else handed.set(id,text);
                leaveValue(nameOf(id),value,drafts,had);
            }
            return;
        }
        for (const [id,draft] of all) keepOne(id,kept.out(draft));
    }
    function drop(id: string, same?: (draft: T) => boolean) {
        if (same) {
            const current = ended ? all.get(id) : found(id);
            if (current !== undefined && !same(current)) return;
        }
        all.delete(id);
        if (ended) {
            if (kept && handed.delete(id)) leaveValue(nameOf(id),undefined,drafts,true);
            if (kept && same) {
                dropLeftIf(nameOf(id),value => { const d = kept.in(value); return d !== undefined && same(d); });
                for (const other of everywhere) if (other.kind === kept.name) other.dropIf(id,same as (draft: unknown) => boolean);
            }
            return;
        }
        if (kept && take(nameOf(id)).length) own.add(id);
        keepOne(id,undefined);
    }
    /** Nothing here is under an old id, so only what an earlier page left can still be. */
    function follow() { for (const id of goesOn.keys()) if (!all.has(id)) drafts.move(id,latest(id)); }
    const off = kept && onLeft(() => {
        for (const id of [...asked]) {
            came.delete(id);
            found(id);
            if (came.delete(id)) moved?.(id,id);
        }
        follow();
    });
    const drafts: Drafts<T> = {
        of(id) {
            const draft = found(id) ?? fresh();
            all.set(id,draft);
            return draft;
        },
        known:found,
        async fetched(id) { if (kept && !ended) await claim(nameOf(id)); return found(id); },
        hold(id) { const draft = drafts.of(id); return () => now(draft); },
        set(id,draft) {
            if (ended) {
                all.set(id,draft);
                if (kept) {
                    const value = kept.out(draft), text = value === undefined ? undefined : JSON.stringify(value);
                    if (text === undefined) handed.delete(id); else handed.set(id,text);
                    leaveValue(nameOf(id),value,drafts);
                }
                return;
            }
            all.set(id,draft);
            save();
        },
        forget:drop,
        keep(which) { for (const [id,draft] of all) if (!which(id,draft)) drop(id); },
        move(from,to) {
            if (ended || from === to) return;
            const known = all.has(from), mine = known ? found(from) : undefined;
            // Whoever shows the thing first takes what an earlier page left for it.
            const isLeft = !!kept && !known && rename(nameOf(from),nameOf(to)), shown = all.has(to);
            const there = known || shown ? found(to) : undefined;
            if (mine === undefined) { if (isLeft && shown) moved?.(from,to); return; }
            drop(from);
            all.set(to,there === undefined ? mine : joined(mine,there));
            save();
            moved?.(from,to);
        },
        save,
        written:(counts = () => true) => [...all].some(([id,draft]) => (kept && isSafe() ? kept.unkept?.(draft) === true : written(draft)) && counts(id,draft)),
        each(run) { all.forEach(draft => { run(draft); }); },
        end() {
            ended = true;
            everywhere.delete(live);
            off?.();
            if (kept) {
                for (const id of own) {
                    const leftValue = leave(nameOf(id),drafts);
                    if (leftValue !== undefined) handed.set(id,leftValue);
                }
                own.clear();
            }
        },
    };
    const live: Live = {
        move:drafts.move,
        kind:kept?.name,
        dropIf(id,same) {
            if (!all.has(id)) return;
            const current = found(id);
            if (current === undefined || !same(current)) return;
            drop(id);
            moved?.(id,id);
        },
    };
    everywhere.add(live);
    if (kept) follow();
    return drafts;
}
/** Plain text, for a panel with one field per thing. `name`: of all kinds, only this one has it. */
export const joinTexts = (...texts: string[]) => texts.filter(text => text.trim()).join("\n\n");
export const createTexts = (name: string, moved?: Kind<string>["moved"], isWorth = (text: string) => !!text.trim()) =>
    createDrafts<string>({fresh:() => "",written:text => !!text.trim(),join:joinTexts,moved,
        kept:{name,out:text => isWorth(text) ? text : undefined,in:value => typeof value === "string" ? value : undefined}});

/** Another session goes on with what this one was about, so everything that was written for it is for that one now. */
export function continued(from: string, to: string) {
    // The user went back to one that had been left: it is the one in use again.
    if (latest(to) === from) goesOn.delete(to);
    if (from !== to) goesOn.set(from,to);
    for (const drafts of everywhere) drafts.move(from,latest(from));
}
