import { describe, expect, it, vi } from "vitest";
import { createLiveControl } from "../../packages/device-lab/providers/application/live-control.mjs";
import { encodeLiveEvent, encodeLiveFrame, readLiveLines, readLiveMessages } from "../../packages/device-lab/providers/contracts/live-wire.mjs";
import { readLiveRequest, type LiveInput } from "../../packages/device-lab/providers/domain/live-control.mjs";
import type { LiveEvent, LiveFrame, LiveSignals, LiveSource } from "../../packages/device-lab/providers/ports/live-control.mjs";

const picture: LiveFrame = { x: 0, y: 0, width: 100, height: 80, screen: { width: 100, height: 80 }, mime: "image/png", data: new Uint8Array([1, 2, 3]) };
const settle = () => new Promise(done => setTimeout(done, 5));

async function open(changes: Partial<LiveSource> = {}) {
    const inputs: LiveInput[] = [], events: LiveEvent[] = [], frames: number[] = [];
    let signals!: LiveSignals;
    const source: LiveSource = {
        kind: "test",
        async start(given) { signals = given; return { width: 100, height: 80 }; },
        capture: vi.fn(async () => picture),
        async input(input) { inputs.push(input); },
        stop: vi.fn(async () => undefined),
        ...changes,
    };
    const control = createLiveControl(source, { event: event => events.push(event), frame: number => frames.push(number) });
    await control.start();
    await settle();
    return { control, source, inputs, events, frames, signals };
}

describe("live control", () => {
    it("announces the screen and sends the first picture", async () => {
        const { events, frames } = await open();
        expect(events).toEqual([{ type: "ready", kind: "test", width: 100, height: 80, resize: false, inspect: false }]);
        expect(frames).toEqual([1]);
    });

    it("holds back pictures until the viewer has shown the earlier ones", async () => {
        const { control, signals, frames, source } = await open();
        for (let index = 0; index < 5; index++) { signals.changed(); await settle(); }
        expect(frames).toEqual([1, 2]);
        expect(source.capture).toHaveBeenCalledTimes(2);
        control.receive({ type: "shown", frame: 1 });
        await settle();
        expect(frames).toEqual([1, 2, 3]);
        control.receive({ type: "shown", frame: 99 });
        signals.changed();
        await settle();
        expect(frames).toEqual([1, 2, 3]);
    });

    it("keeps the order of input and joins only moves that follow each other", async () => {
        let go = () => {};
        const inputs: LiveInput[] = [];
        const { control } = await open({ async input(input) { inputs.push(input); if (inputs.length === 1) await new Promise<void>(done => { go = done; }); } });
        control.receive({ type: "press", x: 1, y: 1, button: "left" });
        for (const x of [2, 3, 4]) control.receive({ type: "move", x, y: 1 });
        control.receive({ type: "release", x: 4, y: 1, button: "left" });
        control.receive({ type: "move", x: 9, y: 9 });
        go();
        await settle();
        expect(inputs).toEqual([
            { type: "press", x: 1, y: 1, button: "left" }, { type: "move", x: 4, y: 1 },
            { type: "release", x: 4, y: 1, button: "left" }, { type: "move", x: 9, y: 9 },
        ]);
    });

    it("lets go of everything that is held when the viewer leaves", async () => {
        const { control, inputs, events, source } = await open();
        control.receive({ type: "key", down: true, key: "Shift" });
        control.receive({ type: "press", x: 5, y: 5, button: "left" });
        control.receive({ type: "move", x: 20, y: 6 });
        await settle();
        await control.stop("viewer-left");
        expect(inputs.slice(3)).toEqual([{ type: "key", down: false, key: "Shift" }, { type: "release", x: 20, y: 6, button: "left" }]);
        expect(source.stop).toHaveBeenCalledOnce();
        expect(events.at(-1)).toEqual({ type: "ended", reason: "viewer-left" });
    });

    it("still tries to let go after a press that failed", async () => {
        const inputs: LiveInput[] = [];
        const { control, events } = await open({ async input(input) { inputs.push(input); if (input.type === "press") throw new Error("lost"); } });
        control.receive({ type: "press", x: 5, y: 5, button: "left" });
        await settle();
        expect(events.at(-1)).toEqual({ type: "refused", reason: "failed", request: "press" });
        await control.stop("viewer-left");
        expect(inputs.at(-1)).toEqual({ type: "release", x: 5, y: 5, button: "left" });
    });

    it("refuses a press outside the screen but ends a drag at its edge", async () => {
        const { control, inputs, events } = await open();
        control.receive({ type: "press", x: 100, y: 5, button: "left" });
        control.receive({ type: "press", x: 5, y: 5, button: "left" });
        control.receive({ type: "release", x: 500, y: 5, button: "left" });
        await settle();
        expect(events.at(-1)).toEqual({ type: "refused", reason: "outside", request: "press" });
        expect(inputs).toEqual([{ type: "press", x: 5, y: 5, button: "left" }, { type: "release", x: 99, y: 5, button: "left" }]);
    });

    it("never refuses to let go, also when too many requests wait", async () => {
        const inputs: LiveInput[] = [];
        let go = () => {};
        const { control, events } = await open({ async input(input) { inputs.push(input); if (inputs.length === 1) await new Promise<void>(done => { go = done; }); } });
        control.receive({ type: "press", x: 1, y: 1, button: "left" });
        for (let index = 0; index < 300; index++) control.receive({ type: "text", text: "a" });
        control.receive({ type: "release", x: 1, y: 1, button: "left" });
        expect(events.filter(event => event.type === "refused" && event.reason === "busy").length).toBeGreaterThan(0);
        go();
        await settle();
        expect(inputs.at(-1)).toEqual({ type: "release", x: 1, y: 1, button: "left" });
    });

    it("says what a source cannot do", async () => {
        const { control, events } = await open();
        control.receive({ type: "resize", width: 10, height: 10 });
        control.receive({ type: "inspect", id: 1, x: 1, y: 1 });
        control.receive("anything");
        await settle();
        expect(events.slice(1)).toEqual([
            { type: "refused", reason: "unsupported", request: "resize" },
            { type: "refused", reason: "invalid", request: "" },
            { type: "refused", reason: "unsupported", request: "inspect" },
        ]);
    });

    it("passes a question of the app on, and its answer", async () => {
        const answer = vi.fn(async () => undefined);
        const { control, events, signals } = await open({ answer });
        signals.asks({ kind: "confirm", message: "Delete?", value: "" });
        control.receive({ type: "answer", accept: false, text: "" });
        await settle();
        expect(events.at(-1)).toEqual({ type: "question", question: { kind: "confirm", message: "Delete?", value: "" } });
        expect(answer).toHaveBeenCalledWith(false, "");
    });

    it("ends once when a picture cannot be taken", async () => {
        const { events, source } = await open({ capture: async () => { throw new Error("gone"); } });
        expect(events.filter(event => event.type === "ended")).toEqual([{ type: "ended", reason: "capture-failed" }]);
        expect(source.stop).toHaveBeenCalledOnce();
    });
});

