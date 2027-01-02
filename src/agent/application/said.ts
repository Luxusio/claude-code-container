import { isApart, type Reach } from "../domain/reach.js";
import { AgentError } from "../domain/session.js";

export type { Reach };
/** What a CLI does next. `asUser`: false for a turn that CCC begins by itself. */
export type SaidOrder = {op: "prompt"; ids: string[]; text: string; asUser: boolean} | {op: "stop"};
export interface Said { id: string; text: string; at: number; reach: Reach }
interface Listener { heard: number; /** Its open question. */ held?: object; busy: boolean; /** The user has begun something in its terminal, so nothing can be typed there. */ drafts?: boolean; stop: boolean; said: Said[]; before: Map<string,string>; entered: string[]; /** The user took these back. */ taken: string[] }
/** By session. `done`: what its CLI has, so that the same request is not said twice after a restart. */
export type SavedSaid = Record<string,{said: Said[]; done: string[]}>;
export interface SaidStore { read(): SavedSaid; keep(sessions: SavedSaid): void; /** Runs it in a few seconds. */ later?(run: () => void): void }
/** How long a CLI may be silent although it asks again and again. */
const silence = 45_000, longest = 50;
/** What never arrived stays so long for the user, also after its session has left every list. */
const keptMs = 30 * 86400_000;

/** What the user writes to a session outside of its terminal. Its CLI asks for it through its link and enters it as a prompt of the user.
 *  Kept only until the CLI has entered it: from then on it stands in the conversation of the CLI. Whatever drives a CLI calls `asked`, `entered` and `refused`. */
export function createSaid(now: () => number, wake: (session: string) => void, store?: SaidStore, isOpen: (session: string) => boolean = () => true,
    /** What a CLI gets for these words. It throws if they are nothing that can be said to it. */ wordsFor: (session: string, text: string) => string = (_session,text) => text) {
    const sessions = new Map<string,Listener>();
    /** The session that goes on with the words of an ended one. A page can ask for them under the earlier one until it has heard of that. */
    const carried = new Map<string,string>();
    const of = (id: string) => { const found = sessions.get(id) ?? {heard:0,busy:false,stop:false,said:[],before:new Map<string,string>(),entered:[],taken:[]}; sessions.set(id,found); return found; };
    const listens = (one: Listener | undefined) => !!one && (one.held !== undefined || now() - one.heard < silence);
    /** What is left of these texts if their CLI is gone. */
    const left = (said: Said[]) => said.map((s): Said => ({...s,reach:s.reach === "waiting" || s.reach === "kept" ? "kept" : s.reach === "refused" ? "refused" : "unsure"}));
    // A CLI that listened before the restart asks again in a moment.
    for (const [id,{said,done}] of Object.entries(store?.read() ?? {})) sessions.set(id,{heard:isOpen(id) ? now() : -Infinity,busy:false,stop:false,said:isOpen(id) ? said : left(said),before:new Map(said.map(s => [s.id,s.text])),entered:done,taken:[]});
    /** Before anything is answered, so that nothing the user sent is known only to this process. */
    const keep = () => { store?.keep(Object.fromEntries([...sessions].map(([id,one]) => [id,{said:one.said,done:one.entered}]))); };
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
            for (let next: string | undefined = session; next !== undefined && !sessions.get(session)?.said.some(s => s.id === id); next = carried.get(next)) session = next;
            const one = of(session), at = one.said.findIndex(s => s.id === id && s.reach !== "handed" && s.reach !== "entered");
            if (at < 0) return false;
            one.said.splice(at,1);
            // Another window may have written it. Without this it could not tell whether the message was lost.
            one.taken = [...one.taken,id].slice(-longest);
            keep();
            return true;
        },
        /** Ends the turn that runs now. */
        stop(session: string) {
            const one = of(session);
            if (!listens(one)) throw new AgentError("no-channel","The CLI of this session takes no messages.");
            one.stop = one.busy;
            wake(session);
        },
        /** `listens`: what is said here reaches the CLI. `known`: it listens, or it did before. `entered`: what its conversation has now. `taken`: what the user took back, in any window. */
        read(session: string) {
            const one = sessions.get(session);
            return {listens:listens(one),known:!!one?.heard,busy:one?.busy ?? false,...(one?.drafts ? {drafts:true as const} : {}),said:one?.said.map(s => ({...s})) ?? [],entered:[...one?.entered ?? []],taken:[...one?.taken ?? []]};
        },
        /** The CLI asks. An idle one has nothing of what it took and never entered. `drafts`: nothing can be said to it before the user has sent or removed what they began. */
        asked(session: string, busy: boolean, drafts = false): SaidOrder | undefined {
            const isNew = !sessions.has(session), one = of(session);
            one.heard = now();
            one.busy = busy;
            one.drafts = drafts;
            const isOver = !busy && one.said.some(s => s.reach === "entered");
            if (!busy) { one.stop = false; one.said = one.said.filter(s => s.reach !== "entered"); for (const s of one.said) if (s.reach === "handed") s.reach = "unsure"; }
            // Otherwise the next server would take what was answered for something that perhaps never arrived.
            if (isNew) keep(); else if (isOver) keepSoon();
            if (one.stop) { one.stop = false; return {op:"stop"}; }
            const next = busy || drafts ? undefined : one.said.find(s => s.reach === "waiting");
            if (!next) return undefined;
            next.reach = "handed";
            // Handed over twice would be worse than a question to the user.
            try { keep(); } catch (error) { next.reach = "waiting"; throw error; }
            one.busy = true;
            return {op:"prompt",ids:[next.id],text:next.text,asUser:true};
        },
        /** A turn has begun that nothing said here began. */
        begun(session: string) { of(session).busy = true; },
        /** Its question stays open until the result is called. So long it listens, also if the computer slept meanwhile and the clock went on by hours. */
        holds(session: string) {
            const one = of(session), held = {};
            one.held = held;
            return () => { if (one.held === held) { one.held = undefined; one.heard = now(); } };
        },
        entered(session: string, ids: string[]) { const one = of(session); for (const s of one.said) if (ids.includes(s.id)) s.reach = "entered"; one.entered = [...one.entered,...ids].slice(-longest); keep(); },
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
        /** It was not said after all, and nothing of it reached the CLI. */
        back(session: string, ids: string[]) {
            const one = of(session);
            for (const s of one.said) if (ids.includes(s.id) && s.reach === "handed") s.reach = "waiting";
            one.busy = false;
            keep();
        },
        /** Its CLI is gone. What is not in its conversation stays for the user to see. */
        end(session: string) {
            const one = sessions.get(session);
            if (!one) return;
            if (one.said.length) Object.assign(one,{heard:-Infinity,held:undefined,busy:false,drafts:false,stop:false,said:left(one.said)});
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
            sessions.delete(from);
            carried.set(from,to);
            keep();
        },
        /** Sessions whose CLI is gone, with what did not arrive there. */
        left: () => [...sessions].flatMap(([session,one]) => one.said.length && !listens(one) ? [{session,said:one.said.map(s => ({...s}))}] : []),
        /** Sessions that no list has any more. The conversation goes on without them, so what did not arrive is kept for it. */
        prune(isKnown: (session: string) => boolean) {
            const gone = [...sessions].filter(([id,one]) => !listens(one) && !isKnown(id) && !one.said.some(s => now() - s.at < keptMs));
            for (const [id] of gone) sessions.delete(id);
            if (gone.length) keepSoon();
        },
        forget(session: string) { if (sessions.delete(session)) keepSoon(); },
    };
}
export type SaidHere = ReturnType<typeof createSaid>;
