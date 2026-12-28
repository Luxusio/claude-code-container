import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { countedRequests, endUnusedBroker, sessionLockHeld } from "@ccc/device-lab/device-lab/broker/launch/adapters/unused-broker.js";
import { close, listen } from "./helpers/host-broker-test-fixture.js";

let locks: string;
beforeEach(() => { locks = mkdtempSync(join(tmpdir(), "ccc-unused-broker-")); });
afterEach(() => { rmSync(locks, { recursive: true, force: true }); });
const lock = (name: string, content: unknown) => { writeFileSync(join(locks, name), typeof content === "string" ? content : JSON.stringify(content)); };
const endedPid = () => spawnSync(process.execPath, ["-e", ""]).pid;

it("tells held session locks from left ones", () => {
    expect(sessionLockHeld(join(locks, "missing"))).toBe(false);
    lock("left.lock", { version: 3, pid: endedPid(), ownershipKind: "monitored" });
    lock("open.lock.guardian.json", { pid: process.pid });
    expect(sessionLockHeld(locks)).toBe(false);
    lock("open.lock", { version: 3, pid: process.pid, ownershipKind: "monitored" });
    expect(sessionLockHeld(locks)).toBe(true);
    expect(sessionLockHeld(locks, process.pid)).toBe(false);
    lock("damaged.lock", "{");
    expect(sessionLockHeld(locks, process.pid)).toBe(true);
});

it("does not take the program that got the number of an ended session for that session", () => {
    lock("left.lock", { version: 3, pid: process.pid, startToken: "linux:1", ownershipKind: "monitored" });
    expect(sessionLockHeld(locks)).toBe(process.platform !== "linux");
});

it("keeps a broker that still works for someone who is gone", async () => {
    let finish = () => {};
    const work = new Promise<void>(done => { finish = done; });
    let begun = () => {};
    const beginning = new Promise<void>(done => { begun = done; });
    const server: Server = createServer(countedRequests(async () => { begun(); await work; }));
    const end = vi.fn();
    const url = await listen(server);
    try {
        endUnusedBroker(server, locks, end, { checkMs: 10, afterMs: 50 });
        const caller = new AbortController();
        const asked = fetch(url, { signal: caller.signal }).catch(() => undefined);
        await beginning;
        caller.abort();
        await asked;
        await new Promise(done => setTimeout(done, 300));
        expect(end).not.toHaveBeenCalled();
        finish();
        await vi.waitFor(() => { expect(end).toHaveBeenCalledOnce(); }, 5000);
    } finally { finish(); if (server.listening) await close(server); }
});

it("ends a broker after its last session, not before", async () => {
    const server: Server = createServer(countedRequests(async (_request, response) => { response.end("ok"); }));
    const end = vi.fn();
    lock("open.lock", { version: 3, pid: process.pid, ownershipKind: "monitored" });
    const url = await listen(server);
    try {
        endUnusedBroker(server, locks, end, { checkMs: 10, afterMs: 50 });
        await (await fetch(url)).text();
        await new Promise(done => setTimeout(done, 300));
        expect(end).not.toHaveBeenCalled();
        expect(await (await fetch(url)).text()).toBe("ok");
        rmSync(join(locks, "open.lock"));
        await vi.waitFor(() => { expect(end).toHaveBeenCalledOnce(); }, 5000);
        expect(server.listening).toBe(false);
    } finally { if (server.listening) await close(server); }
});
