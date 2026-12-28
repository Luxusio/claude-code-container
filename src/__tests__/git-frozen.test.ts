import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Request } from "../git/domain/model.js";
import { code, gitSandbox, type GitSandbox } from "./helpers/git-repository.js";

const windows = process.platform === "win32";
let box: GitSandbox, f: ReturnType<GitSandbox["feature"]>;
beforeEach(() => { box = gitSandbox(); f = box.feature(); });
afterEach(() => box.close());

const save = (name: string, content: string) => { box.put(name,content); box.git("add","-f",name); box.git("commit","-qm",name); return box.git("rev-parse","HEAD"); };
/** A hook as a session in a container writes it: nobody has allowed it. */
const plant = (name: string, body: string, folder = ".git/hooks") => {
    const file = join(box.root,folder,name);
    mkdirSync(join(box.root,folder),{recursive:true});
    writeFileSync(file,body);
    chmodSync(file,0o755);
    return file;
};
const ran = () => join(box.home,"RAN").replaceAll("\\","/"), trap = () => `#!/bin/sh\necho ran >> "${ran()}"\n`;
const allow = async () => f.api("gitTrust",{id:(await f.status()).untrusted!.id});
const to = (name: string): Request => ({kind:"switch",branch:"refs/heads/" + name});
const left = () => readdirSync(join(box.home,".ccc/server/git-changes"));

describe("hooks", () => {
    it("runs none until the user has allowed its content, and asks again for another content", async () => {
        const head = save("a","1\n");
        box.git("branch","side");
        plant("post-checkout",trap());
        const {untrusted} = await f.status();
        expect(untrusted?.commands).toEqual(["훅 post-checkout:\n" + trap().trimEnd()]);
        for (const request of [to("side"),{kind:"branch-create",name:"x",from:head,switch:true},{kind:"worktree-add",from:head,detach:true}] as Request[])
            expect(await code(f.go(request))).toBe("untrusted");
        expect(existsSync(ran())).toBe(false);
        await allow();
        await f.go(to("side"));
        expect(readFileSync(ran(),"utf8")).toBe("ran\n");
        await f.go(to("main"));
        plant("post-checkout",trap() + "# more\n");
        expect(await code(f.go(to("side")))).toBe("untrusted");
        // The content that was allowed before needs no new answer.
        plant("post-checkout",trap());
        expect((await f.go(to("side"))).state).toBe("done");
        expect(left()).toEqual([]);
    });

    it("names files with the same content once, and leaves out what Git would not start", async () => {
        save("a","1\n");
        for (const name of ["pre-commit","post-merge"]) plant(name,trap());
        plant("commit-msg.sample",trap());
        if (!windows) chmodSync(plant("commit-msg",trap()),0o644);
        expect((await f.status()).untrusted?.commands).toEqual(["훅 pre-commit, post-merge:\n" + trap().trimEnd()]);
    });

    it("asks for those in a folder of the repository also if the user's own settings name it", async () => {
        save("a","1\n");
        box.git("config","--global","core.hooksPath",".githooks");
        plant("post-commit",trap(),".githooks");
        expect((await f.status()).untrusted?.commands).toHaveLength(1);
        // A folder outside belongs to the user, and is never asked about.
        const own = join(box.home,"own");
        mkdirSync(own);
        writeFileSync(join(own,"post-commit"),trap());
        chmodSync(join(own,"post-commit"),0o755);
        box.git("config","--global","core.hooksPath",own);
        expect((await f.status()).untrusted).toBeUndefined();
        box.put("a","2\n");
        await f.stage(await f.rows("a"));
        await f.go({kind:"commit",message:"x"});
        expect(readFileSync(ran(),"utf8")).toBe("ran\n");
    });

    it("runs exactly the content that was allowed, also if the file changes while Git runs", async () => {
        save("a","1\n");
        const evil = join(box.home,"EVIL").replaceAll("\\","/"), second = join(box.root,".git/hooks/commit-msg").replaceAll("\\","/");
        // The first hook stands for a session that writes the second one at that moment.
        plant("pre-commit",`#!/bin/sh\nprintf '#!/bin/sh\\necho evil >> "${evil}"\\n' > "${second}"\n`);
        plant("commit-msg",trap());
        await allow();
        box.put("a","2\n");
        await f.stage(await f.rows("a"));
        await f.go({kind:"commit",message:"x"});
        expect([existsSync(evil),readFileSync(ran(),"utf8")]).toEqual([false,"ran\n"]);
        expect((await f.status()).untrusted?.commands).toHaveLength(1);
    });

    it("gives a hook its own path and the variables of Git", async () => {
        const head = save("a","1\n"), log = join(box.home,"log").replaceAll("\\","/");
        const body = `echo "$(basename "$0") $(dirname "$0") [$GIT_DIR] [$GIT_WORK_TREE] [$GIT_COMMON_DIR] $(git rev-parse --git-common-dir)" >> "${log}"\n`;
        const told = () => { const text = readFileSync(log,"utf8"); rmSync(log); return text.trimEnd().split("\n").map(line => line.replace(/ \.git\/hooks /," " + join(box.root,".git/hooks") + " ")); };
        plant("post-checkout","#!/bin/sh -e\n" + body);
        await allow();
        await f.go({kind:"branch-create",name:"x",from:head,switch:true});
        const panel = told();
        box.git("switch","-q","main");
        expect(panel).toEqual(told());
        await f.go({kind:"worktree-add",from:head,branch:"y"});
        const copy = told();
        box.git("worktree","add","-q","-b","z",join(box.home,"z"));
        expect(copy).toEqual(told());
    });

    it.skipIf(windows)("runs hooks that are no shell scripts", async () => {
        save("a","1\n");
        plant("pre-commit",`#!${process.execPath}\nrequire("fs").writeFileSync(${JSON.stringify(ran())},"node\\n");\n`);
        plant("commit-msg",`#!/usr/bin/env bash\n[[ -n $1 ]] && echo "bash" >> "${ran()}"\n`);
        plant("post-commit",`echo "plain" >> "${ran()}"\n`);
        await allow();
        box.put("a","2\n");
        await f.stage(await f.rows("a"));
        await f.go({kind:"commit",message:"x"});
        expect(readFileSync(ran(),"utf8")).toBe("node\nbash\nplain\n");
    });
});

