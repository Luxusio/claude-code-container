import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { releaseLocksOfEndedContainers } from "../device-lab-container-locks.js";

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });
function ownerWithLocks(hosts: string[]) {
    const owner = mkdtempSync(join(tmpdir(), "ccc-container-locks-"));
    folders.push(owner);
    const operations = join(owner, "android", "operations");
    mkdirSync(operations, { recursive: true });
    return { owner, operations, files: hosts.map((host, index) => {
        const file = index === 0 ? join(owner, "android", "devices.mutation.lock") : join(operations, `${index}.lock`);
        writeFileSync(file, JSON.stringify({ token: `token-${index}`, pid: process.pid, host }));
        return file;
    }) };
}

describe("locks that a container left behind", () => {
    it("go once no engine runs the container, and leave nothing behind", () => {
        const { owner, operations, files } = ownerWithLocks(["ccc-gone-a1b2", "ccc-gone-a1b2", "ccc-live-c3d4", "ccc-silent-e5f6", hostname(), "another-computer"]);
        const runs = vi.fn((name: string) => name === "ccc-live-c3d4" ? true : name === "ccc-silent-e5f6" ? "unknown" as const : false);
        expect(releaseLocksOfEndedContainers(owner, runs)).toEqual(files.slice(0, 2));
        expect(files.map(file => existsSync(file))).toEqual([false, false, true, true, true, true]);
        expect(readdirSync(operations)).toHaveLength(4);
        expect(runs.mock.calls.map(([name]) => name)).toEqual(["ccc-gone-a1b2", "ccc-live-c3d4", "ccc-silent-e5f6"]);
    });

    it("are not looked for in an engine when there is none", () => {
        const { owner, operations } = ownerWithLocks([]);
        writeFileSync(join(operations, "broken.lock"), "{");
        const runs = vi.fn(() => false);
        expect(releaseLocksOfEndedContainers(owner, runs)).toEqual([]);
        expect(releaseLocksOfEndedContainers(join(owner, "missing"), runs)).toEqual([]);
        expect(runs).not.toHaveBeenCalled();
    });
});
