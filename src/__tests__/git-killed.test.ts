import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearPlaces } from "../git/adapters/settings.js";
import { gitSandbox, type GitSandbox } from "./helpers/git-repository.js";
import { killedAfter, killedAtEveryStep } from "./helpers/killed.js";

let box: GitSandbox;
beforeEach(() => { box = gitSandbox(); });
afterEach(() => box.close());

const save = (name: string, content: string) => { box.put(name,content); box.git("add",name); box.git("commit","-qm",name); return box.git("rev-parse","HEAD"); };
/** A rebase that waits for `a`, with two commits after it. */
function stop() {
    for (const name of readdirSync(box.root)) rmSync(join(box.root,name),{recursive:true,force:true});
    box.git("init","-q");
    save("a","1\n");
    box.git("switch","-qc","side"); save("a","side\n");
    box.git("switch","-q","main"); save("a","main\n"); save("b","1\n"); save("c","1\n");
    expect(() => box.git("rebase","side")).toThrow();
    box.put("a","both\n"); box.git("add","a");
}
const goOn = () => ({module:new URL("./helpers/git-continue.ts",import.meta.url),operation:"goOn",args:[box.root]});
const changes = () => join(box.home,".ccc/server/git-changes"), left = () => existsSync(changes()) ? readdirSync(changes()) : [];
/** The first look of the next server, after the last Git has ended. */
async function restarted() {
    const f = box.feature();
    // This process has done that already for the server before, so it is told to.
    await expect.poll(async () => { if (existsSync(changes())) clearPlaces(changes()); return left().filter(name => !name.includes("-kept-")); },{timeout:20000}).toEqual([]);
    return f;
}
const log = (at = "main") => box.git("log","--format=%s",at).split("\n"), all = ["c","b","a","a","a"];
/** The server ends right after it has started Git, and Git goes on alone. */
const kill = async () => expect((await killedAfter(2,goOn(),/^writeFileSync .*[\\/]process-\d+$/)).killed).toBe(true);
/** Git has done everything in the private folder, and nobody has looked yet. */
const finished = () => expect.poll(() => log().join(),{timeout:20000}).toBe(all.join());

// Node ends the programs that it has started with itself on Windows, so no Git goes on alone there. The last test holds everywhere.
const goesOnAlone = it.skipIf(process.platform === "win32");
describe("a server that is killed while a rebase goes on", () => {
    goesOnAlone("gets the result of Git from the next one", async () => {
        stop();
        await kill(); await finished();
        const status = await (await restarted()).status();
        expect([status.operation,status.kept,status.branch,status.changes]).toEqual([undefined,undefined,"main",[]]);
        expect(log("HEAD")).toEqual(all);
    });

    goesOnAlone("leaves what the user has done since then", async () => {
        stop();
        await kill(); await finished();
        box.git("rebase","--abort");
        save("d","1\n"); const mine = save("e","1\n");
        const status = await (await restarted()).status();
        expect([status.operation,status.branch,status.head,left()]).toEqual([undefined,"main",mine,[]]);
    });

    goesOnAlone("leaves a commit that no branch leads to, and names the one that Git had made", async () => {
        stop();
        box.git("branch","keep");
        // Git stops again at a second conflict, so its result is no branch.
        box.git("rebase","--abort");
        box.git("switch","-q","side"); save("c","side\n"); box.git("switch","-q","main");
        expect(() => box.git("rebase","side")).toThrow();
        box.put("a","both\n"); box.git("add","a");
        await kill();
        // Without a lock: `git status` writes the index when it can, and the Git that still runs would find it taken.
        await expect.poll(() => box.git("--no-optional-locks","status","--porcelain","--","c").slice(0,2),{timeout:20000}).toBe("AA");
        box.git("add","-A"); box.git("commit","-qm","mine");
        const mine = box.git("rev-parse","HEAD"), f = await restarted(), status = await f.status();
        expect([status.head,box.git("cat-file","-t",status.kept!.commit!)]).toEqual([mine,"commit"]);
        expect(status.kept!.commit).not.toBe(mine);
        // Neither the settings nor the programs of that time stay.
        expect(readdirSync(join(changes(),status.kept!.id)).sort()).toEqual(["state","state.json"]);
        await f.api("gitKeptForget",{id:status.kept!.id});
        expect([(await f.status()).kept,left(),box.git("rev-parse","HEAD")]).toEqual([undefined,[],mine]);
    });

    it("loses nothing, whenever that happens", async () => {
        const steps = await killedAtEveryStep(stop,goOn,async (_,{killed}) => {
            const f = await restarted(), status = await f.status();
            expect(status.kept).toBeUndefined();
            if (status.operation) {
                expect(killed).toBe(true);
                box.git("add","-A");
                await f.go({kind:"continue"});
            }
            expect(log()).toEqual(all);
            expect([box.git("symbolic-ref","HEAD"),box.git("status","--porcelain"),readdirSync(join(box.root,".git")).filter(name => /^\.|rebase|\.lock$/.test(name))]).toEqual(["refs/heads/main","",[]]);
        });
        expect(steps).toBeGreaterThan(20);
    },900000);
});
