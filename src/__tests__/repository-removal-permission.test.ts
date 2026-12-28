import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { nativeGit } from "../repository/adapters/git.js";
import { nativePlaces } from "../repository/adapters/places.js";
import { nativeStore } from "../repository/adapters/store.js";
import { createWorkingCopies } from "../repository/application/working-copies.js";
import type { Removals } from "../repository/ports/index.js";
import { at, git, repository, useRepositoryHome } from "./helpers/repository-home.js";

useRepositoryHome();

/** Nothing else removes a folder at the same time here. */
const removals: Removals = {during:(_path,work) => work(),isRunning:() => false};
const service = (containers?: Parameters<typeof createWorkingCopies>[0]["containers"]) => createWorkingCopies({containers,git:nativeGit,places:nativePlaces,store:nativeStore(),projects:{located:() => []} as never,
    sessionsIn:async () => ({here:[],unlocated:[]}),outsideUsers:async () => 0,removals});
const branches = (folder: string) => git(folder,"for-each-ref","--format=%(refname:short)","refs/heads").split("\n");
/** A repository with one more folder on the new branch `x`. */
function second() {
    const folder = repository("work"), copy = at("copy");
    git(folder,"worktree","add","--quiet","-b","x",copy);
    const link = nativeGit.link(copy);
    if (link.kind !== "worktree") throw new Error("Not a worktree");
    return {folder,copy,link,common:link.common,head:git(folder,"rev-parse","HEAD")};
}

it("gives permission to remove only for what the user saw", async () => {
    const {folder,copy,link,common,head} = second(), folders = service(), options = {links:link,branch:"x"};
    writeFileSync(join(common,"info/exclude"),"*.log\n");
    writeFileSync(join(copy,"a.log"),"x");
    const seen = await folders.look(copy,options), code = (...args: Parameters<typeof folders.clear>) => folders.clear(...args).refused?.code;
    expect(code(common,seen,{head})).toBe("changed");
    expect(code(common,seen,{head:"0".repeat(40),contents:seen.contents})).toBe("changed");
    expect(code(common,seen,{head,contents:seen.contents,missing:true})).toBe("changed");
    // Nobody has looked into a folder that came back after the plan to forget it.
    expect(code(common,await folders.look(copy,{gone:common}),{})).toBe("changed");
    writeFileSync(join(copy,"new.txt"),"x");
    expect(code(common,await folders.look(copy,options),{head,contents:seen.contents})).toBe("dirty");
    rmSync(join(copy,"new.txt"));

    const agreed = {head,contents:seen.contents}, {end,deletion} = await folders.checkBranch(common,"x",copy,head);
    expect(end).toBe("deleted");
    // Without its own permission the branch stays, and the user has to know that it goes.
    expect(folders.clear(common,seen,agreed).removal?.deletion).toBeUndefined();
    expect(code(common,seen,{...agreed,deletesBranch:false},{deletion})).toBe("changed");
    const {removal} = folders.clear(common,await folders.look(copy,options),agreed,{deletion});
    expect(await folders.remove(removal!)).toEqual({end:"deleted",containers:[]});
    expect([nativePlaces.exists(copy),branches(folder)]).toEqual([false,["main"]]);
});

it("takes back only what the same call has made, and only once", async () => {
    const {folder,copy,common,head} = second(), folders = service();
    const failed = folders.maker(common);
    await expect(failed.addBranch("x",head)).rejects.toThrow();
    await expect(failed.addFolder(copy,"main")).rejects.toMatchObject({code:"folder-in-way"});
    // Git would fill an empty folder of the user.
    mkdirSync(at("empty"));
    await expect(failed.addFolder(at("empty"),async () => {})).rejects.toMatchObject({code:"folder-in-way"});
    await failed.takeBack(true);
    expect([nativePlaces.exists(copy),nativePlaces.exists(at("empty")),branches(folder)]).toEqual([true,true,["main","x"]]);

    const own = folders.maker(common);
    await own.addBranch("y",head);
    await own.addFolder(at("mine"),"y");
    await own.takeBack(true);
    expect([nativePlaces.exists(at("mine")),branches(folder)]).toEqual([false,["main","x"]]);
    git(folder,"worktree","add","--quiet","-b","y",at("mine"));
    await own.takeBack(true);
    expect([nativePlaces.exists(at("mine")),branches(folder)]).toEqual([true,["main","x","y"]]);
});

it("takes the stopped containers that the user saw with the folder, and names those that stay", async () => {
    const {copy,link,common,head} = second(), gone: [string,string[],boolean][] = [];
    let stopped = ["ccc-copy-1","ccc-copy-1--p--work"];
    const folders = service({stopped:async path => path === copy ? stopped : [],async discard(path,names) {
        gone.push([path,names,nativePlaces.exists(copy)]);
        return names.slice(1);
    }});
    const seen = await folders.look(copy,{links:link}), agreed = {head,contents:seen.contents};
    expect(seen.containers).toEqual(stopped);
    expect(folders.clear(common,seen,{head}).refused?.code).toBe("changed");
    stopped = [...stopped,"ccc-copy-1--p--new"];
    expect(folders.clear(common,await folders.look(copy,{links:link}),agreed).refused?.code).toBe("changed");
    stopped.pop();
    const {removal} = folders.clear(common,await folders.look(copy,{links:link}),agreed);
    expect(await folders.remove(removal!)).toEqual({containers:["ccc-copy-1--p--work"]});
    expect(gone).toEqual([[copy,["ccc-copy-1","ccc-copy-1--p--work"],false]]);
});
