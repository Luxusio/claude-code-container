import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { withSharedMutationLockAsync } from "@ccc/device-lab/device-lab-shared-state.js";
import { prepareRuntimeBindHome, withRuntimeBindGuardAsync } from "../runtime/adapters/runtime-bind-authority.js";
import { namedContainerWait } from "../runtime/domain/container-change-wait.js";

/** Runs `check` beside the holder of a lock, not inside it. */
async function whileHeld(hold: (work: () => Promise<void>) => Promise<void>, check: () => Promise<void>) {
    let release!: () => void;
    const released = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void;
    const inside = new Promise<void>(resolve => { entered = resolve; });
    const held = hold(() => { entered(); return released; });
    await inside;
    try { await check(); } finally { release(); await held; }
}

it("says what a command waited for in vain while another one creates a container", async () => {
    const folder = mkdtempSync(join(tmpdir(), "ccc-wait-")), home = join(folder, "home");
    try {
        prepareRuntimeBindHome(home);
        const told = expect.objectContaining({ code: "shared-mutation-lock-timeout", message: expect.stringContaining("Another ccc is still creating") });
        await whileHeld(work => withRuntimeBindGuardAsync(home, work),
            () => expect(withRuntimeBindGuardAsync(home, () => {}, { waitMs: 0 })).rejects.toEqual(told));
    } finally { rmSync(folder, { recursive: true, force: true }); }
});

it("leaves the failure of any other lock as it is", async () => {
    const folder = mkdtempSync(join(tmpdir(), "ccc-wait-")), other = join(folder, "other.lock");
    try {
        await whileHeld(work => withSharedMutationLockAsync(other, work), async () => {
            const error = await withSharedMutationLockAsync(other, () => {}, { waitMs: 0 }).catch((failure: unknown) => failure);
            expect(error).toMatchObject({ code: "shared-mutation-lock-timeout" });
            expect(namedContainerWait(error, join(folder, "mine.lock"))).toBe(error);
        });
    } finally { rmSync(folder, { recursive: true, force: true }); }
});
