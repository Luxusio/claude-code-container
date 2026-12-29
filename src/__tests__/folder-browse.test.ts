import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { browseFolders } from "../project/adapters/browse.js";
import { nativeProjects } from "../project/composition/native.js";
import { shortFolder } from "./helpers/short-folder.js";

let home: string;
beforeEach(() => { home = shortFolder("ccc-b-"); vi.stubEnv("HOME",home); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

it("lists the folders of the home folder, and what is a repository or connected", async () => {
    for (const path of ["b10","b9/.git","A","work/inner",".hidden","worktree"]) mkdirSync(join(home,path),{recursive:true});
    writeFileSync(join(home,"file"),"");
    writeFileSync(join(home,"worktree/.git"),"gitdir: elsewhere");
    symlinkSync(join(home,"work"),join(home,"link"));
    const projects = nativeProjects(), {project} = projects.open(join(home,"work"));
    const all = projects.list(true);
    rmSync(join(home,"AppData"),{recursive:true,force:true}); // programs of Windows make it in every home folder
    expect(await browseFolders(all)).toEqual({path:home,parent:join(home,".."),
        entries:[{name:"A",repository:false},{name:"b9",repository:true},{name:"b10",repository:false},
        {name:"work",repository:false,project:project.id},{name:"worktree",repository:true}]});
    expect(await browseFolders(all,join(home,"work"))).toEqual({path:join(home,"work"),parent:home,entries:[{name:"inner",repository:false}]});
    // Typed by hand a link is followed, and the answer says where it led.
    expect((await browseFolders(all,join(home,"link"))).path).toBe(join(home,"work"));
    // Above a drive of Windows are the others.
    expect((await browseFolders([],"/")).parent).toBe(process.platform === "win32" ? "\\" : undefined);
});

it("refuses what is no readable folder", async () => {
    writeFileSync(join(home,"file"),"");
    mkdirSync(join(home,"closed"));
    for (const path of ["work","../x","/a\0b"])
         await expect(browseFolders([],path),path).rejects.toThrow(expect.objectContaining({code:"folder-invalid"}));
    // Pasted from a file manager, or meant as the way to its folder. That it is a full path helps nobody.
    await expect(browseFolders([],join(home,"file"))).rejects.toThrow(expect.objectContaining({code:"folder-file"}));
    await expect(browseFolders([],join(home,"none"))).rejects.toThrow(expect.objectContaining({code:"folder-missing"}));
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    chmodSync(join(home,"closed"),0);
    try { await expect(browseFolders([],join(home,"closed"))).rejects.toThrow(expect.objectContaining({code:"folder-unreadable"})); }
    finally { chmodSync(join(home,"closed"),0o700); }
});

it("stops at 500 folders and says so", async () => {
    for (let i = 0; i < 501; i++) mkdirSync(join(home,"d" + i));
    const {entries,cut} = await browseFolders([]);
    expect([entries.length,cut,entries[0].name,entries[499].name]).toEqual([500,true,"d0","d499"]);
    rmSync(join(home,"d500"),{recursive:true});
    expect(await browseFolders([])).not.toHaveProperty("cut");
});

it("waits for no folder that does not answer, asks it once, and goes on without it", async () => {
    vi.resetModules();
    const never = vi.fn(() => new Promise<never>(() => {}));
    vi.doMock("node:fs/promises",async original => ({...await original<object>(),access:never}));
    try {
        const {browseFolders:browse} = await import("../project/adapters/browse.js");
        for (const name of ["a","b","c","d"]) mkdirSync(join(home,name));
        const entries = ["a","b","c","d"].map(name => ({name,repository:false}));
        expect((await browse([])).entries).toEqual(entries);
        // A clock may still show a last millisecond after the first one. Two threads at most are ever given away.
        expect([1,2]).toContain(never.mock.calls.length);
        expect((await browse([])).entries).toEqual(entries);
        expect(never.mock.calls.length).toBeLessThanOrEqual(2);
    } finally { vi.doUnmock("node:fs/promises"); vi.resetModules(); }
});
