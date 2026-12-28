import * as fs from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { wholeLink } from "../repository/adapters/moving.js";
import { createWorkspace, isWorktreeWorkspace, repairWorkspace } from "../worktree.js";
import { at, git, home, repository, useRepositoryHome } from "./helpers/repository-home.js";
import { open, remove } from "./helpers/workspace-commands.js";

// Finder writes the syllables of a name taken apart, and Git on a Mac answers with them put together.
useRepositoryHome();
const apart = "작업 폴더 é".normalize("NFD"), together = apart.normalize("NFC");
const several = (folder: string) => { for (const part of ["front","back"]) repository(folder + "/" + part); return at(folder); };

it.each(["one","several"])("makes, opens and deletes a workspace below a folder that Finder named (%s)", async kind => {
    const name = apart + "/work", source = kind === "one" ? repository(name) : several(name);
    if (kind === "one") { repository("library"); git(source,"submodule","--quiet","add",at("library"),"lib"); git(source,"commit","-qm","lib"); }
    const {path} = await open(source,"feature");
    expect(isWorktreeWorkspace(path)).toBe(true);
    expect(repairWorkspace(source,path,"feature")).toEqual([]);
    await open(source,"feature");
    expect((await remove(source,"feature")).errors).toEqual([]);
    expect(fs.existsSync(path)).toBe(false);
    expect(fs.readdirSync(at(apart))).toEqual(["work"]);
    fs.mkdirSync(at(apart,"empty"));
    expect(() => createWorkspace(at(apart,"empty"),"feature")).toThrow();
});

it("puts the link of a working copy back without writing through what took its place", () => {
    const copy = at("copy"), link = join(copy,".git"), other = at("other"), before = "gitdir: ../main/.git/worktrees/copy\n";
    fs.mkdirSync(copy,{recursive:true}); fs.writeFileSync(link,before); fs.writeFileSync(other,"mine");
    const back = wholeLink(copy);
    expect(fs.readFileSync(link,"utf8")).toBe("gitdir: " + at("main/.git/worktrees/copy") + "\n");
    fs.rmSync(link); fs.symlinkSync(other,link);
    back();
    expect([fs.readFileSync(other,"utf8"),fs.lstatSync(link).isFile(),fs.readFileSync(link,"utf8")]).toEqual(["mine",true,before]);
    fs.rmSync(link); fs.symlinkSync(other,link);
    expect(() => wholeLink(copy)).toThrow();
});

describe("on a disk that opens both spellings of a name", () => {
    afterEach(() => { vi.doUnmock("node:fs"); vi.resetModules(); vi.unstubAllGlobals(); });
    /** The functions as a Mac runs them. The disk has the name as Finder wrote it. */
    async function onMac() {
        const disk = (path: fs.PathLike) => String(path).replaceAll(together,apart);
        // Like that of Node, it keeps the spelling that it was given.
        const realpathSync = Object.assign((path: string) => { const real = fs.realpathSync(disk(path)); return path.includes(together) ? real.replaceAll(apart,together) : real; },
            {native:(path: string) => fs.realpathSync.native(disk(path))});
        vi.resetModules();
        vi.doMock("node:fs",() => ({...fs,realpathSync,lstatSync:(path: string, options: object) => fs.lstatSync(disk(path),options)}));
        vi.stubGlobal("process",Object.create(process,{platform:{value:"darwin"}}));
        return import("../workspace/adapters/file-identity.js");
    }
    it("knows a folder by what it is and not by the spelling of its path", async () => {
        const real = fs.realpathSync(home), mine = join(real,apart,"work"), ofGit = join(real,together,"work");
        fs.mkdirSync(mine,{recursive:true}); fs.mkdirSync(join(real,"other"));
        fs.symlinkSync(join(real,apart),join(real,"link"));
        const {sameObservedPath,sameExistingObject,sameDirectExistingObject,captureDirectoryIdentity,assertDirectoryIdentity,observedRealpath} = await onMac();
        for (const same of [sameObservedPath,sameExistingObject,sameDirectExistingObject]) {
            expect(same(ofGit,mine),same.name).toBe(true);
            expect(same(ofGit,join(real,"other")),same.name).toBe(false);
        }
        expect(sameObservedPath(join(real,"link","work"),ofGit)).toBe(true);
        expect(sameDirectExistingObject(join(real,"link","work"),ofGit)).toBe(false);
        // Neither is there, for example after the folder was deleted.
        expect(sameObservedPath(join(ofGit,"gone"),join(mine,"gone"))).toBe(true);
        expect(observedRealpath(ofGit)).toBe(observedRealpath(mine));
        assertDirectoryIdentity(ofGit,captureDirectoryIdentity(mine));
    });
});
