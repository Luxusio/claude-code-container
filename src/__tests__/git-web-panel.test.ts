import { afterEach, beforeEach, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGitPanel } from "../git/presentation/panel.js";

let root: string;
let invoke: ReturnType<typeof createGitPanel>;
function git(...args:string[]) {
    return execFileSync("git",["-c","core.hooksPath=/dev/null","-c","commit.gpgSign=false",
        "-c","user.name=Test","-c","user.email=test@example.org",...args],
    {cwd:root,encoding:"utf8",env:{...process.env,GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1"}});
}
async function files() {
    const result = await invoke("gitStatus",{});
    if (!("changes" in result)) throw Error();
    return result.changes;
}
async function diff(id:string) {
    const result = await invoke("gitDiff",{id});
    if (!("lines" in result)) throw Error();
    return result;
}
beforeEach(()=>{
    root = mkdtempSync(join(tmpdir(),"ccc-web-git-"));
    invoke = createGitPanel(root);
    git("init","-q","-b","main");
});
afterEach(()=>rmSync(root,{recursive:true,force:true}));

it("separates index and worktree changes to one file and keeps Git literal pathspecs", async()=>{
    const unusual = "한 글[0]\nfile.txt";
    writeFileSync(join(root,unusual),"original\n");
    writeFileSync(join(root,"한 글0\nfile.txt"),"neighbor\n");
    git("add",".");git("commit","-qm","base");
    writeFileSync(join(root,unusual),"staged\n");git("add",".");
    writeFileSync(join(root,unusual),"working\n");
    writeFileSync(join(root,"한 글0\nfile.txt"),"unrelated\n");
    const index = readFileSync(join(root,".git","index"));
    const rows = (await files()).filter(row=>row.path===unusual);
    expect(rows.map(row=>row.layer)).toEqual(["staged","unstaged"]);
    expect((await diff(rows[0].id)).lines.slice(-2)).toEqual(["-original","+staged"]);
    const lines = (await diff(rows[1].id)).lines;
    expect(lines.slice(-2)).toEqual(["-staged","+working"]);
    expect(lines.join("\n")).not.toContain("unrelated");
    expect(readFileSync(join(root,".git","index"))).toEqual(index);
});

it("bounds new and staged file previews and distinguishes binary", async()=>{
    writeFileSync(join(root,"a-large"),"new line\n".repeat(50000));
    writeFileSync(join(root,"b-binary"),Buffer.from([0,127,240]));
    const rows = await files();
    expect(rows[0].layer).toBe("untracked");
    const added = await diff(rows[0].id);
    expect(added.truncated).toBe(true);
    expect(added.lines).toHaveLength(1500);
    expect(added.lines[0]).toBe("+new line");
    expect((await diff(rows[1].id)).binary).toBe(true);
    git("add",".");
    const staged = await files();
    expect((await diff(staged[0].id)).truncated).toBe(true);
    expect((await diff(staged[1].id)).binary).toBe(true);
    await expect(diff(rows[0].id)).rejects.toThrow();
});

it("disables external diff hooks, arbitrary actions and path-based reads",async()=>{
    await expect(invoke("gitDiff",{path:"../x"})).rejects.toThrow();
    await expect(invoke("gitExec",{args:["version"]})).rejects.toThrow();
    await expect(diff("a".repeat(64))).rejects.toThrow();
    writeFileSync(join(root,"--help"),"ok");
    git("add",".");git("config","diff.external","unknown-ccc-program");
    expect((await diff((await files())[0].id)).lines).toContain("+ok");
});

it("rejects paths replaced with links and refuses implicit parent repositories",async()=>{
    writeFileSync(join(root,"file"),"local");
    const row = (await files())[0];
    rmSync(join(root,"file"));
    symlinkSync(".git/config",join(root,"file"));
    await expect(diff(row.id)).rejects.toThrow();
    mkdirSync(join(root,"nested"));
    await expect(createGitPanel(join(root,"nested"))("gitStatus",{})).rejects.toThrow();
});
