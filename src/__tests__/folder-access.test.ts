import { mkdirSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join, parse } from "node:path";
import { isAnswer } from "../agent/domain/index.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAsks } from "../agent/application/asks.js";
import { changesFor, mountedAt } from "../container/domain/attached-folders.js";
import { allowedFolders, allowFolder, forgetFolder, isSameFolder, leavingFolders, openableFolder, placeInContainer, takeFolder, tooWideForProject } from "../folder-access.js";
import { allowHostSocket, hostSocketAllowed } from "../docker-access.js";
import { updateCccConfig } from "../home-layout.js";
import { assertProjectFolder } from "../container/composition/container-exec.js";
import { getProjectId } from "../utils.js";
import { folderRequests } from "../environment/presentation/folders.js";
import { nativePlaces, originalsDirectory } from "../repository/adapters/places.js";
import { requestStore } from "../environment/adapters/state.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// Paths of Windows tell by their text whether they lead to another computer. Here they do on every system.
vi.mock("../real-path.js",async original => {
    const real = await original<typeof import("../real-path.js")>();
    return {...real,isElsewhere:(path: string, folder: string) => real.isElsewhere(path,folder,true)};
});
let home: string, project: string, photos: string;
beforeEach(() => {
    home = realpathSync.native(temporaryHome());
    vi.stubEnv("HOME",home);
    vi.stubEnv("USERPROFILE",home);
    [project,photos] = ["app","photos"].map(name => join(home,name));
    for (const path of [project,photos,join(home,".ccc","run"),join(project,"src")]) mkdirSync(path,{recursive:true});
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

it("opens one folder, and never a drive, the home folder, the settings of CCC or the project itself", () => {
    expect(openableFolder(photos,project)).toEqual({path:photos});
    const refused = (path: string) => (openableFolder(path,project) as {refused?: string}).refused;
    expect(["photos",join(home,"none"),parse(home).root,home,dirname(home),join(home,".ccc"),join(home,".ccc","run"),project,join(project,"src")].map(refused))
        .toEqual(["not-absolute","missing","too-wide","too-wide","too-wide","settings","settings","own","own"]);
});

it("takes no folder for a project that holds the home folder or the settings of CCC", () => {
    // The last is where CCC puts the working copy of a repository that it cloned itself.
    const own = [...["sessions","projects"].map(name => join(home,".ccc",name,"one")),nativePlaces.beside(nativePlaces.original("https://git.test/app","app.git"),"task")];
    expect(own[2].startsWith(originalsDirectory())).toBe(true);
    for (const path of own) mkdirSync(path,{recursive:true});
    symlinkSync(home,join(photos,"all"),"junction");
    expect([home,dirname(home),parse(home).root,join(home,".ccc"),join(home,".ccc","run"),join(home,".ccc","projects"),originalsDirectory(),join(photos,"all")].map(tooWideForProject)).not.toContain(false);
    expect([project,photos,join(home,"none"),...own].map(tooWideForProject)).not.toContain(true);
    expect(() => { assertProjectFolder(home); }).toThrow(/Make or choose a folder for the project[^]*ccc rm/);
    // Also when the home folder is reached through a link.
    symlinkSync(home,home + "-link","junction");
    vi.stubEnv("HOME",home + "-link");
    vi.stubEnv("USERPROFILE",home + "-link");
    try { expect([tooWideForProject(home),tooWideForProject(home + "-link"),tooWideForProject(project)]).toEqual([true,true,false]); }
    finally { rmSync(home + "-link"); }
});

it("does not follow a link that was put in the place of an opened folder", () => {
    allowFolder(project,{path:photos,at:1});
    const [photo] = allowedFolders(project);
    expect(isSameFolder(photo,project)).toBe(true);
    mkdirSync(join(home,"secret"));
    renameSync(photos,photos + "-old");
    expect(isSameFolder(photo,project)).toBe(false);
    symlinkSync(join(home,"secret"),photos,"junction");
    expect(isSameFolder(photo,project)).toBe(false);
});

/** Another folder at the same path, as after a new clone. */
function replace(path: string) { renameSync(path,path + "-old"); mkdirSync(path); }

it("does not give what was allowed for a folder to another one at its path", async () => {
    allowFolder(project,{path:photos,at:1});
    replace(photos);
    expect(isSameFolder(allowedFolders(project)[0],project)).toBe(false);
    const {request} = asking();
    expect((await request(photos)).state).toBe("asked");
    allowFolder(project,{path:photos,at:2});
    allowHostSocket(project,true);
    expect([isSameFolder(allowedFolders(project)[0],project),hostSocketAllowed(project)]).toEqual([true,true]);
    replace(project);
    expect([allowedFolders(project),hostSocketAllowed(project)]).toEqual([[],false]);
});

it("keeps what an earlier version wrote down, from now on only for the folder that is there", () => {
    updateCccConfig(config => {
        config.folderAccess = {[getProjectId(project)]:[{path:photos,at:1}]};
        config.dockerAccess = {[getProjectId(project)]:project};
    });
    expect([allowedFolders(project).map(f => f.path),hostSocketAllowed(project)]).toEqual([[photos],true]);
    replace(project);
    expect([allowedFolders(project),hostSocketAllowed(project)]).toEqual([[],false]);
});

it("keeps what the user opened, per project", () => {
    allowFolder(project,{path:photos,at:1});
    allowFolder(project,{path:photos,at:2,readonly:true});
    expect(allowedFolders(project)).toEqual([expect.objectContaining({path:photos,at:2,readonly:true})]);
    expect(allowedFolders(photos)).toEqual([]);
    takeFolder(project,photos);
    expect([allowedFolders(project),leavingFolders(project)]).toEqual([[],[expect.objectContaining({path:photos,at:2,readonly:true})]]);
    forgetFolder(project,photos);
    expect(leavingFolders(project)).toEqual([]);
});

it("attaches outer folders first, takes inner ones away first, and attaches again what an outer one hides", () => {
    const at = (target: string, identity = "1") => ({host:"/h" + target,target,identity}), all = [at("/p/a/git"),at("/p/a")];
    const {gone,add} = changesFor(all,[],new Set(["/p"]));
    // The kernel knows whether something stands there already. What the container said is no proof.
    expect([gone,add]).toEqual([["/p/a/git","/p/a"],[at("/p/a"),at("/p/a/git")]]);
    expect(changesFor(all,all,new Set(["/p/a","/p/a/git"]))).toEqual({gone:[],add:[]});
    // A restart took them away, whatever was written down.
    expect(changesFor(all,all,new Set()).add).toHaveLength(2);
    const moved = changesFor([at("/p/a/git"),at("/p/a","2")],all,new Set(["/p/a","/p/a/git"]));
    expect([moved.gone,moved.add.map(f => f.target)]).toEqual([["/p/a/git","/p/a"],["/p/a","/p/a/git"]]);
    for (const said of [["/p/b"],[]]) expect(changesFor([],[at("/p/b")],new Set(said))).toEqual({gone:["/p/b"],add:[]});
    expect(changesFor([],[],new Set(),["/p/c"])).toEqual({gone:["/p/c"],add:[]});
    // One below a folder that is taken away goes with it, so it has to come again.
    expect(changesFor([at("/p/a/git")],all,new Set(["/p/a","/p/a/git"]))).toEqual({gone:["/p/a/git","/p/a"],add:[at("/p/a/git")]});
    expect(changesFor([{...at("/p/b"),readonly:true}],[at("/p/b")],new Set(["/p/b"])).add).toHaveLength(1);
    expect([...mountedAt("1 2 0:1 / /project rw\n3 1 0:2 /x /project/a\\040b rw\n")]).toEqual(["/project","/project/a b"]);
});

/** A session in Docker that asks, and the user who answers. */
function asking(environment = "docker") {
    const asks = createAsks(Date.now), tell = vi.fn(), change = vi.fn(async (_change: object) => 1 as unknown);
    const context = {report:vi.fn(),projects:{resolve:() => ({checkout:{path:project}}),list:() => [{id:"p",checkouts:[{path:project,state:"ready"}]}]},sessions:{list:async () => ({sessions:[{id:"s",source:"ccc",state:"running",refs:{environment,cwdRef:"c"}}]})},
        events:{publish:vi.fn()},services:{delegation:{asks:() => asks,registry:() => ({tell})}}} as unknown as FeatureContext;
    let tool: (input: object) => Promise<{content: {text: string}[]}>;
    const folders = folderRequests(context,change,requestStore());
    folders.tools({registerTool:(_name: string, _about: object, run: typeof tool) => { tool = run; }} as never,"p","s");
    return {asks,tell,change,folders,request:async (path: string, more = {}) => JSON.parse((await tool({path,reason:"r",...more})).content[0].text) as {state: string; path?: string}};
}

it("opens a folder only after the user allowed it, and tells the session where it is", async () => {
    const {asks,tell,change,request,folders} = asking();
    expect((await request(photos)).state).toBe("asked");
    expect((await request(photos)).state).toBe("asked");
    expect(asks.read("s")).toMatchObject([{tool:"folder_request",about:{folder:photos,description:"r"}}]);
    expect([change.mock.calls,allowedFolders(project)]).toEqual([[],[]]);
    await asks.answer("s",asks.read("s")[0].id,{allow:true});
    expect(change).toHaveBeenCalledWith({root:project,path:photos,open:true});
    expect(tell.mock.calls[0][1]).toContain(placeInContainer(photos));
    // An idle session begins a turn for an answer of the user.
    expect(isAnswer(tell.mock.calls[0][2] as string)).toBe(true);
    expect(await request(photos)).toEqual({state:"open",path:placeInContainer(photos)});
    await folders.close("p",project,photos);
    expect(change).toHaveBeenLastCalledWith({root:project,path:photos,open:false});
    expect(allowedFolders(project)).toEqual([]);
});

it("opens it only for reading if the user chose that, and nothing after a refusal or a failure", async () => {
    const {asks,tell,change,request} = asking(), id = () => asks.read("s")[0].id;
    await request(photos);
    change.mockRejectedValueOnce(new Error("gone"));
    await expect(asks.answer("s",id(),{allow:true})).rejects.toThrow("gone");
    expect([allowedFolders(project),tell.mock.calls,asks.read("s").length]).toEqual([[],[],1]);
    await asks.answer("s",id(),{allow:true,answers:{access:"read"}});
    expect(allowedFolders(project)).toMatchObject([{path:photos,readonly:true}]);
    // Writing is another question.
    expect((await request(photos)).state).toBe("asked");
    await asks.answer("s",id(),{allow:false});
    expect(tell.mock.calls[1][1]).toContain("did not open");
    expect(allowedFolders(project)).toMatchObject([{readonly:true}]);
});

it("takes a folder back from every container when one of them could not get it", async () => {
    const {asks,change,request,folders} = asking(), id = () => asks.read("s")[0].id;
    await request(photos);
    change.mockRejectedValueOnce(new Error("one failed"));
    await expect(asks.answer("s",id(),{allow:true})).rejects.toThrow("one failed");
    expect(change).toHaveBeenLastCalledWith({root:project,path:photos,open:false});
    expect(folders.list(project)).toEqual([]);
    // One that still has it stays on the list.
    change.mockRejectedValueOnce(new Error("one failed")).mockRejectedValueOnce(new Error("in use"));
    await expect(asks.answer("s",id(),{allow:true})).rejects.toThrow("one failed");
    expect(folders.list(project)).toMatchObject([{path:photos,leaving:true}]);
    // What was open for reading stays so.
    allowFolder(project,{path:photos,at:1,readonly:true});
    change.mockRejectedValueOnce(new Error("one failed"));
    await expect(asks.answer("s",id(),{allow:true})).rejects.toThrow("one failed");
    expect(change).toHaveBeenLastCalledWith({root:project,path:photos,open:true,readonly:true});
    expect(folders.list(project)).toEqual([{path:photos,at:1,readonly:true}]);
});

it("asks nothing for a session on this computer or for a whole home folder", async () => {
    const local = asking("local"), docker = asking();
    expect((await local.request(photos)).state).toBe("not needed");
    expect((await docker.request(home)).state).toBe("refused");
    expect([local.asks.read("s"),docker.asks.read("s")]).toEqual([[],[]]);
});

it("keeps a folder on the list that could not be taken back, and tries again later", async () => {
    const {change,folders} = asking();
    allowFolder(project,{path:photos,at:1});
    change.mockRejectedValueOnce(new Error("Docker does not answer"));
    await expect(folders.close("p",project,photos)).rejects.toThrow("does not answer");
    expect(allowedFolders(project)).toEqual([]);
    expect(folders.list(project)).toEqual([{path:photos,at:1,leaving:true}]);
    await folders.close("p",project,photos);
    expect(folders.list(project)).toEqual([]);

    // A stopped container has nobody left who uses it.
    allowFolder(project,{path:photos,at:1});
    takeFolder(project,photos);
    folders.retry("p",project);
    await vi.waitFor(() => { expect(folders.list(project)).toEqual([]); });

    allowFolder(project,{path:photos,at:1});
    takeFolder(project,photos);
    await asking().folders.resume();
    await vi.waitFor(() => { expect(folders.list(project)).toEqual([]); });
});

it("asks again after a restart of the server, until the session knows the decision", async () => {
    await asking().request(photos);
    const second = asking();
    await second.folders.resume();
    const [ask] = second.asks.read("s");
    expect(ask).toMatchObject({tool:"folder_request",about:{folder:photos,description:"r"}});
    expect((await second.request(photos)).state).toBe("asked");
    expect(second.asks.read("s")).toHaveLength(1);
    await second.asks.answer("s",ask.id,{allow:true});
    expect(second.tell).toHaveBeenCalledOnce();
    const third = asking();
    await third.folders.resume();
    expect(third.asks.read("s")).toEqual([]);
});

it("does not ask for a folder on another computer", async () => {
    const {asks,request} = asking();
    expect(await request("//nas/share/photos")).toEqual({state:"refused",why:expect.stringContaining("on another computer")});
    expect(asks.read("s")).toEqual([]);
});
