// C6: a workspace that still holds something is removed with `ccc @branch rm`, and on the page. Nothing that exists only there may go unseen.
import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { gitOf } from "./git-page.mjs";
import { task, until } from "./kit.mjs";

await task("C6","무언가 남은 작업 공간 지우기",async t => {
    const mac = process.platform === "darwin", files = {"읽어보기.md":"# 가게\n","메뉴/김밥.md":"3000원\n"};
    // Folders that came out of an archive of a Mac often have the letters of a syllable apart.
    const name = mac ? "가게 shop".normalize("NFD") : "가게 shop", project = t.folder(mac ? join("작업 폴더".normalize("NFD"),name) : name,{git:true,files});
    writeFileSync(join(project,"쓰던 것.txt"),"아직 커밋 안 함\n");
    /** Git for Windows writes the line ends of Windows. */
    const read = (...path) => readFileSync(join(...path),"utf8").replaceAll("\r\n","\n");
    const at = branch => join(dirname(project),name + "--" + branch.replaceAll("/","-"));
    const asBefore = () => {
        assert.equal(t.git(project,"branch","--show-current"),"main");
        assert.equal(read(project,"쓰던 것.txt"),"아직 커밋 안 함\n");
        assert.equal(read(project,"메뉴","김밥.md"),"3000원\n");
    };
    const quote = text => t.windows ? "'" + text.replaceAll("'","''") + "'" : "'" + text.replaceAll("'","'\\''") + "'";
    const mark = branch => t.windows ? `"@${branch}"` : "@" + branch;
    // CCC looks for containers of the workspace first. Where Docker is there but doesn't run, one without any containers stands in for it.
    const docker = spawnSync("docker",["info"],{env:t.env,windowsHide:true,timeout:30000}), answers = docker.status === 0, absent = docker.error?.code === "ENOENT";
    t.note("Docker " + (answers ? "runs" : absent ? "is not on this computer" : "is there but does not run"));
    // A workspace is made also if Docker doesn't answer. So nothing here waits for the image, which other tasks are about.
    const own = t.terminal(project,answers ? {env:{DOCKER_HOST:"tcp://127.0.0.1:1",CCC_RUNTIME:"docker"}} : {});

    /** Runs ccc. What it says must be for people. */
    const ccc = async (terminal, words) => {
        const said = await terminal.run("ccc " + words,120000);
        console.log("$ ccc " + words + "\n" + said.text.replace(/^/gm,"    ") + "\n    -> " + said.code);
        assert.doesNotMatch(said.text,/^\s+at .*:\d+:\d+|\bE(PERM|BUSY|ACCES|NOENT)\b/m,"a message of a program and not for people");
        return said;
    };
    const make = async branch => {
        const said = await ccc(own,mark(branch));
        assert.equal(existsSync(at(branch)),true,said.text);
        assert.equal(t.git(at(branch),"branch","--show-current"),branch);
        return at(branch);
    };

    let terminal = answers ? t.terminal(project) : own;
    const first = "기능/새-메뉴";
    await t.step("ccc @branch makes a workspace with Korean names",async () => {
        const made = await make(first);
        assert.equal(read(made,"메뉴","김밥.md"),"3000원\n");
        assert.equal(existsSync(join(made,"쓰던 것.txt")),false);
        asBefore();
        const {text} = await ccc(own,mark(""));
        assert.match(text,/@기능\/새-메뉴/);
        assert.doesNotMatch(text,/container:/,"no container was ever made");
    });
    if (!answers && !absent) {
        await t.also("without Docker, rm says what to do and deletes nothing",async () => {
            const {text} = await ccc(own,mark(first) + " rm");
            assert.match(text,/docker/i);
            assert.equal(existsSync(at(first)),true);
        });
        const bin = join(t.home,"bin");
        mkdirSync(bin);
        // It lists nothing, and hands everything else on.
        const real = execFileSync("sh",["-c","command -v docker"],{env:t.env,encoding:"utf8"}).trim();
        writeFileSync(join(bin,"docker"),`#!/bin/sh\nfor word; do case "$word" in ps|info) exit 0;; esac; done\nexec '${real}' "$@"\n`,{mode:0o755});
        const path = Object.keys(t.env).find(n => n.toUpperCase() === "PATH");
        terminal = t.terminal(project,{env:{[path]:bin + delimiter + t.env[path]}});
    }
    const refuses = async (branch, words, why) => {
        const said = await ccc(terminal,mark(branch) + " " + words);
        assert.notEqual(said.code,0);
        assert.match(said.text,why);
        assert.equal(existsSync(join(at(branch),"읽어보기.md")),true);
        return said.text;
    };
    const removes = async (branch, words = "rm") => {
        const said = await ccc(terminal,mark(branch) + " " + words);
        assert.match(said.text,/Workspace removed/);
        assert.equal(existsSync(at(branch)),false);
        assert.equal(t.git(project,"branch","--list",branch).trim(),branch);
        assert.doesNotMatch(t.git(project,"-c","core.quotePath=false","worktree","list"),new RegExp("--" + branch.replaceAll("/","-") + "\\s"));
        asBefore();
    };

    await t.also("a workspace that never was: it says so",async () => {
        const said = await ccc(terminal,mark("없는-것") + " rm");
        assert.notEqual(said.code,0);
        assert.match(said.text,/no longer exists|no workspace/);
    });
    await t.also("unsaved work: rm keeps it, rm -f deletes the workspace alone",async () => {
        writeFileSync(join(at(first),"메뉴","김밥.md"),"3500원\n");
        writeFileSync(join(at(first),"새 글.txt"),"아직\n");
        await refuses(first,"rm",/not committed/);
        assert.equal(read(at(first),"메뉴","김밥.md"),"3500원\n");
        await removes(first,"rm -f");
    });
    await t.also("the same branch again: its commits are there",async () => {
        await make(first);
        writeFileSync(join(at(first),"떡볶이.md"),"4000원\n");
        t.git(at(first),"add","-A");
        t.git(at(first),"commit","-qm","떡볶이");
        await removes(first);
        await make(first);
        assert.equal(read(at(first),"떡볶이.md"),"4000원\n");
        await removes(first);
    });
    await t.also("a stash made in the workspace is still there afterwards",async () => {
        const path = await make("잠깐");
        writeFileSync(join(path,"메뉴","김밥.md"),"9000원\n");
        t.git(path,"stash","push","-qm","나중에");
        await removes("잠깐");
        assert.match(t.git(project,"stash","list"),/나중에/);
        assert.match(t.git(project,"-c","core.quotePath=false","stash","show","-p"),/9000원/);
    });
    await t.also("another repository with a stash: also rm -f keeps it, and goes after it was moved out",async () => {
        const path = await make("도구"), tool = join(path,"내 도구"), away = join(t.home,"내 도구");
        mkdirSync(tool);
        writeFileSync(join(tool,"a.txt"),"하나\n");
        t.git(tool,"init","-q","-b","main"); t.git(tool,"add","-A"); t.git(tool,"commit","-qm","처음");
        writeFileSync(join(tool,"a.txt"),"둘\n");
        t.git(tool,"stash","push","-qm","도구의 것");
        await refuses("도구","rm",/내 도구/);
        await refuses("도구","rm -f",/내 도구/);
        assert.match(t.git(tool,"stash","list"),/도구의 것/);
        renameSync(tool,away);
        await removes("도구");
        assert.match(t.git(away,"stash","list"),/도구의 것/);
    });
    await t.also("a further working tree with unsaved work: also rm -f keeps it, and goes after the commit",async () => {
        const path = await make("겹침"), inner = join(path,"곁");
        t.git(path,"worktree","add","-q","-b","곁",inner);
        writeFileSync(join(inner,"곁에서 쓴 것.txt"),"아직\n");
        await refuses("겹침","rm",/곁/);
        await refuses("겹침","rm -f",/곁/);
        assert.equal(read(inner,"곁에서 쓴 것.txt"),"아직\n");
        t.git(inner,"add","-A"); t.git(inner,"commit","-qm","곁에서");
        await removes("겹침","rm -f");
        assert.equal(t.git(project,"log","-1","--format=%s","곁"),"곁에서");
    });
    await t.also("a folder with two repositories: work in one of them keeps the workspace",async () => {
        const shop = t.folder("두 가게",{files:{"메모.txt":"메모\n"}});
        for (const part of ["앞","뒤"]) {
            const path = t.folder(join("두 가게",part),{files:{"a.txt":"하나\n"}});
            t.git(path,"init","-q","-b","main"); t.git(path,"add","-A"); t.git(path,"commit","-qm","처음");
        }
        const there = shop + "--둘", go = async path => { for (const one of new Set([own,terminal])) await one.run("cd " + quote(path)); };
        await go(shop);
        own.enter("ccc " + mark("둘"));
        await own.sees("(y/N)");
        // Enter alone means no. Then the shell asks for the next command.
        own.enter();
        await own.sees(/메모\.txt: copied[\s\S]*docker[\s\S]*\n.*[$%>]$/i);
        assert.match((await ccc(own,mark(""))).text,/@둘/);
        for (const part of ["앞","뒤"]) assert.equal(t.git(join(there,part),"branch","--show-current"),"둘");
        writeFileSync(join(there,"뒤","a.txt"),"둘\n");
        const refused = await ccc(terminal,mark("둘") + " rm");
        assert.notEqual(refused.code,0);
        assert.match(refused.text,/뒤/);
        assert.deepEqual([read(there,"앞","a.txt"),read(there,"뒤","a.txt")],["하나\n","둘\n"]);
        assert.match((await ccc(terminal,mark("둘") + " rm -f")).text,/Workspace removed/);
        assert.equal(existsSync(there),false);
        assert.equal(read(shop,"뒤","a.txt"),"하나\n");
        await go(project);
    });

    /** Another program of the user that has a file of the folder open, and stands in it. */
    const holding = async path => {
        const other = t.terminal(path);
        other.enter(t.windows ? "$held = [IO.File]::Open(" + quote(join(path,"메뉴","김밥.md")) + ",'Open','Read','None'); 'is ' + 'open'" : "tail -f '메뉴/김밥.md'");
        await other.sees(t.windows ? "is open" : "3000원");
        return other;
    };
    await t.also("a file that another program holds open: all or nothing, and it works after that has ended",async () => {
        const path = await make("열림"), other = await holding(path);
        if (t.windows) {
            for (const words of ["rm","rm -f"]) {
                const refused = await ccc(terminal,mark("열림") + " " + words);
                assert.notEqual(refused.code,0);
                assert.match(refused.text,/Another program/);
                assert.doesNotMatch(refused.text,/not committed/,"nobody changed anything");
            }
            for (const file of ["읽어보기.md","메뉴/김밥.md"]) assert.equal(existsSync(join(path,file)),true,file + " is gone");
            assert.equal(t.git(path,"branch","--show-current"),"열림");
            other.close();
            assert.equal(read(path,"메뉴","김밥.md"),"3000원\n");
        }
        await removes("열림");
        other.close();
    });
    await t.also("a terminal that only stands in the workspace",async () => {
        const path = await make("서 있음".replace(" ","-")), other = t.terminal(join(path,"메뉴"));
        await other.run("git --version");
        const said = await ccc(terminal,mark("서-있음") + " rm");
        if (t.windows && said.code) {
            assert.match(said.text,/Another program/);
            assert.equal(existsSync(join(path,"메뉴","김밥.md")),true);
            other.close();
            await removes("서-있음");
        } else assert.equal(existsSync(path),false);
        other.close();
    });

    await t.step("the same on the page",async () => {
        const server = await t.serve(project), {open} = await t.browser(), page = await open(server.url), path = await make("화면");
        const {sheet,row,menu} = await gitOf(page,name.normalize("NFC")), remove = sheet.getByRole("button",{name:"제거",exact:true}), label = "가게 shop--화면";
        const askTo = async () => { await menu(label,"제거"); await until(() => remove.isEnabled(),"the button to remove"); await remove.click(); };
        const other = await holding(path);
        if (t.windows) {
            await menu(label,"제거");
            await until(async () => /다른 프로그램이/.test(await sheet.innerText()),"the page says why");
            await t.picture(page,"1-open-file");
            console.log("page: " + await sheet.innerText());
            assert.equal(existsSync(join(path,"읽어보기.md")),true);
            other.close();
            await sheet.getByRole("button",{name:"닫기"}).click();
        }
        await askTo();
        await sheet.waitFor({state:"detached"});
        await until(() => !existsSync(path),"the folder is gone");
        await row(label).waitFor({state:"detached"});
        await t.picture(page,"2-removed");
        other.close();
        asBefore();
        await server.stop();
    });
});
