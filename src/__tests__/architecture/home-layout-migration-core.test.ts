import { describe, expect, it, vi } from "vitest";
import { createHomeLayoutMigration } from "../../home/application/home-layout-migration.js";
import type { ClipboardStartupSlot, HomeLayoutMigrationNotice, HomeLayoutMigrationPorts, ManagedHomeEntry } from "../../home/ports/home-layout-migration.js";

const entries: ManagedHomeEntry[] = ["clipboard.port", "claude", "claude.json", "codex", "locks", "clipboard-files", "bin"];
const slots: ClipboardStartupSlot[] = ["legacy", "run"].flatMap(namespace =>
    ["clipboard.starting", "clipboard.starting.v2"].map(name => ({ namespace, name }) as ClipboardStartupSlot));
const slotKey = (slot: ClipboardStartupSlot) => `${slot.namespace}/${slot.name}`;
type FixturePorts = { -readonly [K in keyof HomeLayoutMigrationPorts<unknown>]: HomeLayoutMigrationPorts<unknown>[K] };
function caught(run: () => unknown): unknown {
    try { run(); } catch (error) { return error; }
    throw new Error("Expected exception");
}

// This fixture supplies every observation and effect explicitly; the core never
// discovers a native home, filesystem, clock, or process through it.
function fixture(legacy: ManagedHomeEntry[] = ["codex"]) {
    const calls: string[] = [];
    const notices: HomeLayoutMigrationNotice[] = [];
    const reported = new Set<string>();
    const legacyEntries = new Set(legacy);
    const targets = new Set<ManagedHomeEntry>();
    const receipts: unknown[] = [];
    let receiptIndex = 0;
    const ports: FixturePorts = {
        homeExists: () => true,
        readReportedConflicts: () => reported,
        defaultProfileExists: () => false,
        defaultProfileMarkerExists: () => false,
        profileNameExists: () => false,
        legacyEntryExists: entry => legacyEntries.has(entry),
        targetEntryExists: entry => targets.has(entry),
        startupSlotExists: () => false,
        clipboardPortIsRegular: () => true,
        acquireMigrationLock: () => true,
        releaseMigrationLock: () => undefined,
        ensureRuntimeDirectory: () => undefined,
        claimStartupSlot: () => receipts[receiptIndex++],
        releaseStartupReceipt: () => undefined,
        renameDefaultProfile: () => undefined,
        ensureDefaultProfileDirectory: () => undefined,
        moveEntry: entry => { legacyEntries.delete(entry); targets.add(entry); return undefined; },
        recordReportedConflicts: () => undefined,
        hasLiveSessions: () => false,
        hasContainerMounts: () => false,
        currentTime: () => 1234,
        report: notice => { notices.push(notice); return undefined; },
    };
    for (const key of Object.keys(ports) as (keyof typeof ports)[]) {
        const original = ports[key] as (...args: unknown[]) => unknown;
        Object.defineProperty(ports, key, { configurable: true, writable: true, value: vi.fn((...args: unknown[]) => {
            const arg = args[0];
            calls.push(`${key}${typeof arg === "string" || typeof arg === "number" ? `:${arg}` : key === "startupSlotExists" || key === "claimStartupSlot" ? `:${slotKey(arg as ClipboardStartupSlot)}` : ""}`);
            return original(...args);
        }) });
    }
    return { ports, calls, notices, reported, legacyEntries, targets, receipts,
        run: () => createHomeLayoutMigration(ports)() };
}

