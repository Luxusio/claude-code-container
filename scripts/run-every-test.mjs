#!/usr/bin/env node
// Runs these test files and fails if a test of them was skipped, because they skip themselves where their program is missing.
// Usage: node scripts/run-every-test.mjs <test file ...>
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), ".."), files = process.argv.slice(2);
if (!files.length) throw new Error("Usage: node scripts/run-every-test.mjs <test file ...>");
const folder = mkdtempSync(join(tmpdir(), "ccc-every-")), report = join(folder, "report.json");
try {
    const { status, error } = spawnSync(process.execPath, [join(root, "node_modules/vitest/vitest.mjs"), "run", ...files, "--reporter=verbose", "--reporter=json", "--outputFile.json=" + report],
        { cwd: root, stdio: "inherit", windowsHide: true });
    if (error) throw error;
    process.exitCode = status ?? 1;
    if (status === 0) {
        const tests = JSON.parse(readFileSync(report, "utf8")).testResults.flatMap(file => file.assertionResults);
        const left = tests.filter(test => test.status !== "passed").map(test => test.fullName);
        if (!tests.length || left.length) {
            console.error(tests.length ? "Not run:\n  " + left.join("\n  ") : "No test ran.");
            process.exitCode = 1;
        }
    }
} finally { rmSync(folder, { recursive: true, force: true }); }
