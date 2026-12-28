import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from "fs";
import { hostname, tmpdir } from "os";
import { join } from "path";
import { spawn, spawnSync } from "child_process";
import { withSharedMutationLock } from "@ccc/device-lab/device-lab-shared-state.js";
import { killedAtEveryStep } from "./helpers/killed.js";
import { processStartToken } from "../session-lock-liveness.js";
import { tryAcquireClipboardStartupLock, recoverDeadClipboardStartupLock, releaseClipboardStartupLock } from "../clipboard-startup-lock.js";
let root: string, path: string;
// One that really ran and ended: ps on a Mac calls a number that no process can have a mistake, and says nothing about it.
const ended = spawnSync(process.execPath, ["-e", ""]).pid;
const dead = JSON.stringify({ version: 2, pid: ended, startToken: "linux:1", nonce: "a".repeat(32) });
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "ccc-startup-lock-")); path = join(root, "clipboard.starting.v2"); });
afterEach(() => rmSync(root, { recursive: true, force: true }));
describe("clipboard startup ownership", () => {
    it("never reclaims a live owner because its timestamp is old", () => {
        const owner = tryAcquireClipboardStartupLock(path)!;
        try {
            utimesSync(path, new Date(0), new Date(0));
            const inode = statSync(path).ino;
            expect(tryAcquireClipboardStartupLock(path)).toBeNull();
            expect(recoverDeadClipboardStartupLock(path)).toBe(false);
            expect(statSync(path).ino).toBe(inode);
            expect(readFileSync(path, "utf8")).toBe(owner.content);
        } finally { releaseClipboardStartupLock(owner); }
    });
    it("release cannot delete a successor's inode or token", () => {
        const owner = tryAcquireClipboardStartupLock(path)!;
        unlinkSync(path);
        const successor = tryAcquireClipboardStartupLock(path)!;
        releaseClipboardStartupLock(owner);
        try { expect(readFileSync(path, "utf8")).toBe(successor.content); }
        finally { releaseClipboardStartupLock(successor); }
    });
    it.each(["", "startup-in-progress", "{}"])("waits for the record of an owner that has written %j so far, but not forever", content => {
        writeFileSync(path, content);
        const before = statSync(path);
        expect(recoverDeadClipboardStartupLock(path)).toBe(false);
        expect(statSync(path).ino).toBe(before.ino);
        expect(readFileSync(path, "utf8")).toBe(content);
        const old = new Date(Date.now() - 61_000);
        utimesSync(path, old, old);
        expect(recoverDeadClipboardStartupLock(path)).toBe(true);
        expect(existsSync(path)).toBe(false);
    });
    it("recovers although an earlier recovery was cut off", () => {
        mkdirSync(`${path}.recovery`);
        writeFileSync(`${path}.recovering`, JSON.stringify({ token: "a".repeat(32), pid: ended, host: hostname() }));
        writeFileSync(path, dead);
        expect(recoverDeadClipboardStartupLock(path)).toBe(true);
        expect(existsSync(path)).toBe(false);
    });
    it("lets the waiter ask again while another process recovers", () => {
        writeFileSync(path, dead);
        withSharedMutationLock(`${path}.recovering`, () => {
            const other = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), "--input-type=module", "-e",
                `import { recoverDeadClipboardStartupLock as recover } from ${JSON.stringify(new URL("../clipboard-startup-lock.ts", import.meta.url).href)};
                console.log(recover(${JSON.stringify(path)}));`], { encoding: "utf8" });
            expect(other.stdout.trim(), other.stderr).toBe("false");
        });
        expect(readFileSync(path, "utf8")).toBe(dead);
        expect(recoverDeadClipboardStartupLock(path)).toBe(true);
    });
    it("leaves nothing that stops the next start, wherever the one before ended", async () => {
        const module = new URL("../clipboard-startup-lock.ts", import.meta.url);
        let number = 0;
        for (const [operation, prepare] of [["tryAcquireClipboardStartupLock", () => {}], ["recoverDeadClipboardStartupLock", (file: string) => writeFileSync(file, dead)]] as const) {
            await killedAtEveryStep(() => { const file = join(root, `${++number}.starting`); prepare(file); return file; },
                file => ({ module, operation, args: [file] }),
                file => {
                    const later = new Date(Date.now() - 61_000);
                    if (existsSync(file)) utimesSync(file, later, later);
                    for (const name of readdirSync(root)) if (name.startsWith(`${number}.starting.recovering`)) utimesSync(join(root, name), later, later);
                    const next = tryAcquireClipboardStartupLock(file) ?? (recoverDeadClipboardStartupLock(file) ? tryAcquireClipboardStartupLock(file) : null);
                    expect(next).not.toBeNull();
                    releaseClipboardStartupLock(next!);
                });
        }
    }, 60_000);
    it("recovers after an actual recorded owner process is killed", async () => {
        const child = spawn(process.execPath, ["-e", "setInterval(()=>{}, 1000)"], { stdio: "ignore" });
        const exited = new Promise<void>(resolve => child.once("exit", () => resolve()));
        try {
            const content = JSON.stringify({ version: 2, pid: child.pid, startToken: processStartToken(child.pid!), nonce: "a".repeat(32) });
            writeFileSync(path, content);
            expect(recoverDeadClipboardStartupLock(path)).toBe(false);
            child.kill("SIGKILL");
            await exited;
            expect(recoverDeadClipboardStartupLock(path)).toBe(true);
            const next = tryAcquireClipboardStartupLock(path)!;
            expect(next).not.toBeNull();
            releaseClipboardStartupLock(next);
        } finally {
            if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await exited; }
        }
    });
});
