import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { killedAfter, type Operation } from "./helpers/killed.js";
import { at, git, repository, useRepositoryHome } from "./helpers/repository-home.js";
import { open, remove } from "./helpers/workspace-commands.js";

useRepositoryHome();
const module = new URL("./helpers/workspace-commands.ts",import.meta.url);

/** Commands of Git that change nothing, and the private copies of settings. To be killed after them is the same as after the step before. */
const idle = /^spawnSync git .* (rev-parse|worktree list|config --(list|get|file \S+ --get)\S*|ls-files|status|cat-file|show-ref|for-each-ref|check-ignore|diff\S*|symbolic-ref (-q|--quiet|--short)) ?|ccc-git-view-/;
/** Processes start much slower on Windows, and on the Macs that run the tests. */
const share = process.platform === "linux" ? 5 : 15;
/** Kills the operation after steps that change something, each time in a place of its own. An ordinary run takes only a share. EVERY_STEP=1 takes all. */
async function killed(prepare: () => Promise<string>, operation: (place: string) => Operation, check: (place: string) => Promise<void>) {
    const {steps,error} = await killedAfter(0,operation(await prepare()));
    if (error) throw error;
    const changing = steps.flatMap((step,index) => idle.test(step) ? [] : [index + 1]);
    expect(changing.length).toBeGreaterThan(5);
    const waiting = process.env.EVERY_STEP ? changing : changing.filter((_,index) => index % share === changing.length % share);
    await Promise.all(Array.from({length:4},async () => {
        for (let after; (after = waiting.shift()) !== undefined;) {
            const place = await prepare(), ended = await killedAfter(after,operation(place));
            try { await check(place); }
            catch (error) { throw new Error((error as Error).message + "\nKilled after step " + after + ": " + ended.steps.at(-1),{cause:error}); }
        }
    }));
}

let round = 0;
/** `nested`: a repository in another one. */
type Kind = "several" | "one" | "nested";
/** A folder with two repositories and other files, or one repository. */
function source(kind: Kind) {
    const name = "round-" + round++ + "/work", folder = at(name);
    if (kind !== "several") repository(name);
    if (kind === "nested") repository(name + "/inner");
    if (kind === "several") {
        for (const part of ["front","back"]) repository(name + "/" + part);
        writeFileSync(join(folder,"notes.txt"),"notes\n");
        mkdirSync(join(folder,"docs"));
        for (const file of ["a.md","b.md"]) writeFileSync(join(folder,"docs",file),file + "\n");
    }
    return folder;
}
const checkouts = (kind: Kind, folder: string) => ({several:["front","back"],one:[""],nested:["inner",""]})[kind].map(name => join(folder,name));
/** Everything beside the source that is no workspace of it. */
const strays = (folder: string) => readdirSync(dirname(folder)).filter(name => name !== "work" && name !== "work--feature");
const locks = (repository: string) => readdirSync(join(repository,".git")).filter(name => name.endsWith(".lock") || name.startsWith(".ccc-"));

function whole(kind: Kind, folder: string) {
    const workspace = folder + "--feature";
    for (const path of checkouts(kind,workspace)) {
        expect(git(path,"status","--porcelain","--",".",":(exclude)inner")).toBe("");
        expect(git(path,"symbolic-ref","--short","HEAD")).toBe("feature");
        expect(readFileSync(join(path,"a.txt"),"utf8")).toBe("one\n");
    }
    if (kind === "several") {
        expect(readdirSync(workspace).sort()).toEqual(["back","docs","front","notes.txt"]);
        expect(readdirSync(join(workspace,"docs")).sort()).toEqual(["a.md","b.md"]);
    }
    expect(strays(folder)).toEqual([]);
    for (const path of checkouts(kind,folder)) {
        expect(locks(path)).toEqual([]);
        expect(git(path,"worktree","list","--porcelain").match(/^worktree /gm)).toHaveLength(2);
    }
}

describe("a command that is killed", () => {
    it.each(["one","several","nested"] as const)("leaves a workspace of %s that the next one completes", async kind => {
        await killed(async () => source(kind),folder => ({module,operation:"open",args:[folder,"feature"]}),async folder => {
            expect((await open(folder,"feature")).messages).toEqual([]);
            whole(kind,folder);
        });
    });

    it.each(["one","several"] as const)("leaves nothing of a workspace of %s that it was removing in the way of a new one", async kind => {
        await killed(async () => {
            const folder = source(kind);
            await open(folder,"feature");
            return folder;
        },folder => ({module,operation:"remove",args:[folder,"feature"]}),async folder => {
            await open(folder,"feature");
            whole(kind,folder);
        });
    });

    it.each(["one","several","nested"] as const)("can remove a workspace of %s the next time", async kind => {
        await killed(async () => {
            const folder = source(kind);
            await open(folder,"feature");
            writeFileSync(join(checkouts(kind,folder + "--feature")[0],"mine.txt"),"mine\n");
            return folder;
        },folder => ({module,operation:"remove",args:[folder,"feature",true]}),async folder => {
            expect((await remove(folder,"feature",true)).errors).toEqual([]);
            expect(existsSync(folder + "--feature")).toBe(false);
            expect(strays(folder)).toEqual([]);
            for (const path of checkouts(kind,folder)) {
                expect(git(path,"worktree","list","--porcelain").match(/^worktree /gm)).toHaveLength(1);
                expect(locks(path)).toEqual([]);
            }
        });
    });

    /** What a workspace of each kind needs to be repaired for, with a file in it that only the user has. */
    async function broken(kind: Kind) {
        const folder = source(kind), [checkout] = checkouts(kind,folder + "--feature");
        await open(folder,"feature");
        writeFileSync(join(checkout,"mine.txt"),"mine\n");
        rmSync(kind === "one" ? join(folder,".git/worktrees") : join(checkout,".git"),{recursive:true});
        return folder;
    }
    it.each(["one","nested"] as const)("does not hide the files of a workspace of %s that it was repairing", async kind => {
        await killed(() => broken(kind),folder => ({module,operation:"open",args:[folder,"feature"]}),async folder => {
            const {messages} = await open(folder,"feature"), [checkout] = checkouts(kind,folder + "--feature");
            expect(messages.filter(message => !message.startsWith("Restored"))).toEqual([]);
            expect(readFileSync(join(checkout,"mine.txt"),"utf8")).toBe("mine\n");
            rmSync(join(checkout,"mine.txt"));
            whole(kind,folder);
        });
    });

    it("lets go of a branch that a failed repair still held for a folder that is gone", async () => {
        const folder = await broken("one"), ended = await killedAfter(1,{module,operation:"open",args:[folder,"feature"]},/^spawnSync git .*worktree add --no-checkout/);
        expect(ended.killed).toBe(true);
        // On a full disk the way back ends here.
        const [temporary] = strays(folder);
        rmSync(join(dirname(folder),temporary),{recursive:true});
        await open(folder,"feature");
        expect(readFileSync(join(folder + "--feature","mine.txt"),"utf8")).toBe("mine\n");
        rmSync(join(folder + "--feature","mine.txt"));
        whole("one",folder);
    });
});
