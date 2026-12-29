import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { createNativeContainerExecPorts } from "../container/composition/container-exec.js";
import * as runtime from "../container-runtime.js";
import { preloadNativeRuntimeFixture } from "./helpers/native-runtime-fixture.js";
import { keepEndWord } from "../terminal/adapters/program-end.js";
import { endMark, endVariable } from "../terminal/domain/program-end.js";

const files = vi.hoisted(() => ({ fstatSync: vi.fn() }));
vi.mock("fs", async original => ({ ...await original<typeof import("fs")>(), ...files }));
vi.mock("node:fs", async original => ({ ...await original<typeof import("node:fs")>(), ...files }));

// The computer of the test needs no container engine.
preloadNativeRuntimeFixture(runtime);

type Ports = ReturnType<typeof createNativeContainerExecPorts>;
/** How the program of the container engine is started for a command of a person. */
async function started(input: "pipe" | "file" | "socket" | "null device" | "closed", interaction = { interactive: true, terminal: false }) {
    files.fstatSync.mockImplementation(() => {
        if (input === "closed") throw Object.assign(new Error("EBADF"), { code: "EBADF" });
        return { isFIFO: () => input === "pipe", isFile: () => input === "file", isSocket: () => input === "socket" };
    });
    const start = () => { const child = Object.assign(new EventEmitter(), { kill: vi.fn() }); queueMicrotask(() => child.emit("close", 0, null)); return child; };
    const runner = { spawn: vi.fn(start), spawnSync: vi.fn(() => ({ status: 0 })) };
    const ports = createNativeContainerExecPorts({ ensureDirectories: () => {}, ensureProjectTools: async () => {}, assetDirectory: "/fixture", trustedCliPath: "/fixture/ccc.js" });
    const prepared = { runtime: "docker", runner, prefix: ["exec"], target: "container", command: ["claude", "-p", "review"], terminalEnvironment: [], dispose() {} };
    expect(await ports.launchCommand(prepared as unknown as Parameters<Ports["launchCommand"]>[0], interaction)).toBe(0);
    const [args, options] = (interaction.interactive ? runner.spawn : runner.spawnSync).mock.calls[0] as unknown as [string[], { stdio: string }];
    expect(options.stdio).toBe("inherit");
    return args.slice(0, args.indexOf("-e"));
}

it.each(["pipe", "file", "socket"] as const)("hands input from a %s over to the command", async input => {
    expect(await started(input)).toEqual(["exec", "-i"]);
});

it.each(["null device", "closed"] as const)("waits for no input from a %s", async input => {
    // Windows cannot tell these from a pipe. The command gets the input there and finds its end at once.
    expect(await started(input)).toEqual(process.platform === "win32" ? ["exec", "-i"] : ["exec"]);
});

it("keeps the terminal of a person, and takes no input for a command of CCC itself", async () => {
    expect(await started("pipe", { interactive: true, terminal: true })).toEqual(["exec", "-it"]);
    expect(await started("pipe", { interactive: false, terminal: false })).toEqual(["exec"]);
});

it("tells the window at once that the program has ended, long before the container is stopped", async () => {
    vi.stubEnv(endVariable, "w");
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
        keepEndWord();
        await started("pipe");
        expect(write.mock.calls).toEqual([[endMark("w")]]);
    } finally { write.mockRestore(); vi.unstubAllEnvs(); }
});
