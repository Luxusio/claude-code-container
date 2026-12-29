import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RequestError, type App, type Panel, type ServerEvent } from "../../web/app/contract.js";
import { setNextPlace } from "../../web/app/errors.js";
import "../../web/app/messages.js";
import { createReading, type Reader, type Source } from "../../web/app/reading.js";
import { inPage, standInPage, StandInElement } from "./helpers/page-elements.js";
import { one, planned, walk, type Draw, type Step, type World } from "./helpers/walk.js";

beforeEach(() => {
    standInPage();
    vi.useFakeTimers({toFake:["setTimeout","clearTimeout","Date"]});
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});
/** Lets everything happen that needs no time. */
const rest = () => new Promise<void>(done => setImmediate(done));
async function pass(milliseconds: number) {
    vi.advanceTimersByTime(milliseconds);
    await rest();
}
const away = () => new RequestError("provider-unavailable","away",undefined,{kind:"outside"});

interface Asked { of: string; signal: AbortSignal; answer(value: string): Promise<void>; fail(error?: unknown): Promise<void> }
/** A panel that shows one text for one project, and a server that answers when the test wants. */
function panelOf(more: Partial<Source<string,string>> = {}, rest_: Partial<Panel> = {}) {
    const asked: Asked[] = [], drawn: (string | undefined)[] = [], listeners = new Set<(events: ServerEvent[], gap: boolean) => void>();
    const place = new StandInElement("div"), at: {project: string | undefined} = {project:"a"};
    const app = {open() { /* nothing */ },onEvents(_types: string[], handle: (events: ServerEvent[], gap: boolean) => void) {
        listeners.add(handle);
        return () => { listeners.delete(handle); };
    }} as unknown as App;
    const reading = createReading(app);
    const reader = reading.reader<string,string>({of:() => at.project,place:place as unknown as HTMLElement,events:["x"],draw(value) { drawn.push(value); },
        read:(of,signal) => new Promise((done,refuse) => asked.push({of,signal,
            answer(value) { done(value); return rest(); },
            fail(error = away()) { refuse(error); return rest(); }})),...more});
    const panel = reading.panel(rest_);
    return {asked,drawn,listeners,place,at,reading,reader,panel,
        async show() { panel.setVisible(true); await rest(); },
        async turn(project: string | undefined) { at.project = project; reading.moved(); await rest(); },
        async signal(project?: string, gap = false) { for (const l of listeners) l([{sequence:1,at:1,type:"x",project}],gap); await pass(200); }};
}
const retry = (place: StandInElement) => place.all.find(e => e.tag === "button")!;

it("says that it loads until the first answer, and reads nothing before it is shown", async () => {
    const p = panelOf();
    await p.signal();
    expect(p.asked).toHaveLength(0);
    await p.show();
    expect(p.place.textContent).toBe("불러오는 중");
    await p.asked[0].answer("1");
    expect(p.drawn).toEqual([undefined,"1"]);
    expect([p.place.textContent,p.place.hidden]).toEqual(["",true]);
});

it("reads again a while after the end of a reading, also after one that failed", async () => {
    const p = panelOf({every:5000});
    await p.show();
    await pass(20000);
    expect(p.asked,"a slow answer is waited for").toHaveLength(1);
    await p.asked[0].answer("1");
    await pass(4999);
    expect(p.asked).toHaveLength(1);
    await pass(1);
    await p.asked[1].fail();
    await pass(5000);
    expect(p.asked).toHaveLength(3);
});

it("gathers signals into one reading, and one that comes during a reading causes another", async () => {
    const p = panelOf();
    await p.show();
    // The page tells a panel that comes back what it missed. That is the same reading.
    for (const l of p.listeners) l([],true);
    await p.asked[0].answer("1");
    await pass(1000);
    expect(p.asked.length,"signals of the same moment").toBeLessThanOrEqual(2);
    const before = p.asked.length;
    await p.asked.at(-1)!.answer("1");
    for (let i = 0; i < 10; i++) {
        for (const l of p.listeners) l([{sequence:i,at:i,type:"x"}],false);
        await pass(50);
    }
    expect(p.asked.length - before,"a stream of signals does not put it off").toBe(1);
    await p.asked.at(-1)!.answer("2");
    expect(p.drawn.at(-1)).toBe("2");
    expect(p.asked.length - before,"what came meanwhile").toBe(2);
});

