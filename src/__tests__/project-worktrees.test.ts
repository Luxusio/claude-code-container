import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { treeOf, treesOf } from "../git/adapters/origins.js";
import { nativeProjects } from "../project/composition/native.js";
import { pastTalks } from "../server/composition/past-talks.js";
import { createWorkspace } from "../worktree.js";
import { getProjectId } from "../utils.js";
import { homeOf, homeOfFolder, keyOf, placeIn, placeOfCheckout } from "../../web/app/family.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// Real repositories. Which project a folder belongs to is what Git recorded, whatever the folder is called.
let home: string;
const git = (cwd: string, ...args: string[]) => execFileSync("git",["-c","user.name=t","-c","user.email=t@example.com","-c","protocol.file.allow=always",...args],{cwd,encoding:"utf8",stdio:["ignore","pipe","pipe"]});
function repository(...path: string[]) {
    const folder = join(home,...path);
    mkdirSync(folder,{recursive:true});
    git(folder,"init","-q","-b","main");
    writeFileSync(join(folder,"a.txt"),"1");
    git(folder,"add","."); git(folder,"commit","-qm","one");
    return folder;
}
function tree(of: string, name: string, branch: string) {
    git(of,"worktree","add","-q","-b",branch,join(home,name));
    return join(home,name);
}
beforeEach(() => {
    home = temporaryHome();
    for (const name of ["CCC_PROFILE","CLAUDE_CONFIG_DIR","CODEX_HOME"]) vi.stubEnv(name,"");
    vi.stubEnv("HOME",home); vi.stubEnv("USERPROFILE",home);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

it("finds the folder that a working tree was made from, and its branch, by what Git recorded", () => {
    const shop = repository("shop"), other = tree(shop,"anywhere","feature/pay"), alike = repository("shop--feature");
    expect(treeOf(other)).toEqual({origin:shop,branch:"feature/pay",sure:true});
    // The name alone says nothing.
    expect([treeOf(shop),treeOf(alike)]).toEqual([undefined,undefined]);
    expect(treesOf(shop)).toEqual([other]);
    git(other,"checkout","-q","--detach");
    expect(treeOf(other)).toEqual({origin:shop,sure:true});
    // Its registration is gone, the folder is not.
    rmSync(join(shop,".git","worktrees"),{recursive:true});
    expect(treeOf(other)).toEqual({origin:shop,sure:false});
    expect(treesOf(shop)).toEqual([]);
});

it("takes neither a submodule nor a tree of a bare repository for one", () => {
    const part = repository("part"), shop = repository("shop");
    git(shop,"submodule","add","-q",part,"part");
    expect(treeOf(join(shop,"part"))).toBeUndefined();
    git(home,"clone","-q","--bare",part,"bare.git");
    git(join(home,"bare.git"),"worktree","add","-q","-b","x",join(home,"x"));
    expect(treeOf(join(home,"x"))).toBeUndefined();
});

it("knows what ccc makes of a folder with several repositories", () => {
    repository("shop","api"); repository("shop","web");
    const shop = join(home,"shop"), made = createWorkspace(shop,"feat").workspacePath;
    expect(treeOf(made)).toEqual({origin:shop,branch:"feat",sure:true});
    expect(treesOf(shop)).toEqual([made]);
    // Something else is in there, so it is not that any more.
    repository("shop--feat","mine");
    expect(treeOf(made)).toBeUndefined();
});

it("does not take a folder in which somebody collects working trees for one of the folder with their repositories", () => {
    const app = repository("app"), other = repository("src","app"), places = join(home,"worktrees"), more = join(home,"trees");
    git(app,"worktree","add","-q","-b","a",join(places,"app")); git(other,"worktree","add","-q","-b","b",join(more,"app"));
    expect([treeOf(places),treeOf(more),treesOf(home),treesOf(join(home,"src"))]).toEqual([undefined,undefined,[],[]]);
    const projects = nativeProjects();
    expect(projects.open(places).project.checkouts.map(c => c.path)).toEqual([places]);
    // Not even with a name that fits: the home folder holds everything.
    const beside = home + "--x";
    try {
        git(app,"worktree","add","-q","-b","x",join(beside,"app"));
        expect(treeOf(beside)).toBeUndefined();
    } finally { rmSync(beside,{recursive:true,force:true}); }
});

it("opens a working tree in the project of its repository, and leaves one alone that has a project", () => {
    const shop = repository("shop"), a = tree(shop,"a","a"), b = tree(shop,"b","b"), projects = nativeProjects();
    const first = projects.open(a,"다른 이름");
    expect([first.project.name,first.project.checkouts.map(c => c.path),first.checkout.path]).toEqual(["shop",[shop,a],a]);
    expect(projects.open(a).checkout.id).toBe(first.checkout.id);
    expect(projects.open(b).project.id).toBe(first.project.id);
    expect(projects.shown()[0].checkouts.map(c => [c.origin,c.branch])).toEqual([[undefined,undefined],[shop,"a"],[shop,"b"]]);
    // A folder that only claims to belong there gets a project of its own.
    const false_ = join(home,"false");
    mkdirSync(false_);
    writeFileSync(join(false_,".git"),"gitdir: " + join(shop,".git","worktrees","a") + "\n");
    expect(projects.open(false_).project.id).not.toBe(first.project.id);
});

it("lists conversations of working trees, of folders inside and of containers with the project of the repository", async () => {
    const shop = repository("shop"), a = tree(shop,"a","a"), b = tree(shop,"b","b"), inside = join(a,"src");
    mkdirSync(inside);
    let n = 0;
    function talk(cwd: string, folder = join(home,".codex")) {
        const id = `00000000-0000-4000-8000-${String(++n).padStart(12,"0")}`, day = join(folder,"sessions/2026/12/21");
        mkdirSync(day,{recursive:true});
        writeFileSync(join(day,"rollout-2026-12-21T00-00-00-" + id + ".jsonl"),[{type:"session_meta",payload:{id,cwd,source:"cli",originator:"codex_cli_rs"}},
            {type:"response_item",payload:{type:"message",role:"user",content:[{type:"input_text",text:"일 " + n}]}}].map(l => JSON.stringify(l)).join("\n") + "\n");
    }
    const container = join(home,".ccc","profiles","default","codex");
    talk(a); talk(inside); talk("/project/" + getProjectId(b),container);
    const projects = nativeProjects(), past = pastTalks({projects,profiles:() => ["default"],report(error) { throw error; }});
    const look = async () => { const {folders,unplaced} = await past.folders(await past.everywhere(),new Set()); return {folders:folders.sort((x,y) => x.path < y.path ? -1 : 1),unplaced}; };
    const {folders,unplaced} = await look();
    expect(folders.map(({path,origin,tree,branch,inner,loose}) => [path,origin,tree,branch,inner,loose])).toEqual([
        [a,shop,true,"a",undefined,undefined],[inside,shop,true,"a",true,undefined],[b,shop,true,"b",undefined,undefined]]);
    expect(unplaced).toBe(0);
    // On the left: with the folder of the repository, and with its project once there is one.
    expect(new Set(folders.map(f => keyOf(homeOfFolder(f,[]))))).toEqual(new Set(["f:" + shop]));
    const {project} = projects.open(a);
    const shown = projects.shown();
    expect(new Set((await look()).folders.map(f => keyOf(homeOfFolder(f,shown))))).toEqual(new Set(["p:" + project.id]));
    // Whoever archived the project does not want these either.
    projects.archive(project.id,true);
    expect(await look()).toEqual({folders:[],unplaced:0});
});

it("shows a project that was made for a working tree before with the one of its repository", () => {
    const at = (path: string, more = {}) => ({id:path,path,state:"ready" as const,...more});
    const shop = {id:"s",name:"shop",archived:false,checkouts:[at("/shop"),at("/shop/web")]}, old = {id:"o",name:"shop--x",archived:false,checkouts:[at("/x",{origin:"/shop",branch:"x"})]};
    expect([shop,old].map(p => keyOf(homeOf(p,[shop,old])))).toEqual(["p:s","p:s"]);
    expect(keyOf(homeOf(old,[old]))).toBe("f:/shop");
    expect(keyOf(homeOf(old,[{...shop,archived:true},old]))).toBe("f:/shop");
    expect([placeOfCheckout(old,"/x")?.text,placeOfCheckout(shop,"/shop"),placeOfCheckout(shop,"/shop/web")?.text]).toEqual(["x",undefined,"web"]);
    expect(placeIn({path:"C:\\shop--y",origin:"C:\\shop",tree:true})?.text).toBe("y");
    // One that ccc did not name, and a project whose name only begins alike.
    expect(["/w/pay","/w/shopping"].map(path => placeIn({path,origin:"/w/shop",tree:true,branch:"b"})?.text)).toEqual(["pay","shopping"]);
});
