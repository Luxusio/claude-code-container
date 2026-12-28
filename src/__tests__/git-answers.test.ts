import { mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { describeCheckout, hasBranch } from "../integration/adapters/checkout.js";
import { read } from "../git/adapters/run.js";
import { nativeGit } from "../repository/adapters/git.js";
import { code, gitSandbox, type GitSandbox } from "./helpers/git-repository.js";
import { standIn } from "./helpers/programs.js";

// "There is none" and "Git could not look" are two answers.
let box: GitSandbox;
beforeEach(() => {
    box = gitSandbox();
    box.git("commit","-q","--allow-empty","-m","one");
});
afterEach(() => {
    vi.unstubAllEnvs();
    box.close();
});

it("tells a folder without a remote or branch from one that Git cannot read", async () => {
    const plain = join(box.home,"plain");
    mkdirSync(plain);
    expect([await describeCheckout(plain),await hasBranch(plain,"main")]).toEqual([{},false]);
    expect(await describeCheckout(box.root)).toEqual({branch:"main"});
    expect([await hasBranch(box.root,"main"),await hasBranch(box.root,"other")]).toEqual([true,false]);
    box.git("switch","-q","--detach");
    expect(await describeCheckout(box.root)).toEqual({});
    const refused = async (folder: string) => {
        expect(await code(describeCheckout(folder)),folder).toBe("failed");
        expect(await code(hasBranch(folder,"main")),folder).toBe("failed");
    };
    await refused(join(box.home,"gone"));
    const config = box.get(".git/config");
    box.put(".git/config","[broken\n");
    await refused(box.root);
    box.put(".git/config",config);
    vi.stubEnv("PATH",plain);
    await refused(box.root);
});

it("sees a cherry-pick or revert between two of its commits as unfinished, like the Git panel", async () => {
    const common = join(box.root,".git"), save = (content: string) => {
        box.put("f",content);
        box.git("add","f");
        box.git("commit","-qm",content);
    };
    for (const content of ["1\n","2\n","3\n","4\n"]) save(content);
    expect(nativeGit.operation(common)).toBeUndefined();
    expect(() => box.git("revert","--no-edit","HEAD~1","HEAD~2")).toThrow();
    expect(nativeGit.operation(common)).toBe("revert");
    box.git("commit","-qam","by hand");
    // Now only the list of Git is left.
    expect(nativeGit.operation(common)).toBe("revert");
    expect((await box.feature().status()).operation).toMatchObject({kind:"revert",waiting:true});
    box.git("revert","--quit");
    expect(nativeGit.operation(common)).toBeUndefined();
});

it("does not say that a repository has no address or a commit is not merged if Git could not look", async () => {
    const common = join(box.root,".git"), first = box.git("rev-parse","HEAD");
    box.git("commit","-q","--allow-empty","-m","two");
    const second = box.git("rev-parse","HEAD");
    expect(await nativeGit.origin(common)).toEqual({});
    expect([await nativeGit.ancestor(common,first,second),await nativeGit.ancestor(common,second,first)]).toEqual([true,false]);
    expect(await code(nativeGit.ancestor(common,"1".repeat(40),second))).toBe("git-failed");
    writeFileSync(join(common,"config"),"[broken\n");
    expect(await code(nativeGit.origin(common))).toBe("git-failed");
});

it("does not take what Git said before its time was up for the whole answer", async () => {
    const slow = join(box.home,"slow");
    mkdirSync(slow);
    standIn(slow,"git","echo refs/heads/one; exec sleep 5");
    vi.stubEnv("PATH",slow + delimiter + process.env.PATH);
    expect(await code(read({cwd:box.home},["remote"],{timeout:500}))).toBe("git-slow");
});