describe("live requests", () => {
    it.each([
        null, [], {}, { type: "toString" }, { type: "move", x: 1 }, { type: "move", x: 1.5, y: 1 }, { type: "move", x: -1, y: 1 },
        { type: "move", x: 1, y: 1, more: 1 }, { type: "press", x: 1, y: 1, button: "side" }, { type: "wheel", x: 1, y: 1, dx: 0, dy: 51 },
        { type: "text", text: "" }, { type: "text", text: "a".repeat(4097) }, { type: "key", key: "a", down: 1 }, { type: "resize", width: 0, height: 5 },
    ])("refuses %j", value => expect(readLiveRequest(value)).toBeNull());
});

describe("live wire", () => {
    it("reads events and pictures however the stream is cut", () => {
        const all = Buffer.concat([encodeLiveEvent({ type: "ended", reason: "한글" }), encodeLiveFrame(7, picture), encodeLiveEvent({ type: "spot", id: 1, spot: null })]);
        for (const size of [1, 3, 7, all.length]) {
            const seen: unknown[] = [], read = readLiveMessages(message => seen.push(message));
            for (let at = 0; at < all.length; at += size) read(all.subarray(at, at + size));
            expect(seen).toEqual([
                { event: { type: "ended", reason: "한글" } },
                { frame: { frame: 7, x: 0, y: 0, width: 100, height: 80, screen: { width: 100, height: 80 }, mime: "image/png", data: Buffer.from([1, 2, 3]) } },
                { event: { type: "spot", id: 1, spot: null } },
            ]);
        }
    });

    it("refuses a stream that is something else", () => {
        // An event is refused by its length alone, before the rest of it arrives.
        const head = Buffer.from([0, 0, 32, 0, 1]), large = encodeLiveFrame(1, { ...picture, data: new Uint8Array(2 * 1024 * 1024) }), seen = vi.fn();
        expect(() => readLiveMessages(seen)(head)).toThrow("live-wire-invalid");
        readLiveMessages(seen)(large);
        expect(seen).toHaveBeenCalledTimes(1);
        expect(() => readLiveMessages(() => undefined)(Buffer.from("Error: no such container\n"))).toThrow("live-wire-invalid");
        expect(() => readLiveLines(() => undefined)(Buffer.alloc(70_000, 97))).toThrow("live-wire-invalid");
    });

    it("reads one request per line, also with letters cut in half", () => {
        const seen: unknown[] = [], read = readLiveLines(request => seen.push(request)), line = Buffer.from('{"text":"안녕"}\nnope\n');
        for (const byte of line) read(Buffer.from([byte]));
        expect(seen).toEqual([{ text: "안녕" }, undefined]);
    });
});
