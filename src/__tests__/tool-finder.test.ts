import { chmodSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FeatureContext } from "../server/presentation/feature.js";
import { choose, localTools, startOf } from "../tool/adapters/local.js";
import { officialFolder } from "../tool/adapters/official.js";
import { createFinder, type Answer, type Ports } from "../tool/application/finder.js";
import { versionIn } from "../tool/domain/index.js";
import { createToolFeature } from "../tool/presentation/feature.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// The PATH that Windows keeps for the user names real tools of this computer.
vi.mock("@ccc/device-lab/program-search.js",async load => ({...await load<object>(),refreshProgramFolders() {}}));

/** A computer that is made up: which file is where, and what it says about its version. An error is a program that does not run. */
function computer() {
    const files = new Map<string,string | Error>(), changed = new Map<string,number>(), places: Record<"path" | "manager" | "official",(folder: string) => Answer> =
        {path:() => ({where:"PATH",files:[]}),manager:() => ({where:"",files:[]}),official:() => ({where:"/official/codex",files:["/official/codex"]})};
    let chosen: string | undefined;
    const started = vi.fn();
    const ports: Ports = {home:"/home",chosen:tool => tool === "codex" ? chosen : undefined,behind:file => file.endsWith(".odd") ? undefined : {file,args:[]},
        places:(["path","manager","official"] as const).map(source => ({source,ask:async (_tool,folder) => places[source](folder)})),
        identity:file => files.has(file) ? String(changed.get(file) ?? 0) : undefined,
        async version({file}) { started(file); const said = files.get(file); if (said instanceof Error) throw said; return versionIn(said ?? ""); }};
    return {files,places,started,finder:createFinder(ports),choose(file?: string) { chosen = file; },
        put(file: string, said: string | Error) { files.set(file,said); changed.set(file,(changed.get(file) ?? 0) + 1); }};
}
const inPath = (...files: string[]) => () => ({where:"PATH",files});

it("asks the places in their order and says where the program came from", async () => {
    const {files,places,finder,choose:name} = computer(), found = async () => (await finder.find("codex")).found;
    places.path = inPath("/bin/codex"); places.manager = () => ({where:"mise which codex",files:["/mise/codex"]});
    for (const [file,version] of [["/own/codex","4.0.0"],["/bin/codex","3.0.0"],["/mise/codex","2.0.0"],["/official/codex","1.0.0"]]) files.set(file,"codex-cli " + version);
    name("/own/codex");
    expect(await found()).toEqual({file:"/own/codex",args:[],path:"/own/codex",version:"4.0.0",source:"chosen"});
    name();
    for (const [source,version,file] of [["path","3.0.0","/bin/codex"],["manager","2.0.0","/mise/codex"],["official","1.0.0","/official/codex"]]) {
        expect(await found()).toMatchObject({source,version,path:file});
        files.delete(file);
    }
    expect(await finder.find("codex")).toEqual({tool:"codex",looked:[{source:"path",where:"PATH",problem:"absent"},{source:"manager",where:"mise which codex",problem:"absent"},{source:"official",where:"/official/codex",problem:"absent"}]});
});
it("passes over a program that does not run, and says why", async () => {
    const {files,places,finder} = computer();
    places.path = inPath("/a/codex","/b/codex.odd","/c/codex");
    files.set("/a/codex",new Error("No version is set")).set("/b/codex.odd","").set("/c/codex","codex 1.2.3");
    expect(await finder.find("codex")).toMatchObject({found:{path:"/c/codex"},looked:[{source:"path",where:"/a/codex",problem:"broken",why:"No version is set"},{where:"/b/codex.odd",problem:"broken"}]});
});
it("takes no other program in the place of one that the user chose", async () => {
    const {files,places,finder,choose:name} = computer();
    places.path = inPath("/bin/codex"); files.set("/bin/codex","1.0.0");
    name("/gone/codex");
    expect(await finder.find("codex")).toEqual({tool:"codex",looked:[{source:"chosen",where:"/gone/codex",problem:"absent"}]});
});
it("notices what was installed, updated, repaired and removed meanwhile, and starts a program only when its file is new", async () => {
    const {places,started,finder,put,files} = computer(), version = async () => (await finder.find("codex")).found?.version;
    places.path = inPath("/bin/codex");
    expect(finder.missing()).toEqual([]);
    expect((await finder.all()).changed).toBe(false);
    expect(finder.missing()).toContain("codex");
    put("/bin/codex",new Error("cut off"));
    expect(await version()).toBeUndefined();
    files.set("/bin/codex","1.0.0");
    expect(await version()).toBe("1.0.0");
    expect((await finder.all()).changed).toBe(true);
    started.mockClear();
    expect(await version()).toBe("1.0.0");
    expect(started).not.toHaveBeenCalled();
    put("/bin/codex","2.0.0");
    expect(await version()).toBe("2.0.0");
    files.delete("/bin/codex");
    expect(await version()).toBeUndefined();
    expect((await finder.all()).changed).toBe(true);
});
it("asks for the folder of the session, and once for two that ask together", async () => {
    const {files,places,finder,started} = computer();
    places.manager = folder => ({where:"mise which codex",files:[folder + "/codex"]});
    files.set("/a/codex","1.0.0").set("/b/codex","2.0.0");
    const [one,same,other] = await Promise.all([finder.find("codex","/a"),finder.find("codex","/a"),finder.find("codex","/b")]);
    expect([one,same,other].map(s => s.found?.version)).toEqual(["1.0.0","1.0.0","2.0.0"]);
    expect(started).toHaveBeenCalledTimes(2);
});
it("goes on when a place cannot be asked", async () => {
    const {files,places,finder} = computer();
    places.manager = () => { throw new Error("mise hangs"); };
    files.set("/official/codex","1.0.0");
    expect(await finder.find("codex")).toMatchObject({found:{source:"official"}});
});
it("knows the folders of the official installers", () => {
    const at = (tool: Parameters<typeof officialFolder>[0], env = {}) => officialFolder(tool,"C:\\Users\\a",{LOCALAPPDATA:"C:\\L",...env},true);
    expect([at("claude"),at("codex"),at("antigravity"),at("gemini")]).toEqual(["C:\\Users\\a\\.local\\bin","C:\\L\\Programs\\OpenAI\\Codex\\bin","C:\\L\\agy\\bin",undefined]);
    expect(at("codex",{CODEX_INSTALL_DIR:"D:\\c"})).toBe("D:\\c");
    expect((["claude","codex","antigravity"] as const).map(tool => officialFolder(tool,"/home/a",{},false)?.replaceAll("\\","/"))).toEqual(Array(3).fill("/home/a/.local/bin"));
});
it("reads a version however the program words it", () => {
    expect(["2.1.283 (Claude Code)","codex-cli 0.169.0","agy version 1.0","0.1.0-beta.2","none"].map(versionIn)).toEqual(["2.1.283","0.169.0","1.0","0.1.0-beta.2",undefined]);
});

