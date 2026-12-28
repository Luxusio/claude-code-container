import { AgentError } from "../domain/session.js";

export interface Choice { question: string; header?: string; many?: boolean; options: {label: string; description?: string}[] }
/** What a CLI wants to know before it goes on. `use`: the step of the conversation that waits for it. `about`: the arguments of the tool, by name. `cut`: these are not all of them, or not whole.
 *  `agent`: the helper that asks. `choices`: questions of the agent to the user. */
export interface Ask { id: string; use?: string; tool: string; about: Record<string,string>; cut?: boolean; agent?: string; choices?: Choice[] }
/** `answers`: by the text of the question. */
export interface Decision { allow: boolean; answers?: Record<string,string> }
interface Open { ask: Ask; at: number; heard: number; holding: number; decision?: Decision; /** Answered in the terminal. */ over?: true; wake?: () => void; /** CCC itself asks, and no hook waits for it. */ decided?: (decision: Decision) => Promise<void> | void }
/** Between two looks of the hook of a CLI. When it is silent for longer, it has ended. */
const silence = 4000;

/** Questions that a CLI shows in its terminal and at the same time asks CCC. Whoever answers first decides, and the CLI takes back the other one. */
/** `changed`: CCC itself asks something for a session, or does not any more. */
export function createAsks(now: () => number, changed: (session: string) => void = () => undefined) {
    const sessions = new Map<string,Map<string,Open>>();
    function openOf(session: string) {
        const all = sessions.get(session);
        for (const [id,one] of all ?? []) if (!one.decided && !one.holding && now() - one.heard > silence) all!.delete(id);
        return all;
    }
    /** How long CCC itself has been asking something for this session. */
    function since(session: string): number | undefined {
        const open = [...sessions.get(session)?.values() ?? []].filter(o => o.decided && !o.decision);
        return open.length ? Math.min(...open.map(o => o.at)) : undefined;
    }
    return {
        /** The hook of the CLI holds this until the user has decided. Undefined: not yet, it asks again. */
        async wait(session: string, ask: Ask, signal: AbortSignal): Promise<{decision?: Decision; over?: true}> {
            const all = sessions.get(session) ?? new Map<string,Open>(), one: Open = all.get(ask.id) ?? {ask,at:now(),heard:now(),holding:0};
            sessions.set(session,all);
            all.set(ask.id,one);
            // The conversation may have had the step only after the first look.
            if (ask.use) one.ask.use = ask.use;
            one.holding++;
            if (!one.decision && !one.over && !signal.aborted) await new Promise<void>(done => {
                one.wake = done;
                signal.addEventListener("abort",() => { done(); },{once:true});
            });
            one.holding--;
            one.heard = now();
            if (one.over) all.delete(ask.id);
            return one.over ? {over:true} : one.decision ? {decision:one.decision} : {};
        },
        /** Closes what was answered in the terminal. Claude does not end the hook then, so the conversation has to tell: the step has its result. */
        settle(session: string, isOver: (ask: Ask) => boolean) {
            for (const one of sessions.get(session)?.values() ?? []) if (!one.decided && !one.decision && !one.over && isOver(one.ask)) { one.over = true; one.wake?.(); }
        },
        /** The hook has gone. */
        gone(session: string, id: string) { const one = sessions.get(session)?.get(id); if (one && !one.holding && !one.decided) sessions.get(session)!.delete(id); },
        /** A question of CCC for this session. It stays until the user decides or the session ends. If `decided` fails, the user can answer again. */
        ask(session: string, ask: Ask, decided: NonNullable<Open["decided"]>) {
            const all = sessions.get(session) ?? new Map<string,Open>();
            sessions.set(session,all);
            all.set(ask.id,{ask,at:now(),heard:now(),holding:0,decided});
            changed(session);
        },
        /** CCC does not need the answer any more. */
        withdraw(session: string, id: string) { if (sessions.get(session)?.delete(id)) changed(session); },
        /** Whether CCC itself asks something for this session. */
        pending:(session: string) => since(session) !== undefined,
        since,
        answer(session: string, id: string, decision: Decision): Promise<void> | void {
            const one = openOf(session)?.get(id);
            if (!one || one.decision || one.over) throw new AgentError("answered","This was answered already.");
            const missing = decision.allow && one.ask.choices?.some(c => !decision.answers?.[c.question]?.trim());
            if (missing) throw new AgentError("invalid","Every question needs an answer.");
            one.decision = decision;
            one.wake?.();
            if (one.decided) return (async () => {
                try { await one.decided!(decision); }
                catch (error) { delete one.decision; throw error; }
                sessions.get(session)?.delete(id);
                changed(session);
            })();
        },
        read:(session: string) => [...openOf(session)?.values() ?? []].filter(o => !o.decision && !o.over).map(o => ({...o.ask,at:o.at,...(o.decided ? {own:true as const} : {})})),
        forget:(session: string) => { sessions.delete(session); },
    };
}
