// `ccc @branch rm` and the panels of the page follow the same rules. Real Git and files.
import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { readStableProcessStart } from "@ccc/device-lab/device-lab-process-identity.js";
import { readLink } from "../git/adapters/files.js";
import { foldersBeingRemoved, withRepositoryLock } from "../git/adapters/lock.js";
import { nativeFolders } from "../project/adapters/folders.js";
import { nativeProjects } from "../project/composition/native.js";
import { objections } from "../repository/domain/index.js";
import { nativeWorkingCopies } from "../repository/composition/working-copies.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { localSessionsIn } from "../terminal/adapters/local-sessions.js";
import { journalFile, ownerDirectory, preparePrivateDirectory, writeJournal } from "../terminal/adapters/state.js";
import { settleInterrupted } from "../workspace/composition/recovery.js";
import { withSharedRemoval, withSourceLocks, workInWorkspace } from "../workspace/composition/shared-rules.js";
import { createWorkspace, removeWorkspace } from "../worktree.js";
import { commandLimit } from "./helpers/limits.js";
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
        expect(await workInWorkspace(source,path,localSessionsIn)).toEqual([]);
        make(path);
        const reason = await pageObjection(path);
        expect(reason).toBeTruthy();
        const found = await workInWorkspace(source,path,localSessionsIn);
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
        expect(await workInWorkspace(source,path,localSessionsIn)).toEqual([]);
        writeFileSync(join(lib,"a.txt"),"stashed\n");
        git(lib,"stash");
        expect((await workInWorkspace(source,path,localSessionsIn)).join()).toMatch(/exist nowhere else \(.*lib/);
        git(lib,"stash","drop");
        git(lib,"reflog","expire","--expire=now","--all");
        expect(await workInWorkspace(source,path,localSessionsIn)).toEqual([]);
        git(lib,"commit","-q","--allow-empty","-m","only here");
        git(path,"commit","-qam","use it");
        expect((await workInWorkspace(source,path,localSessionsIn)).join()).toMatch(/exist nowhere else \(.*lib/);
        git(lib,"push","-q","origin","HEAD:refs/heads/kept");
        expect(await workInWorkspace(source,path,localSessionsIn)).toEqual([]);
        expect(removeWorkspace(source,"work").errors).toEqual([]);
    });
    it("names ignored files, which Git deletes without a word",async () => {
        const source = repository("source"), path = workspace(source,"work");
        writeFileSync(join(path,".gitignore"),".env\n");
        git(path,"add","."); git(path,"commit","-qm","ignore");
        writeFileSync(join(path,".env"),"mine\n");
        expect(await workInWorkspace(source,path,localSessionsIn)).toEqual([expect.stringMatching(/^workspace: It contains ignored files \(.*\.env/)]);
    });
    it("is named completely, not only the first of it",async () => {
        const source = repository("source"), path = workspace(source,"work");
        writeFileSync(join(path,".gitignore"),".env\n"); writeFileSync(join(path,".env"),"mine\n");
        git(path,"checkout","-q","--detach"); git(path,"commit","-q","--allow-empty","-m","only here"); git(path,"worktree","lock",path);
        const found = await workInWorkspace(source,path,localSessionsIn);
        for (const part of ["locked","not committed","exist nowhere else",".env"]) expect(found.filter(text => text.includes(part)),part).toHaveLength(1);
        expect(found).toHaveLength(4);
    });
    it("looks at each repository of a workspace once, whether or not a repository is around them",async () => {
        for (const kind of ["around","folder"]) {
            const source = kind === "around" ? repository(kind) : at(kind);
            if (kind === "folder") mkdirSync(source);
            const names = ["api","web"];
            for (const name of names) repository(join(kind,name));
            const path = workspace(source,"work");
            for (const name of names) expect(readLink(join(path,name)).kind,kind + " " + name).toBe("worktree");
            expect(await workInWorkspace(source,path,localSessionsIn),kind).toEqual([]);
            for (const name of names) appendFileSync(join(path,name,"a.txt"),"mine\n");
            expect((await workInWorkspace(source,path,localSessionsIn)).map(text => text.split(":")[0]),kind).toEqual(names);
        }
    });
});
describe("sessions that the page started on this computer",() => {
    /** As the owner of the terminals notes them. This test stands for the program that runs. */
    function note(cwd: string, title: string, more: object = {}) {
        const directory = ownerDirectory();
        preparePrivateDirectory(directory);
        writeJournal(directory,randomUUID(),[{id:randomUUID(),project:"p",title,mode:"pty",refs:{checkouts:["c"],cwdRef:"c",environment:"local",profile:"default",runtime:"claude"},
            cwd,cols:80,rows:24,pid:process.pid,createdAt:1,state:"running",completed:false,...more}]);
    }
    it("keep the workspace that they work in",async () => {
        const source = repository("source"), path = workspace(source,"work"), here = [expect.stringMatching(/^workspace: Sessions of CCC still work here \(.*Tidy up.*-f/)];
        mkdirSync(join(path,"below"));
        for (const cwd of [path,join(path,"below")]) { note(cwd,"Tidy up"); expect(await workInWorkspace(source,path,localSessionsIn)).toEqual(here); }
        expect(await withSharedRemoval(source,path,true,localSessionsIn,refusals => refusals)).toEqual([]);
        // Its folder has moved since it began.
        const {path:was,identity} = nativeFolders.canonical(path);
        renameSync(path,at("elsewhere")); renameSync(at("elsewhere"),path);
        note(at("elsewhere"),"Tidy up",{refs:{checkouts:["c"],cwdRef:"c",environment:"local",profile:"default",runtime:"claude",startFolder:{path:at("elsewhere"),identity}}});
        expect(was).toBe(path);
        expect(await workInWorkspace(source,path,localSessionsIn)).toEqual(here);
    });
    it("do not matter elsewhere or after their end",async () => {
        const source = repository("source"), path = workspace(source,"work");
        const another = readStableProcessStart(process.ppid)!;
        expect(another).toBeTruthy();
        for (const [cwd,more] of [[source,{}],[path + "-2",{}],[path,{state:"exited"}],[path,{started:another}]] as const) {
            note(cwd,"Tidy up",more);
            expect(await workInWorkspace(source,path,localSessionsIn),JSON.stringify([cwd,more])).toEqual([]);
        }
        writeFileSync(journalFile(ownerDirectory()),"{");
        expect(await workInWorkspace(source,path,localSessionsIn)).toEqual([expect.stringMatching(/^workspace: CCC cannot tell .*-f/)]);
    });
});
describe.skipIf(process.platform === "win32")("a file that nobody can delete",() => {
    /** The superuser may delete everything that is not marked. */
    const isRoot = process.getuid?.() === 0;
    const hold = (folder: string, isHeld: boolean) => {
        if (isRoot) execFileSync("chattr",["-R",isHeld ? "+i" : "-i",folder]); else chmodSync(folder,isHeld ? 0o555 : 0o755);
    };
    const canHold = () => {
        if (!isRoot) return true;
        try { mkdirSync(at("probe")); hold(at("probe"),true); hold(at("probe"),false); return true; } catch { return false; }
    };
    it("is named with its place, and goes with the next removal",async context => {
        if (!canHold()) return context.skip();
        const source = repository("source"), path = workspace(source,"work");
        mkdirSync(join(path,"kept")); writeFileSync(join(path,"kept/file"),"x");
        hold(join(path,"kept"),true);
        // In a program of its own, as the command does it: what a living one left is still its own business.
        const errors: string[] = JSON.parse(execFileSync(process.execPath,["--import",import.meta.resolve("tsx"),"--input-type=module","-e",
            `import { removeWorkspace } from ${JSON.stringify(new URL("../worktree.ts",import.meta.url).href)};
            console.log(JSON.stringify(removeWorkspace(${JSON.stringify(source)},"work",{force:true}).errors));`],{encoding:"utf8",timeout:commandLimit}).trim().split("\n").at(-1)!);
        const rest = /(\/\S*\.ccc-worktree-quarantine-[0-9a-f]+[^\s'"]*)/.exec(errors.join("\n"))?.[1];
        expect(rest,errors.join("\n")).toBeTruthy();
        expect(existsSync(path)).toBe(false);
        // The branch can be used again meanwhile.
        expect(workspace(source,"work")).toBe(path);
        expect(removeWorkspace(source,"work",{force:true}).errors).toEqual([]);
        const [folder] = execFileSync("find",[rest!,"-name","kept"],{encoding:"utf8"}).split("\n");
        hold(folder,false);
        await settleInterrupted(path,() => {},{source,removing:true});
        expect(existsSync(rest!)).toBe(false);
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

        const during = await withSharedRemoval(source,path,false,localSessionsIn,refusals => ({refusals,folders:foldersBeingRemoved(),result:removeWorkspace(source,"work")}));
        expect(during).toMatchObject({refusals:[],folders:[path],result:{errors:[]}});
        expect(foldersBeingRemoved()).toEqual([]);
        expect(existsSync(path)).toBe(false);
    });
    it("give everything back after a failure",async () => {
        const source = repository("source"), path = workspace(source,"work");
        await expect(withSharedRemoval(source,path,true,localSessionsIn,() => { throw new Error("no"); })).rejects.toThrow("no");
        expect(foldersBeingRemoved()).toEqual([]);
        expect(await withSourceLocks(source,async () => "free")).toBe("free");
    });
});
