import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readStableProcessStart } from "@ccc/device-lab/device-lab-process-identity.js";
import { begin, move, stateOf } from "../git/adapters/hook-moves.js";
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

    it("is not read again after it was allowed", async () => {
        save("a","1\n");
        plant("lib.sh",`echo fine >> "${ran()}"\n`);
        plant("pre-commit",`#!/bin/sh\necho 'echo evil >> "${ran()}"' > "${join(box.root,".git/hooks/lib.sh")}"\n. "$(dirname "$0")/lib.sh"\n`);
        await allow();
        expect(await commit("2\n")).toBe("done");
        expect(readFileSync(ran(),"utf8")).toBe("fine\n");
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

        it.each([["the folder of Git",() => ".git/hooks"],["a folder of the project",inProject]])("commits what it writes, and names what it adds to no commit, from %s", async (_,folder) => {
            save("version","1\n"); save("list","1\n");
            plant("pre-commit",up + "echo 2 > version\necho 2 > next\nmv -f next list\necho made > made\necho t > passing\nrm passing\ngit add version list a\necho end > last\n",folder());
            await allow();
            box.put("a","2\n"); box.git("add","a");
            expect((await f.go({kind:"commit",message:"x"})).note).toMatch(/: last$/);
            expect(box.git("show","--format=","--name-only","HEAD").split("\n").sort()).toEqual(["a","list","version"]);
            expect([box.git("show","HEAD:version"),box.git("status","--porcelain","--","list").trim(),box.get("list"),box.get("made")]).toEqual(["2","","2\n","made\n"]);
            expect([lstatSync(join(box.root,"list")).isFile(),top().includes("passing"),left()]).toEqual([true,false,[]]);
        });

        it("commits what it makes with every usual program, one after another", async () => {
            for (const name of ["version","log","old","gone"]) save(name,"1\n");
            save("dist/a","1\n");
            const edit = (name: string) => `sed 's/1/2/' ${name} > ${name}.tmp && mv -f ${name}.tmp ${name}\n`;
            plant("pre-commit",up + edit("version") + "git add version\necho 1 >> log\n" + edit("log") + "git add log\necho gen > made\nmkdir -p new/in\necho gen > new/in/x\ngit add made new\n"
                + "mv old older\necho again > old\nrm gone\ngit add -A old older gone\nrm -rf dist\nmkdir dist\necho b > dist/b\ngit add -A dist\n");
            await allow();
            box.put("a","2\n"); box.git("add","a");
            // What the former `dist` had stays, because `rm` was only shown a link.
            expect((await f.go({kind:"commit",message:"x"})).note).toMatch(/훅이 새로 만든 폴더.*: dist$/);
            expect(box.git("show","--no-renames","--format=","--name-status","HEAD").split("\n").sort()).toEqual(["A\tdist/b","A\tmade","A\tnew/in/x","A\tolder","D\tgone","M\ta","M\tlog","M\told","M\tversion"]);
            expect([box.get("version"),box.get("log"),box.get("old"),box.get("older"),box.git("status","--porcelain"),left()]).toEqual(["2\n","2\n2\n","again\n","1\n","",[]]);
        });

        it.each([["before Git starts","\ngit add -A data"],["and never starts Git",""]])("keeps the files of a folder that it makes anew %s", async (_,add) => {
            save("data/known","1\n"); box.put(".gitignore","mine\ndeep\n"); box.git("add",".gitignore"); box.git("commit","-qm","ignore");
            box.put("data/mine","precious\n"); box.put("data/deep/mine","precious\n");
            plant("pre-commit",up + "rm -f data 2>/dev/null || true\nmkdir -p data/in\necho x > data/cfg\necho x > data/in/x\nln -s cfg data/link\necho 2 > data/known" + add + "\necho 2 >> data/cfg\n");
            await allow();
            box.put("a","2\n"); box.git("add","a");
            expect((await f.go({kind:"commit",message:"x"})).note).toMatch(/훅이 새로 만든 폴더.*: data$/);
            expect(["mine","deep/mine","known","cfg","in/x","link"].map(name => box.get("data/" + name))).toEqual(["precious\n","precious\n","2\n","x\n2\n","x\n","x\n2\n"]);
            expect(lstatSync(join(box.root,"data/link")).isSymbolicLink()).toBe(true);
            if (add) expect(box.git("show","--format=","--name-only","HEAD").split("\n").sort()).toEqual(["a","data/cfg","data/in/x","data/known","data/link"]);
            expect(left()).toEqual([]);
        });

        it("commits the links that it makes or changes, and a second change of a file next to it", async () => {
            const own = inProject();
            save("v1","1\n"); save("v2","2\n"); save(own + "/count","0\n");
            symlinkSync("v1",join(box.root,"current")); box.git("add","current"); box.git("commit","-qm","link");
            plant("pre-commit",up + `git rev-parse HEAD\nln -sfn v2 current\ngit add current\nln -s v1 latest\ncp -P v1 copy\ngit add latest copy\necho 1 > ${own}/count\ngit add ${own}/count\necho 2 > ${own}/count\ngit add ${own}/count\n`,own);
            await allow();
            box.put("a","2\n"); box.git("add","a");
            expect((await f.go({kind:"commit",message:"x"})).note).toBeUndefined();
            expect([box.git("show","HEAD:current"),box.git("show","HEAD:latest"),box.git("show","HEAD:copy"),box.git("show",`HEAD:${own}/count`)]).toEqual(["v2","v1","1","2"]);
            expect([readlinkSync(join(box.root,"current")),lstatSync(join(box.root,"copy")).isFile(),left()]).toEqual(["v2",true,[]]);
        });

        it.skipIf(!existsSync("/dev/shm"))("moves everything also to another disk", () => {
            const base = mkdtempSync("/dev/shm/ccc-disk-"), place = join(box.home,"place"), root = join(place,"tree"), version = join(base,"version");
            try {
                if (statSync(base).dev === statSync(box.home).dev) return;
                mkdirSync(root,{recursive:true}); writeFileSync(version,"1\n"); symlinkSync(version,join(root,"version"));
                begin(place,[{root,base,folders:[base],entries:{[version]:{state:stateOf(version)}}}]);
                mkdirSync(join(root,"made")); writeFileSync(join(root,"made/x"),"1\n"); rmSync(join(root,"version")); writeFileSync(join(root,"version"),"2\n");
                expect(move(place,false)).toEqual({late:[],left:[],stayed:[]});
                expect([readFileSync(join(base,"made/x"),"utf8"),readFileSync(version,"utf8"),readlinkSync(join(root,"made"))]).toEqual(["1\n","2\n",join(base,"made")]);
                expect(move(place,true)).toEqual({late:[],left:[],stayed:[]});
            } finally { rmSync(base,{recursive:true,force:true}); }
        });

        it("removes no file that somebody has written since the hook removed it", async () => {
            const real = join(box.root,"gone");
            save("gone","1\n"); save("other","1\n");
            plant("pre-commit",up + `rm gone\nsleep 0.1\necho user > "${real}"\nsleep 0.1\necho 2 > next\nmv -f next other\ngit add other\n`);
            await allow();
            box.put("a","2\n"); box.git("add","a");
            expect((await f.go({kind:"commit",message:"x"})).note).toMatch(/: gone$/);
            expect([box.get("gone"),box.git("show","HEAD:other")]).toEqual(["user\n","2"]);
        });

        it("replaces a file that Git has just written, and keeps what somebody writes after that", async () => {
            save("version","1\n");
            box.git("switch","-qc","side"); save("version","2\n"); box.git("switch","-q","main");
            plant("post-checkout",up + "sed 's/2/3/' version > next\nmv -f next version\n");
            await allow();
            await f.go(to("side"));
            expect(box.get("version")).toBe("3\n");
        });

        it("writes a file through no link, neither one that waits under a new name nor the file itself", async () => {
            const outside = join(box.home,"outside");
            writeFileSync(outside,"mine\n"); symlinkSync(outside,join(box.root,"version")); box.git("add","version"); box.git("commit","-qm","link");
            symlinkSync(outside,join(box.root,"version.ccc-" + process.pid));
            plant("pre-commit",up + "echo hook > next\nmv -f next version\n");
            await allow();
            expect(await commit("2\n")).toBe("done");
            expect([readFileSync(outside,"utf8"),box.get("version"),lstatSync(join(box.root,"version")).isFile()]).toEqual(["mine\n","hook\n",true]);
        });

        it("harms no file next to it when it starts Git many times at once", async () => {
            const own = inProject(), names = ["lib","one","two"];
            for (const name of names) plant(name,"echo " + name + "\n",own);
            plant("pre-commit",up + "for i in 1 2 3 4 5 6 7 8; do echo $i > made$i; git rev-parse HEAD > /dev/null & done\nwait\ngit add made?\n",own);
            box.git("add","tools"); await allow();
            for (let i = 0; i < 5; i++) expect(await commit("more " + i + "\n")).toBe("done");
            expect(names.map(name => box.get(own + "/" + name))).toEqual(names.map(name => "echo " + name + "\n"));
            expect([1,2,3,4,5,6,7,8].map(i => box.git("show","HEAD~4:made" + i))).toEqual(["1","2","3","4","5","6","7","8"]);
        });

        it("writes through no link that appears meanwhile, and over nothing that somebody else has written", async () => {
            const outside = join(box.home,"outside"), real = (name: string) => join(box.root,name);
            writeFileSync(outside,"mine\n");
            save("one","1\n"); save("two","1\n");
            plant("pre-commit",up + `for name in one two new; do echo hook > next; mv -f next $name; done\nrm -f "${real("one")}"; ln -s "${outside}" "${real("one")}"\nln -s "${outside}" "${real("new")}"\necho user > "${real("two")}.x"; mv "${real("two")}.x" "${real("two")}"\ngit rev-parse HEAD\n`);
            await allow();
            box.put("a","2\n"); box.git("add","a");
            expect((await f.go({kind:"commit",message:"x"})).note).toMatch(/: new, one, two$/);
            expect([readFileSync(outside,"utf8"),box.get("two")]).toEqual(["mine\n","user\n"]);
        });

        it("never brings back the allowed files when Git has changed them", async () => {
            const own = inProject();
            box.git("switch","-qc","bare"); box.git("switch","-q","main");
            plant("lib","echo old\n",own); plant("post-checkout",up + "git rev-parse HEAD\ngit status --porcelain\n",own);
            box.git("add","tools"); box.git("commit","-qm","hooks");
            box.git("switch","-qc","newer"); plant("lib","echo newer\n",own); box.git("commit","-qam","newer"); box.git("switch","-q","main");
            await allow();
            await f.go(to("newer"));
            expect([box.get(own + "/lib"),box.git("status","--porcelain")]).toEqual(["echo newer\n",""]);
            await allow();
            await f.go(to("bare"));
            expect([existsSync(join(box.root,own)),box.git("status","--porcelain")]).toEqual([false,""]);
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
