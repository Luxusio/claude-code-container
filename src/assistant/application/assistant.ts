import { forUserOnly, meaningOf as meaning, quiet, standingOf as progressNow, startup, type Seen } from "../../board/domain/index.js";
import { CccError } from "../../failure/domain/index.js";
import { handover, isDue, isOfUser, limits, mayOffer, missed, nextPrompt, nextTurns, pageOf, repeat, repeatLimits, requestOf, search, type Asked, type Entry, type Place, type Reach, type Repeat, type TurnEvent, type Turns } from "../domain/index.js";

/** `linked`: CCC can wake its CLI. `at`: when the main agent started it. */
type Work = Place & {linked?: boolean; at?: number; moved?: number; told?: string};
interface State extends Turns { agreed?: number; engine?: Place; seen?: string; works: Work[]; fresh?: boolean; repeats?: Repeat[] }
interface Ports {
    log: {entries(): Entry[]; find(id: string): Entry | undefined; put(entry: Entry): void};
    state: {read(): State; update<R>(change: (state: State) => R): R};
    engine: {
        /** Starts the CLI, with the conversation that `earlier` had if that is possible. */
        open(earlier: Place | undefined): Promise<{place: Place; continued: boolean}>;
        /** Undefined: nobody can tell now. */
        runs(place: Place): Promise<boolean | undefined>;
    };
    work(places: (Place & {moved?: number})[]): Promise<Seen[]>;
    later(ms: number, run: () => void): void;
    /** The user is asked in the inbox too, and an answer in one place closes the other. */
    ask(entry: Entry & {kind: "question"}): void;
    answered(question: string): void;
    /** The automations that this session made or changed since then. */
    made(session: string, since: number): {rule: string; name: string}[];
    now(): number;
    dayOf(at: number): string;
    id(): string;
    changed(): void;
    report(error: unknown): void;
    /** The failure code of a CLI that did not start. The page has the words for it. */
    codeOf(error: unknown): string;
    /** The text such that no CLI takes it for a command of its own. */
    onlyWords(text: string): string;
}
/** What the CLI is asked to do next. */
export type Order = {op: "prompt"; ids: string[]; text: string; asUser: boolean} | {op: "stop"} | {op: "none"};
/** `setup`: the CLI runs but does not answer CCC, mostly because it asks something in its own terminal: to trust a folder or to sign in. */
export interface Status { state: "off" | "starting" | "setup" | "idle" | "thinking"; doing?: Doing; session?: Place; turns: number; stopped: boolean; /** The entry of the conversation that waits for the user to go on or to try again. */ notice?: string }
export type Doing = "looking" | "starting" | "writing" | "asking";
export class AssistantError extends CccError {
    constructor(code: "invalid" | "not-found" | "limit" | "not-agreed" | "conflict", message: string) { super(code,message); this.name = "AssistantError"; }
}

/** After which time without a word of a new CLI the user is sent to its terminal, and how long one may be silent although it is linked.
 *  A first start always asks there whether the folder is trusted, so the user must not wait for long. */
const patience = 8000, silence = 45000;
const maximumWorking = 8, keptWorks = 200, maximumWaiting = 50;

