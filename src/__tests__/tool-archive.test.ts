import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const spawnMock = vi.hoisted(() => vi.fn());
const startOfMock = vi.hoisted(() => vi.fn(async () => ({file:"codex",args:[]})));

vi.mock("node:child_process",() => ({spawn:spawnMock}));
vi.mock("../tool/adapters/local.js",() => ({startOf:startOfMock}));

import { archiveInTool } from "../server/adapters/tool-archive.js";

beforeEach(() => {
    vi.useFakeTimers({toFake:["setTimeout","clearTimeout"]});
    spawnMock.mockReset();
    startOfMock.mockClear();
});
afterEach(() => {
    vi.useRealTimers();
});

it("clears the 60s timeout timer when child spawn emits error without close", async () => {
    const child = Object.assign(new EventEmitter(),{kill:vi.fn()}) as unknown as ChildProcess & {kill: ReturnType<typeof vi.fn>};
    spawnMock.mockImplementationOnce(() => {
        queueMicrotask(() => { child.emit("error",Object.assign(new Error("spawn ENOENT"),{code:"ENOENT"})); });
        return child;
    });
    await expect(archiveInTool({runtime:"codex",id:"abc",archived:true,cwd:process.cwd()})).rejects.toThrow("spawn ENOENT");
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(65000);
    expect(child.kill).not.toHaveBeenCalled();
});
