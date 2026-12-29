import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { callEngine } from "../runtime/adapters/held-call.js";
import { setupNativeSessionCleanupSignals } from "../session/adapters/session-cleanup.js";
import { bindNativeRuntimeInvocation } from "../runtime/adapters/container-runtime-invocation.js";
import { NATIVE_RUNTIME_SELECTOR_KEYS, type NativeRuntimeSelectors } from "../runtime/ports/container-runtime-invocation.js";

// Windows cannot send Ctrl+C to one process of a test.
it.skipIf(process.platform === "win32")("handles Ctrl+C that came while a program held this process, before the answer of that program counts", () => {
    const script = `
        import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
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

/** Runs a program with a stand-in for Docker, in a group of processes of its own as in a terminal. `engine` calls it, and `listen` waits for Ctrl+C. */
async function interrupted(docker: string, script: string) {
    const folder = mkdtempSync(join(tmpdir(), "ccc-held-")), executable = join(folder, "docker");
    writeFileSync(executable, `#!/bin/sh\necho $$ > ${folder}/client\n${docker}\n`, { mode: 0o755 });
    const child = spawn(process.execPath, ["--import=" + import.meta.resolve("tsx"), "--input-type=module", "-e", `
        import { callEngine } from ${JSON.stringify(import.meta.resolve("../runtime/adapters/held-call.ts"))};
        const engine = (options = {}) => callEngine("docker", ${JSON.stringify(executable)}, ["ps"], { encoding: "utf8", ...options });
        const listen = () => process.once("SIGINT", () => { console.log("ended"); process.exit(130); });
        setTimeout(() => {}, 500);
        ${script}`], { detached: true, stdio: ["ignore", "pipe", "inherit"] });
    let said = "";
    child.stdout.on("data", (part: Buffer) => { said += part.toString(); });
    const ended = once(child, "exit");
    try {
        await vi.waitFor(() => { expect(readFileSync(join(folder, "client"), "utf8")).toMatch(/\d/); }, { timeout: 20_000 });
        const at = Date.now();
        process.kill(-child.pid!, "SIGINT");
        await ended;
        const client = Number(readFileSync(join(folder, "client"), "utf8"));
        return { said, code: child.exitCode, ms: Date.now() - at, isLeft: spawnSync("ps", ["-o", "stat=", "-p", String(client)], { encoding: "utf8" }).stdout.trim().replace(/^Z.*/, "") !== "" };
    } finally { child.kill("SIGKILL"); rmSync(folder, { recursive: true }); }
}

it.skipIf(process.platform === "win32")("gives up a long call of an engine that hangs soon after Ctrl+C", async () => {
    const result = await interrupted("exec sleep 60", `listen(); setTimeout(() => { console.log(engine({ timeout: 600_000 }).signal); }, 10);`);
    expect(result).toMatchObject({ said: "SIGKILL\nended\n", code: 130, isLeft: false });
    expect(result.ms).toBeLessThan(12_000);
}, 40_000);

it.skipIf(process.platform === "win32")("starts no other call after one that Ctrl+C ended, until the handler has run, which may call the engine", async () => {
    const result = await interrupted("exec sleep 60", `
        const codes = [], call = options => codes.push(engine(options).error?.code);
        process.once("SIGINT", () => { const { error } = engine({ timeout: 300 }); console.log(codes.join() + " " + error.code); process.exit(130); });
        setTimeout(() => {
            call({ timeout: 600_000 });
            const from = Date.now();
            for (const options of [{ timeout: 120_000 }, { timeout: 5000 }, { timeout: 600_000, stdio: ["ignore", 2, 2] }]) call(options);
            try { engine(); } catch (error) { codes.push(error.constructor.name); }
            codes.push(Date.now() - from < 1000);
        }, 10);`);
    expect(result).toMatchObject({ said: "ECANCELED,ECANCELED,ECANCELED,ECANCELED,ContainerEngineUnavailableError,true ETIMEDOUT\n", code: 130 });
    expect(result.ms).toBeLessThan(12_000);
}, 40_000);

it.skipIf(process.platform === "win32")("gives all calls after Ctrl+C together the time of one, also if the first one still ended by itself", async () => {
    const result = await interrupted(`[ -e "$0.next" ] && exec sleep 60; : > "$0.next"; sleep 1; echo made`, `
        listen();
        setTimeout(() => { for (let n = 0; n < 3; n++) { const { stdout, error } = engine({ timeout: 600_000 }); console.log(stdout.trim() + (error?.code ?? "")); } }, 10);`);
    expect(result).toMatchObject({ said: "made\nECANCELED\nECANCELED\nended\n", code: 130, isLeft: false });
    expect(result.ms).toBeLessThan(12_000);
}, 40_000);

it.skipIf(process.platform === "win32")("lets a long call end by itself after Ctrl+C if the engine works, and takes its answer", async () => {
    expect(await interrupted("sleep 1; echo made; exit 3", `listen(); setTimeout(() => { const { status, stdout } = engine({ timeout: 600_000 }); console.log(status + " " + stdout.trim()); }, 10);`))
        .toMatchObject({ said: "3 made\nended\n", code: 130 });
}, 40_000);

it.skipIf(process.platform === "win32")("leaves no call behind when Ctrl+C ends a program that has nothing to clean up", async () => {
    expect(await interrupted("exec sleep 60", "engine({ timeout: 5000 });")).toMatchObject({ said: "", isLeft: false });
}, 40_000);

it.skipIf(process.platform === "win32")("makes a long call all the same if Ctrl+C comes just before it", async () => {
    const folder = mkdtempSync(join(tmpdir(), "ccc-held-")), early = join(folder, "early.cjs"), listener = () => undefined;
    // The first program that starts with it gets the signal before anything of it runs, and so does this one.
    writeFileSync(early, `const { existsSync, writeFileSync } = require("node:fs"); if (!existsSync(__dirname + "/pressed")) { writeFileSync(__dirname + "/pressed", ""); process.kill(process.ppid, "SIGINT"); process.kill(process.pid, "SIGINT"); }`);
    process.on("SIGINT", listener);
    try {
        const { status, stdout } = callEngine("docker", "/bin/echo", ["made"], { encoding: "utf8", timeout: 600_000, env: { ...process.env, NODE_OPTIONS: `--require ${early}` } });
        expect([status, stdout]).toEqual([0, "made\n"]);
        await new Promise(next => { setTimeout(next, 50); });
    } finally { process.removeListener("SIGINT", listener); rmSync(folder, { recursive: true }); }
}, 40_000);

it.skipIf(process.platform === "win32")("ends the client too when Node ends a long call", () => {
    const folder = mkdtempSync(join(tmpdir(), "ccc-held-")), executable = join(folder, "docker"), listener = () => undefined;
    writeFileSync(executable, `#!/bin/sh\necho $$ > ${folder}/client\necho much\nexec sleep 60\n`, { mode: 0o755 });
    process.on("SIGINT", listener);
    try {
        expect(callEngine("docker", executable, [], { timeout: 600_000, maxBuffer: 1 }).error).toMatchObject({ code: "ENOBUFS" });
        expect(spawnSync("ps", ["-p", readFileSync(join(folder, "client"), "utf8").trim()]).status).toBe(1);
    } finally { process.removeListener("SIGINT", listener); rmSync(folder, { recursive: true }); }
}, 40_000);

it.skipIf(process.platform === "win32")("keeps Ctrl+C from calls of the engine, but not from those that show their progress", () => {
    const folder = mkdtempSync(join(tmpdir(), "ccc-apart-")), executable = join(folder, "docker"), told = join(folder, "group");
    // The terminal sends Ctrl+C to a group of processes.
    writeFileSync(executable, `#!/bin/sh\nps -o pgid= -p $$ > ${told}\ncat ${told}\n`, { mode: 0o755 });
    const listener = () => undefined;
    process.on("SIGINT", listener);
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
    } finally { process.removeListener("SIGINT", listener); rmSync(folder, { recursive: true }); }
});

it("still listens while a session is ended, so that Ctrl+C pressed once more does not cut off the stop of its container", () => {
    const before = process.listeners("SIGINT"), exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as () => never);
    let during = 0;
    try {
        setupNativeSessionCleanupSignals(() => { during = process.listenerCount("SIGINT"); });
        process.emit("SIGINT");
        expect(during).toBe(before.length + 1);
        expect(process.listeners("SIGINT")).toEqual(before);
        expect(exit).toHaveBeenCalledExactlyOnceWith(130);
    } finally { exit.mockRestore(); }
});
