import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { nativeGit } from "../repository/adapters/git.js";
import { client } from "./helpers/repository-client.js";
import { at, git, id, refusal, repository, useRepositoryHome } from "./helpers/repository-home.js";

/** Somebody else acts exactly between two steps of CCC. Real Git and files. */
useRepositoryHome();
afterEach(() => { vi.restoreAllMocks(); });

function forking(name = "app") {
    const folder = repository(name), {projects,repositories} = client(), project = projects.open(folder).project.id;
    const [{id:own}] = repositories.list(project);
    return {folder,projects,repositories,project,async fork(branch: string) {
        const {checkouts:[made]} = await repositories.prepare({requestId:id(),project,repositories:[{repository:own,mode:"fork",branch}]});
        const copy = (await repositories.overview(project)).folders.find(f => f.checkout === made.checkout)!.copy!;
        return {copy,path:made.path};
    }};
}
const tip = (folder: string, branch: string) => git(folder,"rev-parse",branch);

it("inspects and removes a working copy only for the project it belongs to", async () => {
    const {folder,projects,repositories,project,fork} = forking(), {copy,path} = await fork("mine");
    const other = projects.open(repository("other")).project.id, seen = await repositories.inspect(project,copy);
    expect((await refusal(repositories.inspect(other,copy))).code).toBe("not-ours");
    expect((await refusal(repositories.clean({requestId:id(),project:other,copy,head:seen.head,contents:seen.contents}))).code).toBe("not-ours");
    expect([existsSync(join(path,"a.txt")),tip(folder,"mine")]).toEqual([true,seen.head]);
    await repositories.clean({requestId:id(),project,copy,head:seen.head,contents:seen.contents});
    expect(existsSync(path)).toBe(false);
});

it("makes no copy of a branch that somebody moved after CCC had chosen its commit", async () => {
    const {folder,projects,project,fork} = forking();
    git(folder,"branch","topic");
    writeFileSync(join(folder,"b.txt"),"b");
    git(folder,"add",".");
    git(folder,"commit","-qm","second");
    const {worktrees} = nativeGit, add = vi.spyOn(nativeGit,"addWorktree");
    // The last question to Git before the copy is recorded is who uses the branch.
    vi.spyOn(nativeGit,"worktrees").mockImplementationOnce(async common => {
        const known = await worktrees(common);
        git(folder,"branch","-f","topic","main");
        return known;
    });
    expect((await refusal(fork("topic"))).code).toBe("branch-exists");
    expect(add).not.toHaveBeenCalled();
    expect(tip(folder,"topic")).toBe(tip(folder,"main"));
    expect(git(folder,"worktree","list").split("\n")).toHaveLength(1);
    expect(projects.list().find(p => p.id === project)!.checkouts).toHaveLength(1);
});

it("keeps a copy usable whose removal Git refused", async () => {
    const {repositories,project,fork} = forking(), {copy,path} = await fork("mine");
    const look = () => repositories.inspect(project,copy);
    const clean = async () => {
        const {head,contents} = await look();
        return repositories.clean({requestId:id(),project,copy,head,contents});
    };
    const state = async () => {
        const {copies} = JSON.parse(readFileSync(at(".ccc/server/repositories/records.json"),"utf8")).content;
        return copies.map((c: {id: string; state: string}) => [c.id,c.state]);
    };
    const before = await state();
    expect(before).toEqual([[copy,"ready"]]);
    vi.spyOn(nativeGit,"removeWorktree").mockRejectedValueOnce(Object.assign(new Error("refused"),{code:"git-failed"}));
    await refusal(clean());
    expect(await state()).toEqual(before);
    // Work that begins there afterwards is protected as in every other copy.
    writeFileSync(join(path,"new.txt"),"mine");
    expect((await look()).objections.length).toBeGreaterThan(0);
    await refusal(clean());
    expect(readFileSync(join(path,"new.txt"),"utf8")).toBe("mine");
    renameSync(join(path,"new.txt"),at("new.txt"));
    expect(await clean()).toEqual({removed:path,branch:"deleted"});
    expect(await state()).toEqual([]);
});
