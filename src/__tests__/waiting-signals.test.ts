import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { bindNativeRuntimeInvocation } from "../runtime/adapters/container-runtime-invocation.js";
import { NATIVE_RUNTIME_SELECTOR_KEYS, type NativeRuntimeSelectors } from "../runtime/ports/container-runtime-invocation.js";

// Windows cannot send Ctrl+C to one process of a test.
it.skipIf(process.platform === "win32")("handles Ctrl+C that came while a program held this process, before the answer of that program counts", () => {
    const script = `
        import { spawnSync } from "node:child_process";
        import { confirmSessionOwnership } from ${JSON.stringify(import.meta.resolve("../session.ts"))};
        process.once("SIGINT", () => { console.log("ended"); process.exit(130); });
        setTimeout(async () => {
            // Like \`docker exec\`, which Ctrl+C ends as if it had succeeded.
            const { status } = spawnSync("sh", ["-c", "kill -INT $PPID; exit 0"]);
            console.log("status " + status);
            try { await confirmSessionOwnership(); } catch { /* no session here */ }
            console.log("went on");
        }, 10);`;
    const ran = spawnSync(process.execPath, ["--import=" + import.meta.resolve("tsx"), "--input-type=module", "-e", script], { encoding: "utf8", timeout: 30_000 });
    expect(ran.stdout, ran.stderr).toBe("status 0\nended\n");
    expect(ran.status).toBe(130);
});

it.skipIf(process.platform === "win32")("keeps Ctrl+C from calls of the engine, but not from those that show their progress", () => {
    const folder = mkdtempSync(join(tmpdir(), "ccc-apart-")), executable = join(folder, "docker"), told = join(folder, "group");
    // The terminal sends Ctrl+C to a group of processes.
    writeFileSync(executable, `#!/bin/sh\nps -o pgid= -p $$ > ${told}\ncat ${told}\n`, { mode: 0o755 });
    try {
        const { spawnSync: engine } = bindNativeRuntimeInvocation({
            version: 1, runtime: "docker", executable,
            transport: { kind: "docker", host: "unix:///nonexistent", configDirectory: folder, tls: { enabled: false, verify: false, caFile: null, certFile: null, keyFile: null } },
            selectors: Object.fromEntries(NATIVE_RUNTIME_SELECTOR_KEYS.map(key => [key, null])) as NativeRuntimeSelectors,
        });
        const own = spawnSync("ps", ["-o", "pgid=", "-p", String(process.pid)], { encoding: "utf8" }).stdout.trim();
        const group = (options: object) => String(engine(["start", "x"], { encoding: "utf8", ...options }).stdout).trim();
        expect(own).toMatch(/^\d+$/);
        for (const options of [{}, { stdio: ["inherit", "pipe", 2] }]) expect(group(options)).not.toBe(own);
        engine(["pull", "x"], { stdio: ["ignore", 2, 2] });
        expect(spawnSync("cat", [told], { encoding: "utf8" }).stdout.trim()).toBe(own);
    } finally { rmSync(folder, { recursive: true }); }
});
