import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { nativeGit } from "../repository/adapters/git.js";
import { nativePlaces } from "../repository/adapters/places.js";
import { nativeStore } from "../repository/adapters/store.js";
import { createWorkingCopies } from "../repository/application/working-copies.js";
import { leftText, type LeftContainer } from "../repository/domain/index.js";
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
    const folders = service({stopped:async paths => new Map(paths.includes(copy) ? [[copy,stopped]] : []),async discard(path,names) {
        gone.push([path,names,nativePlaces.exists(copy)]);
        return [{name:names[1],why:"work"}];
    }});
    const seen = await folders.look(copy,{links:link}), agreed = {head,contents:seen.contents};
    expect(seen.containers).toEqual(stopped);
    expect(folders.clear(common,seen,{head}).refused?.code).toBe("changed");
    stopped = [...stopped,"ccc-copy-1--p--new"];
    expect(folders.clear(common,await folders.look(copy,{links:link}),agreed).refused?.code).toBe("changed");
    stopped.pop();
    const {removal} = folders.clear(common,await folders.look(copy,{links:link}),agreed);
    expect(await folders.remove(removal!)).toEqual({containers:[{name:"ccc-copy-1--p--work",why:"work"}]});
    expect(gone).toEqual([[copy,["ccc-copy-1","ccc-copy-1--p--work"],false]]);
});

it("leaves the containers of whoever is at an earlier place of a moved copy now", async () => {
    const {folder,copy,common} = second(), now = at("moved"), asked: string[][] = [];
    git(folder,"worktree","move",copy,now);
    const link = nativeGit.link(now), id = randomUUID(), repo = randomUUID();
    if (link.kind !== "worktree") throw new Error("Not a worktree");
    const record = (path: string) => ({id:randomUUID(),project:randomUUID(),repository:repo,path,branch:"x",state:"ready",request:randomUUID(),start:"main",
        base:{ref:"main",sha:"0".repeat(40)},newBranch:true,at:1});
    nativeStore().update(records => {
        records.repositories.push({id:repo,kind:"folder",name:"a",common} as never);
        records.copies.push({...record(copy),id,identity:nativePlaces.identity(now)} as never);
    });
    const folders = service({async stopped(paths) { asked.push(paths); return new Map(); },discard:async () => []});
    await folders.look(now,{links:link});
    // Another copy is known there, although its disk is away. Then there is a folder.
    nativeStore().update(records => { records.copies.push(record(copy) as never); });
    await folders.look(now,{links:link});
    nativeStore().update(records => { records.copies.pop(); });
    // Its drive does not answer, so nobody can say what is there.
    const away = vi.spyOn(nativePlaces,"isAway").mockImplementation(path => path === copy);
    try { await folders.look(now,{links:link}); } finally { away.mockRestore(); }
    repository("copy");
    await folders.look(now,{links:link});
    expect(asked).toEqual([[now,copy],[now],[now],[now]]);
});
it("names the command that deletes a container only where nothing is lost by it", () => {
    const text = (why: LeftContainer["why"]) => leftText([{name:"ccc-a",why}])!;
    for (const why of ["used","runs","work","unverified","unknown"] as const) expect(text(why)).not.toContain("docker rm");
    expect(text("failed")).toContain("docker rm ccc-a");
    expect(leftText([])).toBeUndefined();
});
