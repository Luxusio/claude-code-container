import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { containerEngineFailureHint } from "../container-runtime.js";
import { formatContainerStartupError } from "../container-restart-guidance.js";
import { ContainerEngineUnavailableError } from "../runtime/domain/container-runtime.js";

const down = {status:1,stderr:"error during connect: this error may indicate that the docker daemon is not running"}, fine = {status:0,stderr:""};
let readFromEngine: typeof import("../runtime/adapters/engine-wait.js").readFromEngine, waitForEngineAtMost: typeof import("../runtime/adapters/engine-wait.js").waitForEngineAtMost, engineAnswered: typeof import("../runtime/adapters/engine-wait.js").engineAnswered;
const told = vi.spyOn(console,"error").mockImplementation(() => undefined), sleep = vi.fn();
beforeEach(async () => { vi.resetModules(); ({readFromEngine,waitForEngineAtMost,engineAnswered} = await import("../runtime/adapters/engine-wait.js")); });
afterEach(() => { vi.clearAllMocks(); });

it("goes on when the engine answers again, and says once that it waits", () => {
    const read = vi.fn().mockReturnValueOnce(down).mockReturnValueOnce(down).mockReturnValue(fine);
    expect(readFromEngine(read,sleep)).toBe(fine);
    expect([read.mock.calls.length,sleep.mock.calls.length,told.mock.calls.length]).toEqual([3,2,1]);
});

it("gives up after ten seconds in all, also when it is asked again", () => {
    const read = vi.fn(() => down);
    expect(readFromEngine(read,sleep)).toBe(down);
    expect(sleep.mock.calls.reduce((all,[ms]) => all + (ms as number),0)).toBe(10_000);
    sleep.mockClear();
    expect(readFromEngine(read,sleep)).toBe(down);
    expect(sleep).not.toHaveBeenCalled();
});

it("waits only as long as it was told to", () => {
    waitForEngineAtMost(2000);
    expect(readFromEngine(() => down,sleep)).toBe(down);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1000,1000]);
});

it("does not wait for an engine that said just now that it is off, but does once it runs again", () => {
    engineAnswered(false);
    expect(readFromEngine(() => down,sleep)).toBe(down);
    expect([sleep.mock.calls.length,told.mock.calls.length]).toEqual([0,0]);
    engineAnswered(true);
    readFromEngine(() => down,sleep);
    expect(sleep).toHaveBeenCalledTimes(10);
});

it("does not repeat what the engine answered", () => {
    const missing = {status:1,stderr:"Error: No such container: x"}, read = vi.fn(() => missing);
    expect(readFromEngine(read,sleep)).toBe(missing);
    expect(read).toHaveBeenCalledOnce();
});

it("tells the user in plain words what to do, without a stack, also inside of another error", () => {
    const reason = containerEngineFailureHint(down.stderr)!, wrapped = new Error("Container setup failed: " + reason,{cause:new ContainerEngineUnavailableError(reason)});
    const text = formatContainerStartupError(wrapped);
    expect(text).toBe("[ccc] " + reason);
    expect(text).toMatch(/run the same command again/);
    expect(formatContainerStartupError(wrapped,true)).toBe(wrapped);
});
