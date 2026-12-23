import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProjects } from "../project/application/projects.js";
import { nativeFolders } from "../project/adapters/folders.js";
import { nativeProjectStore } from "../project/adapters/store.js";

vi.mock("node:os",async original => ({...await original<typeof import("node:os")>(),homedir:vi.fn()}));

describe("the folder of a session without a project",() => {
    let home = "", made = 0;
    const file = () => join(home,"state","projects.json");
    const open = () => createProjects(nativeProjectStore(file()),nativeFolders,
        {id:() => `00000000-0000-4000-8000-${String(++made).padStart(12,"0")}`,now:() => new Date(2026,11,3,9).getTime()});
    beforeEach(() => {
        home = realpathSync(mkdtempSync(join(tmpdir(),"ccc-loose-")));
        vi.mocked(homedir).mockReturnValue(home);
    });
    afterEach(() => rmSync(home,{recursive:true,force:true}));

    it("is new, empty, the user's, and never the one of another session",() => {
        const projects = open(), first = projects.loose(), second = projects.loose();
        expect([first,second].map(p => basename(p.checkouts[0].path))).toEqual(["2026-12-03","2026-12-03-2"]);
        expect(dirname(first.checkouts[0].path)).toBe(join(home,".ccc","sessions"));
        expect(first.id).not.toBe(second.id);
        // Read again from the file, it is still known as such.
        expect(open().list().map(p => p.loose)).toEqual([true,true]);
    });
    it("is offered again as long as nothing was written into it",() => {
        const projects = open(), [first,second,third] = [projects.loose(),projects.loose(),projects.loose()];
        writeFileSync(join(first.checkouts[0].path,"a.txt"),"1");
        rmSync(third.checkouts[0].path,{recursive:true});
        expect(projects.untouched().map(p => p.id)).toEqual([second.id]);
    });
    it("becomes a project with the same sessions once the user opens the folder",() => {
        const projects = open(), {id,checkouts:[{path}]} = projects.loose();
        expect(projects.open(path).project.id).toBe(id);
        expect(open().list()[0]).not.toHaveProperty("loose");
    });
    it("stays where an earlier version made it, and is still known as such",() => {
        const folder = join(home,"ccc-sessions","2026-11-30");
        mkdirSync(folder,{recursive:true});
        const {id} = open().open(folder).project;
        writeFileSync(join(folder,"a.txt"),"1");
        open().loose();
        expect(open().list().find(p => p.id === id)?.checkouts[0]).toMatchObject({path:folder,state:"ready"});
        expect(readdirSync(folder)).toEqual(["a.txt"]);
    });
    it("leaves ordinary projects as they are",() => {
        const projects = open(), folder = mkdtempSync(join(home,"app-"));
        projects.open(folder);
        expect(projects.untouched()).toEqual([]);
        expect(projects.list()[0]).not.toHaveProperty("loose");
    });
    it("a new project gets an empty folder with its name, and never one that is there",() => {
        const projects = open(), first = projects.create("여행 계획"), second = projects.create("여행 계획");
        expect([first,second].map(p => p.checkouts[0].path)).toEqual(["여행 계획","여행 계획 2"].map(n => join(home,".ccc","projects",n)));
        expect(readdirSync(first.checkouts[0].path)).toEqual([]);
        expect(first).not.toHaveProperty("loose");
        for (const name of ["../x","a/b",".hidden","a.","a:b"]) expect(() => projects.create(name),name).toThrow(expect.objectContaining({code:"name-invalid"}));
    });
    it("a new project with a folder takes the given name, and one that is there keeps its own",() => {
        const projects = open(), folder = mkdtempSync(join(home,"app-")), {project} = projects.open(folder,"내 앱");
        expect(open().list().map(p => p.name)).toEqual(["내 앱"]);
        expect(projects.open(folder,"다른 이름").project).toMatchObject({id:project.id,name:"내 앱"});
    });
});
