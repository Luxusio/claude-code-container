import { isApart, type Reach } from "../domain/reach.js";
import { AgentError } from "../domain/session.js";

export type { Reach };
export interface Said { id: string; text: string; at: number; reach: Reach }
export interface Stop { at: number; /** Missing: nobody could tell. */ conversation?: string }
interface Listener { heard: number; busy: boolean; stop: boolean; said: Said[]; before: Map<string,string>; entered: string[]; /** The user took these back, perhaps in another window than the one that knows them. */ taken: string[]; /** When turns ended because the user stopped them, and in which conversation. */ stops: Stop[] }
/** By session. `done`: what its CLI has, so that the same request is not said twice after a restart. */
export type SavedSaid = Record<string,{said: Said[]; done: string[]; stops?: Stop[]}>;
export interface SaidStore { read(): SavedSaid; keep(sessions: SavedSaid): void; /** Runs it in a few seconds. */ later?(run: () => void): void }
/** How long a CLI may be silent although it asks again and again. */
const silence = 45_000, longest = 50;

/** What the user writes to a session outside of its terminal. Its CLI asks for it through its link and enters it as a prompt of the user.
 *  Kept only until the CLI has entered it: from then on it stands in the conversation of the CLI. Whatever drives a CLI calls `asked`, `entered` and `refused`. */
