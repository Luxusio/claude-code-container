import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { locksDir } from "../../home-layout.js";
import { runtimeSpawnSync } from "../../container-runtime.js";
import type { ContainerSetupRecord } from "../ports/container-exec.js";

/** Names one run of one container. A container that was replaced or started again needs its setup again. */
function currentRun(containerId: string): { name: string; run: string } | null {
    const result = runtimeSpawnSync(["inspect", "--format", "{{.Name}}\t{{.Id}}\t{{json .State.StartedAt}}", containerId],
        { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: 10_000 });
    const found = result.error || result.status !== 0 ? null
        : /^\/?([A-Za-z0-9][A-Za-z0-9_.-]*)\t([a-f0-9]{64}\t"[^"\t]+")$/.exec(String(result.stdout ?? "").trim());
    return found && { name: found[1], run: found[2] };
}

/** Whether the setup of this run was finished. That the container runs says nothing: the session that started it may have been stopped
 *  in the middle. Asked and written in the setup lock. */
export function observeContainerSetup(containerId: string): ContainerSetupRecord {
    const before = currentRun(containerId);
    // Beside the locks, one small file for each container name.
    const file = before && join(dirname(locksDir()), "setup", before.name);
    let known: string | undefined;
    try { if (file) known = readFileSync(file, "utf-8"); } catch { /* Not finished, or not readable: the setup runs again and does no harm. */ }
    const write = (content: string) => {
        try {
            mkdirSync(dirname(file!), { recursive: true, mode: 0o700 });
            writeFileSync(file!, content, { mode: 0o600 });
        } catch { /* The next session sets the container up again. */ }
    };
    const begun = `${before?.run}\tbegun`;
    return {
        state: before === null ? "unknown" : known === before.run ? "complete" : known === begun ? "begun" : "unknown",
        begin() { if (file) write(begun); },
        finish(id) { if (file && currentRun(id)?.run === before.run) write(before.run); },
        postpone(id) {
            if (!file || currentRun(id)?.run !== before.run) return;
            try { rmSync(file, { force: true }); } catch { /* The next session sets the container up again. */ }
        },
    };
}
