#!/usr/bin/env node
// Runs every test file except the two that build container images, in parts, and prints one summary. See doc/verification/GUIDE__complete-regression.md.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, globSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readPart } from "./regression-report.mjs";

const windows = process.platform === "win32";
const root = realpathSync(join(dirname(fileURLToPath(import.meta.url)), ".."));
const filesPerPart = 40;
// Only for a part that hangs. The slowest one took a fraction of this on a busy computer.
const partLimit = 6 * 60 * 60_000;
const workers = process.argv.slice(2).find(value => /^--workers=[1-9]\d*$/.test(value))?.slice("--workers=".length) ?? "2";
const wanted = process.argv.slice(2).filter(value => !value.startsWith("--workers="));
if (wanted.some(value => value.startsWith("-"))) {
    console.error("Usage: node scripts/test-regression.mjs [--workers=2] [part of a file name ...]");
    process.exit(2);
}

// These build and retag the real image of the user. They must never be part of this run.
const buildsImages = file => /^e2e.*\.test\.ts$/.test(basename(file));
const files = globSync(["src/__tests__/**/*.test.{ts,js,mts,mjs,cts,cjs}", "scripts/real-tests/**/*.test.{ts,js,mts,mjs,cts,cjs}"], { cwd: root })
    // Vitest looks for files by a part of their name, and those have "/" everywhere.
    .map(file => file.replaceAll("\\", "/"))
    .filter(file => !buildsImages(file))
    .filter(file => wanted.length === 0 || wanted.some(part => file.includes(part)))
    .sort();
// These use the test runner of Node.
const scriptTests = globSync(["scripts/tests/*.test.mjs", "packages/*/test/*.test.mjs", "device-lab-mcp/test/*.test.mjs"], { cwd: root })
    .filter(file => wanted.length === 0 || wanted.some(part => file.includes(part)));
if (files.length + scriptTests.length === 0) {
    console.error("No test file has such a name.");
    process.exit(2);
}