export function createSaid(now: () => number, wake: (session: string) => void, store?: SaidStore, isOpen: (session: string) => boolean = () => true,
    /** What a CLI gets for these words. It throws if they are nothing that can be said to it. */ wordsFor: (session: string, text: string) => string = (_session,text) => text) {
    const sessions = new Map<string,Listener>();
    const of = (id: string) => { const found = sessions.get(id) ?? {heard:0,busy:false,stop:false,said:[],before:new Map<string,string>(),entered:[],taken:[],stops:[]}; sessions.set(id,found); return found; };
    const listens = (one: Listener | undefined) => !!one && now() - one.heard < silence;
    /** What is left of these texts if their CLI is gone. */
    const left = (said: Said[]) => said.filter(s => s.reach !== "entered").map((s): Said => ({...s,reach:s.reach === "waiting" || s.reach === "kept" ? "kept" : s.reach === "refused" ? "refused" : "unsure"}));
    // A CLI that listened before the restart asks again in a moment.
    for (const [id,{said,done,stops = []}] of Object.entries(store?.read() ?? {})) sessions.set(id,{heard:isOpen(id) ? now() : -Infinity,busy:false,stop:false,said:isOpen(id) ? said : left(said),before:new Map(said.map(s => [s.id,s.text])),entered:done,taken:[],stops});
    /** Before anything is answered, so that nothing the user sent is known only to this process. */
    const keep = () => { store?.keep(Object.fromEntries([...sessions].map(([id,one]) => [id,{said:one.said,done:one.entered,...(one.stops.length ? {stops:one.stops} : {})}]))); };
    /** For what no request waits for. The change counts already, and a file that another program holds is written a moment later. */
    let waits = false;
    const keepSoon = () => {
        try { keep(); }
        catch (error) {
            if (!store?.later) throw error;
            if (waits) return;
            waits = true;
            store.later(() => { waits = false; keepSoon(); });
        }
    };
    return {
        /** The same request says nothing twice. */
        say(session: string, id: string, given: string) {
            const text = wordsFor(session,given), one = of(session), earlier = one.before.get(id);
            if (one.entered.includes(id)) return;
            if (earlier !== undefined) {
                if (earlier !== text) throw new AgentError("conflict","This request was used for another text.");
                return;
            }
            if (!listens(one)) throw new AgentError("no-channel","The CLI of this session takes no messages.");
            if (one.said.length >= longest) throw new AgentError("inbox-full","Too many messages wait.");
            one.said.push({id,text,at:now(),reach:"waiting"});
            try { keep(); } catch (error) { one.said.pop(); throw error; }
            one.before.set(id,text);
            for (const old of [...one.before.keys()].slice(0,-200)) one.before.delete(old);
            wake(session);
        },
        /** Takes back what its CLI does not have yet. False: too late. */
        unsay(session: string, id: string) {
            const one = of(session), at = one.said.findIndex(s => s.id === id && s.reach !== "handed" && s.reach !== "entered");
            if (at < 0) return false;
            const [gone] = one.said.splice(at,1);
            keep();
            one.taken = [...one.taken,gone.id].slice(-longest);
            return true;
        },
        /** Ends the turn that runs now. */
        stop(session: string) {
            const one = of(session);
            if (!listens(one)) throw new AgentError("no-channel","The CLI of this session takes no messages.");
            one.stop = one.busy;
            wake(session);
        },
        /** `listens`: what is said here reaches the CLI. `entered`: what its conversation has now. */
        read(session: string) {
            const one = sessions.get(session);
            return {listens:listens(one),busy:one?.busy ?? false,said:one?.said.map(s => ({...s})) ?? [],entered:[...one?.entered ?? []],taken:[...one?.taken ?? []],stops:[...one?.stops ?? []]};
        },
        /** The CLI asks. An idle one has nothing of what it took and never entered. */
        asked(session: string, busy: boolean) {
            const isNew = !sessions.has(session), one = of(session);
            one.heard = now();
            one.busy = busy;
            if (!busy) { one.stop = false; one.said = one.said.filter(s => s.reach !== "entered"); for (const s of one.said) if (s.reach === "handed") s.reach = "unsure"; }
            if (isNew) keep();
            if (one.stop) { one.stop = false; return {op:"stop" as const}; }
            const next = busy ? undefined : one.said.find(s => s.reach === "waiting");
            if (!next) return undefined;
            next.reach = "handed";
            // Handed over twice would be worse than a question to the user.
            try { keep(); } catch (error) { next.reach = "waiting"; throw error; }
            one.busy = true;
            return {op:"prompt" as const,ids:[next.id],text:next.text,asUser:true};
        },
        entered(session: string, ids: string[]) { const one = of(session); for (const s of one.said) if (ids.includes(s.id)) s.reach = "entered"; one.entered = [...one.entered,...ids].slice(-longest); keep(); },
        /** A turn ended because the user stopped it. The conversation of its CLI does not always say so. `ago`: so long before this report. */
        stopped(session: string, conversation?: string, ago = 0) { const one = of(session); one.stops = [...one.stops,{at:now() - ago,...(conversation === undefined ? {} : {conversation})}].sort((a,b) => a.at - b.at).slice(-longest); keepSoon(); },
        /** Its conversation has messages of which the CLI never said that it entered them, for example because the server was away then. */
        settle(session: string, has: (text: string, at: number) => boolean) {
            const one = sessions.get(session), there = one?.said.filter(s => !isApart(s.reach) && has(s.text,s.at)).map(s => s.id) ?? [];
            if (!one || !there.length) return;
            one.said = one.said.filter(s => !there.includes(s.id));
            one.entered = [...new Set([...one.entered,...there])].slice(-longest);
            keepSoon();
        },
        /** `isUnsure`: something went wrong in between, so nobody can tell whether it entered. */
        refused(session: string, ids: string[], isUnsure = false) {
            const one = of(session);
            for (const s of one.said) if (ids.includes(s.id)) s.reach = isUnsure ? "unsure" : "refused";
            keep();
        },
        /** Its CLI is gone. What is not in its conversation stays for the user to see. */
        end(session: string) {
            const one = sessions.get(session);
            if (!one) return;
            const remaining = left(one.said);
            if (remaining.length || one.stops.length || one.entered.length) Object.assign(one,{heard:-Infinity,busy:false,stop:false,said:remaining});
            else sessions.delete(session);
            keepSoon();
        },
        /** Another session goes on with the conversation of an ended one, and with what did not reach it. Stored in one step. */
        carry(from: string, to: string) {
            const old = sessions.get(from);
            if (!old || from === to) return;
            const one = of(to);
            one.said = [...left(old.said),...one.said];
            one.before = new Map([...old.before,...one.before]);
            one.entered = [...old.entered,...one.entered].slice(-longest);
            one.taken = [...old.taken,...one.taken].slice(-longest);
            one.stops = [...old.stops,...one.stops].slice(-longest);
            sessions.delete(from);
            keep();
        },
        /** Sessions that the user removed, or that no list has any more. */
        prune(isKnown: (session: string) => boolean) {
            const gone = [...sessions].filter(([id,one]) => !listens(one) && !isKnown(id));
            for (const [id] of gone) sessions.delete(id);
            if (gone.length) keepSoon();
        },
        forget(session: string) { if (sessions.delete(session)) keepSoon(); },
    };
}
export type SaidHere = ReturnType<typeof createSaid>;