it("listens only to signals about the panel, and to every gap", async () => {
    const p = panelOf({about:event => event.project === "a"});
    await p.show();
    await p.asked[0].answer("1");
    await p.signal("b");
    expect(p.asked).toHaveLength(1);
    await p.signal("a");
    expect(p.asked).toHaveLength(2);
    await p.asked[1].answer("1");
    await p.signal("b",true);
    expect(p.asked).toHaveLength(3);
});

it("drops an earlier answer that arrives after a later one", async () => {
    const p = panelOf();
    await p.show();
    const second = p.reader.refresh();
    await rest();
    expect(p.asked[0].signal.aborted).toBe(true);
    await p.asked[1].answer("new");
    await p.asked[0].answer("old");
    expect(p.drawn).toEqual([undefined,"new"]);
    expect(await second).toBe(true);
});

it("stops when hidden and starts anew when shown", async () => {
    const p = panelOf({every:1000});
    await p.show();
    const waiting = p.reader.refresh();
    await rest();
    p.panel.setVisible(false);
    expect(p.asked.every(a => a.signal.aborted)).toBe(true);
    expect(await waiting,"nobody waits for a hidden panel").toBe(false);
    expect(await p.reader.refresh()).toBe(false);
    await p.asked[1].answer("late");
    await p.signal();
    await pass(5000);
    expect(p.asked).toHaveLength(2);
    expect(p.drawn).toEqual([undefined]);
    await p.show();
    await p.asked[2].answer("1");
    expect(p.drawn).toEqual([undefined,"1"]);
});

it("takes what is drawn for another project away at once, and never draws its answer", async () => {
    const p = panelOf();
    await p.show();
    await p.asked[0].answer("of a");
    const again = p.reader.refresh();
    await rest();
    await p.turn("b");
    expect(p.drawn).toEqual([undefined,"of a",undefined]);
    expect(p.reader.value()).toBeUndefined();
    await p.asked[1].answer("late of a");
    expect(p.asked[2].of).toBe("b");
    await p.asked[2].answer("of b");
    expect(p.drawn).toEqual([undefined,"of a",undefined,"of b"]);
    expect(await again).toBe(true);
    await p.turn(undefined);
    expect([p.drawn.at(-1),p.place.textContent,p.asked.length],"nothing to read").toEqual([undefined,"",3]);
    expect(await p.reader.refresh()).toBe(true);
});

it("notices a change of the project that the panel forgot to tell", async () => {
    const p = panelOf();
    await p.show();
    p.at.project = "b";
    await p.asked[0].answer("of a");
    expect(p.drawn).toEqual([undefined,undefined]);
    await p.asked[1].answer("of b");
    p.at.project = "c";
    expect(p.reader.value()).toBeUndefined();
});

it("lets an answer choose the project, and tells the other readers", async () => {
    const at: {project?: string} = {}, reading = createReading({onEvents:() => () => undefined} as unknown as App), read: string[] = [];
    const place = () => new StandInElement("div") as unknown as HTMLElement;
    reading.reader<string,string>({of:() => at.project ?? "",place:place(),read:async () => "first",draw(value) { if (value) at.project = value; }});
    reading.reader<string,string>({of:() => at.project,place:place(),read:async of => { read.push(of); return of; },draw() { /* nothing */ }});
    reading.panel({}).setVisible(true);
    await rest();
    expect(read).toEqual(["first"]);
});

it("knows the answer while it is drawn, also when the drawing settles what it is about", async () => {
    const at: {project?: string} = {}, seen: unknown[] = [], place = new StandInElement("div") as unknown as HTMLElement;
    const reading = createReading({onEvents:() => () => undefined} as unknown as App);
    const list: Reader<string> = reading.reader<string,string>({of:() => at.project ?? "",place,read:async () => "first",draw(value) {
        if (!value) return;
        at.project = value;
        // The panel tells it as after a choice of the user. The answer is about that choice, so nothing goes.
        reading.moved();
        seen.push(list.value(),state.value());
    }});
    const state: Reader<string> = reading.reader<string,string>({of:() => list.value() && at.project,place,read:async of => "state of " + of,draw(value) { if (value) seen.push(value); }});
    reading.panel({}).setVisible(true);
    await rest();
    expect(seen).toEqual(["first",undefined,"state of first"]);
    expect([list.value(),state.value()]).toEqual(["first","state of first"]);
    at.project = "other";
    expect(list.value()).toBeUndefined();
});

