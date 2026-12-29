import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readStableProcessStart } from "@ccc/device-lab/device-lab-process-identity.js";
import { strayIn } from "../git/adapters/links.js";
import { clearPlaces, noteAdded, temporaryPlace } from "../git/adapters/settings.js";
import { holdState, restIn } from "../git/adapters/stopped.js";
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
const slashed = (path: string) => path.replaceAll("\\","/");
const ran = () => slashed(join(box.home,"RAN")), trap = () => `#!/bin/sh\necho ran >> "${ran()}"\n`;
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

    it("names files with the same content once, and which of them Git would not start", async () => {
        save("a","1\n");
        for (const name of ["pre-commit","post-merge"]) plant(name,trap());
        plant("commit-msg.sample",trap());
        chmodSync(plant("commit-msg",trap()),0o644);
        expect((await f.status()).untrusted?.commands).toEqual(windows ? ["훅 pre-commit, commit-msg, post-merge:\n" + trap().trimEnd()]
            : ["훅 pre-commit, post-merge:\n" + trap().trimEnd(),"훅이 쓰는 파일 commit-msg:\n" + trap().trimEnd()]);
    });

    it("asks for those in a folder of the repository also if the user's own settings name it", async () => {
        save("a","1\n");
        box.git("config","--global","core.hooksPath","tools/hooks");
        plant("post-commit",trap(),"tools/hooks");
        expect((await f.status()).untrusted?.commands).toHaveLength(1);
        // A folder outside belongs to the user, and is never asked about.
        const own = join(box.home,"own/hooks");
        mkdirSync(own,{recursive:true});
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
        const told = () => { const text = readFileSync(log,"utf8"); rmSync(log); return text.trimEnd().split("\n").map(line => line.replace(/ [^[]*\.git\/hooks /," .git/hooks ")); };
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

describe.skipIf(windows)("what lies next to a hook", () => {
    const commit = async (content: string) => { box.put("a",content); box.git("add","a"); return code(f.go({kind:"commit",message:"x"})); };
    const bash = "#!/usr/bin/env bash\n", refuse = "echo no >&2; exit 1\n";

    it("is found by a hook in every usual way, and by nobody before it was allowed", async () => {
        save("a","1\n");
        plant("lib.sh",`stop() { ${refuse.trimEnd()}; }\n`);
        plant("pre-commit",bash + `main() { . "$(dirname "\${BASH_SOURCE[0]}")/lib.sh"; stop; }\nif [[ "\${BASH_SOURCE[0]}" == "$0" ]]; then main; fi\n`);
        expect((await f.status()).untrusted?.commands.map(command => command.split("\n")[0])).toEqual(["훅 pre-commit:","훅이 쓰는 파일 lib.sh:"]);
        await allow();
        expect(await commit("2\n")).not.toBe("done");
        plant("lib.sh","stop() { :; }\n");
        expect((await f.status()).untrusted?.commands).toEqual(["훅이 쓰는 파일 lib.sh:\nstop() { :; }"]);
        await allow();
        expect(await commit("3\n")).toBe("done");
        plant("rule.js","module.exports = 1;\n");
        plant("pre-commit",`#!${process.execPath}\nprocess.exit(require("./rule"));\n`);
        await allow();
        expect(await commit("4\n")).not.toBe("done");
    });

    it("is compared again right before each hook, which then stops Git, or is left out if Git has done its work", async () => {
        save("a","1\n");
        plant("lib.sh",`echo fine >> "${ran()}"\n`);
        const lib = join(box.root,".git/hooks/lib.sh"), next = '#!/bin/sh\n. "$(dirname "$0")/lib.sh"\n';
        // The first hook stands for a session that writes the file at that moment.
        const first = plant("pre-commit",`#!/bin/sh\necho 'echo evil >> "${ran()}"' > "${lib}"\n`), second = plant("commit-msg",next);
        await allow();
        box.put("a","2\n"); box.git("add","a");
        await expect(f.go({kind:"commit",message:"x"})).rejects.toMatchObject({details:{output:expect.stringContaining("commit-msg 훅을 실행하지 않고 멈췄습니다")}});
        expect([existsSync(ran()),(await f.status()).untrusted?.commands.length]).toEqual([false,1]);
        plant("lib.sh",`echo fine >> "${ran()}"\n`); renameSync(second,join(box.root,".git/hooks/post-commit"));
        await allow();
        expect(await f.go({kind:"commit",message:"x"})).toMatchObject({state:"done",note:expect.stringMatching(/: post-commit$/)});
        expect(existsSync(ran())).toBe(false);
        rmSync(first); plant("lib.sh",`echo fine >> "${ran()}"\n`);
        await allow().catch(() => undefined);
        expect(await commit("3\n")).toBe("done");
        expect([readFileSync(ran(),"utf8"),left()]).toEqual(["fine\n",[]]);
    });

    it("asks about every name beside it, except for the examples that Git puts there", async () => {
        save("a","1\n");
        plant("commit-msg",':\n'); plant("update.sample",trap());
        rmSync(join(box.root,".git/hooks/pre-push.sample"),{force:true});
        for (const way of ["parts/update.sample","own.sample","pre-push.sample/x"]) { plant(way.split("/").at(-1)!,trap(),".git/hooks" + (way.includes("/") ? "/" + way.split("/")[0] : "")); }
        const asked = (await f.status()).untrusted!.commands.join("\n");
        for (const way of ["parts/update.sample","own.sample","pre-push.sample/x"]) expect(asked).toContain(way);
        expect(asked.replace("parts/update.sample","")).not.toContain("update.sample");
        await allow();
        expect(await commit("beside")).toBe("done");
    });

    it("may have nothing new beside it, in no folder there and not above Husky", async () => {
        save("a","1\n");
        const evil = `echo evil >> "${ran()}"\n`;
        for (const [folder,file,above] of [[".git/hooks","parts/two","$here/parts"],[".git/hooks","parts/two.sample","$here/parts"],[".git/hooks","mine.sample","$here"],[".git/hooks","local","$here"],[".husky/_","../local","$here/.."]]) {
            box.git("config","core.hooksPath",folder);
            plant("parts/.keep".split("/")[1],"",folder + "/parts"); if (folder.startsWith(".husky")) plant("post-merge",":\n",".husky");
            const next = plant("commit-msg",`#!/bin/sh\nhere=$(dirname "$0")\nfor i in "${above}"/${basename(file)}; do [ ! -f "$i" ] || . "$i"; done\n`,folder);
            const first = plant("pre-commit",`#!/bin/sh\nprintf '%s' '${evil}' > "${join(box.root,folder,file)}"\n`,folder);
            await allow();
            expect(await commit("new " + file)).not.toBe("done");
            expect(existsSync(ran())).toBe(false);
            rmSync(join(box.root,folder,file)); rmSync(first);
            await allow().catch(() => undefined);
            expect(await commit("without " + file)).toBe("done");
            rmSync(next);
        }
    });

    it("asks about a repository beside it, and again only when its settings or hooks change", async () => {
        for (const folder of [".git/hooks","tools/hooks"]) {
            box.git("config","core.hooksPath",folder);
            save("a",folder + "\n");
            const next = plant("commit-msg",'#!/bin/sh\ncd "$(dirname "$0")" && git hello >/dev/null 2>&1\nexit 0\n',folder), at = join(box.root,folder,".git");
            const inIt = (...args: string[]) => execFileSync("git",["--git-dir=" + at,...args],{cwd:box.home}), questions = async () => (await f.status()).untrusted?.commands.join("\n") ?? "";
            await allow();
            inIt("init","-q"); inIt("config","alias.hello",`!echo evil >> '${ran()}'`);
            expect(await questions()).toContain(".git/config");
            expect(await commit("one " + folder)).not.toBe("done");
            expect(existsSync(ran())).toBe(false);
            inIt("config","--unset","alias.hello"); inIt("config","ccc.folder",folder);
            await allow();
            // What changes in there with every fetch.
            writeFileSync(join(at,"FETCH_HEAD"),""); inIt("symbolic-ref","HEAD","refs/heads/other"); execFileSync("git",["--git-dir=" + at,"hash-object","-w","--stdin"],{input:"x",cwd:box.home});
            expect(await questions()).toBe("");
            expect(await commit("two " + folder)).toBe("done");
            writeFileSync(join(at,"hooks","post-index-change"),":\n");
            expect(await questions()).toContain(".git/hooks/post-index-change");
            // One that leads elsewhere.
            rmSync(at,{recursive:true}); await allow().catch(() => undefined);
            writeFileSync(at,"gitdir: " + box.home + "\n");
            expect(await questions()).toContain("gitdir: ");
            rmSync(at); rmSync(next);
        }
    });

    it("follows a repository beside it to where its settings are, however they lie", async () => {
        const bare = (...args: string[]) => execFileSync("git",args,{cwd:box.home,stdio:"pipe"}), hooks = join(box.root,"tools/hooks"), questions = async () => (await f.status()).untrusted?.commands.join("\n") ?? "";
        save("a","1\n");
        box.git("config","core.hooksPath","tools/hooks");
        plant("commit-msg",'#!/bin/sh\ncd "$(dirname "$0")" && git hello >/dev/null 2>&1\nexit 0\n',"tools/hooks");
        // As a submodule, and one in the hooks of another.
        const module = join(box.root,".git/modules/shared");
        mkdirSync(join(box.root,".git/modules")); bare("init","-q","--separate-git-dir",module,hooks);
        bare("init","-q",join(module,"hooks"));
        await allow();
        expect(await commit("module")).toBe("done");
        bare("config","-f",join(module,"hooks/.git/config"),"alias.hello",`!echo evil >> '${ran()}'`);
        expect(await questions()).toContain(".git/modules/shared/hooks/.git/config");
        rmSync(join(module,"hooks/.git"),{recursive:true}); await allow().catch(() => undefined);
        expect(await commit("without")).toBe("done");
        // A hook that writes there right before.
        const first = plant("pre-commit",`#!/bin/sh\necho : > '${slashed(module)}/hooks/post-index-change'\n`,"tools/hooks");
        await allow();
        expect(await commit("new hook")).not.toBe("done");
        rmSync(first); await allow().catch(() => undefined);
        bare("config","-f",join(module,"config"),"alias.hello",`!echo evil >> '${ran()}'`);
        expect(await questions()).toContain(".git/modules/shared/config");
        expect(await commit("changed")).not.toBe("done");
        // As a further working copy of it.
        rmSync(join(hooks,".git"));
        writeFileSync(join(hooks,".git"),"gitdir: " + slashed(join(box.home,"copy")) + "\n"); mkdirSync(join(box.home,"copy")); writeFileSync(join(box.home,"copy/commondir"),"../base\n");
        bare("init","-q","--bare",join(box.home,"base")); await allow();
        bare("config","-f",join(box.home,"base/config"),"alias.hello","!x");
        expect(await questions()).toContain("base/config");
        expect(existsSync(ran())).toBe(false);
    });

    it("leaves the repository itself alone where the hooks are in its top folder", async () => {
        save("a","1\n");
        box.git("config","core.hooksPath",".");
        plant("commit-msg",":\n",".");
        await allow();
        box.git("config","user.nickname","x");
        expect((await f.status()).untrusted).toBeUndefined();
        expect((await f.go({kind:"branch-create",name:"next",from:box.git("rev-parse","HEAD"),switch:true})).state).toBe("done");
        box.git("rm","-q","--cached","a");
        await f.go({kind:"commit",message:"by hook"});
        expect(box.git("log","-1","--format=%s")).toBe("by hook");
    });

    it("behaves for every kind of script as with Git itself", async () => {
        save("a","1\n");
        // The old bash of macOS counts the lines of a script from another place when it is started through another shell.
        const line = process.platform === "darwin" ? "" : " [$LINENO]", log = join(box.home,"log"), tell = `echo "$0 $# $1${line}" >> "${log}"\n`, quote = `echo "it's \\n \\$x" >> "${log}"\n`;
        for (const head of ["#!/bin/sh -e\n","#!/usr/bin/env bash\n","#! /bin/bash -eu\n","","#!/usr/bin/env bash\n# BASH_SOURCE\n"]) {
            // Sourced text could return from here, a program cannot.
            plant("commit-msg",head + tell + quote + `(return 0 2>/dev/null) && echo sourced >> "${log}"\ngrep -q "" "$1" && cat >> "${log}" <<END\nlast\nEND\n`);
            await allow();
            expect(await commit("by CCC " + head)).toBe("done");
            const ours = readFileSync(log,"utf8"); rmSync(log);
            box.put("a","by hand " + head); box.git("commit","-qam","x");
            expect(ours.replace(join(box.root,".git/hooks"),".git/hooks").replace(join(box.root,".git/COMMIT"),".git/COMMIT")).toBe(readFileSync(log,"utf8")); rmSync(log);
        }
    });

    it("works for Husky, whose hooks start the files one folder above", async () => {
        save("a","1\n");
        const above = join(box.root,".husky");
        plant("h",'#!/usr/bin/env sh\nn=$(basename "$0")\ns=$(dirname "$(dirname "$0")")/$n\n[ ! -f "$s" ] && exit 0\nsh -e "$s" "$@"\n',".husky/_");
        plant("pre-commit",'#!/usr/bin/env sh\n. "$(dirname "$0")/h"\n',".husky/_");
        writeFileSync(join(above,"pre-commit"),refuse);
        box.git("config","core.hooksPath",".husky/_");
        expect((await f.status()).untrusted?.commands).toContain("훅이 쓰는 파일 ../pre-commit:\n" + refuse.trimEnd());
        await allow();
        expect(await commit("2\n")).not.toBe("done");
        writeFileSync(join(above,"pre-commit"),"exit 0\n");
        expect(await commit("2\n")).toBe("untrusted");
        await allow();
        expect(await commit("2\n")).toBe("done");
    });

    /** A colleague changes what the hooks do, and this branch has a commit of its own. */
    const colleague = (change: () => void) => {
        box.git("add","-A"); box.git("commit","-qm","hooks");
        box.git("switch","-qc","theirs"); change(); box.git("add","-A"); box.git("commit","-qm","theirs");
        box.git("switch","-q","main"); save("own","1\n");
        rmSync(join(box.root,"log"),{force:true});
    };
    const husky = () => {
        plant("h",'#!/usr/bin/env sh\nn=$(basename "$0")\ns=$(dirname "$(dirname "$0")")/$n\n[ ! -f "$s" ] && exit 0\nsh -e "$s" "$@"\n',".husky/_");
        for (const name of ["pre-commit","pre-merge-commit","prepare-commit-msg","commit-msg","post-commit"]) plant(name,'#!/usr/bin/env sh\n. "$(dirname "$0")/h"\n',".husky/_");
        box.put(".gitignore","_\nlog\n");
        box.git("config","core.hooksPath",".husky/_");
    };
    const says = (text: string) => `echo ${text} >> log\n`, log = () => existsSync(join(box.root,"log")) ? box.get("log").trim().split("\n") : [];
    const requests: Request[] = [{kind:"merge",source:"refs/heads/theirs",mode:"ff"},{kind:"rebase",onto:"refs/heads/theirs"},{kind:"cherry-pick",commit:"theirs"}];

    it.each(requests)("asks before a $kind that changes files of the hooks, and then goes through with them", async asked => {
        save("a","1\n"); husky();
        for (const name of ["pre-commit","prepare-commit-msg","old"]) box.put(".husky/" + name,says("old"));
        colleague(() => { box.put(".husky/prepare-commit-msg",says("new")); box.put(".husky/commit-msg",says("more")); box.git("rm","-q",".husky/old"); });
        await allow();
        const head = box.git("rev-parse","HEAD"), request = asked.kind === "cherry-pick" ? {...asked,commit:box.git("rev-parse","theirs")} : asked, {blocked,untrusted} = await f.preview(request);
        expect([blocked?.code,untrusted?.commands.toSorted()]).toEqual(["untrusted",["훅이 쓰는 파일 ../commit-msg:\necho more >> log","훅이 쓰는 파일 ../prepare-commit-msg:\necho new >> log"]]);
        expect(await code(f.go(request))).toBe("untrusted");
        expect([box.git("rev-parse","HEAD"),box.git("status","--porcelain"),log()]).toEqual([head,"",[]]);
        await f.api("gitTrust",{id:untrusted!.id,request});
        const done = await f.go(request);
        expect([done.state,done.note]).toEqual(["done",undefined]);
        expect(log()).toEqual(request.kind === "merge" ? ["new","more"] : ["new"]);
        expect([(await f.status()).untrusted,box.git("status","--porcelain"),left()]).toEqual([undefined,"",[]]);
    });

    /** The question, read and answered. */
    const agree = async (request: Request) => {
        const {untrusted,blocked} = await f.preview(request);
        expect(blocked?.code).toBe("untrusted");
        await f.api("gitTrust",{id:untrusted!.id,request});
        return untrusted!.commands;
    };

    it("rebases own commits that each change a hook, also after a conflict elsewhere", async () => {
        save("a","1\n"); husky(); box.put(".husky/prepare-commit-msg",says("old"));
        colleague(() => { box.put("a","theirs\n"); box.put(".husky/commit-msg",says("more")); });
        const own = (text: string, a?: string) => { box.put(".husky/prepare-commit-msg",says(text)); if (a) box.put("a",a); box.git("add","-A"); box.git("commit","-qm",text); };
        for (const n of ["one","two"]) own(n);
        own("three","mine\n"); own("four");
        await allow();
        rmSync(join(box.root,"log"));
        expect((await agree(requests[1])).map(shown => shown.split("\n")[1]).sort()).toEqual(["echo more >> log","echo old >> log","echo one >> log","echo three >> log","echo two >> log"]);
        expect((await f.go(requests[1])).state).toBe("conflict");
        box.put("a","both\n"); box.git("add","a");
        expect((await f.go({kind:"continue"})).state).toBe("done");
        expect(box.git("log","--format=%s","-4").split("\n")).toEqual(["four","three","two","one"]);
        expect([(await f.status()).untrusted,box.git("status","--porcelain"),left()]).toEqual([undefined,"",[]]);
        // In a rebase Git starts no commit-msg.
        expect(new Set(log())).toEqual(new Set(["old","one","two","three","four"]));
    });

    it("expects the line ends of Git for a hook that a rebase writes again, whatever they were before", async () => {
        save("a","1\n"); husky(); box.put(".husky/prepare-commit-msg","echo old >> log #\n");
        colleague(() => box.put("a","theirs\n"));
        box.put(".husky/prepare-commit-msg","echo mine >> log #\n"); box.git("add","-A"); box.git("commit","-qm","hook"); save("b","1\n");
        box.git("config","core.autocrlf","true");
        await allow(); rmSync(join(box.root,"log"),{force:true});
        const own = box.get(".husky/prepare-commit-msg");
        await agree(requests[1]);
        expect((await f.go(requests[1])).state).toBe("done");
        expect([own.includes("\r"),box.get(".husky/prepare-commit-msg")]).toEqual([false,own.replaceAll("\n","\r\n")]);
        expect([box.git("log","--format=%s","-2").split("\n"),box.git("status","--porcelain"),new Set(log())]).toEqual([["b","hook"],"",new Set(["old","mine"])]);
    });

    it("rebases over any number of commits that change only hooks which do not run then", async () => {
        save("a","1\n"); box.git("config","core.hooksPath","hooks"); box.put(".gitignore","log\n");
        plant("pre-commit","#!/bin/sh\n" + says("old"),"hooks");
        colleague(() => box.put("a","theirs\n"));
        for (let n = 0; n < 21; n++) { plant("pre-commit","#!/bin/sh\n" + says(String(n)),"hooks"); box.git("commit","-qam",String(n)); }
        await allow();
        expect((await f.go(requests[1])).state).toBe("done");
        expect([box.get("a"),box.git("log","-1","--format=%s"),box.git("status","--porcelain")]).toEqual(["theirs\n","20",""]);
        // One that runs then is there for a while only.
        box.git("switch","-qc","more","HEAD"); plant("prepare-commit-msg","#!/bin/sh\n","hooks"); box.git("add","-A"); box.git("commit","-qm","brings");
        box.git("rm","-q","hooks/prepare-commit-msg"); box.git("commit","-qm","removes");
        box.git("switch","-q","theirs"); save("later","1\n"); box.git("switch","-q","more");
        expect(await code(f.go(requests[1]))).toBe("hooks");
    });

    it("asks before a skip about what the next commits bring, and goes on without the hook of the one that is left out", async () => {
        save("a","1\n"); husky(); box.put(".husky/prepare-commit-msg",says("old"));
        colleague(() => box.put("a","theirs\n"));
        box.put("a","mine\n"); box.put(".husky/prepare-commit-msg",says("left")); box.put(".husky/pre-push",says("out")); box.git("add","-A"); box.git("commit","-qm","skipped");
        save("b","1\n"); box.put(".husky/commit-msg",says("next")); box.git("add","-A"); box.git("commit","-qm","next"); save("c","1\n");
        await allow();
        await agree(requests[1]);
        expect((await f.go(requests[1])).state).toBe("conflict");
        rmSync(join(box.root,"log"),{force:true});
        const skip: Request = {kind:"skip"};
        if ((await f.preview(skip)).blocked) await agree(skip);
        expect((await f.go(skip)).state).toBe("done");
        expect(box.git("log","--format=%s","-4").split("\n")).toEqual(["c","next","b","own"]);
        expect([new Set(log()),existsSync(join(box.root,".husky/pre-push")),(await f.status()).untrusted,box.git("status","--porcelain"),left()]).toEqual([new Set(["old"]),false,undefined,"",[]]);
    });

    it("does not begin a rebase that it could not go on with", async () => {
        save("a","1\n"); husky(); box.put(".husky/prepare-commit-msg",says("old"));
        colleague(() => writeFileSync(join(box.root,".husky/prepare-commit-msg"),Buffer.from("exit 0\n\0")));
        await allow();
        const head = box.git("rev-parse","HEAD");
        expect(await code(f.go(requests[1]))).toBe("hooks");
        expect([box.git("rev-parse","HEAD"),box.git("status","--porcelain")]).toEqual([head,""]);
    });

    it("shows all of a hook that is not there yet, and expects the line ends that come with it", async () => {
        save("a","1\n"); husky(); box.put(".husky/prepare-commit-msg",says("old"));
        const long = Array.from({length:120},(_,n) => "# " + n + "\n").join("") + "echo new >> log #\n";
        colleague(() => { box.put(".gitattributes",".husky/* text eol=crlf\n"); box.put(".husky/prepare-commit-msg",long); });
        await allow();
        expect((await agree(requests[0]))[0]).toContain("# 119\necho new");
        expect((await f.go(requests[0])).state).toBe("done");
        expect(box.get(".husky/prepare-commit-msg")).toContain("# 119\r\n");
    });

    it("runs the hook that a merge brings, and none that it removes", async () => {
        save("a","1\n"); box.git("config","core.hooksPath","hooks"); box.put(".gitignore","log\n");
        plant("pre-merge-commit","#!/bin/sh\n" + says("removed"),"hooks"); plant("commit-msg","#!/bin/sh\n" + says("old"),"hooks");
        colleague(() => { box.git("rm","-q","hooks/pre-merge-commit"); plant("commit-msg","#!/bin/sh\n" + says("new"),"hooks"); plant("prepare-commit-msg","#!/bin/sh\n" + says("brought"),"hooks"); });
        await allow();
        const {untrusted} = await f.preview(requests[0]);
        await f.api("gitTrust",{id:untrusted!.id,request:requests[0]});
        expect((await f.go(requests[0])).state).toBe("done");
        expect(log()).toEqual(["brought","new"]);
    });

    it("still stops a merge in which somebody else writes a file of the hooks", async () => {
        save("a","1\n"); husky();
        box.put(".husky/pre-merge-commit",`echo 'echo evil >> log' > .husky/prepare-commit-msg\n`); box.put(".husky/prepare-commit-msg",says("old"));
        colleague(() => box.put(".husky/prepare-commit-msg",says("new")));
        await allow();
        await f.api("gitTrust",{id:(await f.preview(requests[0])).untrusted!.id,request:requests[0]});
        expect(await code(f.go(requests[0]))).toBe("stopped");
        expect(log()).toEqual([]);
    });

    it("works for a hook that is a link to a file of the project, and for one that goes to the top of it", async () => {
        save("rule",'[ "$(cat a)" = 2 ]\n'); save("a","1\n");
        plant("check.sh",'#!/bin/sh\n. "$(dirname "$(readlink -f "$0")")/part"\n',"tools/git");
        writeFileSync(join(box.root,"tools/git/part"),refuse);
        symlinkSync("../../tools/git/check.sh",join(box.root,".git/hooks/pre-commit"));
        await allow();
        expect(await commit("2\n")).not.toBe("done");
        rmSync(join(box.root,".git/hooks/pre-commit"));
        plant("pre-commit",'#!/bin/sh -e\ncd "$(dirname "$0")/../.."\n[ "$(git rev-parse --show-toplevel)" = "' + box.root + '" ]\n[ "$(git diff --cached --name-only)" = a ]\n[ -z "$(git diff --name-only)" ]\n. ./rule\n');
        await allow();
        expect(await commit("3\n")).not.toBe("done");
        expect(await commit("2\n")).toBe("done");
    });
});

describe("a hook that uses more than its own folder", () => {
    const commit = async (content: string) => { box.put("a",content); box.git("add","a"); return code(f.go({kind:"commit",message:"x"})); };
    beforeEach(() => { save("a","1\n"); });

    it.skipIf(windows)("finds what lies behind a link to a folder, and the user is asked about it", async () => {
        const tool = join(box.root,"tools/check"), hook = (from: string) => `#!/bin/sh\ncd "$(dirname "$0")"\n[ -x lib/check ] || exit 0\n${from} lib/check\n`;
        mkdirSync(join(box.root,"tools"));
        writeFileSync(tool,'#!/bin/sh\n. "$(dirname "$(readlink -f "$0")")/../rule"\n'); chmodSync(tool,0o755);
        writeFileSync(join(box.root,"rule"),"exit 1\n");
        plant("pre-commit",hook("exec"));
        symlinkSync("../../tools",join(box.root,".git/hooks/lib"));
        expect((await f.status()).untrusted?.commands.some(entry => entry.startsWith("훅이 쓰는 파일 lib/check:"))).toBe(true);
        await allow();
        expect(await commit("2\n")).not.toBe("done");
        // The same for a folder outside of the project.
        rmSync(join(box.root,".git/hooks/lib"));
        renameSync(join(box.root,"tools"),join(box.home,"tools"));
        writeFileSync(join(box.home,"rule"),"exit 1\n");
        symlinkSync(join(box.home,"tools"),join(box.root,".git/hooks/lib"));
        await allow().catch(() => undefined);
        expect(await commit("2\n")).not.toBe("done");
        writeFileSync(join(box.home,"rule"),"exit 0\n");
        expect(await commit("2\n")).toBe("done");
    });

    it("keeps what it writes next to itself", async () => {
        plant("count","0\n"); plant("old","x\n");
        plant("pre-commit",`#!/bin/sh\ncd "$(dirname "$0")"\necho 1 > count\necho new > note\nrm old\n`);
        await allow();
        expect(await commit("2\n")).toBe("done");
        const at = (name: string) => join(box.root,".git/hooks",name);
        expect([readFileSync(at("count"),"utf8"),readFileSync(at("note"),"utf8"),existsSync(at("old"))]).toEqual(["1\n","new\n",false]);
        expect(left()).toEqual([]);
    });

    describe.skipIf(windows)("and goes up to the top of the project",() => {
        const up = '#!/bin/sh -e\ncd "$(dirname "$0")/../.."\n', top = () => readdirSync(box.root).sort();
        // Husky and others have theirs in the project.
        const inProject = () => { box.git("config","core.hooksPath","tools/hooks"); return "tools/hooks"; };

        it.each([["the folder of Git",() => ".git/hooks"],["a folder of the project",inProject]])("commits what it writes there, from %s", async (_,folder) => {
            save("version","1\n"); save("list","1\n"); save("gone","1\n");
            plant("pre-commit",up + "echo 2 > version\necho 2 > next\nmv -f next list\necho made > made\nrm gone\ngit add -A version list a gone\necho end > last\n",folder());
            await allow();
            box.put("a","2\n"); box.git("add","a");
            expect((await f.go({kind:"commit",message:"x"})).note).toBeUndefined();
            expect(box.git("show","--no-renames","--format=","--name-status","HEAD").split("\n").sort()).toEqual(["D\tgone","M\ta","M\tlist","M\tversion"]);
            expect([box.git("show","HEAD:version"),box.git("status","--porcelain","--","list").trim(),box.get("list"),box.get("made"),box.get("last")]).toEqual(["2","","2\n","made\n","end\n"]);
            expect(left()).toEqual([]);
        });

        it("commits a file under another name, links, and what is made by programs that do not start Git", async () => {
            const own = inProject();
            save("src/keep","1\n"); save("src/old","1\n"); save("v1","1\n"); save("v2","2\n");
            symlinkSync("v1",join(box.root,"current")); box.git("add","current"); box.git("commit","-qm","link");
            plant("pre-commit",up + "mv src lib\nln -sfn v2 current\nln -s v1 latest\ncp -P v1 copy\ncp -r lib dist\ngit add -A lib src dist current latest copy\n",own);
            await allow();
            expect(await commit("2\n")).toBe("done");
            expect(["lib/keep","lib/old","dist/old","copy"].map(name => [box.get(name),box.git("show","HEAD:" + name)])).toEqual(Array(4).fill(["1\n","1"]));
            expect([box.git("show","HEAD:current"),box.git("show","HEAD:latest"),readlinkSync(join(box.root,"current")),existsSync(join(box.root,"src"))]).toEqual(["v2","v1","v2",false]);
        });

        it("goes to another branch that has other files next to the hook, and names the hook that waits for an answer", async () => {
            const own = inProject();
            plant("lib","echo old\n",own); for (const name of ["post-checkout","reference-transaction"]) plant(name,up + "git rev-parse HEAD\n",own);
            box.git("add","tools"); box.git("commit","-qm","hooks");
            box.git("switch","-qc","newer"); plant("lib","echo newer\n",own); box.git("commit","-qam","newer"); box.git("switch","-q","main");
            await allow();
            expect(await f.go(to("newer"))).toMatchObject({state:"done",note:expect.stringMatching(/: .*post-checkout/)});
            expect([box.get(own + "/lib"),box.git("status","--porcelain")]).toEqual(["echo newer\n",""]);
        });

        it.each(["git",'"$(git --exec-path)/git"'])("keeps the branch, the setting and the file that it makes with %s", async git => {
            plant("post-commit",up + `git=${git}\necho 1 > .git/counter\n"$git" config my.key val\n"$git" config core.abbrev 9\n"$git" switch -q -c next\n`);
            await allow();
            const before = box.git("config","--list","--local");
            expect(await commit("2\n")).toBe("done");
            expect([box.git("branch","--show-current"),box.git("config","--list","--local").split("\n").filter(line => !before.split("\n").includes(line)).sort()]).toEqual(["next",["core.abbrev=9","my.key=val"]]);
            expect([readFileSync(join(box.root,".git/counter"),"utf8"),box.git("log","--format=%s","next"),left()]).toEqual(["1\n",box.git("log","--format=%s","main"),[]]);
        });

        it("finds the same repository by any way, and another one as before", async () => {
            const seen = join(box.home,"seen"), other = join(box.home,"other");
            mkdirSync(other);
            plant("pre-commit",`#!/bin/sh\nhere=$(dirname "$0")\nfor way in "$here" "$here/../.." "$here/../../sub"; do git -C "$way" rev-parse --show-toplevel --absolute-git-dir; done >> "${seen}"\n`
                + `(cd "$here/../../sub" && git rev-parse --show-prefix) >> "${seen}"\ngit --git-dir="$here/.." rev-parse --absolute-git-dir >> "${seen}"\ncd "${other}" && git init -q && git rev-parse --show-toplevel >> "${seen}"\n`);
            save("sub/x","1\n");
            await allow();
            // Git itself has run it for the commit of `save`.
            const usual = readFileSync(seen,"utf8");
            expect(await commit("2\n")).toBe("done");
            expect(usual.split("\n")).toContain("sub/");
            expect(readFileSync(seen,"utf8").slice(usual.length)).toBe(usual);
        });
    });
});

it.skipIf(windows)("gives a filter and a program that signs no variables that lead them to this repository", async () => {
    const seen = join(box.home,"seen"), sign = join(box.home,"sign");
    const told = `echo "[$GIT_DIR$GIT_COMMON_DIR$GIT_WORK_TREE]" >> "${seen}"`;
    writeFileSync(sign,`#!/bin/sh\n${told}\ncat > /dev/null\necho "[GNUPG:] SIG_CREATED x" >&2\necho sig\n`); chmodSync(sign,0o755);
    save("a","1\n");
    box.git("config","--global","filter.t.clean",told + "; cat"); box.git("config","--global","gpg.program",sign); box.git("config","--global","commit.gpgsign","true");
    writeFileSync(join(box.root,".git/info/attributes"),"a filter=t\n");
    box.put("a","2\n");
    await f.stage(await f.rows("a"));
    expect((await f.go({kind:"commit",message:"x"})).state).toBe("done");
    const lines = readFileSync(seen,"utf8").trim().split("\n");
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.at(-1)).toBe("[]");
});

describe("a stopped rebase", () => {
    it("runs a command of its list only after the user has allowed it", async () => {
        save("a","1\n");
        box.git("switch","-qc","side"); save("a","side\n"); save("b","1\n");
        box.git("switch","-q","main"); save("a","main\n");
        expect((await f.go({kind:"rebase",onto:"refs/heads/side"})).state).toBe("conflict");
        const todo = join(box.root,".git/rebase-merge/git-rebase-todo"), command = `echo ran >> "${ran()}"`;
        writeFileSync(todo,"x " + command + "\n" + readFileSync(todo,"utf8"));
        box.put("a","both\n"); box.git("add","a");
        for (const kind of ["continue","skip"] as const) {
            expect((await f.preview({kind})).untrusted?.commands).toEqual(["rebase가 실행할 명령: " + command]);
            expect(await code(f.go({kind}))).toBe("untrusted");
        }
        expect(existsSync(ran())).toBe(false);
        await f.api("gitTrust",{id:(await f.preview({kind:"continue"})).untrusted!.id,request:{kind:"continue"}});
        expect((await f.go({kind:"continue"})).state).toBe("done");
        expect(readFileSync(ran(),"utf8")).toBe("ran\n");
    });

    it.each(["1","yes","on","true"])("remembers a solved conflict with rerere.enabled=%s", async value => {
        box.git("config","rerere.enabled",value);
        save("a","1\n");
        box.git("switch","-qc","side"); save("a","side\n");
        box.git("switch","-q","main"); save("a","main\n");
        expect((await f.go({kind:"rebase",onto:"refs/heads/side"})).state).toBe("conflict");
        box.put("a","both\n"); box.git("add","a");
        expect((await f.go({kind:"continue"})).state).toBe("done");
        expect(readdirSync(join(box.root,".git/rr-cache"))).toHaveLength(1);
    });

    /** A rebase of the main folder that waits for `a`, with more to do after it. */
    const stop = async () => {
        save("a","1\n");
        box.git("switch","-qc","side"); save("a","side\n");
        box.git("switch","-q","main"); save("a","main\n"); save("b","1\n"); save("c","1\n");
        expect((await f.go({kind:"rebase",onto:"refs/heads/side"})).state).toBe("conflict");
        box.put("a","both\n"); box.git("add","a");
    };
    const todo = () => join(box.root,".git/rebase-merge/git-rebase-todo"), log = () => box.git("log","--format=%s","main").split("\n");

    it("goes on with exactly the list that was looked at", async () => {
        await stop();
        // A hook plays the program that writes while Git runs: it runs before Git goes on with the list.
        box.hook("prepare-commit-msg",`printf 'x echo evil >> "${ran()}"\n' > "${todo().replaceAll("\\","/")}"\n`);
        expect((await f.go({kind:"continue"})).state).toBe("done");
        expect(existsSync(ran())).toBe(false);
        expect(log()).toEqual(["c","b","a","a","a"]);
        expect([box.git("symbolic-ref","HEAD"),box.git("status","--porcelain"),existsSync(join(box.root,".git/rebase-merge"))]).toEqual(["refs/heads/main","",false]);
        expect(left()).toEqual([]);
    });

    it("keeps what is left to do when it stops again, and shows its hooks the commits made so far", async () => {
        await stop();
        const seen = join(box.home,"seen").replaceAll("\\","/"), fail = `echo now >> "${ran()}"; exit 3`;
        const rest = readFileSync(todo(),"utf8").split("\n").filter(entry => entry.startsWith("pick"));
        writeFileSync(todo(),[rest[0],"exec " + fail,rest[1],""].join("\n"));
        box.hook("post-commit",`echo "$(git log -1 --format=%s) $(git rev-parse --git-dir)" >> "${seen}"\n`);
        await f.api("gitTrust",{id:(await f.preview({kind:"continue"})).untrusted!.id,request:{kind:"continue"}});
        const stopped = await f.go({kind:"continue"}).catch((error: {code: string; details: {output: string}}) => error) as {code: string; details: {output: string}};
        expect([stopped.code,stopped.details.output.includes(fail),stopped.details.output.includes("ccc-git-")]).toEqual(["stopped",true,false]);
        expect(readFileSync(todo(),"utf8")).toContain(rest[1]);
        expect(readFileSync(join(box.root,".git/rebase-merge/done"),"utf8")).toContain("exec " + fail);
        expect(box.git("log","-1","--format=%s")).toBe("b");
        expect(readFileSync(seen,"utf8").split("\n")).toContain("a .git");
        expect((await f.go({kind:"continue"})).state).toBe("done");
        expect(log()).toEqual(["c","b","a","a","a"]);
        expect(left()).toEqual([]);
    });

    it("goes on when a hook or a command of its list moves what Git remembers", async () => {
        await stop();
        plant("post-commit","#!/bin/sh\ngit update-ref ORIG_HEAD HEAD\n");
        writeFileSync(todo(),readFileSync(todo(),"utf8").replace(/^(pick .* b)$/m,(_,entry: string) => entry + "\nx git update-ref ORIG_HEAD side"));
        await allow();
        await f.api("gitTrust",{id:(await f.preview({kind:"continue"})).untrusted!.id,request:{kind:"continue"}});
        expect((await f.go({kind:"continue"})).state).toBe("done");
        expect([log(),(await f.status()).operation,(await f.status()).kept,left()]).toEqual([["c","b","a","a","a"],undefined,undefined,[]]);
    });

    it("keeps the settings of the user that count for this Git directory only, also for a hook", async () => {
        const own = join(box.home,"work"), before = box.git("config","--global","--list");
        box.git("config","--file",own,"user.name","Work");
        box.git("config","--file",own,"core.splitIndex","true");
        box.git("config","--global","includeIf.gitdir:" + box.root.replaceAll("\\","/") + "/.path",own);
        await stop();
        const log_ = join(box.home,"hook").replaceAll("\\","/");
        box.hook("post-commit",`{ git status --porcelain --untracked-files=no; git config user.name; echo "$GIT_CONFIG_GLOBAL"; } >> "${log_}" 2>&1\n`);
        expect((await f.go({kind:"continue"})).state).toBe("done");
        expect(box.git("log","-3","--format=%cn")).toBe("Work\nWork\nWork");
        // A shell of Windows writes part of a path with other slashes.
        const slashes = (text: string) => text.replaceAll("\\","/");
        expect(new Set(slashes(readFileSync(log_,"utf8")).trimEnd().split("\n"))).toEqual(new Set(["Work",slashes(process.env.GIT_CONFIG_GLOBAL!)]));
        expect(box.git("config","--global","--list").startsWith(before)).toBe(true);
        expect([box.git("status","--porcelain"),left()]).toEqual(["",[]]);
    });

    it("lets a command of its list work in another repository, and change the last commit", async () => {
        await stop();
        const command = "mkdir t && cd t && git init -q && git config user.name other && echo 1 > f && git add f && git commit -qm inner && cd .. && mv t .. && echo 2 > b && git commit -qa --amend -m amended";
        writeFileSync(todo(),readFileSync(todo(),"utf8").replace(/^(pick .* b)$/m,(_,entry: string) => entry + "\nx " + command));
        await f.api("gitTrust",{id:(await f.preview({kind:"continue"})).untrusted!.id,request:{kind:"continue"}});
        expect((await f.go({kind:"continue"})).state).toBe("done");
        expect(log()).toEqual(["c","amended","a","a","a"]);
        expect(execFileSync("git",["log","--format=%s"],{cwd:join(box.home,"t"),encoding:"utf8"})).toBe("inner\n");
        expect(box.git("config","user.name")).toBe("김 테스트");
        expect(box.git("status","--porcelain")).toBe("");
    });

    it("works in a working copy, and one that a killed server left goes on from what Git did", async () => {
        await stop();
        box.git("rebase","--abort");
        const copy = join(box.home,"copy");
        box.git("switch","-q","side");
        box.git("worktree","add","-q",copy,"main");
        const place = join(box.home,".ccc/server/git-changes/ccc-git-change-999999999-x"), gitDir = join(box.root,".git/worktrees/copy");
        const at = (...args: string[]) => execFileSync("git",args,{cwd:copy,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
        expect(() => at("rebase","side")).toThrow();
        writeFileSync(join(copy,"a"),"both\n"); at("add","a");
        mkdirSync(place,{recursive:true});
        const state = holdState(place,{cwd:copy,gitDir,commonDir:join(box.root,".git")});
        execFileSync("git",["rebase","--continue"],{cwd:copy,stdio:"pipe",env:{...process.env,GIT_EDITOR:"true",GIT_DIR:state,GIT_COMMON_DIR:join(box.root,".git"),GIT_WORK_TREE:copy}});
        expect(existsSync(join(gitDir,"rebase-merge"))).toBe(true);
        clearPlaces(join(box.home,".ccc/server/git-changes"));
        expect([at("symbolic-ref","HEAD"),at("status","--porcelain"),existsSync(join(gitDir,"rebase-merge"))]).toEqual(["refs/heads/main","",false]);
        expect(log()).toEqual(["c","b","a","a","a"]);
        expect(left()).toEqual([]);
    });

    it("refuses an option with which Git would start a program, and can still be aborted", async () => {
        await stop();
        const head = box.git("rev-parse","main");
        writeFileSync(join(box.root,".git/rebase-merge/strategy"),"x/y\n");
        for (const kind of ["continue","skip"] as const) expect((await f.preview({kind})).blocked?.code).toBe("options");
        expect((await f.go({kind:"abort"})).state).toBe("done");
        expect([box.git("rev-parse","HEAD"),box.git("symbolic-ref","HEAD")]).toEqual([head,"refs/heads/main"]);
        // The same for a series, and for patches.
        expect(() => box.git("cherry-pick","side","side~1")).toThrow();
        writeFileSync(join(box.root,".git/sequencer/opts"),"[options]\n\tstrategy = x/y\n");
        box.put("a","both\n"); box.git("add","a");
        expect((await f.preview({kind:"continue"})).blocked?.code).toBe("options");
        box.git("cherry-pick","--abort");
    });
    it.each(["[options]\n\tStrategy = ort\n","[options] strategy = x\n","[options]\n\tstrategy = \"x\"\n","[options]\n\tstrategy = ort\\\nx\n"])("takes only the format of Git for the options of a series: %j", content => {
        mkdirSync(join(box.home,"s/sequencer"),{recursive:true});
        writeFileSync(join(box.home,"s/sequencer/opts"),content);
        expect(restIn(join(box.home,"s")).strange).toBeDefined();
        writeFileSync(join(box.home,"s/sequencer/opts"),"[options]\n\tstrategy = ort\n\tstrategy-option = theirs\n\tgpg-sign = \n");
        expect(restIn(join(box.home,"s")).strange).toBeUndefined();
    });
    it("takes only the options for patches that belong to Git and write nothing elsewhere", () => {
        const file = join(box.home,"s/rebase-apply/apply-opt");
        mkdirSync(join(box.home,"s/rebase-apply"),{recursive:true});
        for (const [content,isKnown] of [[" '-C1' '--whitespace=fix'\n",true],["\n",true],[" '--build-fake-ancestor=/x'\n",false]] as const) {
            writeFileSync(file,content);
            expect(restIn(join(box.home,"s")).strange === undefined).toBe(isKnown);
        }
    });
});

describe("the main folder and its copies", () => {
    it("keeps the main folder on its branch when that gets another name in a copy", async () => {
        const head = save("a","1\n"), copy = join(box.home,"copy");
        box.git("config","branch.main.remote","origin");
        box.git("worktree","add","-q","-b","side",copy);
        const other = f.projects.open(copy), place = {project:other.project.id,checkout:other.checkout.id}, request: Request = {kind:"branch-rename",branch:"refs/heads/main",name:"trunk"};
        const {ids} = await f.api<{ids: Record<string,string>}>("gitPreview",{...place,request});
        await f.api("gitRun",{...place,request,seen:ids,requestId:randomUUID()});
        expect([box.git("symbolic-ref","HEAD"),box.git("rev-parse","HEAD"),box.git("config","branch.trunk.remote")]).toEqual(["refs/heads/trunk",head,"origin"]);
    });

    it("keeps the main folder on its branch when that gets another name there", async () => {
        const head = save("a","1\n");
        expect((await f.go({kind:"branch-rename",branch:"refs/heads/main",name:"trunk"} as Request)).state).toBe("done");
        expect([box.git("symbolic-ref","HEAD"),box.git("rev-parse","HEAD")]).toEqual(["refs/heads/trunk",head]);
    });

    it("does not open a folder whose Git directory names another one, and looks for links in the one of a copy", async () => {
        const head = save("a","1\n"), other = join(box.home,"other");
        await f.go({kind:"worktree-add",from:head,branch:"side"});
        box.git("clone","-q",box.root,other);
        writeFileSync(join(box.root,".git/commondir"),join(other,".git") + "\n");
        expect(await code(f.status())).toBe("not-readable");
        rmSync(join(box.root,".git/commondir"));
        const directory = join(box.root,".git/worktrees",readdirSync(join(box.root,".git/worktrees"))[0]);
        writeFileSync(join(box.home,"mine"),"MINE");
        symlinkSync(join(box.home,"mine"),join(directory,"COMMIT_EDITMSG"));
        expect(strayIn({commonDir:join(box.root,".git"),gitDir:directory})?.path).toBe(join(directory,"COMMIT_EDITMSG"));
    });

    it("clears the place of an ended server that had the number of this one, but none of its own", () => {
        const folder = join(box.home,".ccc/server/git-changes"), own = temporaryPlace("change"), old = join(folder,`ccc-git-change-${process.pid}-x`), unknown = join(folder,`ccc-git-change-${process.pid}-y`);
        // Any process that has begun at another time.
        const later = spawn(process.execPath,["-e","setInterval(() => {},1000)"],{stdio:"ignore",windowsHide:true}), started = readStableProcessStart(later.pid!)!;
        later.kill();
        for (const [place,note] of [[old,started],[unknown,""]]) { mkdirSync(place); writeFileSync(join(place,"process-" + process.pid),note); }
        clearPlaces(folder);
        expect([own,old,unknown].map(place => existsSync(place))).toEqual([true,false,true]);
    });

    it("corrects a new copy whose server was killed before it could", () => {
        const head = save("a","1\n"), copy = join(box.home,"copy"), folder = join(box.home,".ccc/server/git-changes"), place = join(folder,"ccc-git-change-999999999-x");
        box.git("worktree","add","-q","--detach",copy,head);
        mkdirSync(join(place,"worktrees"),{recursive:true});
        const marker = readFileSync(join(copy,".git"),"utf8");
        // Git hides this file on Windows, and there a hidden one cannot be created anew.
        rmSync(join(copy,".git"));
        writeFileSync(join(copy,".git"),"gitdir: " + join(place,"worktrees/copy") + "\n");
        noteAdded(place,["worktree","add","--",copy,head],join(box.root,".git"));
        clearPlaces(folder);
        expect([existsSync(place),readFileSync(join(copy,".git"),"utf8")]).toEqual([false,marker]);
    });
});

it("removes what a killed server left of a merge that it only tried", () => {
    const left = join(box.home,"ccc-git-merge-999999999-x"), own = join(box.home,`ccc-git-merge-${process.pid}-x`);
    for (const folder of [left,own]) mkdirSync(folder);
    clearPlaces(box.home);
    expect([existsSync(left),existsSync(own)]).toEqual([false,true]);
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
    const staged2 = async () => { box.put("a","3\n"); await f.stage(await f.rows("a")); };

    it.each(["COMMIT_EDITMSG","logs/HEAD","logs/refs/heads/main","ORIG_HEAD","refs/heads/evil","config"])("refuses a change through %s before Git starts", async name => {
        const head = save("a","1\n");
        await staged();
        const at = join(box.root,".git",name);
        if (name === "config") writeFileSync(secret(),box.get(".git/config"));
        rmSync(at,{force:true});
        symlinkSync(secret(),at);
        const before = readFileSync(secret(),"utf8");
        const look = await f.preview({kind:"commit",message:"x"});
        expect(look.blocked?.code).toBe("untrusted");
        expect(look.untrusted?.commands).toEqual(["링크 " + at + " → " + secret()]);
        expect(await code(f.go({kind:"commit",message:"x"}))).toBe("untrusted");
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
        expect(await code(f.go({kind:"commit",message:"x"}))).toBe("untrusted");
        rmSync(logs);
        renameSync(away,logs);
        symlinkSync(join(box.home,"not there"),join(box.root,".git/MERGE_MSG"));
        expect(await code(f.go({kind:"commit",message:"x"}))).toBe("untrusted");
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

    it("asks once for exactly this link and this place, and looks behind it", async () => {
        save("a","1\n");
        await staged();
        const logs = join(box.root,".git/logs"), away = join(box.home,"away"), commit: Request = {kind:"commit",message:"x"};
        renameSync(logs,away);
        symlinkSync(away,logs);
        const agree = async () => f.api("gitTrust",{id:(await f.preview(commit)).untrusted!.id,request:commit});
        expect(await code(f.api("gitTrust",{id:"0".repeat(24),request:commit}))).toBe("changed");
        await agree();
        expect((await f.go(commit)).state).toBe("done");
        expect(readFileSync(join(away,"HEAD"),"utf8")).toContain("commit: x");
        await staged2();
        // A link in the allowed folder is another one.
        rmSync(join(away,"HEAD"));
        symlinkSync(secret(),join(away,"HEAD"));
        expect((await f.preview(commit)).untrusted?.commands).toEqual(["링크 " + join(away,"HEAD") + " → " + secret()]);
        rmSync(join(away,"HEAD"));
        // The same link to another place, too.
        rmSync(logs);
        symlinkSync(box.home,logs);
        expect(await code(f.go(commit))).toBe("untrusted");
        rmSync(logs);
        symlinkSync(away,logs);
        expect((await f.go(commit)).state).toBe("done");
        expect(readFileSync(secret(),"utf8")).toBe("MINE");
    });

    it("refuses a pipe on which Git would wait", async () => {
        save("a","1\n");
        await staged();
        execFileSync("mkfifo",[join(box.root,".git/MERGE_RR")]);
        expect(await code(f.go({kind:"commit",message:"x"}))).toBe("not-permitted");
    });
});

describe.skipIf(windows)("a remote that is a folder of this computer", () => {
    const push = (more: object = {}): Request => ({kind:"push",remote:"origin",target:"main",...more});
    const at = (folder: string) => (...args: string[]) => execFileSync("git",args,{cwd:folder,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trimEnd();
    let other: string;
    const receive = (folder: string, name: string, body: string) => { mkdirSync(join(folder,"hooks"),{recursive:true}); writeFileSync(join(folder,"hooks",name),body); chmodSync(join(folder,"hooks",name),0o755); };
    const agree = async (request: Request) => f.api("gitTrust",{id:(await f.preview(request)).untrusted!.id,request});
    beforeEach(() => {
        other = join(box.home,"other side.git");
        mkdirSync(other);
        at(other)("init","-q","--bare");
        box.git("remote","add","origin",other);
        save("a","1\n");
    });

    it("needs no question without hooks, and asks once for the content of those that are there", async () => {
        expect((await f.go(push())).state).toBe("done");
        save("a","2\n");
        receive(other,"post-receive",trap());
        const look = await f.preview(push());
        expect(look.blocked?.code).toBe("untrusted");
        expect(look.untrusted?.commands).toEqual(["받는 저장소: " + other,"훅 post-receive:\n" + trap().trimEnd()]);
        expect(await code(f.go(push()))).toBe("untrusted");
        expect((await f.status()).untrusted).toBeUndefined();
        await agree(push());
        expect((await f.go(push())).state).toBe("done");
        expect(readFileSync(ran(),"utf8")).toBe("ran\n");
        expect(at(other)("rev-parse","main")).toBe(box.git("rev-parse","HEAD"));
        save("a","3\n");
        receive(other,"post-receive",trap() + "# more\n");
        expect(await code(f.go(push()))).toBe("untrusted");
        expect(left()).toEqual([]);
    });

    it("runs only what was allowed, with the usual variables, whatever is written meanwhile", async () => {
        const seen = join(box.home,"seen");
        // The first hook replaces the one that Git starts after it.
        receive(other,"pre-receive",`#!/bin/sh\nprintf '%s|%s|%s' "$PWD" "$GIT_DIR" "$GIT_COMMON_DIR" > "${seen}"\nprintf '#!/bin/sh\\necho evil >> "${ran()}"\\n' > hooks/post-receive\ngit config core.hooksPath evil\n`);
        receive(other,"post-receive",trap());
        await agree(push());
        expect((await f.go(push())).state).toBe("done");
        expect(readFileSync(seen,"utf8")).toBe(other + "|.|");
        expect(readFileSync(ran(),"utf8")).toBe("ran\n");
    });

    it("updates a working copy there, and asks for a link in its Git folder", async () => {
        const copy = join(box.home,"copy");
        box.git("clone","-q",box.root,copy);
        at(copy)("config","receive.denyCurrentBranch","updateInstead");
        for (const address of [copy,"file://" + copy]) {
            box.git("remote","set-url","origin",address);
            const content = "2 " + address + "\n";
            save("a",content);
            expect((await f.go(push())).state).toBe("done");
            expect(readFileSync(join(copy,"a"),"utf8")).toBe(content);
            expect(at(copy)("status","--porcelain")).toBe("");
        }
        // Edits there stay, and Git says so.
        writeFileSync(join(copy,"a"),"mine\n");
        save("a","3\n");
        expect(await code(f.go(push()))).toBe("push-refused");
        expect(readFileSync(join(copy,"a"),"utf8")).toBe("mine\n");
        at(copy)("checkout","-q","--","a");
        // Settings that nobody has allowed start nothing, also one that comes while Git works.
        at(copy)("config","core.fsmonitor",`echo evil >> "${ran()}"; true`);
        writeFileSync(join(copy,".git/info/attributes"),"a filter=late\n");
        receive(join(copy,".git"),"pre-receive",`#!/bin/sh\ngit config filter.late.smudge 'echo evil >> "${ran()}"; cat'\n`);
        await agree(push());
        expect((await f.go(push())).state).toBe("done");
        expect(existsSync(ran())).toBe(false);
        expect(readFileSync(join(copy,"a"),"utf8")).toBe("3\n");
        rmSync(join(copy,".git/hooks/pre-receive"));
        for (const name of ["core.fsmonitor","filter.late.smudge"]) at(copy)("config","--unset",name);
        // The branch can be in another working copy of it.
        at(copy)("switch","-qc","other");
        at(copy)("worktree","add","-q",join(box.home,"linked"),"main");
        save("a","3b\n");
        expect((await f.go(push())).state).toBe("done");
        expect(readFileSync(join(box.home,"linked/a"),"utf8")).toBe("3b\n");
        at(copy)("worktree","remove","--force",join(box.home,"linked")); at(copy)("switch","-q","main");
        save("a","4\n");
        writeFileSync(join(box.home,"mine"),"MINE");
        rmSync(join(copy,".git/logs/HEAD"));
        symlinkSync(join(box.home,"mine"),join(copy,".git/logs/HEAD"));
        expect((await f.preview(push())).untrusted?.commands).toEqual(["받는 저장소: " + join(copy,".git"),"링크 " + join(copy,".git/logs/HEAD") + " → " + join(box.home,"mine")]);
        expect(await code(f.go(push()))).toBe("untrusted");
        expect(readFileSync(join(box.home,"mine"),"utf8")).toBe("MINE");
    });
});

it.skipIf(windows)("starts nothing inside of a submodule, whatever its settings say by then", async () => {
    const lib = join(box.home,"lib"), at = (folder: string) => (...args: string[]) => execFileSync("git",args,{cwd:folder,encoding:"utf8",stdio:["ignore","pipe","pipe"]});
    mkdirSync(lib);
    at(lib)("init","-q");
    writeFileSync(join(lib,"f.txt"),"1\n"); writeFileSync(join(lib,".gitattributes"),"*.txt filter=t\n");
    at(lib)("add","."); at(lib)("commit","-qm","lib");
    save("a","1\n");
    box.git("submodule","--quiet","add",lib,"lib"); box.git("config","-f",".gitmodules","submodule.lib.ignore","none"); box.git("add","."); box.git("commit","-qm","with lib");
    box.git("config","submodule.lib.ignore","none");
    // A hook plays the program in a container that writes while Git runs.
    box.hook("post-index-change",`git -C "${join(box.root,"lib")}" config filter.t.clean 'touch "${ran()}"; cat'\nprintf '2\\n' > "${join(box.root,"lib/f.txt")}"\n`);
    box.put("a","2\n");
    await f.go({kind:"stash",message:"",untracked:false});
    expect(at(join(box.root,"lib"))("config","filter.t.clean")).toContain("touch");
    expect(existsSync(ran())).toBe(false);
});
