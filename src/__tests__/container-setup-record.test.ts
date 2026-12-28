import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { observeContainerSetup } from "../container/adapters/setup-record.js";

const engine = vi.hoisted(() => ({ run: vi.fn(), home: "" }));
vi.mock("../container-runtime.js", async original => ({ ...await original<typeof import("../container-runtime.js")>(), runtimeSpawnSync: engine.run }));
vi.mock("../home-layout.js", async original => ({ ...await original<typeof import("../home-layout.js")>(), locksDir: () => `${engine.home}/run/locks` }));

const id = "a".repeat(64);
const container = (target: string, started: string) => engine.run.mockReturnValue({ status: 0, stdout: `/ccc-repo-aabbcc112233\t${target}\t"${started}"\n`, stderr: "" });
beforeEach(() => { engine.home = mkdtempSync(join(tmpdir(), "ccc-setup-")); container(id, "2026-01-01T00:00:00Z"); });
afterEach(() => { rmSync(engine.home, { recursive: true, force: true }); });

it("counts the setup of a container as done only after it was finished", () => {
    // The first session was stopped in the middle: it never called finish.
    expect(observeContainerSetup(id).state).toBe("unknown");
    const second = observeContainerSetup(id);
    expect(second.state).toBe("unknown");
    second.finish(id);
    expect(observeContainerSetup(id).state).toBe("complete");
});

it("tells a setup that was stopped in the middle from one that nobody wrote down", () => {
    observeContainerSetup(id).begin();
    expect(observeContainerSetup(id).state).toBe("begun");
    container(id, "2026-01-02T00:00:00Z");
    expect(observeContainerSetup(id).state).toBe("unknown");
});

it("leaves a setup with a failed step due, but no longer counts it as stopped in the middle", () => {
    const setup = observeContainerSetup(id);
    setup.begin();
    setup.postpone(id);
    expect(observeContainerSetup(id).state).toBe("unknown");
    setup.begin();
    container(id, "2026-01-02T00:00:00Z");
    setup.postpone(id);
    container(id, "2026-01-01T00:00:00Z");
    expect(observeContainerSetup(id).state).toBe("begun");
});

it("sets up again after another start or for a container that took the place", () => {
    observeContainerSetup(id).finish(id);
    container(id, "2026-01-02T00:00:00Z");
    expect(observeContainerSetup(id).state).toBe("unknown");
    observeContainerSetup(id).finish(id);
    container("b".repeat(64), "2026-01-02T00:00:00Z");
    expect(observeContainerSetup("b".repeat(64)).state).toBe("unknown");
});

it("does not write down a setup whose container was started again meanwhile", () => {
    const setup = observeContainerSetup(id);
    container(id, "2026-01-02T00:00:00Z");
    setup.finish(id);
    expect(observeContainerSetup(id).state).toBe("unknown");
});

it("sets up again, and writes nothing, when the engine does not answer", () => {
    engine.run.mockReturnValue({ status: 1, stdout: "", stderr: "gone" });
    const setup = observeContainerSetup(id);
    expect(setup.state).toBe("unknown");
    setup.finish(id);
    expect(existsSync(join(engine.home, "run"))).toBe(false);
});
