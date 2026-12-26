// `ccc @branch rm` and the panels of the page follow the same rules. Real Git and files.
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { readLink } from "../git/adapters/files.js";
import { foldersBeingRemoved, withRepositoryLock } from "../git/adapters/lock.js";
import { nativeProjects } from "../project/composition/native.js";
import { objections } from "../repository/domain/index.js";
import { nativeWorkingCopies } from "../repository/composition/working-copies.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { withSharedRemoval, withSourceLocks, workInWorkspace } from "../workspace/composition/shared-rules.js";
import { createWorkspace, removeWorkspace } from "../worktree.js";
import { at, git, repository, useRepositoryHome } from "./helpers/repository-home.js";

useRepositoryHome();

const workspace = (source: string, branch: string) => createWorkspace(source,branch).workspacePath;
/** What the page says about the same folder. */
async function pageObjection(path: string) {
    const sessions = {list:async () => ({sessions:[]})} as unknown as FeatureContext["sessions"];
    const links = readLink(path);
    if (links.kind !== "worktree") throw new Error("not a working copy");
    const {facts} = await nativeWorkingCopies({projects:nativeProjects(),sessions},async () => 0).look(path,{links});
    return objections(facts)[0]?.message;
}
const work: [name: string, make: (path: string) => void][] = [
    ["a changed file",path => appendFileSync(join(path,"a.txt"),"mine\n")],
    ["a new file",path => writeFileSync(join(path,"new.txt"),"mine\n")],
    ["an edit that Git was told to skip",path => { git(path,"update-index","--skip-worktree","a.txt"); appendFileSync(join(path,"a.txt"),"secret\n"); }],
    ["a merge that has not ended",path => {
        git(path,"checkout","-q","-b","side"); git(path,"commit","-q","--allow-empty","-m","side");
        git(path,"checkout","-q","work"); git(path,"commit","-q","--allow-empty","-m","mine");
        git(path,"merge","-q","--no-commit","--no-ff","side");
    }],
    ["a locked worktree",path => { git(path,"worktree","lock",path); }],
    ["commits without a branch",path => { git(path,"checkout","-q","--detach"); git(path,"commit","-q","--allow-empty","-m","only here"); }],
];
describe("the work in a workspace",() => {
    it.each(work)("keeps %s, for the same reason as the page",async (_name,make) => {
        const source = repository("source"), path = workspace(source,"work");
        expect(await workInWorkspace(source,path)).toEqual([]);
        make(path);
        const reason = await pageObjection(path);
        expect(reason).toBeTruthy();
        const found = await workInWorkspace(source,path);
        expect(found).toHaveLength(1);
        expect(found[0]).toContain("workspace: " + reason);
    });
    it("keeps commits of a submodule that exist nowhere else",async () => {
        const origin = repository("origin"), source = repository("source"), path = workspace(source,"work"), lib = join(path,"lib");
        // The submodule came after the workspace, so CCC could not link it to the source.
        git(source,"submodule","add",origin.replaceAll("\\","/"),"lib");
        git(source,"commit","-qm","add lib");
        git(path,"merge","-q",git(source,"rev-parse","HEAD"));
        git(path,"submodule","update","--init");
        expect(await workInWorkspace(source,path)).toEqual([]);
        writeFileSync(join(lib,"a.txt"),"stashed\n");
        git(lib,"stash");
        expect((await workInWorkspace(source,path)).join()).toMatch(/exist nowhere else \(.*lib/);
        git(lib,"stash","drop");
        git(lib,"reflog","expire","--expire=now","--all");
        expect(await workInWorkspace(source,path)).toEqual([]);
        git(lib,"commit","-q","--allow-empty","-m","only here");
        git(path,"commit","-qam","use it");
        expect((await workInWorkspace(source,path)).join()).toMatch(/exist nowhere else \(.*lib/);
        git(lib,"push","-q","origin","HEAD:refs/heads/kept");
        expect(await workInWorkspace(source,path)).toEqual([]);
        expect(removeWorkspace(source,"work").errors).toEqual([]);
    });
    it("names ignored files, which Git deletes without a word",async () => {
        const source = repository("source"), path = workspace(source,"work");
        writeFileSync(join(path,".gitignore"),".env\n");
        git(path,"add","."); git(path,"commit","-qm","ignore");
        writeFileSync(join(path,".env"),"mine\n");
        expect(await workInWorkspace(source,path)).toEqual([expect.stringMatching(/^workspace: It contains ignored files \(.*\.env/)]);
    });
    it("looks at each repository of a workspace once, whether or not a repository is around them",async () => {
        for (const kind of ["around","folder"]) {
            const source = kind === "around" ? repository(kind) : at(kind);
            if (kind === "folder") mkdirSync(source);
            const names = ["api","web"];
            for (const name of names) repository(join(kind,name));
            const path = workspace(source,"work");
            for (const name of names) expect(readLink(join(path,name)).kind,kind + " " + name).toBe("worktree");
            expect(await workInWorkspace(source,path),kind).toEqual([]);
            for (const name of names) appendFileSync(join(path,name,"a.txt"),"mine\n");
            expect((await workInWorkspace(source,path)).map(text => text.split(":")[0]),kind).toEqual(names);
        }
    });
});
describe("the locks",() => {
    it("wait for a change of the page, and tell it which folder is being removed",async () => {
        const source = repository("source"), path = workspace(source,"work"), link = readLink(source), order: string[] = [];
        if (link.kind !== "repository") throw new Error("no repository");
        let held = () => {};
        const holds = new Promise<void>(done => { held = done; });
        const page = withRepositoryLock(link.common,async () => {
            held();
            await delay(500);
            order.push("page");
        },() => new Error("busy"),60_000);
        await holds;
        await Promise.all([page,withSourceLocks(source,async () => { order.push("command"); })]);
        expect(order).toEqual(["page","command"]);

        const during = await withSharedRemoval(source,path,false,refusals => ({refusals,folders:foldersBeingRemoved(),result:removeWorkspace(source,"work")}));
        expect(during).toMatchObject({refusals:[],folders:[path],result:{errors:[]}});
        expect(foldersBeingRemoved()).toEqual([]);
        expect(existsSync(path)).toBe(false);
    });
    it("give everything back after a failure",async () => {
        const source = repository("source"), path = workspace(source,"work");
        await expect(withSharedRemoval(source,path,true,() => { throw new Error("no"); })).rejects.toThrow("no");
        expect(foldersBeingRemoved()).toEqual([]);
        expect(await withSourceLocks(source,async () => "free")).toBe("free");
    });
});
