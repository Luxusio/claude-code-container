import type { TerminalSummary } from "./sessions.js";

/** What happens to something that a start has taken: an account, a folder, a place in a list. */
export interface Taken {
    /** Nobody confirmed the start. One of the other two follows as soon as it is certain. */
    unclear?(): void;
    opened?(session: TerminalSummary): void;
    /** `reason` is missing if only the list showed that nothing was opened. */
    never?(reason?: unknown): void;
}

/** Everything a start has taken before its process exists. It ends exactly once, in one of two ways, and nobody can end it by hand:
 *  if the preparation fails, all of it is given back. From `hand` on only the answer of the owner decides, and without an answer its list. */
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
    /** `settle` finds out later what became of an unclear start. It never resolves if this server ends before that: the next one looks itself. */
    static async hand(hold: Hold, open: () => Promise<TerminalSummary>, unclear: (error: unknown) => boolean,
        settle: () => Promise<TerminalSummary | undefined>) {
        if (hold.phase !== "taking") throw new Error("This was already sent.");
        hold.phase = "handed";
        let session: TerminalSummary;
        try { session = await open(); }
        catch (error) {
            if (!unclear(error)) hold.end(taken => taken.never?.(error));
            else {
                hold.each(taken => taken.unclear?.());
                void settle().then(found => hold.end(taken => found ? taken.opened?.(found) : taken.never?.()));
            }
            throw error;
        }
        hold.end(taken => taken.opened?.(session));
        return session;
    }
}
