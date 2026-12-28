import { mkdirSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join, parse } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAsks } from "../agent/application/asks.js";
import { changesFor, mountedAt } from "../container/domain/attached-folders.js";
import { allowedFolders, allowFolder, isSameFolder, openableFolder, placeInContainer, takeFolder } from "../folder-access.js";
import { folderRequests } from "../environment/presentation/folders.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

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

it("does not follow a link that was put in the place of an opened folder", () => {
    expect(isSameFolder(photos,project)).toBe(true);
    mkdirSync(join(home,"secret"));
    renameSync(photos,photos + "-old");
    expect(isSameFolder(photos,project)).toBe(false);
    symlinkSync(join(home,"secret"),photos,"junction");
    expect(isSameFolder(photos,project)).toBe(false);
});

it("keeps what the user opened, per project", () => {
    allowFolder(project,{path:photos,at:1});
    allowFolder(project,{path:photos,at:2,readonly:true});
    expect(allowedFolders(project)).toEqual([{path:photos,at:2,readonly:true}]);
    expect(allowedFolders(photos)).toEqual([]);
    takeFolder(project,photos);
    expect(allowedFolders(project)).toEqual([]);
});

it("attaches outer folders first, takes inner ones away first, and attaches again what an outer one hides", () => {
    const at = (target: string, identity = "1") => ({host:"/h" + target,target,identity}), all = [at("/p/a/git"),at("/p/a")];
    expect(changesFor(all,[],new Set(["/p"]))).toEqual({gone:[],add:[at("/p/a"),at("/p/a/git")]});
    expect(changesFor(all,all,new Set(["/p/a","/p/a/git"]))).toEqual({gone:[],add:[]});
    // A restart took them away, whatever was written down.
    expect(changesFor(all,all,new Set()).add).toHaveLength(2);
    const moved = changesFor([at("/p/a/git"),at("/p/a","2")],all,new Set(["/p/a","/p/a/git"]));
    expect([moved.gone,moved.add.map(f => f.target)]).toEqual([["/p/a/git","/p/a"],["/p/a","/p/a/git"]]);
    expect(changesFor([],[at("/p/b")],new Set(["/p/b"]))).toEqual({gone:["/p/b"],add:[]});
    expect(changesFor([{...at("/p/b"),readonly:true}],[at("/p/b")],new Set(["/p/b"])).add).toHaveLength(1);
    expect([...mountedAt("1 2 0:1 / /project rw\n3 1 0:2 /x /project/a\\040b rw\n")]).toEqual(["/project","/project/a b"]);
});

/** A session in Docker that asks, and the user who answers. */
function asking(environment = "docker") {
    const asks = createAsks(Date.now), tell = vi.fn(), change = vi.fn(async (_change: object) => 1 as unknown);
    const context = {projects:{resolve:() => ({checkout:{path:project}})},sessions:{list:async () => ({sessions:[{id:"s",source:"ccc",refs:{environment,cwdRef:"c"}}]})},
        events:{publish:vi.fn()},services:{delegation:{asks:() => asks,registry:() => ({tell})}}} as unknown as FeatureContext;
    let tool: (input: object) => Promise<{content: {text: string}[]}>;
    const folders = folderRequests(context,change);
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

it("asks nothing for a session on this computer or for a whole home folder", async () => {
    const local = asking("local"), docker = asking();
    expect((await local.request(photos)).state).toBe("not needed");
    expect((await docker.request(home)).state).toBe("refused");
    expect([local.asks.read("s"),docker.asks.read("s")]).toEqual([[],[]]);
});
