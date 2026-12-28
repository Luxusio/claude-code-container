import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { hostGit } from "../git/adapters/host-git.js";

vi.mock("node:child_process",async original => {
    const real = await original<typeof import("node:child_process")>();
    return {...real,spawnSync:vi.fn(real.spawnSync)};
});

it("starts Git of the terminal without a window of its own", () => {
    const folder = mkdtempSync(join(tmpdir(),"ccc-hidden-"));
    try {
        hostGit("git",["init","-q"],{cwd:folder});
        hostGit("git",["status","--porcelain"],{cwd:folder});
        const options = vi.mocked(spawnSync).mock.calls.map(call => call[2]);
        expect(options.length).toBeGreaterThan(2);
        expect(options.every(option => option?.windowsHide === true)).toBe(true);
    } finally { rmSync(folder,{recursive:true,force:true}); }
});
