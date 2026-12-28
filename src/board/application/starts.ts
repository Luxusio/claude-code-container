import { following, isBegun, keep, progressOf, requestOf, type Link, type Opened, type Progress, type RunState, type SessionWork, type Start } from "../domain/index.js";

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
    /** Work on these items that was started outside the lists. An item that nothing works on is missing. */
    elsewhere?(items: string[]): Promise<Map<string,{session?: Opened; auto?: boolean; link?: Link}>>;
    /** Tells the user that such work is only beginning. */
    beginning?(): Error;
}
const same = (a: Opened, b: Opened) => a.session === b.session && a.project === b.project;

export function createStarts({store,start,made,run,work,request,now,elsewhere,beginning}: Ports) {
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
    /** The newest is the last one. */
    const put = (entry: Start) => store.update(all => {
        const at = all.findIndex(s => s.item === entry.item);
        if (at >= 0) all.splice(at,1);
        all.push(entry);
        keep(all);
    });
    /** The start that the user saw stays in its row. */
    const restore = (before: Start) => store.update(all => { const at = all.findIndex(s => s.item === before.item); if (at >= 0) all[at] = before; });
    /** Work that was started outside the lists becomes the start of its item, so there is never a second one beside it.
     *  Only in the turn of the item. What a list started itself goes first while it lasts. Returns something while its session is not open yet. */
    async function adopt(item: string, found?: Map<string,{session?: Opened; auto?: boolean; link?: Link}>) {
        const other = (found ?? await elsewhere?.([item]))?.get(item);
        if (!other) return;
        const before = store.read().find(s => s.item === item), {session,auto,link} = other;
        if (before && isBegun(before) && (session && followed(before).start.sessions.some(s => same(s,session)) || !(await progress(before)).over)) return;
        if (!session) return auto ? "beginning alone" : "beginning";
        // Its agent has ended, so nothing works on the item.
        if ((await work([session]))[0].runs === false) return;
        put({item,...following(before,!!before && isBegun(before),now()),rule:"",sessions:[session],...(auto ? {auto} : {}),...(link ? {link} : {}),at:now()});
    }
    async function begun(item: string, rule: string, input: unknown, again?: string, link?: Link): Promise<Progress> {
        if (await adopt(item)) throw beginning?.() ?? new Error("The work on this item is being started");
        const before = store.read().find(s => s.item === item), isKnown = !!before && isBegun(before);
        const renew = isKnown && (before.run ?? "") === again && (await progress(before)).over;
        if (isKnown && !renew) return progress(before);
        const next = following(before,renew,now()), id = request(requestOf({item,...next}));
        // CCC may have ended before it noted the run. Then the work has begun, whichever automation is chosen now.
        let own = before && !renew ? made(before.rule,id) : undefined;
        const used = own === undefined ? rule : before!.rule, entry: Start = {item,...next,rule:used,sessions:[],...(link ? {link} : {}),at:now()};
        const write = () => put(entry);
        // Written before the start, so that the same request can be found again.
        write();
        try { own ??= (await start(used,id,input)).run; }
        catch (error) {
            // Unless this one took effect after all.
            if (renew && made(used,id) === undefined) restore(before);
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
            // Without an answer the lists show what is known here. A start asks again, and is refused then.
            const others = await Promise.resolve(elsewhere?.(items)).catch(() => undefined);
            // A start that is under way takes care of it itself.
            if (others) await Promise.all([...others.keys()].filter(item => !turns.has(item)).map(item => inTurn(item,() => adopt(item,others))));
            const wanted = new Set(items), looked = store.read().filter(s => wanted.has(s.item) && isBegun(s)).map(followed);
            const all = await work(looked.flatMap(l => l.start.sessions));
            let at = 0;
            return new Map(looked.map(({start,run}) => [start.item,progressOf(start,run,all.slice(at,at += start.sessions.length))] as const));
        },
        /** Starts the work once. `again`: the run that the user saw as over. Only then is there another one. "" for work that was started without a run. */
        begin:(item: string, rule: string, input: unknown, again?: string, link?: Link): Promise<Progress> => inTurn(item,() => begun(item,rule,input,again,link)),
        /** An automation begins by itself, also after work of the user on the item is over, but never beside it. `there`: the event is not new, so what the user has started counts even if it is over.
         *  An event that came to nothing here, or that has begun its work, does not come back as news. Another event of the same automation is one.
         *  `since`: the event was not there at that time, or the user agreed to it then. Unknown: it may be new, so it counts as new.
         *  Several automations for one issue are left alone, and the first counts. Resolves to whether the lists show something new. */
        automatic:(item: string, rule: string, start: () => string | undefined, {id,there = false,since}: {id: string; there?: boolean; since?: number}, link?: Link): Promise<boolean> => inTurn(item,async () => {
            if (await adopt(item) === "beginning") return false;
            const last = store.read().find(s => s.item === item);
            // CCC may have ended before it noted the run.
            const run = last && !isBegun(last) ? made(last.rule,request(requestOf(last))) : undefined, before = run === undefined ? last : {...last!,run};
            const came = rule + "|" + request(id), seen = (own: Start | undefined) => [...new Set([...own?.reached ?? [],came])].slice(-100);
            const reached = () => store.update(all => {
                const own = all.find(s => s.item === item);
                if (own && run !== undefined) own.run = run;
                if (own) own.reached = seen(own);
                return false;
            });
            let isOver = false;
            if (before && isBegun(before)) {
                if (before.reached?.includes(came)) return false;
                // The user pressed the button of this automation, perhaps before it noticed the same event.
                const isPressed = before.rule === rule && since !== undefined && since < before.at && !before.reached?.some(e => e.startsWith(rule + "|"));
                isOver = (await progress(before)).over;
                if (!before.auto && (there || isPressed || !isOver)) return reached();
            }
            const own = start();
            if (own === undefined) return false;
            // The row shows the first until that one is over.
            if (before?.auto && !isOver) return reached();
            put({item,...following(before,!!before && isBegun(before),now()),reached:seen(before),rule,run:own,sessions:[],auto:true,...(link ? {link} : {}),at:now()});
            return true;
        }),
        /** Work without an automation: one session does it. `again`: the session that the user saw as over. */
        open:(item: string, start: (request: string) => Promise<Opened>, again?: string, link?: Link): Promise<Progress> => inTurn(item,async () => {
            const before = store.read().find(s => s.item === item), last = before?.sessions.at(-1)?.session;
            const renew = last !== undefined && last === again && (await progress(before!)).over;
            if (last !== undefined && !renew) return progress(before!);
            // Written before the start and without a session until one was noted, so one that was opened before a crash is found again.
            const entry: Start = {item,...following(before,renew,now()),rule:"",sessions:[],...(link ? {link} : {}),at:now()};
            put(entry);
            try { entry.sessions = [await start(request(requestOf(entry)))]; }
            catch (error) {
                // The next press asks with the same request, so nothing begins twice.
                if (renew) restore(before!);
                throw error;
            }
            put(entry);
            return progress(entry);
        }),
        /** The items that something started here works on. Leaves out what was started elsewhere and is not noted yet. */
        async working(items: string[]) {
            const own = store.read().filter(s => items.includes(s.item) && isBegun(s)), all = await Promise.all(own.map(progress));
            return new Map(own.flatMap((s,i) => all[i].over ? [] : [[s.item,all[i].session ? {session:all[i].session} : {}] as const]));
        },
        /** What a session was opened for, the newest start first. */
        of:(session: Opened) => store.read().reverse().find(s => s.sessions.some(o => same(o,session))),
        /** For the event of a run, so that its sessions are noted also while nobody looks. */
        noted(id: string) {
            const found = store.read().find(s => s.run === id);
            if (found) followed(found);
        },
    };
}
