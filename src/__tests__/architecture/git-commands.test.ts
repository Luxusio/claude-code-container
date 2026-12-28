import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { expect, it } from "vitest";
import { ask, ruleOf } from "../../git/adapters/process.js";
import { maybe, read, text, write, writeWithout, type Place, type Source, type Trusted } from "../../git/adapters/run.js";
import { run } from "../../repository/adapters/safe-git.js";
import type { createRepositories } from "../../repository/application/repositories.js";
import type { Removal, Seen, WorkingCopies } from "../../repository/application/working-copies.js";

/** Never called: `npx tsc -p tsconfig.architecture.json` checks it. */
function contract(cwd: string, place: Place, source: Source, trusted: Trusted) {
    const unchecked = {cwd}, names: string[] = [];
    void read(unchecked,["worktree","list","--porcelain"]);
    void text(unchecked,["remote"]);
    void maybe(unchecked,["symbolic-ref","--quiet","HEAD"]);
    void run(["rev-parse","HEAD"],cwd);
    void read(place,["log",...names]);
    void write(trusted,["worktree","add",...names]);
    void writeWithout(source,["reset","--hard"]);

    // @ts-expect-error The hook post-checkout of the repository would run.
    void read(unchecked,["worktree","add","/x"]);
    // @ts-expect-error It contacts every remote, with the programs that the settings name.
    void read(unchecked,["remote","update"]);
    // @ts-expect-error The same, hidden behind a list.
    void read(unchecked,["remote",...names]);
    // @ts-expect-error A filter would run.
    void read(unchecked,["status"]);
    // @ts-expect-error A program for signatures or text would run.
    void text(unchecked,["log","-1"]);
    // @ts-expect-error A filter would run to compare the files.
    void maybe(unchecked,["ls-files","--modified"]);
    // @ts-expect-error The same, behind the option that makes the command safe.
    void read(unchecked,["ls-files","--stage","--modified"]);
    // @ts-expect-error The program for signatures would run to put them in order.
    void read(unchecked,["for-each-ref","--sort=signature"]);
    // @ts-expect-error The program for signatures would run.
    void maybe(unchecked,["for-each-ref","--format=%(*signature)"]);
    // @ts-expect-error A filter would run.
    void read(unchecked,["cat-file","--filters","HEAD:a"]);
    // @ts-expect-error This writes a setting.
    void read(unchecked,["config","core.hooksPath","/x"]);
    // @ts-expect-error This writes a setting.
    void read(unchecked,["config","--replace-all","core.hooksPath","/x"]);
    // @ts-expect-error This moves HEAD.
    void read(unchecked,["symbolic-ref","--quiet","HEAD","refs/heads/x"]);
    // @ts-expect-error A question changes nothing, whatever it may see.
    void read(place,["worktree","remove","/x"]);
    // @ts-expect-error A question changes nothing, whatever it may see.
    void read(place,["commit"]);
    // @ts-expect-error Nobody has allowed the commands of this repository.
    void write(place,["commit"]);
    // @ts-expect-error The same for the repositories.
    void run(["status"],cwd);
    // @ts-expect-error The same for the repositories.
    void run(["worktree","add","/x"],cwd);
    // @ts-expect-error Nobody has decided what this one may see.
    void ask(["bisect","run","x"],{cwd});
}
void contract;
/** The same for removals: only a look leads to one. */
async function removals(folders: WorkingCopies, seen: Seen, ports: Parameters<typeof createRepositories>[0]) {
    const {removal} = folders.clear("/c",seen,{});
    // @ts-expect-error The look may have been refused.
    void folders.remove(removal);
    if (removal) void folders.remove(removal);
    // @ts-expect-error A free path is no permission.
    void folders.remove({common:"/c",folder:{path:"/x",force:true}});
    // @ts-expect-error Nor is an object that looks like one.
    const same: Removal = {common:"/c",folder:{path:"/x",force:true},cleared:true};
    void same;
    const {status,facts,ignored,tags,contents,submodules,path} = seen;
    // @ts-expect-error Somebody else than `look` has put this together.
    void folders.clear("/c",{status,facts,ignored,tags,contents,submodules,path},{});
    // @ts-expect-error Only what this call made is taken back, so there is no path to give.
    void folders.maker("/c").takeBack(true,"/x");
    // @ts-expect-error The repositories cannot go around the look.
    void ports.git.removeWorktree("/c","/x",true);
    // @ts-expect-error The repositories cannot go around the look.
    void ports.git.deleteBranch("/c","x","1");
}
void removals;

