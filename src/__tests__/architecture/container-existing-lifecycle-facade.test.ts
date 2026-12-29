import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContainerFitness } from "../../container/domain/container-fitness.js";
import { ContainerEngineUnavailableError } from "../../runtime/domain/container-runtime.js";
import { createNativeContainerExistingLifecycle } from "../../container/composition/container-existing-lifecycle.js";

const native = vi.hoisted(() => ({ spawn: vi.fn(), runtime: vi.fn() }));
const hint = vi.hoisted(() => vi.fn((_said: string): string | undefined => undefined));
vi.mock("child_process", async original => ({
    ...await original<typeof import("node:child_process")>(), spawnSync: native.spawn,
}));
vi.mock("../../container-runtime.js", async () => {
    const { validateNativeRuntimeInvocation } = await import("../../runtime/adapters/container-runtime-invocation.js");
    const { NATIVE_RUNTIME_SELECTOR_KEYS } = await import("../../runtime/ports/container-runtime-invocation.js");
    const invocation = validateNativeRuntimeInvocation({
        version: 1, runtime: "podman", executable: "/fixture/runtime/podman",
        transport: { kind: "podman-local", graphRoot: "/fixture/storage", runRoot: "/fixture/run",
            storageDriver: "overlay", storageOptions: [], transientStore: false },
        selectors: Object.fromEntries(NATIVE_RUNTIME_SELECTOR_KEYS.map(key => [key, null])),
    });
    // This unit owner supplies the process leaf explicitly; emitted integration owns native routing.
    const runner = () => { const capturedCli = "podman"; return { invocation,
        spawnSync: (args: readonly string[], options?: import("child_process").SpawnSyncOptions) =>
            // The question before a removal: none of these containers has work of a session.
            args[0] === "diff" ? { status: 0, stdout: "" } : native.spawn(capturedCli, args, options),
    }; };
    return { runtimeCli: native.runtime, containerEngineFailureHint: hint, getRuntimeInvocation: () => invocation, bindNativeRuntimeInvocation: runner,
        runtimeSpawnSync: (args: readonly string[], options?: import("child_process").SpawnSyncOptions) => runner().spawnSync(args, options),
        runWithNativeRuntimeInvocation: <T>(_invocation: unknown, operation: () => T): T => operation() };
});

const id = "a".repeat(64);
const use: ContainerFitness = { kind: "use", running: true };
const anew: ContainerFitness = { kind: "anew", because: "access", reason: "it may do everything" };
type Ports = Parameters<typeof createNativeContainerExistingLifecycle>[0];
type Context = Parameters<typeof createNativeContainerExistingLifecycle>[1];

function fixture(running: boolean, fitness: ContainerFitness = use, context: Partial<Context> = {}) {
    const state = { running, order: [] as string[] };
    const identity = () => ({ containerId: id, running: state.running });
    const step = (name: string) => () => { state.order.push(name); };
    const ports: Ports = {
        listContainer: () => ({ known: true, containerId: id }), identity, managedIdentity: identity,
        assertSources: () => undefined, fitness: () => fitness.kind === "use" ? { ...fitness, running: state.running } : fitness,
        synchronize: () => { state.order.push("synchronize"); }, finish: () => { state.order.push("finish"); },
    };
    const engine = (answer: (command: string) => object = () => ({ status: 0 })) => native.spawn.mockImplementation((_cli: string, [command]: string[]) => {
        // Whether a new one could start changes nothing.
        if (command === "run") return { status: 0 };
        state.order.push(command);
        const result = answer(command) as { status?: number; error?: Error };
        if (result.status === 0 && !result.error) state.running = command === "start" ? true : command === "stop" ? false : state.running;
        return result;
    });
    engine();
    const lifecycle = createNativeContainerExistingLifecycle(ports, { tryNewOne: (run: (args: readonly string[], answered: () => void) => void) => { run(["run", "--rm", "new"], step("answered")); }, projectPath: "/fixture/project", profile: "work",
        beforeStart: step("before start"), beforeStop: step("before stop"), beforeRemove: step("before removal"), ...context });
    const run = (allowed = true) => lifecycle.run({ containerName: "name", debug: true, replacementGuard: change => { if (allowed) change(); return allowed; },
        assertReplacementApproved: () => {}, ...(running ? { initiallyRunningContainerId: id } : {}) });
    return { state, engine, run };
}
const quiet = { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], killSignal: "SIGKILL" };

