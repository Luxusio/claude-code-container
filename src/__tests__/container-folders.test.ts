// Which folders a container could write in at any time. The engine is a stand-in.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { attachFolders } from "../container/adapters/attached-folders.js";
import { earlierContainers, foldersOfContainers, hasEarlierContainers } from "../folders-of-containers.js";
import { beginContainerFolders, hadContainer, recordContainerFolders, recordEarlierContainers } from "../container-folders.js";
import { getProjectId } from "../utils.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

const engine = vi.hoisted(() => ({spawn:vi.fn()}));
vi.mock("../container-runtime.js",async original => ({...await original<typeof import("../container-runtime.js")>(),runtimeCli:() => "docker",isContainerHostRemote:() => false,runtimeSpawnSync:engine.spawn}));

let home: string;
const file = () => join(home,".ccc/server/containers/folders.json");
const folder = (name: string) => { const path = join(home,name); mkdirSync(path,{recursive:true}); return path; };
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); vi.stubEnv("USERPROFILE",home); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

it("knows a folder, what is in it and what holds it, also through a link, and keeps no folder twice", () => {
    beginContainerFolders();
    const work = folder("work"), inner = folder("work/inner"), beside = folder("work-two");
    recordContainerFolders([inner,inner]);
    expect([work,inner,join(inner,"new")].map(path => hadContainer(path,Date.now()))).toEqual([true,true,true]);
    expect(hadContainer(folder("work/other"),Date.now())).toBe(false);
    recordContainerFolders([work]);
    expect(JSON.parse(readFileSync(file(),"utf8")).content.folders).toHaveLength(1);
    expect(hadContainer(beside,Date.now())).toBe(false);
    symlinkSync(work,join(home,"link"),"junction");
    expect(hadContainer(join(home,"link"),Date.now())).toBe(true);
});

it("does not know what happened before the record began, and stops no container where it cannot be read", () => {
    beginContainerFolders();
    expect(hadContainer(folder("work"),0)).toBeUndefined();
    writeFileSync(file(),"{");
    recordContainerFolders([folder("work")]);
    expect(() => hadContainer(folder("work"),Date.now())).toThrow();
    expect(readFileSync(file(),"utf8")).toBe("{");
});

it("writes a folder down before a running container gets it, but not one that it may only read", () => {
    const open = folder("open"), closed = folder("closed"), known: boolean[] = [];
    engine.spawn.mockImplementation((args: string[]) => {
        if (args[0] === "inspect") return {status:0,stdout:"7 2026-01-01T00:00:00Z sha256:a []",stderr:""};
        if (args[0] === "exec") return {status:0,stdout:"1 0 0:1 / / rw\n",stderr:""};
        known.push(existsSync(file()) && hadContainer(open,Date.now()) === true);
        return {status:1,stdout:"",stderr:"refused by the stand-in"};
    });
    expect(() => { attachFolders("a".repeat(64),[{host:open,target:"/project/open"},{host:closed,target:"/project/closed",readonly:true}]); }).toThrow("refused by the stand-in");
    expect(known).toEqual([true]);
    expect(hadContainer(closed,Date.now())).toBe(false);
});

it("still knows a folder that was renamed, and one that a container made lead elsewhere", () => {
    beginContainerFolders();
    const work = folder("work"), elsewhere = folder("elsewhere/plugin");
    folder("work/tools");
    recordContainerFolders([work]);
    symlinkSync(elsewhere,join(work,"tools/plugin"),"junction");
    symlinkSync(work,join(home,"way"),"junction");
    expect(hadContainer(join(home,"way/tools/plugin"),Date.now())).toBe(true);
    expect(hadContainer(elsewhere,Date.now())).toBe(false);
    renameSync(work,join(home,"renamed"));
    expect(hadContainer(folder("renamed/new"),Date.now())).toBe(true);
    expect(hadContainer(folder("other"),Date.now())).toBe(false);
});

it("writes down once what containers have that were there before the record began", async () => {
    beginContainerFolders();
    const work = folder("work"), ask = vi.fn<() => Promise<string[] | undefined>>().mockResolvedValueOnce(undefined).mockResolvedValue([work]);
    expect(await recordEarlierContainers(ask)).toBe(false);
    expect(hadContainer(work,Date.now())).toBe(false);
    expect(await recordEarlierContainers(ask)).toBe(true);
    expect(hadContainer(work,Date.now())).toBe(true);
    expect(await recordEarlierContainers(ask)).toBe(true);
    expect(ask).toHaveBeenCalledTimes(2);
});

it.skipIf(process.platform === "win32")("asks the engine which folders its containers can write in", async () => {
    const tools = folder("tools"), docker = (body: string) => writeFileSync(join(tools,"docker"),"#!/bin/sh\ncase \"$*\" in --version) exit 0;; *\"context inspect\"*) echo '{\"Name\":\"default\",\"Endpoints\":{\"docker\":{\"Host\":\"unix:///nothing.sock\"}}}'; exit 0;; esac\n" + body,{mode:0o755});
    vi.stubEnv("PATH",tools + ":/usr/bin:/bin"); vi.stubEnv("CCC_RUNTIME","docker");
    const mounts = [{Type:"bind",Source:"/srv/work",RW:true},{Type:"bind",Source:"/srv/read",RW:false},{Type:"volume",Source:"/var/lib/x",RW:true}];
    docker(`case "$*" in *"ps -aq"*) echo abc;; *) echo '${JSON.stringify([{Config:{Labels:{"ccc.project.path":"/srv/project"}},Mounts:mounts}])}';; esac\n`);
    expect(await foldersOfContainers()).toEqual(["/srv/work","/srv/project"]);
    const labels = {"ccc.project.path":"/srv/project"}, made = [labels,{...labels,"ccc.profile":"work"},{...labels,"ccc.tools":"own"}].map(Labels => ({Config:{Labels},Mounts:[]}));
    docker(`case "$*" in *"ps -aq"*) echo abc;; *) echo '${JSON.stringify(made)}';; esac\n`);
    expect(await earlierContainers()).toEqual(["default","work"].map(profile => ({project:getProjectId("/srv/project"),profile})));
    docker("exit 1\n");
    expect([await foldersOfContainers(),await earlierContainers()]).toEqual([undefined,undefined]);
});

it("knows whether a container is left that shares the folders of the other tools with this computer", () => {
    const has = (all: string, own: string, status = 0) => {
        engine.spawn.mockImplementation((args: string[]) => ({status,stdout:args.includes("label=ccc.tools=own") ? own : all}));
        return hasEarlierContainers();
    };
    expect([has("",""),has("a\nb\n","a\nb\n"),has("a\nb\n","a\n"),has("","",1)]).toEqual([false,false,true,true]);
});
