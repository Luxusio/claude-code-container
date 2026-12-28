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
    const all = () => [...entries.values()].map(e => JSON.parse(e) as Entry), state = () => JSON.parse(file) as State, find = (id: string) => entries.has(id) ? JSON.parse(entries.get(id)!) as Entry : undefined;
    const idle = async () => { for (let i = 0; i < 12; i++) await new Promise(setImmediate); };
    const boot = () => { a = createAssistant({
        log:{entries:all,find,put:entry => { entries.set(entry.id,JSON.stringify(entry)); }},
        state:{read:() => state() as never,update(change) { const next = state(), result = change(next as never); file = JSON.stringify(next); return result; }},
        engine:{open:async () => { cli = {session:"c" + ++sessions,busy:false,ids:[],linked:false}; return {place:{project:"home",session:cli.session},continued:true}; },runs:async ({session}) => cli?.session === session},
        work:async places => places.map(() => ({...work,begun:true})),later:() => undefined,ask:() => undefined,answered:() => undefined,made:() => [],
        now:() => ++clock,dayOf:String,id:() => "e" + ++number,changed:() => undefined,report:() => undefined,codeOf:() => "internal"}); };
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
    }
    const say = (id: string, text: string) => { a.say(id,text); allowed.set(id,1); };
    const ended = (answer: string, reason: string) => {
        const own = cli!;
        own.busy = false;
        a.cli.entered(own.ids);
        a.cli.ended(answer,reason);
        own.ids = [];
    };
    /** The user can have them answered after all. */
    const kept = (ids: string[]) => { for (const id of ids) if (isOfUser(find(id)!)) expect(state().lost).toContain(id); };
    const crash = () => { if (cli?.busy) mishaps++; cli = undefined; };
    return {
        steps:[
            draw => { const id = "u" + draw(100000); return find(id) ? undefined : ["the user writes " + id,() => say(id,"일 " + id)]; },
            draw => { const e = one(draw,all().filter(e => e.kind === "user" && e.reach === "unsure")); return e?.kind === "user" ? ["the user sends " + e.id + " again",() => say(e.id,e.text)] : undefined; },
            draw => { const e = one(draw,all().filter(e => e.kind === "question" && e.answer === undefined)); return e ? ["the user answers " + e.id,() => { a.answer(e.id,"왼쪽"); allowed.set(e.id,1); }] : undefined; },
            () => ["the user stops",() => a.stop()],
            () => ["the user goes on",() => {
                const {lost = [],stopped,turns} = state();
                for (const id of lost) allowed.set(id,1);
                a.resume();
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
                given(await order,before);
            }] : undefined),
            draw => cli?.busy ? ["the CLI ends: " + ["an answer","nothing"][draw(2)],() => ended(draw(2) ? "" : "네","answer")] : undefined,
            draw => cli?.busy ? ["the CLI fails",() => { const {ids} = cli!; mishaps++; ended(draw(2) ? "" : "반만",draw(3) ? "error" : "refusal"); kept(ids); }] : undefined,
            () => cli?.busy ? ["the CLI is interrupted",() => ended("","aborted")] : undefined,
            () => cli?.busy ? ["the CLI refuses",() => { mishaps++; cli!.busy = false; a.cli.refused(cli!.ids); kept(cli!.ids); }] : undefined,
            () => cli?.busy ? ["the agent asks the user",() => { if (all().filter(e => e.kind === "question" && e.answer === undefined).length < 8) a.ask("어느 쪽? " + number,[]); }] : undefined,
            () => cli ? ["the CLI dies",async () => {
                const {linked:had,busy,ids} = cli!;
                crash();
                a.follow();
                await idle();
                if (busy) kept(ids);
                // A message that waited does not wait for the next one.
                if (had && !busy && all().some(e => isOfUser(e) && "reach" in e && e.reach === "waiting")) expect(cli).toBeDefined();
            }] : undefined,
            () => ["the server starts again",async () => { if (cli?.busy) mishaps++; boot(); a.start(); await idle(); }],
            () => cli?.busy ? ["the CLI ends while the server is away",async () => { const {ids} = cli!; mishaps++; Object.assign(cli!,{busy:false,ids:[]}); boot(); a.start(); await a.cli.next(cli!.session,false,AbortSignal.abort()); kept(ids); }] : undefined,
            () => ["the computer starts again",async () => {
                crash();
                boot(); a.start();
                await idle();
                expect(all().filter(e => "reach" in e && e.reach === "handed")).toEqual([]);
                expect(state().turn).toBeUndefined();
            }],
            () => ["a session reports",async () => { work = {...work,tasks:[{id:"t" + ++reports,title:"일",steps:[],result:"됨 " + reports,shown:{state:"done"}}]}; a.follow(); await idle(); }],
            () => ["time passes",() => { clock += 60000; }],
            draw => { const left = draw(3); return ["automatic turns are used up to " + left,() => { file = JSON.stringify({...state(),turns:Math.min(state().turns,left)}); }]; },
        ],
        check() {
            const {turn = [],lost = [],notice,stopped} = state(), log = all();
            for (const id of turn) expect(["handed","read"]).toContain((find(id) as {reach: string}).reach);
            // Nothing is handed over without a turn that somebody watches.
            for (const e of log) if ("reach" in e && e.reach === "handed") expect(turn).toContain(e.id);
            // The user can act on it, whatever was said afterwards.
            if (lost.length || stopped) expect(notice).toBeDefined();
            if (notice !== undefined) expect(find(notice)).toMatchObject({kind:"system"});
            expect(log.filter(e => e.kind === "system" && e.what === "failed").length).toBeLessThanOrEqual(mishaps);
        },
        refused:() => false,
    };
}

it("never loses, repeats or hides anything in the conversation with the main agent", async () => { await walk(world,planned(250)); },60000);
