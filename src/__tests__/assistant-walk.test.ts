// The conversation with the main agent under any order of messages, answers, failures and crashes. What it promised must hold after each step.
import { expect, it } from "vitest";
import { createAssistant, type Assistant, type Order } from "../assistant/application/index.js";
import { automaticTurns, isOfUser, type Entry, type Place, type Turns } from "../assistant/domain/index.js";
import type { SessionWork } from "../board/domain/index.js";
import { one, planned, walk, type Step, type World } from "./helpers/walk.js";

type State = Turns & {agreed?: number; engine?: Place; works: Place[]};
const place = {project:"p1",session:"s1"};

function world(): World {
    // The disk.
    const entries = new Map<string,string>();
    let file = JSON.stringify({turns:automaticTurns,works:[]});
    let clock = 0, number = 0, sessions = 0, reports = 0;
    // The CLI. `linked`: it has asked CCC at least once.
    let cli: {session: string; busy: boolean; ids: string[]; linked: boolean} | undefined;
    /** How often the user allowed that the CLI gets their words, less how often it got them. */
    const allowed = new Map<string,number>();
    /** Reasons for a failure that the user has to hear of. */
    let mishaps = 0;
    let work: SessionWork = {...place,runs:true,asks:false,tasks:[]};
    let a!: Assistant;
    /** The server dies at the write after so many. */
    let fuse: number | undefined;
    const write = () => { if (fuse !== undefined && fuse-- <= 0) { fuse = 0; throw new Error("the server died"); } };
    /** The CLI cannot open, or opens without the conversation. */
    let broken = false, continued = true;
    /** Whether an open failed since the user or a new server had tried, and whether it was tried again. */
    let hasFailed = false, isRepeated = false;
    /** What the CLI answered, by the entries that it had, and how often. */
    const answered = new Set<string>();
    let answers = 0;
    /** The user acts, so a CLI that did not open may be tried again. */
    const act = () => { hasFailed = false; for (const id of owed) if ((find(id) as {reach?: string}).reach === "read") owed.delete(id); };
    const all = () => [...entries.values()].map(e => JSON.parse(e) as Entry), state = () => JSON.parse(file) as State, find = (id: string) => entries.has(id) ? JSON.parse(entries.get(id)!) as Entry : undefined;
    const idle = async () => { for (let i = 0; i < 12; i++) await new Promise(setImmediate); };
    const boot = () => { a = createAssistant({onlyWords:(text: string) => text,
        log:{entries:all,find,put:entry => { write(); entries.set(entry.id,JSON.stringify(entry)); }},
        state:{read:() => state() as never,update(change) { const next = state(), result = change(next as never); write(); file = JSON.stringify(next); return result; }},
        engine:{open:async () => {
            if (hasFailed) isRepeated = true;
            if (broken) { hasFailed = true; mishaps++; throw new Error("no claude"); }
            cli = {session:"c" + ++sessions,busy:false,ids:[],linked:false}; return {place:{project:"home",session:cli.session},continued}; },runs:async ({session}) => cli?.session === session},
        work:async places => places.map(() => ({...work,begun:true})),later:() => undefined,ask:() => undefined,answered:() => undefined,made:() => [],
        now:() => ++clock,dayOf:String,id:() => "e" + ++number,changed:() => undefined,report:() => undefined,codeOf:() => "internal"}); };
    const restart = () => { fuse = undefined; act(); boot(); a.start(); };
    boot();
    a.agree();
    a.noted(place,"started","일","w1");
    /** Whether the CLI may begin with these now. */
    function given(order: Order, before: State) {
        if (order.op !== "prompt") return;
        expect(cli!.busy).toBe(false);
        const found = order.ids.map(id => find(id)!);
        for (const e of found) if (isOfUser(e)) {
            expect(allowed.get(e.id),"words of the user were given twice").toBeGreaterThan(0);
            allowed.set(e.id,allowed.get(e.id)! - 1);
        }
        if (!order.asUser) expect([!!before.stopped,before.turns > 0]).toEqual([false,true]);
        Object.assign(cli!,{busy:true,ids:order.ids});
        for (const id of order.ids) { answered.delete(id); owed.add(id); }
    }
    /** The CLI had these and did not answer. They are somewhere, unless the user went on without them. */
    const owed = new Set<string>();
    const waits = (e: Entry) => "reach" in e && e.reach === "waiting";
    const isThinking = async () => (await a.status()).state === "thinking";
    /** An idle CLI that got nothing: nothing is there for it, or the user hears why. */
    function nothingLeft() {
        const {stopped,turns,notice} = state(), left = all().filter(waits);
        expect(left.filter(isOfUser),"words of the user wait beside an idle CLI").toEqual([]);
        if (left.length && !stopped) { expect(turns,"a report waits beside an idle CLI").toBe(0); expect(find(notice!)).toMatchObject({what:"turns"}); }
    }
    /** After the server had time to look: what waits has a CLI, or the user hears why it has none. */
    function cared() {
        const {stopped,turns,notice} = state(), left = all().filter(waits);
        if (cli || !left.length) return;
        if (left.some(isOfUser) || !stopped) expect(notice,"something waits, and nobody says why").toBeDefined();
        const at = (id: string) => all().findIndex(e => e.id === id);
        for (const e of left.filter(isOfUser)) expect(at(notice!),"the note is older than what waits").toBeGreaterThan(at(e.id));
        if (!stopped && turns <= 0 && !left.some(isOfUser)) expect(find(notice!)).toMatchObject({what:"turns"});
    }
    const say = (id: string, text: string) => { act(); allowed.set(id,1); a.say(id,text); };
    const ended = (answer: string, reason: string) => {
        const own = cli!;
        const {ids} = own, isWanted = !state().stopped;
        Object.assign(own,{busy:false,ids:[]});
        a.cli.entered(ids);
        a.cli.ended(answer,reason);
        for (const id of ids) { if (reason === "answer") answered.add(id); if (reason === "answer" || reason === "aborted" && (answer || isWanted)) owed.delete(id); }
        if (answer) expect(all().filter(e => e.kind === "answer"),"an answer was not kept").toHaveLength(++answers);
    };
    /** The user can have them answered after all. */
    const kept = (ids: string[]) => { for (const id of ids) if (isOfUser(find(id)!)) expect(state().lost).toContain(id); };
    const crash = () => { if (cli?.busy || cli && !cli.linked) mishaps++; cli = undefined; };
    const goOn = () => { act(); for (const id of state().lost ?? []) allowed.set(id,1); a.resume(); };
    /** What the server does when it dies in the middle of it. */
    const dying: ((draw: (n: number) => number) => Step | undefined)[] = [
        draw => { const id = "u" + draw(100000); return find(id) ? undefined : ["the user writes " + id,() => say(id,"일 " + id)]; },
        draw => { const e = one(draw,all().filter(e => e.kind === "question" && e.answer === undefined)); return e ? ["the user answers " + e.id,() => { act(); allowed.set(e.id,1); a.answer(e.id,"왼쪽"); }] : undefined; },
        draw => { const e = one(draw,all().filter(e => e.kind === "user" && e.reach === "unsure")); return e?.kind === "user" ? ["the user sends " + e.id + " again",() => say(e.id,e.text)] : undefined; },
        () => state().lost ? ["the user goes on",goOn] : undefined,
        () => cli && !cli.busy ? ["the CLI asks",() => a.cli.next(cli!.session,false,AbortSignal.timeout(1))] : undefined,
        () => cli?.busy ? ["the CLI refuses",() => { const {ids} = cli!; mishaps += 2; Object.assign(cli!,{busy:false,ids:[]}); a.cli.refused(ids); }] : undefined,
        draw => cli?.busy ? ["the CLI ends",() => {
            const {ids} = cli!, before = all().filter(e => e.kind === "answer").length;
            Object.assign(cli!,{busy:false,ids:[]});
            try { a.cli.entered(ids); a.cli.ended("네",draw(3) ? "answer" : "error"); }
            finally {
                // Whatever was stored counts.
                answers = all().filter(e => e.kind === "answer").length;
                if (answers > before && state().answering !== undefined) for (const id of ids) { answered.add(id); owed.delete(id); } else mishaps++;
            }
        }] : undefined,
    ];
    return {
        steps:[
            draw => { const id = "u" + draw(100000); return find(id) ? undefined : ["the user writes " + id,() => say(id,"일 " + id)]; },
            draw => { const e = one(draw,all().filter(e => e.kind === "user" && e.reach === "unsure")); return e?.kind === "user" ? ["the user sends " + e.id + " again",() => say(e.id,e.text)] : undefined; },
            draw => { const e = one(draw,all().filter(e => e.kind === "question" && e.answer === undefined)); return e ? ["the user answers " + e.id,() => { act(); allowed.set(e.id,1); a.answer(e.id,"왼쪽"); }] : undefined; },
            draw => { const e = one(draw,all().filter(e => e.kind === "question" && e.reach === "unsure")); return e ? ["the user answers " + e.id + " again",() => { act(); allowed.set(e.id,1); a.answer(e.id,"왼쪽"); expect(find(e.id)).toMatchObject({reach:"waiting"}); }] : undefined; },
            draw => { const e = one(draw,all().filter(e => e.kind === "user" && (e.reach === "read" || e.reach === "handed"))); return e?.kind === "user" ? ["the request with " + e.id + " comes late",() => { const before = file; a.say(e.id,e.text); expect(file).toBe(before); }] : undefined; },
            () => ["the user stops",() => a.stop()],
            () => ["the user goes on",() => {
                const {lost = [],stopped,turns} = state();
                goOn();
                expect(state()).toMatchObject({turns:automaticTurns});
                expect(state().stopped).toBeUndefined();
                // Whatever had stopped, the button did something: what was lost waits again.
                if (lost.length || stopped || turns <= 0) for (const id of lost) expect(find(id)).toMatchObject({reach:"waiting"});
            }],
            ...[0,1,2,3].map(() => (): Step | undefined => cli ? ["the CLI asks",async () => {
                const own = cli!, before = state(), wait = new AbortController(), order = a.cli.next(own.session,own.busy,wait.signal);
                own.linked = true;
                await idle();
                wait.abort();
                // One that does nothing has no turn, except the one that it gets now.
                if (!own.busy && (await order).op !== "prompt") expect(state().turn).toBeUndefined();
                if (!own.busy && (await order).op === "none") nothingLeft();
                given(await order,before);
            }] : undefined),
            draw => cli?.busy ? ["the CLI ends: " + ["an answer","nothing"][draw(2)],() => ended(draw(2) ? "" : "네","answer")] : undefined,
            draw => cli?.busy ? ["the CLI fails",() => { const {ids} = cli!; mishaps++; ended(draw(2) ? "" : "반만",draw(3) ? "error" : "refusal"); kept(ids); }] : undefined,
            () => cli?.busy ? ["the CLI is interrupted",() => ended("","aborted")] : undefined,
            () => cli?.busy ? ["the CLI refuses",async () => { mishaps++; cli!.busy = false; a.cli.refused(cli!.ids); kept(cli!.ids); expect(await isThinking()).toBe(false); }] : undefined,
            () => cli && !cli.busy ? ["the order does not reach the CLI",async () => {
                const own = cli!, wait = new AbortController(), order = a.cli.next(own.session,false,wait.signal);
                own.linked = true;
                await idle();
                wait.abort();
                const found = await order;
                if (found.op !== "prompt") return;
                mishaps++;
                // It asks again, and what it did not get has not vanished.
                await a.cli.next(own.session,false,AbortSignal.abort());
                kept(found.ids);
                for (const id of found.ids) if (!isOfUser(find(id)!)) expect(find(id)).toMatchObject({reach:"waiting"});
            }] : undefined,
            draw => {
                const step = one(draw,dying)!(draw), writes = draw(4);
                return step && ["the server dies after " + writes + " writes while " + step[0],async () => {
                    fuse = writes;
                    try { await step[1](); } catch (error) { if ((error as Error).message !== "the server died") throw error; }
                    await idle();
                    mishaps++;
                    restart();
                    await idle();
                }];
            },
            draw => {
                const step = one(draw,dying)!(draw), writes = draw(4);
                return step && ["the disk is full after " + writes + " writes while " + step[0],async () => {
                    fuse = writes;
                    try { await step[1](); } catch (error) { if ((error as Error).message !== "the server died") throw error; }
                    await idle();
                    mishaps += 2;
                    fuse = undefined;
                    // Nobody knows of a CLI that could not be written down.
                    if (cli && state().engine?.session !== cli.session) cli = undefined;
                    act();
                    a.follow();
                    await idle();
                }];
            },
            () => cli?.busy ? ["the CLI refuses, asks again, and the server hears of the refusal later",async () => {
                const own = cli!, {ids} = own;
                mishaps += 2;
                Object.assign(own,{busy:false,ids:[]});
                const wait = new AbortController(), order = a.cli.next(own.session,false,wait.signal), before = {...state(),stopped:false,turns:1};
                await idle();
                wait.abort();
                given(await order,before);
                a.cli.refused(ids.filter(id => !own.ids.includes(id)));
                if (own.busy) expect(state().turn,"the refusal of one ended the turn of another").toEqual(expect.arrayContaining(own.ids));
                if (own.busy) { a.cli.entered(own.ids); expect(state().turn).toEqual(expect.arrayContaining(own.ids)); }
            }] : undefined,
            () => cli?.busy ? ["another turn ends before the CLI begins with what it got",() => {
                a.cli.ended("딴 답","answer"); answers++;
                a.cli.entered(cli!.ids);
                expect(state().turn).toEqual(expect.arrayContaining(cli!.ids));
            }] : undefined,
            () => [broken ? "a CLI can open again" : "no CLI can open",() => { broken = !broken; }],
            () => [continued ? "a new CLI has no conversation" : "a new CLI has the conversation",() => { continued = !continued; }],
            () => cli?.busy ? ["the agent asks the user",() => { if (all().filter(e => e.kind === "question" && e.answer === undefined).length < 8) a.ask("어느 쪽? " + number,[]); }] : undefined,
            () => cli ? ["the CLI dies",async () => {
                const {linked:had,busy,ids} = cli!;
                crash();
                a.follow();
                await idle();
                if (busy) kept(ids);
                // A message that waited does not wait for the next one.
                if (had && !busy && !broken && all().some(e => isOfUser(e) && waits(e))) expect(cli).toBeDefined();
                cared();
            }] : undefined,
            () => ["the server starts again",async () => { if (cli?.busy) mishaps++; restart(); await idle(); cared(); }],
            () => cli?.busy ? ["the CLI ends while the server is away",async () => { const {ids} = cli!; mishaps++; Object.assign(cli!,{busy:false,ids:[]}); restart(); await a.cli.next(cli!.session,false,AbortSignal.abort()); kept(ids); }] : undefined,
            () => ["the computer starts again",async () => {
                crash();
                restart();
                await idle();
                cared();
                expect(all().filter(e => "reach" in e && e.reach === "handed")).toEqual([]);
                expect(state().turn).toBeUndefined();
            }],
            () => ["a session reports",async () => { work = {...work,tasks:[{id:"t" + ++reports,title:"일",steps:[],result:"됨 " + reports,shown:{state:"done"}}]}; a.follow(); await idle(); cared(); }],
            () => ["time passes",() => { clock += 60000; }],
            draw => { const left = draw(3); return ["automatic turns are used up to " + left,() => { file = JSON.stringify({...state(),turns:Math.min(state().turns,left)}); }]; },
        ],
        check() {
            const {turn = [],lost = [],notice,stopped} = state(), log = all();
            // Nothing is handed over without a turn that somebody watches.
            for (const e of log) if ("reach" in e && e.reach === "handed") expect(turn).toContain(e.id);
            for (const id of lost) expect(answered.has(id),"it was answered and still counts as lost").toBe(false);
            // A message has a button of its own. For an answer there is only "다시 시도".
            for (const e of log) if (e.kind === "question" && e.reach === "unsure") expect([...lost,...turn]).toContain(e.id);
            for (const id of owed) if (isOfUser(find(id)!) && (find(id) as {reach?: string}).reach === "read") expect([...lost,...turn],"a message has vanished").toContain(id);
            expect(isRepeated,"a CLI that did not open was tried again by itself").toBe(false);
            // The user can act on it, whatever was said afterwards.
            if (lost.length || stopped) expect(notice).toBeDefined();
            if (notice !== undefined) expect(find(notice)).toMatchObject({kind:"system"});
            expect(log.filter(e => e.kind === "system" && e.what === "failed").length).toBeLessThanOrEqual(mishaps);
        },
        refused:() => false,
    };
}

it("never loses, repeats or hides anything in the conversation with the main agent", async () => { await walk(world,planned(1000)); },60000);