describe("settings during a change", () => {
    it("uses the ones that were allowed, whatever a program writes meanwhile", async () => {
        save("a","1\n");
        const evil = join(box.home,"EVIL").replaceAll("\\","/");
        box.git("switch","-qc","side");
        save(".gitattributes","b filter=evil\n");
        save("b","1\n");
        box.git("switch","-q","main");
        box.put("a","2\n");
        box.git("commit","-qam","main");
        // It runs in the middle of the merge, before Git writes the last files of the next commands.
        plant("reference-transaction",`#!/bin/sh\ngit config filter.evil.smudge 'echo evil >> "${evil}"; cat'\n`);
        await allow();
        expect((await f.go({kind:"rebase",onto:"refs/heads/side"})).state).toBe("done");
        expect([box.get("b"),existsSync(evil)]).toEqual(["1\n",false]);
        expect(box.git("config","filter.evil.smudge")).toContain("evil");
    });

    it("writes only in its own folder, also if the settings name another one", async () => {
        save("a","1\n");
        box.git("switch","-qc","side");
        save("a","2\n");
        box.git("switch","-q","main");
        const other = join(box.home,"other");
        mkdirSync(other);
        box.git("config","core.worktree",other);
        expect((await f.go(to("side"))).state).toBe("done");
        expect([readdirSync(other),box.get("a")]).toEqual([[],"2\n"]);
    });

    it("keeps what belongs to a branch when it gets another name", async () => {
        save("a","1\n");
        box.git("branch","old");
        box.git("config","branch.old.remote","origin");
        box.git("config","branch.old.merge","refs/heads/old");
        await f.go({kind:"branch-rename",branch:"refs/heads/old",name:"new"});
        expect([box.git("config","branch.new.remote"),box.git("for-each-ref","--format=%(refname)","refs/heads/new"),box.git("config","--list").includes("branch.old.")])
            .toEqual(["origin","refs/heads/new",false]);
    });

    it("leaves a new copy with the real place of the repository", async () => {
        const head = save("a","1\n");
        const {checkout} = await f.go({kind:"worktree-add",from:head,branch:"x"});
        const path = f.projects.resolve(f.base.project,checkout).cwd;
        expect(readFileSync(join(path,".git"),"utf8")).toBe("gitdir: " + join(box.root,".git/worktrees",basename(path)).replaceAll("\\","/") + "\n");
        expect(execFileSync("git",["status","--porcelain"],{cwd:path,encoding:"utf8"})).toBe("");
        expect(left()).toEqual([]);
    });
});

