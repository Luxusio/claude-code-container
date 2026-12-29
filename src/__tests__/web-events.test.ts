import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Change, Connection } from "../../web/app/connection.js";
import { createEvents } from "../../web/app/events.js";

beforeEach(() => {
    vi.useFakeTimers({toFake:["setTimeout","clearTimeout"]});
    vi.stubGlobal("document",{hidden:false,hasFocus:() => true,addEventListener:vi.fn()});
    vi.stubGlobal("window",{addEventListener:vi.fn()});
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});
const rest = () => new Promise<void>(done => setImmediate(done));
interface Asked { after: number; wait?: number; signal: AbortSignal; answer(sequence: number, gap?: boolean): Promise<void> }

/** The poll of the page, a server that answers when the test wants, and a panel that notes when it missed something. */
function pageOf(online = true, happened?: number) {
    const asked: Asked[] = [], told: boolean[] = [];
    let change: (change: Change) => void = () => undefined;
    const connection = {
        online:() => online,
        happened:() => happened,
        onChange(listener: typeof change) { change = listener; },
        request:(_action: string, params: {after: number; wait?: number}, signal: AbortSignal) => new Promise((done,refuse) => {
            signal.addEventListener("abort",() => refuse(new Error("aborted")));
            asked.push({...params,signal,answer(sequence,gap = false) {
                done({events:[],sequence,gap});
                return rest();
            }});
        }),
    } as unknown as Connection;
    const events = createEvents(connection);
    events.on(["x"],(_events,gap) => { told.push(gap); });
    return {asked,told,events,async turn(next: boolean, replaced = false) {
        online = next;
        change({online,replaced,outdated:false,missing:false});
        await rest();
        vi.advanceTimersByTime(1000);
        await rest();
    }};
}

it("tells the panels that they missed something when the same server is back, without waiting for an event", async () => {
    const p = pageOf();
    p.events.start();
    await p.asked[0].answer(4);
    expect(p.asked[1]).toMatchObject({after:4,wait:25000});
    await p.turn(false);
    expect(p.asked[1].signal.aborted,"an answer meanwhile would come before the panels can read").toBe(true);
    expect(p.asked).toHaveLength(2);
    expect(p.told).toEqual([]);
    await p.turn(true);
    expect(p.asked[2].after).toBe(4);
    expect(p.asked[2].wait).toBeUndefined();
    await p.asked[2].answer(4);
    expect(p.told).toEqual([true]);
    expect(p.asked[3]).toMatchObject({after:4,wait:25000});
    await p.asked[3].answer(4);
    expect(p.told,"it is told once").toEqual([true]);
});

it("tells it also after a start without the server and after another server came, but not after a usual start", async () => {
    const usual = pageOf();
    usual.events.start();
    await usual.asked[0].answer(4);
    expect(usual.told).toEqual([]);
    const late = pageOf(false);
    late.events.start();
    await rest();
    expect(late.asked).toHaveLength(0);
    await late.turn(true);
    await late.asked[0].answer(4);
    expect(late.told).toEqual([true]);
    await late.turn(false);
    await late.turn(true,true);
    expect(late.asked.at(-1)!.after).toBe(0);
    await late.asked.at(-1)!.answer(1);
    expect(late.told).toEqual([true,true]);
});

it("asks first for what happened while the page was reading", async () => {
    const p = pageOf(true,7);
    p.events.start();
    expect(p.asked[0]).toMatchObject({after:7,wait:25000});
});

it("drops a resolved poll when the server is replaced before microtasks resume", async () => {
    let fireChange!: (c: Change) => void;
    const asked: {after: number; wait?: number; signal: AbortSignal; resolve(seq: number): void}[] = [];
    const told: boolean[] = [];
    const connection = {
        online:() => true,
        happened:() => undefined,
        onChange(listener: typeof fireChange) { fireChange = listener; },
        request:(_action: string, params: {after: number; wait?: number}, signal: AbortSignal) => new Promise(done => {
            asked.push({...params,signal,resolve(sequence) { done({events:[],sequence,gap:false}); }});
        }),
    } as unknown as Connection;
    const events = createEvents(connection);
    events.on(["x"],(_events,gap) => { told.push(gap); });
    events.start();
    asked[0].resolve(10);
    await rest();
    expect(asked[1]).toMatchObject({after:10,wait:25000});
    // Poll #1 resolves AND server replacement aborts its signal in the same turn before await resumes.
    asked[1].resolve(11);
    fireChange({online:true,replaced:true,outdated:false,missing:false});
    await rest();
    expect(asked[2]).toMatchObject({after:0});
    expect(asked[2].wait).toBeUndefined();
    asked[2].resolve(1);
    await rest();
    expect(told).toEqual([true]);
});