it("reads another project while a write in the first one runs, and the first one again when the user returns", async () => {
    const p = panelOf({every:1000});
    await p.show();
    await p.asked[0].answer("of a");
    let written = () => { /* replaced */ };
    const write = p.reader.during(() => new Promise<void>(done => { written = done; }));
    await p.turn("b");
    expect(p.asked[1]?.of).toBe("b");
    await p.asked[1].answer("of b");
    await pass(1000);
    await p.asked[2].answer("of b, later");
    expect(p.drawn.at(-1)).toBe("of b, later");
    await p.turn("a");
    await p.asked[3].answer("of a");
    expect(p.drawn.at(-1),"what is known counts until the write ends").toBe("of a");
    await p.signal();
    await pass(5000);
    expect(p.asked).toHaveLength(4);
    written();
    await rest();
    await p.asked[4].answer("written");
    await write;
    expect(p.drawn.at(-1)).toBe("written");
});

it("tells whether the failed reading says the same as a failed write", async () => {
    const p = panelOf();
    await p.show();
    expect(p.reader.says(away())).toBe(false);
    await p.asked[0].fail();
    expect(p.reader.says(away())).toBe(true);
    expect(p.reader.says(new RequestError("busy","",undefined,{kind:"state"}))).toBe(false);
    expect(p.reader.says(new RequestError("aborted",""))).toBe(false);
});

it("keeps what was read when a later reading fails, and takes the failure away when one works", async () => {
    const p = panelOf();
    await p.show();
    await p.asked[0].fail();
    expect(p.place.textContent).toContain("다시 시도");
    const notice = p.place.children[0];
    retry(p.place).press();
    await rest();
    await p.asked[1].fail();
    expect(p.place.children[0],"the same notice is not read out again").toBe(notice);
    expect(p.reader.failure()).toBeInstanceOf(RequestError);
    retry(p.place).press();
    await rest();
    await p.asked[2].answer("1");
    expect([p.place.textContent,p.reader.failure()]).toEqual(["",undefined]);
    await p.signal();
    await p.asked[3].fail();
    expect(p.place.textContent).toContain("다시 시도");
    expect([p.drawn,p.reader.value()]).toEqual([[undefined,"1"],"1"]);
    await p.signal();
    await p.asked[4].answer("1");
    expect(p.place.textContent,"an equal answer ends the failure too").toBe("");
    expect(p.drawn).toEqual([undefined,"1"]);
    await p.signal();
    await p.asked[5].fail();
    await p.turn("b");
    expect(p.place.textContent,"the failure was about the other project").toBe("불러오는 중");
});

it("says one cause once for readers with the same place, and tries all of them again", async () => {
    const place = new StandInElement("div"), asked: Record<string,number> = {one:0,two:0}, broken = new Set(["one","two"]);
    const reading = createReading({onEvents:() => () => undefined} as unknown as App);
    for (const name of ["one","two"]) reading.reader({of:() => name,place:place as unknown as HTMLElement,draw() { /* nothing */ },async read() {
        asked[name]++;
        if (broken.has(name)) throw away();
        return name;
    }});
    reading.panel({}).setVisible(true);
    await rest();
    expect(place.children).toHaveLength(1);
    broken.delete("one");
    retry(place).press();
    await rest();
    expect(asked).toEqual({one:2,two:2});
    expect(place.children,"the other one still fails").toHaveLength(1);
    broken.clear();
    retry(place).press();
    await rest();
    expect(asked).toEqual({one:2,two:3});
    expect(place.hidden).toBe(true);
});
it("shows an error in the drawing itself, and draws the next answer although it is equal", async () => {
    let broken = true;
    const drawn: unknown[] = [];
    const p = panelOf({draw(value) {
        if (value && broken) throw new TypeError("x");
        drawn.push(value);
    }});
    vi.stubGlobal("crypto",{getRandomValues:(a: Uint32Array) => a});
    await p.show();
    await p.asked[0].answer("1");
    expect(p.place.textContent).toContain("CCC 내부 오류");
    broken = false;
    await p.signal();
    await p.asked[1].answer("1");
    expect([drawn,p.place.textContent]).toEqual([[undefined,"1"],""]);
});

