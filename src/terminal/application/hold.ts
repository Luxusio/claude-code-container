import { TerminalError } from "../domain/session.js";
import type { TerminalSummary } from "./sessions.js";

/** What became of a start that nobody confirmed. `never`: for certain, also later.
 *  `gone`: nobody has its terminal. Whether it was open for a while is not known. */
export type Fate = {kind: "opened"; session: TerminalSummary} | {kind: "never"} | {kind: "gone"};

/** What happens to something that a start has taken: an account, a folder, a place in a list. */
export interface Taken {
    /** Nobody confirmed the start. One of the last three follows as soon as it is certain. */
    unclear?(): void;
    /** The terminal owner is of an earlier version and cannot say what happened. The rest may follow much later, so nobody should wait for it. */
    unknown?(): void;
    opened?(session: TerminalSummary): void;
    /** Nothing was opened, and this start opens nothing any more. */
    never?(reason: unknown): void;
    /** See `Fate`. Missing: the same as `never`. */
    gone?(): void;
}
export interface Handover {
    id: string;
    open(): Promise<TerminalSummary>;
    /** Whether it may have been opened although `open` failed like this. */
    unclear(error: unknown): boolean;
    /** Finds out later what became of it. Never resolves if this server ends before that: the next one looks itself. */
    settle(error: unknown, unknown: () => void): Promise<Fate>;
}
const notStarted = () => new TerminalError("undelivered","The terminal owner did not get this request, so nothing was started.");
const lostTrack = () => new TerminalError("unconfirmed","CCC cannot tell whether this was started.");

/** Everything a start has taken before its process exists. It ends exactly once, and nobody can end it by hand:
 *  if the preparation fails, all of it is given back. From `hand` on only the terminal owner decides. */
export class Hold {
    private readonly all: Taken[] = [];
    private phase: "taking" | "handed" | "over" = "taking";
    private constructor(private readonly report?: (error: unknown) => void) {}

    take(taken: Taken) {
        if (this.phase !== "taking") throw new Error("Nothing can be added after the request was sent.");
        this.all.push(taken);
    }
    private end(tell: (taken: Taken) => void) {
        this.phase = "over";
        this.each(tell);
    }
    private each(tell: (taken: Taken) => void) {
        for (const taken of [...this.all].reverse()) {
            try { tell(taken); }
            catch (error) { this.report?.(error); }
        }
    }
    static async during<T>(prepare: (hold: Hold) => Promise<T>, report?: (error: unknown) => void): Promise<T> {
        const hold = new Hold(report);
        let reason: unknown;
        try { return await prepare(hold); }
        catch (error) { reason = error; throw error; }
        finally { if (hold.phase === "taking") hold.end(taken => taken.never?.(reason)); }
    }
    private finish(fate: Fate) {
        this.end(taken => {
            if (fate.kind === "opened") return taken.opened?.(fate.session);
            if (fate.kind === "gone" && taken.gone) return taken.gone();
            taken.never?.(fate.kind === "gone" ? lostTrack() : notStarted());
        });
    }
    static async hand(hold: Hold, {id,open,unclear,settle}: Handover) {
        if (hold.phase !== "taking") throw new Error("This was already sent.");
        hold.phase = "handed";
        let session: TerminalSummary;
        try { session = await open(); }
        catch (error) {
            if (!unclear(error)) hold.end(taken => taken.never?.(error));
            else {
                hold.each(taken => taken.unclear?.());
                void settle(error,() => hold.each(taken => taken.unknown?.())).then(fate => hold.finish(fate));
            }
            throw error;
        }
        // An unconfirmed attempt of the same request was first. What this one has taken belongs to no session.
        if (session.id !== id) hold.end(taken => taken.never?.(new TerminalError("conflict","An earlier attempt of this request opened the session.")));
        else hold.end(taken => taken.opened?.(session));
        return session;
    }
}