export function createAssistant(ports: Ports) {
    const {log,state,engine,now,id,changed,report} = ports;
    /** The CLI as this server sees it. A new server learns it again from the next request of the CLI. */
    let link: {session: string; heard: number; busy: boolean; doing?: Doing; /** The present turn: when it began, and what the user had asked for. */ since?: number; request?: string; /** Shown after its answer. */ offer?: () => void} | undefined;
    /** The last start came to nothing: the CLI did not open, or has not asked for anything yet. Another one would do the same, so only the user or a new server tries again. */
    let isUnproven = false;
    /** The CLI whose conversation the last start went on with. If the new one ends before it asks for anything, a new one gets the conversation from CCC. */
    let resumed: Place | undefined;
    /** The CLI whose conversation the present one does not have. If the present one ends before it asks for anything, the fault lies elsewhere,
     *  for example in the sign-in, and the next start goes on with that conversation after all. */
    let left: Place | undefined;
    let opened = 0, opening: Promise<void> | undefined, following: Promise<void> | undefined, again = false, isTimed = false, wantsStop = false;
    const listeners = new Set<() => void>();
    const wake = () => { for (const l of [...listeners]) l(); };
    function put(entry: Entry) { log.put(entry); changed(); return entry; }
    const add = (content: Entry extends infer E ? E extends Entry ? Omit<E,"id" | "at"> : never : never, own = id()) => put({...content,id:own,at:now()} as Entry);
    const mark = (entry: Entry, reach: Reach) => { if ("reach" in entry && entry.reach !== reach) put({...entry,reach} as Entry); };
    const linked = () => link && now() - link.heard < silence;
    const turned = (event: TurnEvent) => state.update(s => {
        const {turns,stopped,turn,answering,lost,notice,...rest} = s;
        for (const key of Object.keys(s)) delete s[key as keyof State];
        Object.assign(s,rest,nextTurns({turns,stopped,turn,answering,lost,notice},event));
    });
    const isWaiting = (id: string) => { const e = log.find(id); return !!e && "reach" in e && e.reach === "waiting"; };
    /** Something is there that the CLI would get now. */
    function wanted() {
        const {agreed,stopped,turns} = state.read(), next = agreed === undefined ? undefined : nextPrompt(log.entries());
        return !!next && (next.asUser || !stopped && turns > 0);
    }
    /** The user said something after this note, so it says nothing about that. */
    function isOlder(note: string) {
        const all = log.entries();
        return all.findIndex(e => e.id === note) < all.map(e => isOfUser(e) && isWaiting(e.id)).lastIndexOf(true);
    }

    function ensure(isAnew = false) {
        return opening ??= (async () => {
            const earlier = state.read().engine;
            // Heard a moment ago is not alive: only the terminal knows.
            if (earlier && await engine.runs(earlier) !== false) return;
            lose(false);
            opened = now();
            link = undefined;
            changed();
            const {place,continued} = await engine.open(isAnew ? undefined : earlier);
            isUnproven = true;
            left = isAnew ? resumed : undefined;
            resumed = continued ? earlier : undefined;
            state.update(s => { s.engine = place; if (continued) delete s.fresh; else s.fresh = true; });
            // What the earlier CLI did not begin with goes to this one, except the words of the user: they may have been acted on.
            settle();
            ports.later(Math.max(0,patience - (now() - opened)) + 100,changed);
            turned({type:"opened"});
            if (!continued && earlier) add({kind:"system",what:"fresh"});
            changed();
        })().catch(error => {
            opened = 0;
            isUnproven = true;
            resumed = undefined;
            report(error);
            // Every start of the server tries again. The same failure is said once, not once for each try.
            const code = ports.codeOf(error), {notice} = state.read();
            const told = [log.entries().at(-1),notice === undefined || isOlder(notice) ? undefined : log.find(notice)].find(e => e?.kind === "system" && e.what === "failed" && e.code === code);
            turned({type:"unopened",notice:add({kind:"system",what:"failed",code},told?.id).id});
        }).catch(report).finally(() => { opening = undefined; });
    }
    /** The words of the user may have been acted on. Reports only inform, so they can come twice. */
    const back = (e: Entry) => mark(e,isOfUser(e) ? "unsure" : "waiting");
    const handed = () => log.entries().filter(e => "reach" in e && e.reach === "handed");
    function settle() { handed().forEach(back); }
    /** The CLI is gone or idle, so what it had gets no answer from it any more. Says so, unless all of it comes again by itself. */
    function lose(stop: boolean) {
        const {turn = [],answering} = state.read(), ids = [...new Set([...turn,...handed().map(e => e.id)])];
        if (!ids.length) return;
        // CCC ended after it had stored the answer.
        if (answering !== undefined && log.find(answering)) { reached(ids,"read"); turned({type:"answered"}); return; }
        settle();
        const lost = ids.filter(e => log.find(e) && !isWaiting(e));
        if (stop || lost.length) fail(lost,stop); else turned({type:"returned"});
    }
    function fail(lost: string[], stop: boolean, over?: string[]) {
        const last = log.entries().at(-1), told = last?.kind === "system" && last.what === "failed" && last.code === undefined ? last.id : undefined;
        turned({type:"failed",lost,stop,...(over ? {over} : {}),notice:add({kind:"system",what:"failed"},told).id});
    }
    /** Reports wait, and no automatic turn is left for them. The user hears of it once. */
    function isUsedUp() {
        const {agreed,turns,stopped,notice} = state.read();
        if (agreed === undefined || stopped || turns > 0 || nextPrompt(log.entries())?.asUser !== false) return false;
        const told = notice === undefined ? undefined : log.find(notice);
        if (told?.kind !== "system" || told.what !== "turns") turned({type:"exhausted",notice:add({kind:"system",what:"turns"}).id});
        return true;
    }

    /** The next order, if there is one now. */
    function order(): Order | undefined {
        if (wantsStop) { wantsStop = false; return {op:"stop"}; }
        if (link?.busy) return undefined;
        const entries = log.entries(), prompt = nextPrompt(entries);
        if (!prompt) return undefined;
        if (!prompt.asUser && (state.read().stopped || isUsedUp())) return undefined;
        turned({type:"given",ids:prompt.ids,asUser:prompt.asUser});
        // Stored before the CLI gets it. Otherwise a crash would hand it over twice without anybody knowing.
        for (const e of prompt.ids) mark(log.find(e)!,"handed");
        if (link) Object.assign(link,{busy:true,since:now(),request:prompt.asUser ? requestOf(log.find(prompt.ids[0])) : undefined});
        changed();
        // The user has no terminal for this one, so all they write are words.
        return {op:"prompt",...prompt,text:ports.onlyWords(prompt.text)};
    }
    /** Waits for the next order until `signal`. */
    async function next(signal: AbortSignal): Promise<Order> {
        for (;;) {
            const found = signal.aborted ? {op:"none"} as const : order();
            if (found) return found;
            await new Promise<void>(done => {
                const finish = () => { listeners.delete(finish); signal.removeEventListener("abort",finish); done(); };
                listeners.add(finish);
                signal.addEventListener("abort",finish);
            });
        }
    }
    const reached = (ids: string[], reach: Reach) => { for (const e of ids) { const found = log.find(e); if (found && "reach" in found && found.reach === "handed") mark(found,reach); } };
    /** Requests of the CLI. Only the session that CCC started for it may make them. */
    const cli = {
        async next(session: string, busy: boolean, signal: AbortSignal) {
            const isNew = link?.session !== session || !linked(), own = link?.session === session ? link! : link = {session,heard:0,busy};
            isUnproven = false;
            left = undefined;
            own.heard = now();
            own.busy = busy;
            // An idle CLI works on nothing, whatever this server or the one before believed. The order may not have reached it,
            // or something could not be stored.
            if (!busy) lose(false);
            if (isNew) changed();
            try { return await next(signal); }
            finally { own.heard = now(); }
        },
        entered(ids: string[]) {
            const known = ids.flatMap(e => log.find(e) ?? []);
            if (!known.length) return;
            turned({type:"entered",ids:known.map(e => e.id)});
            for (const e of known) mark(e,"read");
            if (link) { link.busy = true; link.since ??= now(); link.request ??= requestOf(known[0]); }
        },
        /** It did not enter, so nothing was done with it. */
        refused(ids: string[]) {
            const known = ids.flatMap(e => log.find(e) ?? []);
            known.forEach(back);
            // It may have asked for the next one before this arrived.
            const {turn} = state.read();
            if (link && (!turn || ids.some(e => turn.includes(e)))) link.busy = false;
            fail(known.filter(isOfUser).map(e => e.id),true,ids);
        },
        /** `entryOf`: the ID of an entry that this turn leaves. The CLI reports the end of a turn again if it got no answer, also to the next server.
         *  Then the same entries are there already. */
        ended(answer: string, reason: string, entryOf: (part: string) => string = () => id()) {
            const once = (content: Parameters<typeof add>[0], own: string) => { if (!log.find(own)) add(content,own); };
            reached(handed().map(e => e.id),"read");
            // After a restart in the middle of the turn only the conversation knows since when: the words that it answers.
            const {turn,engine:own} = state.read(), since = link?.since ?? (turn?.[0] === undefined ? undefined : log.find(turn[0])?.at);
            if (since !== undefined && own) for (const {rule,name} of ports.made(own.session,since))
                if (link?.since !== undefined || !log.entries().some(e => e.kind === "automation" && e.rule === rule && e.at >= since)) once({kind:"automation",rule,text:name},entryOf("automation " + rule));
            const hasFailed = reason === "error" || reason === "refusal";
            if (answer.trim()) {
                const own = entryOf("answer");
                if (!hasFailed) turned({type:"answering",id:own});
                once({kind:"answer",text:answer.slice(0,limits.answer)},own);
            }
            // The same failure would come back with every report.
            if (hasFailed) fail(state.read().turn ?? [],true);
            else turned(reason === "aborted" ? {type:"aborted",answer:!!answer.trim()} : {type:"answered"});
            // Only now it may get the next one. Until all is stored, this turn is not over.
            const offer = link?.offer;
            if (link) { link.busy = false; delete link.doing; delete link.since; delete link.request; delete link.offer; }
            offer?.();
            changed();
            wake();
        },
    };

    /** Something waits without a CLI, and no note stands for it. One is enough for reports. */
    function hasNoWord() { const {notice} = state.read(); return notice === undefined || isOlder(notice); }
    /** Notices that the CLI ended. In the middle of a turn, its answer never comes. */
    async function broke() {
        const own = state.read().engine, before = link;
        if (opening || before && before.session !== own?.session || !before && !state.read().turn && !handed().length && !wanted()) return;
        if (own && await engine.runs(own) !== false || opening || link !== before || state.read().engine?.session !== own?.session) return;
        link = undefined;
        opened = 0;
        if (left) { const earlier = left; left = undefined; state.update(s => { s.engine = earlier; delete s.fresh; }); }
        // One that ended under the eyes of this server would do it again with the next report. After a restart of the computer nothing is wrong with it.
        lose(!!before?.busy);
        changed();
        if (!wanted()) return;
        // It had worked, so a new one may take what waits. Otherwise the user hears that it does not.
        if (!isUnproven) void ensure();
        else if (resumed) void ensure(true);
        else if (hasNoWord()) turned({type:"unopened",notice:add({kind:"system",what:"failed"}).id});
    }
    /** The works and what their sessions do. A session that was opened again has another ID, and its work goes on under that one. */
    async function present() {
        const before = state.read().works, seen = await ports.work(before), moved = new Map(before.flatMap((w,i) => seen[i].session === w.session ? [] : [[w.session,seen[i].session] as const]));
        if (moved.size) state.update(s => {
            for (const w of s.works.filter(w => moved.has(w.session))) {
                const session = moved.get(w.session)!;
                if (s.works.some(o => o.session === session)) s.works.splice(s.works.indexOf(w),1);
                // How the new one was started, nobody here knows.
                else { w.session = session; w.moved = now(); delete w.linked; delete w.at; }
            }
        });
        const works = new Map(state.read().works.map(w => [w.session,w])), all = new Map(seen.map(one => [one.session,one]));
        return [...all].flatMap(([session,one]) => { const work = works.get(session); return work ? [{work,seen:one}] : []; });
    }
    /** Compares what the sessions do now with what the conversation said last. */
    async function look() {
        if (!state.read().works.length) return;
        const found = (await present()).map(({work,seen}) => ({work,progress:progressNow(work,seen,now()),isResting:seen.rests !== undefined}));
        if (!isTimed && found.some(f => f.isResting && f.progress.state === "doing")) { isTimed = true; ports.later(quiet + 1000,() => { isTimed = false; follow(); }); }
        const news = found.filter(({work,progress}) => meaning(progress) !== work.told);
        if (!news.length) return;
        for (const {work:{project,session},progress:{state:now,why,text,evidence}} of news) if (now !== "doing")
            add({kind:"report",project,session,state:now,...(why ? {why} : {}),...(text ? {text} : {}),...(evidence ? {evidence} : {}),
                reach:now === "attention" && forUserOnly.has(why) ? "read" : "waiting"});
        state.update(s => {
            for (const {work,progress} of news) { const own = s.works.find(w => w.session === work.session); if (own) own.told = meaning(progress); }
            // The oldest finished ones are forgotten first.
            const over = new Set(found.filter(f => f.progress.over).map(f => f.work.session));
            for (let i = 0; s.works.length > keptWorks && i < s.works.length;) if (over.has(s.works[i].session)) s.works.splice(i,1); else i++;
        });
        wake();
    }
    /** One look at a time. What changes meanwhile leads to another one. */
    function follow() {
        if (following) { again = true; return; }
        // The reports first, because they are a reason to open a CLI.
        following = look().catch(report).then(broke).then(() => { if (!link?.busy && !state.read().turn) isUsedUp(); }).catch(report).finally(() => {
            following = undefined;
            if (again) { again = false; follow(); }
        });
    }
    /** An answer that nobody can tell the fate of has no button of its own, so "다시 시도" stays for it. */
    const saidByUser = () => turned({type:"said",kept:(state.read().lost ?? []).filter(e => { const found = log.find(e); return found?.kind !== "user" && !!found && "reach" in found && found.reach === "unsure"; })});
    /** The user said it before. Once the CLI has it, the same request again is only late. */
    const isLate = (e: Entry) => "reach" in e && (e.reach === "handed" || e.reach === "read");
    /** What a session said before it was asked is no answer. Asked first, so that only what changes afterwards is told. */
    async function standing(place: Place): Promise<Work> {
        await present();
        const {project} = place, [seen] = await ports.work([{project,session:place.session}]), {session} = seen;
        return {project,session,told:meaning(progressNow(place,seen,now()))};
    }
    function noted(work: Work, what: "started" | "asked", text: string, own: string) {
        const {project,session} = work;
        state.update(s => { if (!s.works.some(w => w.session === session)) s.works.push(work); });
        ports.later(startup + 1000,follow);
        if (!log.find(own)) add({kind:"work",what,text,project,session,...(link?.request ? {request:link.request} : {})},own);
    }
    const said = (text: string) => { const line = text.trim().replace(/\s+/g," "); return line.length > repeatLimits.text ? line.slice(0,repeatLimits.text - 1) + "…" : line; };
    /** What the agent gave away, as something the user asked for. */
    function asked(entry: Entry | undefined): Asked | undefined {
        if (entry?.kind !== "work") return undefined;
        const request = entry.request === undefined ? undefined : log.find(entry.request);
        return request?.kind === "user" ? {id:entry.id,session:entry.session,request:request.id,text:said(request.text),at:entry.at} : undefined;
    }
    const isTime = () => !link?.offer && mayOffer(log.entries().flatMap(e => e.kind === "offer" ? [e] : []).at(-1),now());

    return {
        cli,
        follow,
        /** Its session is stored only once its process exists, so a CLI that asks earlier waits for that. */
        async isMain(session: string) {
            await opening;
            return state.read().engine?.session === session;
        },
        /** For the first prompt of a CLI that does not have the conversation. */
        context() {
            if (!state.read().fresh) return "";
            state.update(s => { delete s.fresh; });
            return handover(log.entries());
        },
        doing(doing: Doing) { if (link && link.doing !== doing) { link.doing = doing; changed(); } },
        agree() { state.update(s => { s.agreed ??= now(); }); changed(); },
        /** The same ID is the same message. */
        say(own: string, text: string) {
            if (state.read().agreed === undefined) throw new AssistantError("not-agreed","The user has not agreed yet.");
            const known = log.find(own);
            if (known && (known.kind !== "user" || known.text !== text)) throw new AssistantError("conflict","This request ID was used for another message.");
            if (!known && log.entries().filter(e => e.kind === "user" && e.reach === "waiting").length >= maximumWaiting) throw new AssistantError("limit","Too many messages are waiting.");
            if (!known) add({kind:"user",text,reach:"waiting"},own);
            else if (isLate(known)) return;
            else mark(known,"waiting");
            saidByUser();
            wake();
            void ensure();
        },
        ask(text: string, choices: string[]) {
            const open = log.entries().filter(e => e.kind === "question" && e.answer === undefined);
            const same = open.find(e => e.kind === "question" && e.text === text);
            if (same) return same.id;
            if (open.length >= 8) throw new AssistantError("limit","The user has not answered your earlier questions yet.");
            const entry = add({kind:"question",text,choices,...(link?.request ? {request:link.request} : {})});
            ports.ask(entry as Entry & {kind: "question"});
            return entry.id;
        },
        question(id: string) { const found = log.find(id); return found?.kind === "question" ? found : undefined; },
        /** False: it was answered before. */
        answer(question: string, answer: string) {
            const found = log.find(question);
            if (found?.kind !== "question") throw new AssistantError("not-found","There is no such question.");
            if (found.answer !== undefined && (found.answer !== answer || isLate(found))) return found.answer === answer;
            put({...found,answer,reach:"waiting"});
            ports.answered(question);
            saidByUser();
            wake();
            void ensure();
            return true;
        },
        /** Work that the agent gave away, the newest first. */
        earlier:(project: string) => log.entries().flatMap(e => e.kind === "work" && e.project === project ? asked(e) ?? [] : []).reverse(),
        /** The agent says that this work was asked for before, in these sessions. `own`: sessions that the user started themselves.
         *  Answers with the work that came back often enough to offer an automation now. */
        repeated(entry: string, same: string[], own: Asked[]): Repeat | undefined {
            const work = asked(log.find(entry));
            if (!work || !same.length) return undefined;
            const {project} = log.find(entry) as Place, wanted = new Set(same);
            const known = [...new Map(log.entries().flatMap(e => e.kind === "work" && e.project === project && e.id !== entry && wanted.has(e.session) ? asked(e) ?? [] : []).reverse().map(a => [a.session,a])).values()];
            const before = [...known,...own.map(a => ({...a,text:said(a.text)})).filter(a => wanted.has(a.session) && !known.some(k => k.session === a.session))];
            if (!before.length) return undefined;
            const found = state.update(s => { const {all,now} = repeat(s.repeats ?? [],project,work,before,id()); s.repeats = all; return now; });
            return isDue(found,ports.dayOf) && isTime() ? found : undefined;
        },
        /** Offers an automation for work that came back. Once, whatever the user says. */
        offer(repeated: string, text: string) {
            const found = state.read().repeats?.find(r => r.id === repeated);
            if (!found || !isDue(found,ports.dayOf) || !isTime()) throw new AssistantError("invalid","An offer is not due now. Do not mention it to the user.");
            const before = [...new Map(found.work.map(w => [w.request,{at:w.at,text:w.text}])).values()], entry = id();
            // Stored first: after a crash it is better not to ask than to ask twice.
            state.update(s => { const own = s.repeats?.find(r => r.id === repeated); if (own) own.offered = entry; });
            const show = () => { add({kind:"offer",text,project:found.project,before},entry); };
            if (link) link.offer = show; else show();
        },
        /** The project that an offer is about. */
        offered(offer: string) {
            const found = log.find(offer);
            if (found?.kind !== "offer") throw new AssistantError("not-found","There is no such offer.");
            return found.project;
        },
        offers:() => log.entries().flatMap(e => e.kind === "offer" ? [{text:e.text,answer:e.answer}] : []),
        /** False: it was answered before. */
        decide(offer: string, accept: boolean, text: string | undefined) {
            const found = log.find(offer), answer = accept ? "yes" as const : "no" as const;
            if (found?.kind !== "offer") throw new AssistantError("not-found","There is no such offer.");
            if (found.answer !== undefined && (found.answer !== answer || !accept || isLate(found))) return found.answer === answer;
            // A no needs no turn of the agent.
            put({...found,answer,...(accept ? {text:found.answer === undefined && text !== undefined ? text : found.text,reach:"waiting" as const} : {})});
            if (!accept) return true;
            saidByUser();
            wake();
            void ensure();
            return true;
        },
        /** The user lets it go on by itself after it stopped. */
        resume() {
            // After a failure this asks for the answer that never came. The user knows that, so it is no secret repetition.
            for (const id of state.read().lost ?? []) { const e = log.find(id); if (e) mark(e,"waiting"); }
            saidByUser();
            changed();
            wake();
            if (wanted()) void ensure();
        },
        stop() {
            turned({type:"halted",notice:add({kind:"system",what:"stopped"}).id});
            if (link?.busy) { wantsStop = true; wake(); }
        },
        async room() {
            const busy = (await present()).filter(({work,seen}) => { const {state,why} = progressNow(work,seen,now()); return seen.runs !== false && state !== "done" && why !== "quiet"; }).length;
            if (busy >= maximumWorking) throw new AssistantError("limit","Already " + maximumWorking + " sessions work for you. Wait until CCC reports that one is done.");
        },
        noted,standing,
        /** CCC wakes it for a message. Of other sessions nobody knows here whether it does. */
        wakes:(session: string) => state.read().works.some(w => w.session === session && w.linked),
        /** The user looked at the conversation up to this entry. */
        seen(last: string) {
            const all = log.entries(), before = all.findIndex(e => e.id === state.read().seen), at = all.findIndex(e => e.id === last);
            if (at > before) {
                state.update(s => { s.seen = last; });
                changed();
            }
        },
        async status(): Promise<Status> {
            const {engine:session,turns,stopped = false,notice} = state.read(), rest = {...(session ? {session} : {}),turns,stopped,...(notice === undefined ? {} : {notice})};
            if (linked()) return {...rest,state:link!.busy ? "thinking" : "idle",...(link!.busy && link!.doing ? {doing:link!.doing} : {})};
            if (opening || opened && now() - opened < patience) return {...rest,state:"starting"};
            return {...rest,state:session && await engine.runs(session) !== false ? "setup" : "off"};
        },
        agreed:() => state.read().agreed !== undefined,
        page:(before: string | undefined, size: number) => pageOf(log.entries(),before,size),
        search:(words: string, size: number) => search(log.entries(),words,size),
        missed:() => missed(log.entries(),state.read().seen),
        lastSeen:() => state.read().seen,
        /** How the work of these sessions goes now. */
        async progress(places: Place[]) {
            const works = new Map(state.read().works.map(w => [w.session,w]));
            return (await ports.work(places)).map((w,i) => progressNow(works.get(places[i].session) ?? places[i],w,now()));
        },
        /** How many of its sessions work now. */
        async working() {
            return (await present()).filter(({work,seen}) => seen.runs === true && progressNow(work,seen,now()).state === "doing").length;
        },
        /** Continues after a restart of CCC what was left open. */
        start() {
            if (state.read().agreed !== undefined) try { turned({type:"begun"}); } catch (error) { report(error); }
            follow();
            ports.later(startup + 1000,follow);
        },
    };
}
export type Assistant = ReturnType<typeof createAssistant>;
