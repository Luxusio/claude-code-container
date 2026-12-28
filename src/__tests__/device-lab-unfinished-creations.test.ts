import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { creationNote, simulatorOfCreation, type CreationNote } from "@ccc/device-lab/providers/domain/lifecycle/unfinished-creation.mjs";
import { forgetCreationsOf, forgetRecordedCreations, noteCreation, settleCreations } from "@ccc/device-lab/providers/adapters/state/unfinished-creations.mjs";

let directory = "";
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), "ccc-creations-")); });
afterEach(() => { rmSync(directory, { recursive: true, force: true }); });

const made = (name: string) => ({ name, nameWasFree: true });
function settle(options: Partial<Parameters<typeof settleCreations>[0]> = {}) {
    const remove = vi.fn((_note: CreationNote) => true);
    return { remove, done: settleCreations({ directory, deviceId: "phone", records: () => [], whenFree: (_id, operation) => operation(), remove, ...options }) };
}

describe("notes of creations", () => {
    it("removes what an interrupted creation made, once", async () => {
        noteCreation(directory, "phone", made("ccc-a-phone"));
        const first = settle();
        await first.done;
        expect(first.remove.mock.calls.map(([note]) => note.made.name)).toEqual(["ccc-a-phone"]);
        expect(readdirSync(directory)).toEqual([]);
    });

    it("leaves what a record uses, also under another device id", async () => {
        for (const record of [{ id: "phone" }, { id: "other", avdName: "ccc-a-phone" }, { id: "other", providerInstance: "ccc-a-phone" }]) {
            noteCreation(directory, "phone", made("ccc-a-phone"));
            const { remove, done } = settle({ records: () => [record] });
            await done;
            expect(remove).not.toHaveBeenCalled();
            expect(readdirSync(directory)).toEqual([]);
        }
    });

    it("does not look at a device that another command holds", async () => {
        noteCreation(directory, "busy", made("ccc-a-busy"));
        const { remove, done } = settle({ whenFree: () => Promise.reject(new Error("held")) });
        await done;
        expect(remove).not.toHaveBeenCalled();
        expect(readdirSync(directory)).toHaveLength(1);
    });

    it("keeps the note of what could not be removed, and goes on with the others", async () => {
        noteCreation(directory, "a", made("stays"));
        noteCreation(directory, "b", made("fails"));
        noteCreation(directory, "c", made("goes"));
        const remove = vi.fn((note: CreationNote) => {
            if (note.made.name === "fails") throw new Error("tool missing");
            return note.made.name === "goes";
        });
        await settle({ remove }).done;
        expect(remove).toHaveBeenCalledTimes(3);
        expect(readdirSync(directory)).toHaveLength(2);
    });

    it("forgets a creation only once its record is there", () => {
        noteCreation(directory, "phone", made("ccc-a-phone"));
        forgetRecordedCreations(directory, "phone", () => []);
        expect(readdirSync(directory)).toHaveLength(1);
        forgetRecordedCreations(directory, "phone", () => { throw new Error("unreadable"); });
        expect(readdirSync(directory)).toHaveLength(1);
        forgetRecordedCreations(directory, "phone", () => [{ id: "phone" }]);
        expect(readdirSync(directory)).toEqual([]);
    });

    it("does not remove a machine that was kept when its record was deleted", async () => {
        for (const record of [{ id: "phone" }, { id: "other", avdName: "ccc-a-phone" }, { id: "other", simulatorName: "ccc-a-phone" }]) {
            noteCreation(directory, "phone", made("ccc-a-phone"));
            noteCreation(directory, "tablet", made("ccc-a-tablet"));
            forgetCreationsOf(directory, record);
            const { remove, done } = settle();
            await done;
            expect(remove.mock.calls.map(([note]) => note.deviceId)).toEqual(["tablet"]);
        }
    });

    it("passes over files that are no notes", async () => {
        writeFileSync(join(directory, "x.creating.json"), "{\"deviceId\":1}");
        writeFileSync(join(directory, "y.creating.json"), "half");
        const { remove, done } = settle();
        await done;
        expect(remove).not.toHaveBeenCalled();
        expect(creationNote({ deviceId: "a", made: { name: "" } })).toBeNull();
    });
});

describe("the simulator of an interrupted creation", () => {
    const note = (facts: Partial<CreationNote["made"]>): CreationNote => ({ deviceId: "phone", made: { name: "ccc-a-phone", nameWasFree: false, ...facts } });
    const listed = (...udids: string[]) => udids.map(udid => ({ name: "ccc-a-phone", udid, state: "Shutdown" }));

    it("is the one that was not there before", () => {
        expect(simulatorOfCreation(note({ before: ["KEPT"] }), listed("KEPT", "NEW"), [])).toEqual({ kind: "made", udid: "NEW" });
        expect(simulatorOfCreation(note({ before: ["KEPT"] }), listed("KEPT"), [])).toEqual({ kind: "absent" });
    });

    it("stays while it runs, or is still being made", () => {
        for (const state of ["Booted", "Booting", "Creating", undefined]) {
            expect(simulatorOfCreation(note({ before: [] }), [{ name: "ccc-a-phone", udid: "NEW", state }], [])).toEqual({ kind: "unknown" });
        }
    });

    it("is not guessed", () => {
        expect(simulatorOfCreation(note({}), listed("ONE"), [])).toEqual({ kind: "unknown" });
        expect(simulatorOfCreation(note({ before: [] }), listed("ONE", "TWO"), [])).toEqual({ kind: "unknown" });
        expect(simulatorOfCreation(note({ before: [] }), listed("ONE"), [{ id: "other", udid: "ONE" }])).toEqual({ kind: "unknown" });
        expect(simulatorOfCreation(note({ before: [] }), listed("ONE"), [{ id: "other", simulatorName: "ccc-a-phone" }])).toEqual({ kind: "unknown" });
    });
});