describe("home layout migration explicit application ports", () => {
    it("validates every exact callable capability without invoking effects", () => {
        const f = fixture();
        expect(typeof createHomeLayoutMigration(f.ports)).toBe("function");
        expect(f.calls).toEqual([]);
        for (const key of Object.keys(f.ports)) for (const invalid of [undefined, false, {}]) {
            expect(() => createHomeLayoutMigration({ ...f.ports, [key]: invalid } as unknown as HomeLayoutMigrationPorts<unknown>)).toThrow();
        }
        expect(f.calls).toEqual([]);
    });
    it("short circuits home absence and fully reported pending conflicts without clock or callbacks", () => {
        const missing = fixture(); missing.ports.homeExists = () => false;
        expect(missing.run()).toEqual({ status: "not-needed" });
        expect(missing.calls).toEqual([]);
        const f = fixture(["codex"]); f.targets.add("codex"); f.reported.add("codex");
        expect(f.run()).toEqual({ status: "not-needed" });
        expect(f.calls).not.toContain("currentTime");
        expect(f.calls).not.toContain("hasLiveSessions");
    });
    it("recognizes a pending legacy startup slot independently of moved entries", () => {
        const f = fixture([]);
        f.ports.startupSlotExists = slot => slot.namespace === "legacy";
        expect(f.run().status).toBe("busy");
        expect(f.calls).toContain("currentTime");
    });
    it("orders claim, preflight, profile, clipboard-first moves and acquisition-order finally", () => {
        const f = fixture(entries); f.receipts.push(0, false, null, undefined);
        expect(f.run()).toEqual({ status: "migrated", moved: entries, failed: [] });
        const effectCalls = f.calls.filter(call => /^(currentTime|acquireMigrationLock|hasLiveSessions|hasContainerMounts|ensureRuntimeDirectory|claimStartupSlot|ensureDefaultProfileDirectory|moveEntry|releaseStartupReceipt|releaseMigrationLock)/.test(call));
        expect(effectCalls).toEqual(["currentTime", "acquireMigrationLock:1234", "hasLiveSessions", "hasContainerMounts", "ensureRuntimeDirectory",
            ...slots.map(slot => `claimStartupSlot:${slotKey(slot)}`), "ensureDefaultProfileDirectory",
            ...entries.map(entry => `moveEntry:${entry}`),
            "releaseStartupReceipt:0", "releaseStartupReceipt", "releaseStartupReceipt", "releaseStartupReceipt", "releaseMigrationLock"]);
        expect(vi.mocked(f.ports.releaseStartupReceipt).mock.calls).toEqual([[0], [false], [null], [undefined]]);
        expect(vi.mocked(f.ports.startupSlotExists).mock.calls).toEqual(slots.map(slot => [slot]));
        expect(f.ports.clipboardPortIsRegular).toHaveBeenCalledExactlyOnceWith("legacy");
        const mkdir = f.calls.indexOf("ensureRuntimeDirectory");
        expect(f.calls.indexOf("clipboardPortIsRegular:legacy")).toBeLessThan(mkdir);
    });
    it("checks an unmarked default again after claim and advances colliding reserved suffixes", () => {
        const f = fixture(["claude"]); f.ports.defaultProfileExists = vi.fn(() => true);
        f.ports.defaultProfileMarkerExists = vi.fn(() => false);
        f.ports.profileNameExists = vi.fn(name => name === "default-pre-layout" || name === "default-pre-layout-2");
        expect(f.run()).toEqual({ status: "migrated", moved: ["claude"], failed: [] });
        expect(f.ports.defaultProfileExists).toHaveBeenCalledTimes(2);
        expect(f.ports.defaultProfileMarkerExists).toHaveBeenCalledTimes(2);
        expect(vi.mocked(f.ports.profileNameExists).mock.calls).toEqual([["default-pre-layout"], ["default-pre-layout-2"], ["default-pre-layout-3"]]);
        expect(f.ports.renameDefaultProfile).toHaveBeenCalledExactlyOnceWith("default-pre-layout-3");
        expect(f.notices).toEqual([{ kind: "default-profile-renamed", name: "default-pre-layout-3" }]);
    });
    it.each(["marked", "no-credentials"])("does not rename a default with %s", reason => {
        const f = fixture(reason === "marked" ? ["codex"] : ["locks"]);
        f.ports.defaultProfileExists = () => true; f.ports.defaultProfileMarkerExists = () => reason === "marked";
        f.run(); expect(f.ports.renameDefaultProfile).not.toHaveBeenCalled();
    });
    it.each(["lock", "sessions", "mounts", "slot", "conflict", "unsafe-legacy", "unsafe-run"])("stops at %s without acquiring startup receipts", reason => {
        const f = fixture(["clipboard.port", "codex"]);
        if (reason === "lock") f.ports.acquireMigrationLock = () => false;
        if (reason === "sessions") f.ports.hasLiveSessions = () => true;
        if (reason === "mounts") f.ports.hasContainerMounts = () => true;
        if (reason === "slot") f.ports.startupSlotExists = slot => slot.namespace === "run" && slot.name === "clipboard.starting";
        if (reason === "conflict") f.targets.add("clipboard.port");
        if (reason === "unsafe-legacy") f.ports.clipboardPortIsRegular = () => false;
        if (reason === "unsafe-run") { f.legacyEntries.delete("clipboard.port"); f.targets.add("clipboard.port"); f.ports.clipboardPortIsRegular = () => false; }
        expect(f.run()).toEqual({ status: reason === "sessions" ? "sessions-active" : reason === "mounts" ? "mounts-active" : "busy" });
        expect(f.ports.claimStartupSlot).not.toHaveBeenCalled(); expect(f.ports.moveEntry).not.toHaveBeenCalled();
        expect(f.ports.releaseMigrationLock).toHaveBeenCalledTimes(reason === "lock" ? 0 : 1);
    });
    it.each([0, 1, 2, 3])("releases only earlier opaque receipts after startup claim %s throws", phase => {
        const f = fixture(); const tokens = [Symbol("first"), { opaque: true }, false, "receipt"];
        f.ports.claimStartupSlot = vi.fn(() => { const i = vi.mocked(f.ports.claimStartupSlot).mock.calls.length - 1; if (i === phase) throw { claim: phase }; return tokens[i]; });
        expect(f.run()).toEqual({ status: "busy" });
        expect(vi.mocked(f.ports.releaseStartupReceipt).mock.calls).toEqual(tokens.slice(0, phase).map(token => [token]));
        expect(f.ports.ensureDefaultProfileDirectory).not.toHaveBeenCalled(); expect(f.ports.releaseMigrationLock).toHaveBeenCalledOnce();
    });
    it("aborts after clipboard move failure but continues other move failures with original unknown diagnostics", () => {
        const clipboard = fixture(entries); clipboard.ports.moveEntry = vi.fn(() => { throw null; });
        expect(clipboard.run()).toEqual({ status: "migrated", moved: [], failed: ["clipboard.port"] });
        expect(clipboard.notices).toEqual([{ kind: "clipboard-move-failed" }]);
        expect(clipboard.ports.moveEntry).toHaveBeenCalledOnce();
        const f = fixture(["claude", "codex", "bin"]); const failure = Symbol("rename");
        f.ports.moveEntry = vi.fn(entry => { if (entry === "codex") throw failure; return undefined; });
        expect(f.run()).toEqual({ status: "migrated", moved: ["claude", "bin"], failed: ["codex"] });
        expect(f.notices).toEqual([{ kind: "entry-move-failed", entry: "codex", error: failure }]);
    });
    it("keeps destinations and adds conflict keys only after a successful report, persisting once in finally", () => {
        const f = fixture(["codex", "bin"]); f.targets.add("codex"); f.targets.add("bin"); f.reported.add("bin");
        expect(f.run()).toEqual({ status: "migrated", moved: [], failed: [] });
        expect(f.notices).toEqual([{ kind: "entry-conflict", entry: "codex" }]);
        expect(f.ports.moveEntry).not.toHaveBeenCalled(); expect(f.reported).toEqual(new Set(["bin", "codex"]));
        expect(f.calls.slice(-6)).toEqual(["releaseStartupReceipt", "releaseStartupReceipt", "releaseStartupReceipt", "releaseStartupReceipt", "recordReportedConflicts", "releaseMigrationLock"]);
        const thrown = fixture(["codex"]); thrown.targets.add("codex"); const failure = { warn: true };
        thrown.ports.report = () => { throw failure; };
        expect(caught(thrown.run)).toBe(failure); expect(thrown.reported.size).toBe(0);
        expect(thrown.ports.recordReportedConflicts).not.toHaveBeenCalled(); expect(thrown.ports.releaseMigrationLock).toHaveBeenCalledOnce();
    });
    it.each(["hasLiveSessions", "hasContainerMounts", "ensureRuntimeDirectory"] as const)("preserves thrown value from %s and always releases the migration lock", key => {
        for (const failure of [null, Symbol(key), { phase: key }]) { const f = fixture(); f.ports[key] = () => { throw failure; };
            expect(caught(f.run)).toBe(failure); expect(f.ports.releaseMigrationLock).toHaveBeenCalledOnce(); expect(f.ports.claimStartupSlot).not.toHaveBeenCalled(); }
    });
    it("routes rename notice failure through profile preparation catch and allows its second warning to escape", () => {
        const f = fixture(["claude"]); f.ports.defaultProfileExists = () => true;
        const first = { first: true }; const second = Symbol("second"); const observed: HomeLayoutMigrationNotice[] = [];
        f.ports.report = notice => { observed.push(notice); if (notice.kind === "default-profile-renamed") throw first; throw second; };
        expect(caught(f.run)).toBe(second);
        expect(observed).toEqual([{ kind: "default-profile-renamed", name: "default-pre-layout" }, { kind: "profile-prepare-failed", error: first }]);
        expect(f.ports.ensureDefaultProfileDirectory).not.toHaveBeenCalled(); expect(f.ports.moveEntry).not.toHaveBeenCalled(); expect(f.ports.releaseStartupReceipt).toHaveBeenCalledTimes(4);
    });
    it("does not read diagnostic error operands in the application", () => {
        const f = fixture(["codex"]); const failure = {};
        Object.defineProperties(failure, { code: { get() { throw new Error("application read code"); } }, message: { get() { throw new Error("application read message"); } } });
        f.ports.moveEntry = () => { throw failure; };
        expect(f.run()).toEqual({ status: "migrated", moved: [], failed: ["codex"] });
        expect(f.notices).toEqual([{ kind: "entry-move-failed", entry: "codex", error: failure }]);
    });
    it("relays opaque receipt objects without inspecting native identity or then fields", () => {
        const f = fixture(); const receipt = {};
        for (const name of ["dev", "ino", "path", "then"]) Object.defineProperty(receipt, name, { get() { throw new Error(`Unexpected receipt inspection: ${name}`); } });
        f.receipts.push(receipt, receipt, receipt, receipt);
        expect(f.run().status).toBe("migrated");
        for (const [released] of vi.mocked(f.ports.releaseStartupReceipt).mock.calls) expect(released).toBe(receipt);
    });
    it.each(["homeExists", "readReportedConflicts", "defaultProfileExists", "legacyEntryExists", "currentTime", "acquireMigrationLock"] as const)("keeps pre-acquisition %s exceptions outside finally", key => {
        const f = fixture(); const failure = { key }; f.ports[key] = () => { throw failure; };
        expect(caught(f.run)).toBe(failure); expect(f.ports.releaseMigrationLock).not.toHaveBeenCalled(); expect(f.ports.claimStartupSlot).not.toHaveBeenCalled();
    });
    it.each(["clipboard.port", "codex"] as const)("allows %s move warning exceptions to escape after all receipts release", entry => {
        const f = fixture([entry]); const failure = { warning: entry }; f.ports.moveEntry = () => { throw { move: true }; };
        f.ports.report = () => { throw failure; };
        expect(caught(f.run)).toBe(failure); expect(f.ports.releaseStartupReceipt).toHaveBeenCalledTimes(4); expect(f.ports.releaseMigrationLock).toHaveBeenCalledOnce();
    });
});
