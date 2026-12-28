import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { spawn, spawnSync } from "child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { fileURLToPath, pathToFileURL } from "url";

const state = vi.hoisted(() => ({ home: "", files: [] as string[] }));
vi.mock("os", async original => ({ ...await original<typeof import("os")>(), homedir: () => state.home }));
vi.mock("@ccc/device-lab/device-lab-shared-state.js", async original => {
    const actual = await original<typeof import("@ccc/device-lab/device-lab-shared-state.js")>();
    return { ...actual, withSharedMutationLock: (file: string, operation: () => unknown, options: object) => {
        state.files.push(file);
        // The real lock. Only the wait is short, so that a lock that stays fails the test instead of holding it up.
        return actual.withSharedMutationLock(file, operation, { ...options, waitMs: 2000 });
    } };
});
vi.mock("../container-runtime.js", async original => ({
    ...await original<typeof import("../container-runtime.js")>(),
    getRuntimeInvocation: () => ({}),
    runWithNativeRuntimeInvocation: (_invocation: unknown, operation: () => unknown) => operation(),
}));
vi.mock("../container/application/identity-image.js", async original => ({
    ...await original<object>(),
    prepareIdentityImage: (_base: string, _identity: unknown, ports: { withIdentityLock(key: string, operation: () => string): string }) => ports.withIdentityLock("fixture", () => "ran"),
}));

import { sessionLockLiveness } from "../session-lock-liveness.js";
import { withCodexConfigLock } from "../codex-config-lock.js";
import { ensureIdentityImage, type ContainerIdentity } from "../container-identity.js";
import { withContainerLifecycleLock, withProjectFamilyLifecycleLock } from "../session/composition/host-session.js";
import { withLifecycleLock } from "../session/composition/session-ownership-native.js";

const locks = pathToFileURL(fileURLToPath(new URL("../../packages/device-lab/providers/state/shared-mutation-lock.mjs", import.meta.url))).href;

beforeEach(() => { vi.stubEnv("container", ""); state.home = mkdtempSync(join(tmpdir(), "ccc-killed-holder-")); state.files.length = 0; });
afterEach(() => { vi.unstubAllEnvs(); rmSync(state.home, { recursive: true, force: true }); });

it.each<[string, () => string]>([
    ["the Codex configuration", () => withCodexConfigLock(() => "ran")],
    ["the image of a user", () => ensureIdentityImage("sha256:fixture", { uid: 1000, gid: 1000 } as ContainerIdentity)],
    ["a container", () => withContainerLifecycleLock("ccc-project", () => "ran")],
    ["the containers of a project", () => withProjectFamilyLifecycleLock("project", () => "ran")],
    ["the sessions of a container", () => withLifecycleLock("ccc-project", () => "ran")],
])("goes on at once with %s after the holder of its lock was killed", (_name, use) => {
    expect(use()).toBe("ran");
    const file = state.files[0]!;
    const holder = spawnSync(process.execPath, ["--input-type=module", "-e", `
        import { withSharedMutationLock } from ${JSON.stringify(locks)};
        withSharedMutationLock(${JSON.stringify(file)}, () => { process.kill(process.pid, "SIGKILL"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000); });
    `], { encoding: "utf8" });
    expect(holder.status, holder.stderr).not.toBe(0);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ pid: holder.pid });

    expect(use()).toBe("ran");

    expect(existsSync(file)).toBe(false);
});

it.runIf(process.platform === "linux")("counts an ended process as ended while its parent has not asked for its result, whatever the lock holds", async () => {
    const parent = spawn("/bin/sh", ["-c", "sleep 0 & echo $!; exec sleep 20"], { stdio: ["ignore", "pipe", "ignore"] });
    try {
        const pid = Number(String(await new Promise(resolve => parent.stdout.once("data", resolve))));
        const stat = () => readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]!.split(" ");
        await vi.waitFor(() => expect(stat()[0]).toBe("Z"));
        expect(process.kill(pid, 0)).toBe(true);
        expect(sessionLockLiveness(String(pid))).toBe("stale");
        expect(sessionLockLiveness(JSON.stringify({ version: 2, pid, startToken: `linux:${stat()[19]}` }))).toBe("stale");
    } finally { parent.kill("SIGKILL"); }
});
