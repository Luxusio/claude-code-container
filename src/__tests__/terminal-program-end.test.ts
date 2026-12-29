// The program in the container has ended and CCC still stops the container: from then on the keyboard belongs to the shell of the user.
import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { keepEndWord, tellProgramEnd } from "../terminal/adapters/program-end.js";
import { inWindow } from "../terminal/adapters/window.js";
import type { Outcome, Window } from "../terminal/application/attached.js";
import { endFinder, endMark, endVariable } from "../terminal/domain/program-end.js";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it("finds the mark wherever the output is cut, and shows nothing of it", () => {
    const whole = "bye\x1b[0m\r\n" + endMark("w") + "stopping";
    for (let at = 0; at <= whole.length; at++) {
        const find = endFinder("w"), parts = [find(whole.slice(0,at)),find(whole.slice(at))];
        expect(parts.map(p => p.text).join(""),String(at)).toBe("bye\x1b[0m\r\nstopping");
        expect(parts.filter(p => p.ended),String(at)).toHaveLength(1);
    }
});

it("takes nothing else for the mark", () => {
    const find = endFinder("w"), output = [endMark("other"),"\x1b]7502;","x",endMark(""),"\x1b","[31mred"];
    const parts = output.map(find);
    expect(parts.map(p => p.text).join("")).toBe(output.join(""));
    expect(parts.some(p => p.ended)).toBe(false);
});

it("keeps the word from everything that is started, and says it once", () => {
    vi.stubEnv(endVariable,"w");
    const write = vi.spyOn(process.stdout,"write").mockReturnValue(true);
    keepEndWord();
    expect(process.env).not.toHaveProperty(endVariable);
    tellProgramEnd();
    tellProgramEnd();
    expect(write.mock.calls).toEqual([[endMark("w")]]);
    keepEndWord();
    tellProgramEnd();
    expect(write).toHaveBeenCalledTimes(1);
});

function setup() {
    const stdin = Object.assign(new EventEmitter(),{setRawMode:vi.fn(),resume:vi.fn(),pause:vi.fn()});
    const stdout = Object.assign(new EventEmitter(),{write:vi.fn(() => true),columns:80,rows:24});
    vi.spyOn(process,"stdin","get").mockReturnValue(stdin as unknown as typeof process.stdin);
    vi.spyOn(process,"stdout","get").mockReturnValue(stdout as unknown as typeof process.stdout);
    let view!: Window, end!: (outcome: Outcome) => void;
    const followed = {type:vi.fn(),resized:vi.fn(),leave:vi.fn(() => { end({kind:"left"}); }),outcome:new Promise<Outcome>(done => { end = done; })};
    const endings = {closed:vi.fn(async () => undefined),told:vi.fn(async () => undefined)};
    const before = process.listeners("SIGINT"), outcome = inWindow(window => { view = window; return followed; },() => endings,"w");
    const interrupt = process.listeners("SIGINT").find(listener => !before.includes(listener))!;
    return {stdin,stdout,view,followed,endings,outcome,end,interrupt:() => { interrupt("SIGINT"); }};
}

it("leaves the keyboard alone once the program has ended, and goes on showing the output", async () => {
    const {stdin,stdout,view,followed,outcome,end} = setup();
    stdin.emit("data",Buffer.from("a"));
    await view.write("a");
    expect(stdin.setRawMode.mock.calls).toEqual([[true]]);
    await view.write("exit\r\n" + endMark("w") + "stopping");
    expect(stdin.setRawMode).toHaveBeenLastCalledWith(false);
    expect(stdin.pause).toHaveBeenCalled();
    expect(stdin.listenerCount("data")).toBe(0);
    expect(followed.type.mock.calls).toEqual([["a"]]);
    expect(stdout.write).toHaveBeenLastCalledWith("exit\r\nstopping");
    end({kind:"ended",code:3});
    expect(await outcome).toEqual({kind:"ended",code:3});
});

it("ends the session on a signal only while its program runs", async () => {
    const running = setup();
    running.interrupt();
    expect(await running.outcome).toEqual({kind:"left",signal:2});
    expect(running.endings.told).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
    const over = setup();
    await over.view.write(endMark("w"));
    over.interrupt();
    expect(await over.outcome).toEqual({kind:"left",signal:2});
    // The container is being stopped there. To end that would leave it half stopped.
    expect(over.endings.told).not.toHaveBeenCalled();
});