it("reads nothing by itself during a write, and ends with an answer asked for after it", async () => {
    const p = panelOf({every:1000});
    await p.show();
    let written = (_value: string) => { /* replaced */ };
    const write = p.reader.during(() => new Promise<string>(done => { written = done; }));
    await p.asked[0].answer("before");
    await p.signal();
    await pass(5000);
    expect(p.asked).toHaveLength(1);
    // What the write itself wants to see is read.
    const look = p.reader.refresh();
    await rest();
    await p.asked[1].answer("during");
    expect(await look).toBe(true);
    void p.reader.refresh();
    await rest();
    let ended = false;
    void write.then(() => { ended = true; });
    written("done");
    await rest();
    await p.asked[2].answer("asked before the end");
    expect([p.drawn.at(-1),ended]).toEqual(["during",false]);
    await p.asked[3].answer("after");
    expect(await write).toBe("done");
    expect(p.drawn.at(-1)).toBe("after");
    const refused = p.reader.during(async () => { throw away(); });
    const heard = expect(refused).rejects.toBeInstanceOf(RequestError);
    await rest();
    await p.asked[4].answer("after");
    await heard;
});

it("ends with the panel, whatever was going on", async () => {
    const dispose = vi.fn(), p = panelOf({every:1000},{dispose});
    await p.show();
    const waiting = p.reader.refresh();
    await rest();
    p.panel.dispose();
    p.panel.dispose();
    expect(await waiting).toBe(false);
    expect([p.listeners.size,dispose.mock.calls.length]).toEqual([0,1]);
    await p.asked.at(-1)!.answer("late");
    p.panel.setVisible(true);
    await p.turn("b");
    await pass(5000);
    expect([p.asked.length,p.drawn]).toEqual([2,[undefined]]);
});

it("refuses a reader that no panel would stop", () => {
    const {reading,place} = panelOf();
    expect(() => reading.reader({of:() => 1,read:async () => 1,draw() { /* nothing */ },place:place as unknown as HTMLElement})).toThrow();
    expect(() => reading.panel({})).toThrow();
});

/** Every order of what can happen around a panel. The server has one number per project, which only grows. Without a choice
 *  ("") it answers for the first project, and the panel takes that as its choice while it draws. */