const results = join(root, "results", "regression", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(results, { recursive: true });
// Short on Unix, where a socket path is limited. Windows has no /tmp.
const home = realpathSync.native(mkdtempSync(windows ? join(tmpdir(), "ccc-rg-") : "/tmp/ccc-rg-"));

const noEngine = windows ? "npipe:////./pipe/ccc-regression-nonexistent" : "unix:///nonexistent";
// Only what programs need to run. Secrets and settings of the user's shell stay out, so they cannot change a result either.
const environment = { HOME: home, CCC_TEST_SHARED_HOME: home, DOCKER_HOST: noEngine, CONTAINER_HOST: noEngine, CCC_E2E_SKIP_BUILD: "1", npm_config_update_notifier: "false" };
const passed = ["PATH", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TZ", "TMPDIR"];
if (windows) {
    // The home folder of Node and of most programs on Windows. Their settings folders are below it.
    Object.assign(environment, { USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local") });
    mkdirSync(environment.APPDATA, { recursive: true });
    mkdirSync(environment.LOCALAPPDATA, { recursive: true });
    passed.push("SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "TEMP", "TMP", "USERNAME", "ProgramData", "ProgramFiles", "ProgramFiles(x86)",
        "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS");
}
for (const name of passed) {
    if (process.env[name] !== undefined) environment[name] = process.env[name];
}

/** macOS refuses writes to the user's CCC, Claude and Codex folders and the container engine, even where a test sets its own HOME or environment. */
function guarded(command) {
    if (process.platform !== "darwin") return command;
    const real = name => JSON.stringify(join(userInfo().homedir, name));
    const profile = [
        "(version 1)",
        "(allow default)",
        `(deny file-write* (subpath ${real(".ccc")}) (subpath ${real(".claude")}) (subpath ${real(".codex")}))`,
        `(deny network-outbound (subpath ${real(".docker")}) (subpath ${real(".colima")}) (subpath ${real(".orbstack")}))`,
        // ps belongs to root and runs with its rights, which a sandbox does not start otherwise.
        "(allow process-exec (literal \"/bin/ps\") (with no-sandbox))",
        // A sandbox drops these bits of a mode without an error. Tests of the installer set them on files of their own.
        "(allow file-write-setugid)",
    ].join("\n");
    return ["/usr/bin/sandbox-exec", "-p", profile, ...command];
}

let running;
let interrupted = false;
function stop() {
    if (windows) return void spawnSync("taskkill", ["/PID", String(running.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    try { process.kill(-running.pid, "SIGKILL"); } catch { /* It has ended. */ }
}
for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
        interrupted = true;
        if (running) stop();
    });
}

function run(name, command) {
    const log = openSync(join(results, `${name}.log`), "w");
    return new Promise(resolve => {
        const [program, ...args] = guarded(command);
        running = spawn(program, args, { cwd: root, env: environment, stdio: ["ignore", log, log], detached: !windows, windowsHide: true });
        let ending = "";
        const limit = setTimeout(() => {
            ending = `stopped after ${partLimit / 60_000} minutes`;
            stop();
        }, partLimit);
        running.once("error", error => { ending = error.message; });
        running.once("close", (code, signal) => {
            clearTimeout(limit);
            closeSync(log);
            running = undefined;
            resolve({ code, ending: ending || (signal ? `ended by ${signal}` : `ended with ${code}`) });
        });
    });
}

const problems = [];
const skipped = [];
const total = { passed: 0, failed: 0, skipped: 0 };

function readReport(name, partFiles, outcome) {
    const read = suffix => {
        const path = join(results, `${name}${suffix}`);
        return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
    };
    const part = readPart({
        root, files: partFiles, report: read(".json"), outside: read(".outside.json"),
        ending: `${name} ${outcome.ending}`, failed: outcome.code !== 0, log: join(results, `${name}.log`),
    });
    for (const kind of Object.keys(total)) total[kind] += part.total[kind];
    problems.push(...part.problems);
    skipped.push(...part.skipped);
}

const started = Date.now();
const minutes = () => `${((Date.now() - started) / 60_000).toFixed(1)} min`;
const parts = [];
for (let at = 0; at < files.length; at += filesPerPart) parts.push(files.slice(at, at + filesPerPart));
console.log(`${files.length + scriptTests.length} files, results in ${results}`);

// Windows starts npm.cmd only through a shell, so the script itself is used there.
const npm = windows ? [process.execPath, join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js")] : ["npm"];
let broken;
for (const script of ["build", "typecheck"]) {
    const { code, ending } = await run(script, [...npm, "run", script]);
    if (code === 0) continue;
    broken = `${script}\n    ${ending}: see ${join(results, `${script}.log`)}`;
    break;
}
if (broken) {
    problems.push(broken);
} else {
    if (scriptTests.length > 0 && !interrupted) {
        const outcome = await run("scripts", [process.execPath, "--test", ...scriptTests]);
        if (outcome.code !== 0) problems.push(`${scriptTests.join(" ")}\n    ${outcome.ending}: see ${join(results, "scripts.log")}`);
        console.log(`tests of scripts and packages ${outcome.ending}, ${minutes()}`);
    }
    for (const [index, partFiles] of parts.entries()) {
        if (interrupted) break;
        const name = `part-${String(index + 1).padStart(2, "0")}`;
        const before = problems.length;
        const outcome = await run(name, [process.execPath, "node_modules/vitest/vitest.mjs", "run", `--maxWorkers=${workers}`,
            "--exclude", "src/__tests__/e2e*.test.ts",
            "--reporter=default", "--reporter=json", "--reporter=./scripts/regression-report.mjs",
            `--outputFile.json=${join(results, `${name}.json`)}`, `--outputFile.outside=${join(results, `${name}.outside.json`)}`, ...partFiles]);
        if (interrupted) break;
        readReport(name, partFiles, outcome);
        console.log(`${name} of ${parts.length}: ${problems.length - before} problems, ${minutes()}`);
    }
}
rmSync(home, { recursive: true, force: true, maxRetries: 5 });

const summary = [
    interrupted ? "Interrupted: the run is not complete." : `${total.passed} passed, ${total.failed} failed, ${total.skipped} skipped in ${minutes()}.`,
    problems.length === 0 ? "No problems." : `${problems.length} problems:`,
    ...problems,
].join("\n");
writeFileSync(join(results, "summary.txt"), summary + "\n");
writeFileSync(join(results, "skipped.txt"), skipped.join("\n") + "\n");
console.log(`\n${summary}`);
process.exitCode = interrupted || problems.length > 0 ? 1 : 0;
