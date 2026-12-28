import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { commandsIn, settingsOf, trust } from "../git/adapters/settings.js";
import { createWorkspace, getWorkspacePath, initWithSubmodules, removeWorkspace } from "../worktree.js";
import { gitSandbox, type GitSandbox } from "./helpers/git-repository.js";

let box: GitSandbox, warned: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
    box = gitSandbox();
    warned = vi.spyOn(console,"warn").mockImplementation(() => { /* read below */ });
    box.put("a.txt","plain\n");
    box.put("b.txt","plain\n");
    box.put(".gitattributes","a.txt filter=x\nb.txt filter=y\n");
    box.git("add","-A");
    box.git("commit","-qm","start");
});
afterEach(() => { warned.mockRestore(); box.close(); });

/** A program that leaves its name and changes what passes through it. */
function trap(name: string, file = join(box.home,name), then = "sed s/plain/changed/") {
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file,`#!/bin/sh\necho "${name}" >> "${box.home}/ran"\n${then}\n`);
    chmodSync(file,0o755);
    return file.replaceAll("\\","/");
}
/** The same for a filter, which Git hands to a shell. The folder of a user can have a space in its name. */
const shell = (name: string, then?: string) => '"' + trap(name,undefined,then) + '"';
const ran = () => existsSync(join(box.home,"ran")) ? readFileSync(join(box.home,"ran"),"utf8").split("\n").filter(Boolean) : [];
const made = (branch: string) => {
    createWorkspace(box.root,branch);
    return readFileSync(join(getWorkspacePath(box.root,branch),"a.txt"),"utf8");
};

it("starts no hook and no filter that the repository names when it creates and removes a workspace", () => {
    for (const hook of ["post-checkout","reference-transaction","post-index-change"]) trap(hook,join(box.root,".git/hooks",hook));
    box.git("config","core.hooksPath",dirname(trap("post-checkout",join(box.home,"hooks/post-checkout"))));
    for (const kind of ["smudge","clean"]) box.git("config","filter.x." + kind,shell(kind));
    // Git would wait for the answer of a program that knows nothing of this protocol.
    box.git("config","filter.y.process",shell("process","exit 1"));
    box.git("config","filter.x.required","true");
    rmSync(join(box.home,"ran"),{force:true});

    expect(made("side")).toBe("plain\n");
    expect(warned.mock.calls.flat().join("\n")).toContain('"x"');
    // Git compares a file with a new time through the filter.
    writeFileSync(join(getWorkspacePath(box.root,"side"),"a.txt"),"plain\n");
    removeWorkspace(box.root,"side");
    expect(existsSync(getWorkspacePath(box.root,"side"))).toBe(false);
    expect(ran()).toEqual([]);
});

it("starts no filter that a repository inside names when it becomes a submodule", () => {
    const parent = join(box.home,"parent"), inner = join(parent,"inner");
    box.git("init","-q",inner);
    writeFileSync(join(inner,"a.txt"),"plain\n");
    writeFileSync(join(inner,".gitattributes"),"a.txt filter=x=y\n");
    box.git("-C",inner,"add","-A");
    box.git("-C",inner,"commit","-qm","inner");
    box.git("-C",inner,"config","filter.x=y.clean",shell("clean"));
    writeFileSync(join(inner,"a.txt"),"other\n");
    initWithSubmodules(parent);
    expect(box.git("-C",parent,"ls-files")).toContain("inner");
    expect(ran()).toEqual([]);
});

it("starts no filter that a submodule in the workspace names when the workspace is removed", () => {
    const origin = join(box.home,"origin");
    box.git("init","-q",origin);
    writeFileSync(join(origin,"a.txt"),"plain\n");
    writeFileSync(join(origin,".gitattributes"),"a.txt filter=x\n");
    box.git("-C",origin,"add","-A");
    box.git("-C",origin,"commit","-qm","origin");
    createWorkspace(box.root,"side");
    const workspace = getWorkspacePath(box.root,"side"), submodule = join(workspace,"lib");
    // It came after the workspace, so CCC could not link it to the source.
    box.git("-c","protocol.file.allow=always","submodule","add",origin,"lib");
    box.git("commit","-qm","lib");
    box.git("-C",workspace,"merge","-q",box.git("rev-parse","HEAD").trim());
    box.git("-C",workspace,"-c","protocol.file.allow=always","submodule","update","--init");
    box.git("-C",submodule,"config","filter.x.clean",shell("clean"));
    // Git compares a file with a new time through the filter.
    writeFileSync(join(submodule,"a.txt"),"plain\n");
    expect(removeWorkspace(box.root,"side").errors).toEqual([]);
    expect(existsSync(workspace)).toBe(false);
    expect(ran()).toEqual([]);
});

it("removes one workspace after the other", () => {
    const branches = ["one","two","three"];
    for (const branch of branches) createWorkspace(box.root,branch);
    for (const branch of branches) {
        expect(removeWorkspace(box.root,branch).errors).toEqual([]);
        expect(existsSync(getWorkspacePath(box.root,branch))).toBe(false);
    }
});

it("runs a filter from the settings of the user", () => {
    box.git("config","--global","filter.x.smudge",shell("smudge"));
    box.git("config","--global","filter.x.required","true");
    // As `git lfs install --local` repeats what is already there.
    box.git("config","filter.x.smudge",box.git("config","--global","filter.x.smudge").trim());
    expect(made("side")).toBe("changed\n");
    expect(warned).not.toHaveBeenCalled();
});

it("runs a filter of the repository once the user has allowed it", async () => {
    box.git("config","filter.x.smudge",shell("smudge"));
    expect(made("before")).toBe("plain\n");
    trust(join(box.root,".git"),commandsIn((await settingsOf(box.root))!));
    expect(made("after")).toBe("changed\n");
});