function world(): World {
    vi.clearAllTimers();
    const projects = ["a","b"], server: Record<string,number> = {a:1,b:1}, meant = (of: string) => of || "a";
    let visible = false, gone = false, writes: {of: string; end(): void}[] = [], least: Record<string,number> = {a:0,b:0}, shown: {of: string; n: number} | undefined;
    let lastFailed = false, signalled = true, broken = "";
    const open: {of: string; signal: AbortSignal; n?: number; done(value: number): void; refuse(error: unknown): void}[] = [];
    const place = new StandInElement("div");
    const listeners = new Set<(events: ServerEvent[], gap: boolean) => void>();
    let project = "a";
    const reading = createReading({open() { /* nothing */ },onEvents(_: string[], handle: () => void) {
        listeners.add(handle);
        return () => { listeners.delete(handle); };
    }} as unknown as App);
    const reader: Reader<{of: string; n: number}> = reading.reader<string,{of: string; n: number}>({of:() => project,events:["x"],every:5000,
        place:place as unknown as HTMLElement,
        async read(of,signal) {
            if (!visible) throw new Error("A hidden panel asked.");
            const n = await new Promise<number>((done,refuse) => { open.push({of,signal,done,refuse}); });
            return {of:meant(of),n};
        },
        draw(value) {
            // An error of a drawing is shown to the user, so it would not end the walk.
            if (value && !visible) broken ||= "A hidden panel drew.";
            if (value && shown && value.n < shown.n) broken ||= "An earlier answer replaced a later one.";
            shown = value;
            if (!value) return;
            project = value.of;
            if (reader.value() !== value) broken ||= "The answer is not known while it is drawn.";
        }});
    const panel = reading.panel({setVisible(next) { visible = next; }});
    const live = () => open.filter(r => !r.signal.aborted);
    const finish = (r: typeof open[number], ok: boolean) => {
        open.splice(open.indexOf(r),1);
        if (!r.signal.aborted) lastFailed = !ok;
        if (ok) r.done(r.n ?? server[meant(r.of)]); else r.refuse(away());
    };
    const signal = (gap = false) => { for (const l of listeners) l([{sequence:1,at:1,type:"x"}],gap); };
    const move = (next: string) => {
        if (next !== project) lastFailed = false;
        project = next;
        reading.moved();
    };
    const step = (name: string, run: () => unknown): Step => [name,run];
    return {
        refused:() => false,
        steps:[
            () => gone ? undefined : step(visible ? "hide" : "show",() => panel.setVisible(!visible)),
            (draw: Draw) => { const next = one(draw,[...projects,""])!; return step("turn to " + (next || "no choice"),() => move(next)); },
            (draw: Draw) => {
                const of = one(draw,projects)!, told = draw(4) > 0;
                return step(of + " changes" + (told ? "" : ", and the signal is lost for a while"),() => {
                    server[of]++;
                    if (told) signal(); else signalled = false;
                });
            },
            () => signalled ? undefined : step("the page tells about lost signals",() => { signalled = true; signal(true); }),
            (draw: Draw) => {
                const r = one(draw,open.filter(v => v.n === undefined));
                return r && step("the server answers for " + r.of,() => { r.n = server[meant(r.of)]; });
            },
            (draw: Draw) => { const r = one(draw,open); return r && step("an answer for " + r.of + " arrives",() => finish(r,true)); },
            (draw: Draw) => { const r = one(draw,open); return r && step("a reading of " + r.of + " fails",() => finish(r,false)); },
            (draw: Draw) => { const ms = one(draw,[50,200,5000])!; return step(ms + " ms pass",() => { vi.advanceTimersByTime(ms); }); },
            () => step("the user reads again",() => { void reader.refresh(); }),
            () => writes.length > 1 ? undefined : step("a write starts",() => {
                const of = meant(project);
                void reader.during(() => new Promise<void>(done => writes.push({of,end() { server[of]++; least[of] = server[of]; done(); }})));
            }),
            () => writes.length ? step("a write ends",() => writes.shift()!.end()) : undefined,
            () => step("everything comes to rest",async () => {
                while (writes.length) writes.shift()!.end();
                signalled = true;
                signal(true);
                for (let i = 0; i < 4; i++) {
                    vi.advanceTimersByTime(200);
                    await rest();
                    for (const r of [...open]) finish(r,true);
                    await rest();
                }
                if (visible && (shown?.of !== project || shown.n !== server[project])) throw new Error("The present state is not drawn.");
                if (visible && place.textContent) throw new Error("It still says: " + place.textContent);
            }),
            (draw: Draw) => draw(8) ? undefined : step("the page removes the panel",() => { gone = true; visible = false; panel.dispose(); }),
        ],
        check() {
            if (broken) throw new Error(broken);
            if (!visible && live().length) throw new Error("A hidden panel reads.");
            if (!visible && vi.getTimerCount()) throw new Error("A hidden panel waits for something.");
            if (gone && listeners.size) throw new Error("A removed panel listens.");
            if (gone) return;
            if (shown && shown.of !== project) throw new Error("Drawn for another project.");
            if (reader.value() !== undefined && reader.value()?.of !== project) throw new Error("The value is about another project.");
            if (live().length > 1) throw new Error("Two readings at a time.");
            if (visible && live().length === 0 && !shown && !lastFailed) throw new Error("Nothing is drawn and nobody reads.");
            const told = place.textContent.includes("다시 시도");
            if (told !== lastFailed) throw new Error(lastFailed ? "A failure is not shown." : "A failure is still shown.");
            // As soon as the reading after a write is done, its effect is on the screen.
            const writing = writes.some(w => w.of === project);
            if (visible && !writing && !live().length && !lastFailed && shown && shown.n < least[project]) throw new Error("The own write is not drawn.");
        },
    };
}
it("keeps its promises in every order of events",() => walk(world,planned(400)),60000);

it("omits a dead project-tool next step in createBoard and falls back to 다시 읽기", async () => {
    try {
        setNextPlace(panel => panel === "repositories",() => undefined);
        const p = panelOf();
        await p.show();
        await p.asked[0].fail(new RequestError("folder-missing","missing",undefined,{kind:"state",action:"projectList"}));
        expect(p.place.textContent).not.toContain("저장소 열기");
        expect(p.place.textContent).toContain("다시 읽기");
    } finally {
        setNextPlace(() => false,() => undefined);
    }
});
