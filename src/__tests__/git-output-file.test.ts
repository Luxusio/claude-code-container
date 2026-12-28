import { mkdtempSync, rm, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

const busy = () => Object.assign(new Error("EBUSY: resource busy or locked"),{code:"EBUSY"});
vi.mock("node:fs",async original => {
    const real = await original<typeof import("node:fs")>();
    return {...real,rm:vi.fn((...args: unknown[]) => { (args.at(-1) as (error: Error) => void)(busy()); }),
        rmSync:vi.fn((path: string, options?: object) => { if (path.includes("ccc-git-")) throw busy(); real.rmSync(path,options); })};
});
vi.mock("@ccc/device-lab/program-search.js",() => ({hostProgram:(name: string) => name}));

it("ends a change on Windows although a virus scanner holds the file with its output", async () => {
    const folder = mkdtempSync(join(tmpdir(),"ccc-output-")), system = process.platform;
    try {
        Object.defineProperty(process,"platform",{value:"win32"});
        const {change} = await import("../git/adapters/process.js");
        expect((await change(folder,["init","-q"])).code).toBe(0);
        const [[path]] = vi.mocked(rm).mock.calls;
        expect(String(path)).toContain("ccc-git-");
        Object.defineProperty(process,"platform",{value:system});
        const real = await vi.importActual<typeof import("node:fs")>("node:fs");
        real.rmSync(path,{force:true});
    } finally { Object.defineProperty(process,"platform",{value:system}); rmSync(folder,{recursive:true,force:true}); }
});