/** Real programs on this system: what npm writes on Windows, and a script elsewhere. */
let home: string;
const windows = process.platform === "win32";
function program(folder: string, name: string, script: string) {
    const at = join(home,folder), js = join(at,name + ".js"), file = join(at,windows ? name + ".cmd" : name);
    mkdirSync(at,{recursive:true});
    writeFileSync(js,script);
    writeFileSync(file,windows ? `@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\${name}.js" %*\r\n) ELSE (\r\n  node  "%~dp0\\${name}.js" %*\r\n)\r\n` : `#!${process.execPath}\nrequire(${JSON.stringify(js)});\n`);
    chmodSync(file,0o755);
    return file;
}
beforeEach(() => {
    home = realpathSync(temporaryHome());
    vi.stubEnv("CCC_PROGRAM_FOLDERS","");
    for (const name of ["HOME","USERPROFILE"]) vi.stubEnv(name,home);
    vi.stubEnv("LOCALAPPDATA",join(home,"local")); vi.stubEnv("CODEX_INSTALL_DIR","");
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });
const says = (version: string) => `console.log("codex-cli ${version}")`;

it.skipIf(windows)("starts a tool that npm of a version manager installed, though PATH has no Node.js", async () => {
    const managed = join(home,"node/bin/codex");
    program("node/bin","codex",says("2.0.0"));
    writeFileSync(managed,`#!/usr/bin/env node\nrequire(${JSON.stringify(managed + ".js")});\n`);
    const tools = program("tools","mise",`console.log(${JSON.stringify(managed)})`);
    writeFileSync(tools,`#!/bin/sh\necho ${managed}\n`);
    vi.stubEnv("PATH",dirname(tools));
    expect((await localTools.find("codex",home)).found).toMatchObject({file:process.execPath,args:[managed],path:managed,version:"2.0.0"});
    // The Node.js that npm belongs to goes first.
    symlinkSync(process.execPath,join(home,"node/bin/node"));
    writeFileSync(managed,`#!/usr/bin/env node\n\nrequire(${JSON.stringify(managed + ".js")});\n`);
    expect((await localTools.find("codex",home)).found).toMatchObject({file:join(home,"node/bin/node"),args:[managed]});
});

