import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { browseFolders } from "../project/adapters/browse.js";
import { nativeProjects } from "../project/composition/native.js";
import { shortFolder } from "./helpers/short-folder.js";

let home: string;
beforeEach(() => { home = shortFolder("ccc-b-"); vi.stubEnv("HOME",home); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

it("lists the folders of the home folder, and what is a repository or connected", () => {
    for (const path of ["b10","b9/.git","A","work/inner",".hidden","worktree"]) mkdirSync(join(home,path),{recursive:true});
    writeFileSync(join(home,"file"),"");
    writeFileSync(join(home,"worktree/.git"),"gitdir: elsewhere");
    symlinkSync(join(home,"work"),join(home,"link"));
    const projects = nativeProjects(), {project} = projects.open(join(home,"work"));
    const all = projects.list(true);
    rmSync(join(home,"AppData"),{recursive:true,force:true}); // programs of Windows make it in every home folder
    expect(browseFolders(all)).toEqual({path:home,parent:join(home,".."),
        entries:[{name:"A",repository:false},{name:"b9",repository:true},{name:"b10",repository:false},
        {name:"work",repository:false,project:project.id},{name:"worktree",repository:true}]});
    expect(browseFolders(all,join(home,"work"))).toEqual({path:join(home,"work"),parent:home,entries:[{name:"inner",repository:false}]});
    // Typed by hand a link is followed, and the answer says where it led.
    expect(browseFolders(all,join(home,"link")).path).toBe(join(home,"work"));
    // Above a drive of Windows are the others.
    expect(browseFolders([],"/").parent).toBe(process.platform === "win32" ? "\\" : undefined);
});

it("refuses what is no readable folder", () => {
    writeFileSync(join(home,"file"),"");
    mkdirSync(join(home,"closed"));
    for (const path of ["work","../x","/a\0b",join(home,"file")])
         expect(() => browseFolders([],path),path).toThrow(expect.objectContaining({code:"folder-invalid"}));
    expect(() => browseFolders([],join(home,"none"))).toThrow(expect.objectContaining({code:"folder-missing"}));
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    chmodSync(join(home,"closed"),0);
    try { expect(() => browseFolders([],join(home,"closed"))).toThrow(expect.objectContaining({code:"folder-unreadable"})); }
    finally { chmodSync(join(home,"closed"),0o700); }
});

it("stops at 500 folders and says so", () => {
    for (let i = 0; i < 501; i++) mkdirSync(join(home,"d" + i));
    const {entries,cut} = browseFolders([]);
    expect([entries.length,cut,entries[0].name,entries[499].name]).toEqual([500,true,"d0","d499"]);
    rmSync(join(home,"d500"),{recursive:true});
    expect(browseFolders([])).not.toHaveProperty("cut");
});
