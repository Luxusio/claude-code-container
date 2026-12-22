import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { expect, it } from "vitest";
import { ask, ruleOf } from "../../git/adapters/process.js";
import { maybe, read, text, write, writeWithout, type Place, type Trusted } from "../../git/adapters/run.js";
import { run } from "../../repository/adapters/safe-git.js";

/** Never called: `npx tsc -p tsconfig.architecture.json` checks it. */
function contract(cwd: string, place: Place, trusted: Trusted) {
    const unchecked = {cwd}, names: string[] = [];
    void read(unchecked,["worktree","list","--porcelain"]);
    void text(unchecked,["remote"]);
    void maybe(unchecked,["symbolic-ref","--quiet","HEAD"]);
    void run(["rev-parse","HEAD"],cwd);
    void read(place,["log",...names]);
    void write(trusted,["worktree","add",...names]);
    void writeWithout(place,["reset","--hard"]);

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

it("refuses at run time what the types refuse, so that a cast does not help", async () => {
    const rule = (...args: string[]) => ruleOf(args as unknown as Parameters<typeof ruleOf>[0]);
    expect([rule("remote").kind,rule("worktree","list","-z").kind,rule("worktree","add","/x").kind,rule("log").kind]).toEqual(["safe","safe","change","question"]);
    for (const args of [["remote","update"],["worktree","prune"],["config","a.b","c"],["symbolic-ref","--quiet","HEAD","refs/heads/x"],["bisect"]])
        expect(() => rule(...args)).toThrow("Not a known Git command");
    await expect(ask(["for-each-ref","--format=%(signature)"],{cwd:"/"})).rejects.toThrow("Not a safe question");
});

it("lets no other file start Git", async () => {
    const root = fileURLToPath(new URL("../../../",import.meta.url)), lint = new ESLint({cwd:root});
    const found = async (code: string, file: string) => (await lint.lintText(code,{filePath:join(root,file)}))[0].messages.map(m => m.ruleId);
    const calls = ['spawn("git",[]);','child.execFileSync("git",["status"]);','execSync("git status");','execSync(`git -C ${x} status`);','runner("git",[]);'];
    for (const call of calls) expect(await found(call,"src/files/adapters/x.ts"),call).toEqual(["no-restricted-syntax"]);
    for (const file of ["src/git/adapters/process.ts","src/worktree.ts"]) expect(await found(calls[0],file)).toEqual([]);
    expect(await found('spawn("gitk"); z.literal("git"); /x/.exec(git);',"src/files/adapters/x.ts")).toEqual([]);
},60000);