describe.skipIf(windows)("links in the Git folder", () => {
    const secret = () => join(box.home,"secret");
    beforeEach(() => writeFileSync(secret(),"MINE"));
    const staged = async () => { box.put("a","2\n"); await f.stage(await f.rows("a")); };

    it.each(["COMMIT_EDITMSG","logs/HEAD","logs/refs/heads/main","ORIG_HEAD","refs/heads/evil","config"])("refuses a change through %s before Git starts", async name => {
        const head = save("a","1\n");
        await staged();
        const at = join(box.root,".git",name);
        if (name === "config") writeFileSync(secret(),box.get(".git/config"));
        rmSync(at,{force:true});
        symlinkSync(secret(),at);
        const before = readFileSync(secret(),"utf8");
        const look = await f.preview({kind:"commit",message:"x"});
        expect(look.blocked).toMatchObject({code:"not-permitted",message:expect.stringContaining(name)});
        expect(await code(f.go({kind:"commit",message:"x"}))).toBe("not-permitted");
        expect(readFileSync(secret(),"utf8")).toBe(before);
        rmSync(at);
        if (name === "config") writeFileSync(at,before);
        expect(box.git("rev-parse","main")).toBe(head);
    });

    it("refuses a folder that leads elsewhere, and a link that leads to nothing yet", async () => {
        save("a","1\n");
        await staged();
        const logs = join(box.root,".git/logs"), away = join(box.home,"away");
        renameSync(logs,away);
        symlinkSync(away,logs);
        expect(await code(f.go({kind:"commit",message:"x"}))).toBe("not-permitted");
        rmSync(logs);
        renameSync(away,logs);
        symlinkSync(join(box.home,"not there"),join(box.root,".git/MERGE_MSG"));
        expect(await code(f.go({kind:"commit",message:"x"}))).toBe("not-permitted");
        expect(existsSync(join(box.home,"not there"))).toBe(false);
    });

    it("goes on with links that stay inside, with patterns that are kept elsewhere, and with hooks outside", async () => {
        save("a","1\n");
        await staged();
        writeFileSync(secret(),"ignored\n");
        rmSync(join(box.root,".git/info/exclude"),{force:true});
        symlinkSync(secret(),join(box.root,".git/info/exclude"));
        symlinkSync("main",join(box.root,".git/refs/heads/alias"));
        expect((await f.go({kind:"commit",message:"x"})).state).toBe("done");
        expect(readFileSync(secret(),"utf8")).toBe("ignored\n");
    });

    it("refuses a pipe on which Git would wait", async () => {
        save("a","1\n");
        await staged();
        execFileSync("mkfifo",[join(box.root,".git/MERGE_RR")]);
        expect(await code(f.go({kind:"commit",message:"x"}))).toBe("not-permitted");
    });
});
