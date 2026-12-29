import type { LinkState, Overview } from "../domain/index.js";

/** `refused`: that computer answers, and no longer lets this one in. */
export interface LinkPorts {
    /** Finds the computer and asks. Without `wait` it answers at once. */
    ask(known: string, wait: boolean, signal: AbortSignal): Promise<{mark: string; overview: Overview} | "refused">;
    changed(): void;
    /** Resolves after the time, or as soon as the signal says so. */
    pause(milliseconds: number, signal: AbortSignal): Promise<void>;
}
const firstPause = 1000, longestPause = 15_000;

/** Follows what one computer does, for as long as CCC runs, and finds it again by itself. */
export function createLink({ask,changed,pause}: LinkPorts) {
    let state: LinkState = "connecting", overview: Overview | undefined, ended = false, now = new AbortController();
    function tell(next: LinkState, news = false) {
        if (next === state && !news) return;
        state = next;
        if (!ended) changed();
    }
    async function follow() {
        let mark = "", rest = firstPause;
        while (!ended) {
            const {signal} = now;
            try {
                const answer = await ask(mark,state === "connected",signal);
                if (ended) return;
                if (answer === "refused") { tell("removed"); await pause(longestPause * 4,signal); continue; }
                const news = answer.mark !== mark || state !== "connected";
                ({mark,overview} = answer);
                rest = firstPause;
                tell("connected",news);
                // A computer that answers at once for whatever reason must not be asked without end.
                await pause(200,signal);
            } catch {
                if (ended) return;
                if (signal.aborted) continue;
                tell("away");
                await pause(rest,signal);
                rest = Math.min(rest * 1.6,longestPause);
            }
        }
    }
    void follow();
    return {
        state:() => state,
        /** What it said last, also while it is away. */
        overview:() => overview,
        /** The user has changed something, or waits for it: tries again at once. */
        again() { const before = now; now = new AbortController(); before.abort(); },
        end() { ended = true; now.abort(); },
    };
}
export type Link = ReturnType<typeof createLink>;
