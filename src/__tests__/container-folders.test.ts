// Which folders a container could write in at any time. The engine is a stand-in.
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { attachFolders } from "../container/adapters/attached-folders.js";
import { beginContainerFolders, hadContainer, recordContainerFolders } from "../container-folders.js";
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
