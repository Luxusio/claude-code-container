import { keep, progressOf, type Link, type Opened, type Progress, type RunState, type SessionWork, type Start } from "../domain/index.js";

export interface StartStore { read(): Start[]; update<R>(change: (starts: Start[]) => R): R }
interface Ports {
    store: StartStore;
    /** Asks for one run. The same request to the same automation gives the same run. Throws if none was made. */
    start(rule: string, request: string, input: unknown): Promise<{run: string}>;
    /** The run that a request already led to. */
    made(rule: string, request: string): string | undefined;
    /** Undefined if the run is not known any more. */
    run(id: string): RunState | undefined;
    /** One answer for each session, in the same order. */
    work(opened: Opened[]): Promise<SessionWork[]>;
    /** The same text gives the same ID. */
    request(text: string): string;
    now(): number;
}
const same = (a: Opened, b: Opened) => a.session === b.session && a.project === b.project;

export function createStarts({store,start,made,run,work,request,now}: Ports) {
    /** Notes what a run opened, as long as the run is known. */
    function followed(found: Start): {start: Start; run?: RunState} {
        const look = found.run === undefined ? undefined : run(found.run);
        const isNew = (s: Opened, of: Start) => !of.sessions.some(k => same(k,s));
        if (!look?.sessions.some(s => isNew(s,found))) return {start:found,run:look};
        return {run:look,start:store.update(all => {
            const own = all.find(s => s.item === found.item && s.run === found.run);
            if (!own) return found;
            own.sessions.push(...look.sessions.filter(s => isNew(s,own)));
            return structuredClone(own);
        })};
    }
    async function progress(found: Start): Promise<Progress> {
        const {start,run} = followed(found);
        return progressOf(start,run,await work(start.sessions));
    }
    async function begun(item: string, rule: string, input: unknown, again?: string, link?: Link): Promise<Progress> {
        const before = store.read().find(s => s.item === item);
        const renew = before?.run !== undefined && before.run === again && (await progress(before)).over;
        if (before?.run !== undefined && !renew) return progress(before);
        const attempt = before ? before.attempt + (renew ? 1 : 0) : 1, id = request(item + "|" + attempt);
        // CCC may have ended before it noted the run. Then the work has begun, whichever automation is chosen now.
        let own = before && !renew ? made(before.rule,id) : undefined;
        const used = own === undefined ? rule : before!.rule, entry: Start = {item,attempt,rule:used,sessions:[],...(link ? {link} : {}),at:now()};
        const write = () => store.update(all => {
            const at = all.findIndex(s => s.item === item);
            if (at >= 0) all.splice(at,1);
            all.push(entry);
            keep(all);
        });
        // Written before the start, so that the same request can be found again.
        write();
        try { own ??= (await start(used,id,input)).run; }
        catch (error) {
            // The start that the user saw stays in its row, unless this one took effect after all.
            if (renew && made(used,id) === undefined) store.update(all => { const at = all.findIndex(s => s.item === item); if (at >= 0) all[at] = before; });
            throw error;
        }
        entry.run = own;
        write();
        return progress(entry);
    }
    /** Two presses for one item wait for each other. One server serves all pages of a user. */
    const turns = new Map<string,Promise<unknown>>();
    function inTurn<T>(item: string, run: () => T | Promise<T>): Promise<T> {
        const next = (turns.get(item) ?? Promise.resolve()).then(run);
        const settled = next.then(() => undefined,() => undefined).then(() => { if (turns.get(item) === settled) turns.delete(item); });
        turns.set(item,settled);
        return next;
    }
    return {
        /** How far the work on these items is. An item that nobody started is missing. */
        async look(items: string[]) {
            const wanted = new Set(items), looked = store.read().filter(s => wanted.has(s.item) && (s.run !== undefined || s.sessions.length > 0)).map(followed);
            const all = await work(looked.flatMap(l => l.start.sessions));
            let at = 0;
            return new Map(looked.map(({start,run}) => [start.item,progressOf(start,run,all.slice(at,at += start.sessions.length))] as const));
        },
        /** Starts the work once. `again`: the run that the user saw as over. Only then is there another one. */
        begin:(item: string, rule: string, input: unknown, again?: string, link?: Link): Promise<Progress> => inTurn(item,() => begun(item,rule,input,again,link)),
        /** An automation begins by itself. What the user pressed is not started a second time. Several automations for one issue are left alone, and the first counts.
         *  Resolves to whether the lists show something new. */
        automatic:(item: string, rule: string, start: () => string | undefined, link?: Link): Promise<boolean> => inTurn(item,() => {
            const before = store.read().find(s => s.item === item);
            if (before && !before.auto) return false;
            const run = start();
            if (run === undefined || before) return false;
            store.update(all => {
                all.push({item,attempt:1,rule,run,sessions:[],auto:true,...(link ? {link} : {}),at:now()});
                keep(all);
            });
            return true;
        }),
        /** Work without an automation: one session does it. `again`: the session that the user saw as over. */
        open:(item: string, start: (request: string) => Promise<Opened>, again?: string, link?: Link): Promise<Progress> => inTurn(item,async () => {
            const before = store.read().find(s => s.item === item), last = before?.sessions.at(-1)?.session;
            const renew = last !== undefined && last === again && (await progress(before!)).over;
            if (last !== undefined && !renew) return progress(before!);
            // The request is the same until a session was noted, so one that was opened before a crash is found again.
            const attempt = (before?.attempt ?? 0) + 1, entry: Start = {item,attempt,rule:"",sessions:[await start(request(item + "|" + attempt))],...(link ? {link} : {}),at:now()};
            store.update(all => {
                const at = all.findIndex(s => s.item === item);
                if (at >= 0) all.splice(at,1);
                all.push(entry);
                keep(all);
            });
            return progress(entry);
        }),
        /** What a session was opened for, the newest start first. */
        of:(session: Opened) => store.read().reverse().find(s => s.sessions.some(o => same(o,session))),
        /** For the event of a run, so that its sessions are noted also while nobody looks. */
        noted(id: string) {
            const found = store.read().find(s => s.run === id);
            if (found) followed(found);
        },
    };
}
