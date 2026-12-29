import { afterEach, expect, it, vi } from "vitest";
import { replace, stop } from "../environment/composition/container-jobs.js";
import { temporaryHome } from "./helpers/terminal-owner.js";
import { rmSync } from "node:fs";

// Stopping and replacing, with stand-ins for Docker and for the lifecycle behind them.
const native = vi.hoisted(() => ({state:"running",change:vi.fn(),tried:vi.fn()}));
vi.mock("../environment/adapters/container.js",async original => ({...await original<object>(),
    observeContainer:() => ({state:native.state,claims:[]})}));
vi.mock("../container/application/container-exec.js",async original => ({...await original<object>(),assertNewContainerCanStart:native.tried}));
// The machine that runs this may have no Docker at all.
vi.mock("../container-runtime.js",async original => ({...await original<object>(),getRuntimeInvocation:() => ({}),
    runWithNativeRuntimeInvocation:(_: unknown,work: () => unknown) => work()}));
vi.mock("../device-lab-cleanup.js",() => ({cleanupOwnerDevices:() => ({results:[]})}));
vi.mock("../container/composition/container-destructive-lifecycle.js",() => ({
    createNativeContainerDestructiveLifecycle:(ports: {cleanupDevices(path: string, timeout: number): object}) => {
        const change = () => { native.change(() => ports.cleanupDevices("/app",1)); };
        return {stop:change,remove:change};
    }}));

const home = temporaryHome();
vi.stubEnv("HOME",home);
afterEach(() => { vi.useRealTimers(); native.change.mockReset(); native.state = "running"; });
const job = (action: "stop" | "replace") => ({id:"1",action,root:"/app",profile:"work",container:"ccc-app",accepted:[]});
const reason = new Error("Another operation holds the lock of this folder.");

it.each(["stop","replace"] as const)("tells at once why a %s was refused before Docker was asked",async action => {
    vi.useFakeTimers();
    native.change.mockImplementation(() => { throw reason; });
    const result = action === "stop" ? stop(job(action),() => {}) : replace(job(action),() => {},() => {});
    await expect(result).rejects.toBe(reason);
    expect(vi.getTimerCount()).toBe(0);
});

it("removes nothing when a new container could not start",async () => {
    native.tried.mockRejectedValueOnce(reason);
    await expect(replace(job("replace"),() => {},() => {})).rejects.toBe(reason);
    expect(native.tried).toHaveBeenCalledWith("/app","work",expect.anything());
    expect(native.change).not.toHaveBeenCalled();
});

it("lets the container decide when Docker was asked and its answer is missing",async () => {
    native.change.mockImplementation((ask: () => void) => { ask(); native.state = "stopped"; throw new Error("timeout"); });
    await expect(stop(job("stop"),() => {})).resolves.toBeUndefined();
});
process.once("exit",() => rmSync(home,{recursive:true,force:true}));