it("takes only a full path from the user", async () => {
    const {actions} = createToolFeature({events:{publish:vi.fn()}} as unknown as FeatureContext), {input,run} = actions!.toolChoose;
    expect(input.safeParse({tool:"codex",file:"bin/codex"}).error?.issues[0].message).toBe("프로그램 파일의 전체 경로를 입력하세요.");
    // The page shows the reason as it is.
    const ends = program("ends","codex","process.exit(3)");
    await expect(run(input.parse({tool:"codex",file:ends}) as never)).rejects.toMatchObject({code:"tool-file-broken",details:{why:"종료 코드 3번으로 끝났습니다."}});
    // The system refuses it itself, in English.
    const text = join(home,"notes.txt"), alone = join(home,"alone");
    writeFileSync(text,"codex",{mode:0o644});
    writeFileSync(alone,"#!/no/such/program\n",{mode:0o755});
    if (process.platform !== "win32") for (const [file,why] of [[text,"실행 권한이 없습니다."],[alone,"이 파일을 실행하는 데 필요한 프로그램이 없습니다."]])
        await expect(run(input.parse({tool:"codex",file}) as never)).rejects.toMatchObject({code:"tool-file-broken",details:{why}});
    const own = program("own","codex",says("3.0.0"));
    await run(input.parse({tool:"codex",file:`"${own}"`}) as never);
    expect((await localTools.find("codex",home)).found).toMatchObject({source:"chosen",path:own});
});

it("finds a real program in PATH, by the version manager, and by the choice of the user", async () => {
    const own = program("own","codex",says("3.0.0")), managed = program("node/bin","codex",says("2.0.0")), broken = program("shims","codex","console.error('No version is set for shim: codex'); process.exit(1)");
    program("tools","mise",`if (process.argv.slice(2).join(" ") !== "which codex") process.exit(1); console.log(${JSON.stringify(windows ? managed.slice(0,-4) : managed)})`);
    vi.stubEnv("PATH",[join(home,"shims"),join(home,"tools"),...(windows ? [] : [dirname(process.execPath)])].join(delimiter));
    const search = await localTools.find("codex",home);
    expect(search).toMatchObject({found:{source:"manager",version:"2.0.0"},looked:[{source:"path",where:broken,problem:"broken",why:"No version is set for shim: codex"}]});
    expect(search.found!.path.toLowerCase()).toBe(managed.toLowerCase());
    choose("codex",own);
    expect(await localTools.find("codex",home)).toMatchObject({found:{source:"chosen",path:own,version:"3.0.0"},looked:[]});
    expect(await startOf("codex",home)).toEqual({file:search.found!.file === managed ? own : search.found!.file,args:windows ? [join(home,"own/codex.js")] : []});
    rmSync(own);
    await expect(startOf("codex",home)).rejects.toMatchObject({code:"runtime-missing",details:{tool:"codex",looked:[{source:"chosen",where:own,problem:"absent"}]}});
    choose("codex",undefined);
    expect((await localTools.find("codex",home)).found?.source).toBe("manager");
});

it("reports directories as tool-file-broken instead of tool-file-missing and strips CRLF in stderr (Batch 10A)", async () => {
    const {actions} = createToolFeature({events:{publish:vi.fn()}} as unknown as FeatureContext), {input,run} = actions!.toolChoose;
    await expect(run(input.parse({tool:"codex",file:home}) as never)).rejects.toMatchObject({
        code:"tool-file-broken",
        details:{why:"파일이 아니라 폴더입니다. 실행할 프로그램 파일을 고르세요."},
    });
    const crlfBroken = program("crlf","codex","process.stderr.write('first line\\r\\nsecond line\\r\\n'); process.exit(1)");
    await expect(run(input.parse({tool:"codex",file:crlfBroken}) as never)).rejects.toMatchObject({
        code:"tool-file-broken",
        details:{why:"first line"},
    });
});

it("invalidates in-flight tool probes on forget() so a newer choice resolves immediately and is not overwritten by stale probes (Pass 6 accounts #2)", async () => {
    const files = new Map<string,string>([["/bin/slow-codex","1.0.0"],["/own/codex","4.0.0"]]);
    let releaseSlow!: () => void;
    const slowPromise = new Promise<void>(r => { releaseSlow = r; });
    let firstCall = true;
    let chosenPath: string | undefined;
    const hangingPorts: Ports = {
        home:"/home",
        chosen:tool => tool === "codex" ? chosenPath : undefined,
        behind:file => ({file,args:[]}),
        places:[{source:"path",ask:async tool => {
            if (firstCall && tool === "codex") { firstCall = false; await slowPromise; }
            return {where:"PATH",files:["/bin/slow-codex"]};
        }}],
        identity:file => files.has(file) ? "1" : undefined,
        version:async ({file}) => versionIn(String(files.get(file) ?? "")),
    };
    const f = createFinder(hangingPorts);
    const staleAll = f.all();
    // User selects /own/codex while the initial slow PATH probe is still hanging:
    chosenPath = "/own/codex";
    f.forget("codex");
    const fresh = await f.all();
    expect(fresh.all.find(s => s.tool === "codex")?.found).toMatchObject({source:"chosen",path:"/own/codex",version:"4.0.0"});
    // Now release the stale probe -> must NOT overwrite last / missing()!
    files.delete("/bin/slow-codex");
    releaseSlow();
    await staleAll;
    expect(f.missing()).not.toContain("codex");

    // Verify local.ts choose() wires through to localTools.forget(tool):
    const forgetSpy = vi.spyOn(localTools,"forget");
    choose("codex",undefined);
    expect(forgetSpy).toHaveBeenCalledWith("codex");
});