const root = fileURLToPath(new URL("../../../",import.meta.url));
it("removes working copies and branches in one place each", () => {
    // src/workspace belongs to the older `ccc @branch` command, which has checks of its own.
    const sources = readdirSync(join(root,"src"),{recursive:true,encoding:"utf8"}).map(name => "src/" + name.replaceAll("\\","/"))
        .filter(name => name.endsWith(".ts") && !name.startsWith("src/__tests__/") && !name.startsWith("src/workspace/"));
    const using = (pattern: RegExp) => sources.filter(file => pattern.test(readFileSync(join(root,file),"utf8")));
    expect(using(/"worktree",\s*"(remove|prune)"/)).toEqual(["src/repository/adapters/git.ts"]);
    expect(using(/"update-ref",\s*"-d"|"branch",\s*"(-d|-D|--delete)"/).sort()).toEqual(["src/git/adapters/branches.ts","src/repository/adapters/git.ts"]);
    // The adapter behind them is used by the shared service alone.
    expect(using(/\.(removeWorktree|deleteBranch)\(/)).toEqual(["src/repository/application/working-copies.ts"]);
});

it("refuses at run time what the types refuse, so that a cast does not help", async () => {
    const rule = (...args: string[]) => ruleOf(args as unknown as Parameters<typeof ruleOf>[0]);
    expect([rule("remote").kind,rule("worktree","list","-z").kind,rule("worktree","add","/x").kind,rule("log").kind]).toEqual(["safe","safe","change","question"]);
    for (const args of [["worktree","prune"],["config","a.b","c"],["bisect"]]) expect(() => rule(...args)).toThrow("Not a known Git command");
    const strange = [["remote","update"],
        ["symbolic-ref","--quiet","HEAD","refs/heads/x"],["symbolic-ref","--quiet","--delete"],["ls-files","--stage","--modified"],
        ["for-each-ref","--sort=signature"],["for-each-ref","--format=%(*signature)"],["for-each-ref","--format=%(signature)"],["for-each-ref","--shell"],
        ["ls-tree","--unknown","HEAD"],["rev-parse","--parseopt"],["config","--get","--edit"]];
    for (const args of strange) expect(() => rule(...args),args.join(" ")).toThrow("Not a known use of git " + args[0]);
    expect(["--sort=-committerdate","--contains=1234","refs/heads/x"].map(arg => rule("for-each-ref",arg).kind)).toEqual(["safe","safe","safe"]);
    await expect(ask(["for-each-ref","--sort=signature"] as unknown as Parameters<typeof ask>[0],{cwd:"/"})).rejects.toThrow("Not a known use");
});

it("lets no other file start Git", async () => {
    const lint = new ESLint({cwd:root});
    const found = async (code: string, file: string) => (await lint.lintText(code,{filePath:join(root,file)}))[0].messages.map(m => m.ruleId);
    // It has to exist, because the rules with types ask the project for it.
    const other = "src/files/adapters/checkout-files.ts";
    const calls = ['spawn("git",[]);','child.execFileSync("git",["status"]);','execSync("git status");','execSync(`git -C ${x} status`);','runner("git",[]);'];
    for (const call of calls) expect(await found(call,other),call).toEqual(["no-restricted-syntax"]);
    for (const file of ["src/git/adapters/process.ts","src/worktree.ts"]) expect(await found(calls[0],file)).toEqual([]);
    expect(await found('spawn("gitk"); z.literal("git"); /x/.exec(git);',other)).toEqual([]);
});