describe("the container of a project, with the commands of the engine", () => {
    beforeEach(() => {
        vi.resetAllMocks();
        native.runtime.mockReturnValue("docker");
        vi.spyOn(console, "error").mockImplementation(() => {});
    });
    afterEach(() => { vi.restoreAllMocks(); });

    it("joins a running one without any command", () => {
        const f = fixture(true);
        expect(f.run()).toEqual({ kind: "joined", containerId: id });
        expect(f.state.order).toEqual(["synchronize", "finish"]);
        expect(native.runtime).not.toHaveBeenCalled();
    });

    it("starts a stopped one, with what the engine complains about beside the messages of CCC", () => {
        const f = fixture(false, use, { afterStart: started => { expect(started).toBe(id); return undefined; } });
        f.run();
        expect(f.state.order).toEqual(["before start", "start", "synchronize", "finish"]);
        expect(native.spawn).toHaveBeenCalledExactlyOnceWith("podman", ["start", id], { stdio: ["ignore", "ignore", 2], timeout: 30_000, killSignal: "SIGKILL" });
    });

    it("stops and removes for a new one without force, each after what CCC keeps of it", () => {
        const f = fixture(true, anew);
        expect(f.run()).toEqual({ kind: "continue-to-create" });
        expect(f.state.order).toEqual(["answered", "before stop", "stop", "before removal", "rm"]);
        expect(native.spawn.mock.calls.map(call => call.slice(1))).toEqual([
            [["run", "--rm", "new"], { stdio: ["ignore", "ignore", "pipe"], timeout: 600_000, killSignal: "SIGKILL" }],
            [["stop", id], { ...quiet, timeout: 30_000 }], [["rm", id], { ...quiet, timeout: 120_000 }]]);
        expect(console.error).toHaveBeenCalledWith("Recreating container (it may do everything)...");
    });

    it.each([{ status: null }, { status: null, error: Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }) }])("removes nothing when nobody knows whether it started: %j", answer => {
        const f = fixture(false);
        f.engine(() => answer);
        expect(() => f.run()).toThrow("The engine did not say whether the stopped container started. It was left as it is.");
        expect(f.state.order).toEqual(["before start", "start"]);
    });

    it("asks for the engine's words when it refuses to start it, and offers a new one", () => {
        const f = fixture(false);
        f.engine(command => command === "start" ? { status: 1, stderr: "no such path\n" } : { status: 0 });
        expect(f.run()).toEqual({ kind: "continue-to-create" });
        expect(native.spawn.mock.calls[1]).toEqual(["podman", ["start", id], { stdio: ["ignore", "ignore", "pipe"], timeout: 30_000, killSignal: "SIGKILL" }]);
        expect(console.error).toHaveBeenCalledWith("Recreating container (the engine cannot start it: no such path)...");
    });

    it("offers no new one for an engine that is down, and one for a container that ends at once", () => {
        hint.mockReturnValue("The engine is not running.");
        let f = fixture(false);
        f.engine(() => ({ status: 1, stderr: "cannot connect" }));
        expect(() => f.run()).toThrow(ContainerEngineUnavailableError);
        expect(f.state.order).not.toContain("rm");
        hint.mockReturnValue(undefined);
        f = fixture(false, use, { afterStart: () => { f.state.running = false; return "it ended again at once"; } });
        expect(() => f.run()).not.toThrow();
        expect(console.error).toHaveBeenCalledWith("Recreating container (the engine cannot start it: it ended again at once)...");
    });

    it.each(["stop", "rm"])("goes no further when the engine refuses to %s it", refused => {
        for (const answer of [{ status: 1, stderr: "denied" }, { status: null }, { status: 0, error: new Error("denied") }]) {
            const f = fixture(true, anew);
            f.engine(command => command === refused ? answer : { status: 0 });
            expect(() => f.run()).toThrow(refused === "stop" ? "could not be stopped. It was left as it is." : "could not be removed");
            expect(f.state.order.at(-1)).toBe(refused);
        }
    });

    it.each(["beforeStart", "beforeStop", "beforeRemove"] as const)("runs no command when %s fails", name => {
        const failure = new Error("not kept"), fail = () => { throw failure; };
        const f = fixture(name === "beforeStop", name === "beforeStart" ? use : anew, { [name]: fail });
        expect(() => f.run()).toThrow(failure);
        expect(f.state.order.filter(step => step !== "answered")).toEqual([]);
    });

    it("keeps the old one when the engine refuses the trial of a new one, with its words and what to do", () => {
        for (const [answer, says, answered] of [
            [{ status: 125, stderr: "Mounts denied: /w\nRun 'docker run --help' for more information" }, /Mounts denied: \/w\n.*left as they are\. Put right what is named above/s, true],
            [{ status: 127, stderr: "exec: \"docker-init\": not found" }, /Install catatonit, then try again/, true],
            [{ status: null, error: new Error("timed out") }, /cannot go on \(it may do everything\), and podman cannot start a new one either\. .*Restart podman/, false],
            // Ctrl+C: while it was made, and before anything was started.
            [{ status: null, pid: 7, error: Object.assign(new Error("stopped"), { code: "ECANCELED" }) }, /^Stopped\. .*run the same command again/, false],
            [{ status: null, pid: 0, error: Object.assign(new Error("stopped"), { code: "ECANCELED" }) }, /^Stopped\. /, true],
        ] as const) {
            const f = fixture(true, anew);
            native.spawn.mockImplementation((_cli: string, [command]: string[]) => { expect(command).toBe("run"); return answer; });
            expect(() => f.run()).toThrow(says);
            expect(f.state.order).toEqual(answered ? ["answered"] : []);
        }
    });

    it("says how to go on when it can be neither used nor changed", () => {
        expect(() => fixture(true, anew).run(false)).toThrow(expect.objectContaining({ name: "ContainerRestartRequiredError", remedy: "anew" }));
        expect(() => fixture(true, { kind: "restart", reason: "another folder is there" }).run(false)).toThrow(expect.objectContaining({ remedy: "restart" }));
        expect(() => fixture(false, anew).run(false)).toThrow(/another CCC session may still need it.*Close the other CCC sessions/);
        expect(() => fixture(true, { kind: "leave", reason: "the engine said nothing" }).run()).toThrow(/left as it is, because the engine said nothing\..*podman cp a{12}:.*ccc rm.*podman rm -f a{12}/);
    });
});
