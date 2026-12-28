import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// In a file of its own: the job with a real Docker runs every test of e2e.test.ts, and this one can only run without.
const cli = join(import.meta.dirname, "../../dist/index.js");
const hasDocker = () => spawnSync("docker", ["info"], { timeout: 5000 }).status === 0;

describe("ccc on a computer without Docker", () => {
    it.skipIf(!existsSync(cli) || hasDocker())("says so in `ccc status` and shows no stack trace", () => {
        const home = mkdtempSync(join(tmpdir(), "ccc-no-docker-home-"));
        try {
            const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("VITEST")));
            const result = spawnSync(process.execPath, [cli, "status"], { encoding: "utf8", timeout: 30_000, env: { ...env, HOME: home, USERPROFILE: home } });
            const said = result.stdout + result.stderr;
            expect(said).toMatch(/docker/i);
            expect(said).not.toMatch(/^\s+at .+:\d+:\d+\)?$/m);
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    });
});
