import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProjects } from "../project/application/projects.js";
import { driveWatch } from "../project/adapters/drives.js";
import { nativeFolders } from "../project/adapters/folders.js";
import { nativeProjectStore } from "../project/adapters/store.js";
import { createEvents } from "../server/application/events.js";
import { sessionApi } from "../server/presentation/api.js";
import { nativeOperations } from "../server/composition/operations.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { createTaskFeature } from "../task/presentation/feature.js";

vi.mock("node:os",async original => { const os = await original<typeof import("node:os")>(); return {...os,homedir:vi.fn(os.homedir)}; });

describe("the folder of a session without a project",() => {
    let home = "", made = 0;
    const file = () => join(home,"state","projects.json");
    const open = () => createProjects(nativeProjectStore(file()),{...nativeFolders,tree:() => undefined,discard:rmdirSync},
        {id:() => `00000000-0000-4000-8000-${String(++made).padStart(12,"0")}`,now:() => new Date(2026,11,3,9).getTime()},driveWatch());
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
    it("leaves no folder behind when the project cannot be saved, and the next try gets the same name",() => {
        const projects = open();
        mkdirSync(dirname(file()),{recursive:true});
        writeFileSync(file(),"damaged");
        expect(() => projects.loose()).toThrow();
        expect(() => projects.create("보고서")).toThrow();
        rmSync(file());
        expect(basename(projects.loose().checkouts[0].path)).toBe("2026-12-03");
        expect(basename(projects.create("보고서").checkouts[0].path)).toBe("보고서");
    });
    it("is offered again as long as nothing was written into it",() => {
        const projects = open(), [first,second,third] = [projects.loose(),projects.loose(),projects.loose()];
        writeFileSync(join(first.checkouts[0].path,"a.txt"),"1");
        rmSync(third.checkouts[0].path,{recursive:true});
        expect(projects.untouched().map(p => p.id)).toEqual([second.id]);
    });
    describe("with tasks",() => {
        const requestId = "10000000-0000-4000-8000-000000000001", session = "20000000-0000-4000-8000-000000000001";
        /** The real requests and tasks. Only the sessions are a stand-in. */
        function server() {
            const projects = open(), running = new Map<string,string>(), report = vi.fn();
            const sessions = {list:async (project: string) => ({sessions:running.has(project) ? [{id:running.get(project),source:"ccc",state:"exited",refs:{}}] : []}),
                remove:async ({project}: {project: string}) => { running.delete(project); return {}; }};
            const context = {projects,sessions,events:createEvents(Date.now,vi.fn()),services:{},report} as unknown as FeatureContext;
            const api = sessionApi({...context,features:[createTaskFeature(context)],operations:nativeOperations(),changed:async () => undefined} as unknown as Parameters<typeof sessionApi>[0]);
            return {projects,running,report,async ask(action: string, params: object = {}) {
                const {status,body} = await api({action,...params});
                expect(status,JSON.stringify(body)).toBe(200);
                return body as Record<string,any>;
            }};
        }
        it("is neither given again nor archived with its last session while one is open",async () => {
            const {ask,running} = server(), {id:project} = await ask("projectLoose");
            const {task} = await ask("taskAdd",{project,title:"장보기",requestId});
            const next = await ask("projectLoose");
            expect(next.id).not.toBe(project);
            running.set(project,session);
            await ask("sessionForget",{project,id:session});
            expect((await ask("taskList")).tasks).toMatchObject([{id:task.id,project}]);
            await ask("taskChange",{project,id:task.id,revision:task.revision,state:"done"});
            running.set(project,session);
            await ask("sessionForget",{project,id:session});
            expect((await ask("projectList")).projects.map((p: {id: string}) => p.id)).toEqual([next.id]);
        });
        it("is made once with a project of its own, also if the answer was lost and the page asks again",async () => {
            const {ask} = server(), first = await ask("projectCreate",{name:"보고서",requestId});
            // Another server can have come in between.
            expect((await server().ask("projectCreate",{name:"보고서",requestId})).id).toBe(first.id);
            expect((await ask("projectList")).projects).toHaveLength(1);
            expect((await ask("projectCreate",{name:"보고서",requestId:session})).id).not.toBe(first.id);
        });
        it("is not given to a second window while the first one can still use it",async () => {
            const {ask} = server(), [one,two] = [requestId,session];
            const a = await ask("projectLoose",{client:one}), b = await ask("projectLoose",{client:two});
            expect(b.id).not.toBe(a.id);
            // The same dialog, opened again.
            expect((await ask("projectLoose",{client:one})).id).toBe(a.id);
            vi.useFakeTimers({now:Date.now() + 2 * 3600000,toFake:["Date"]});
            try { expect([a.id,b.id]).toContain((await ask("projectLoose",{client:"30000000-0000-4000-8000-000000000001"})).id); }
            finally { vi.useRealTimers(); }
        });
        it("is kept if its tasks cannot be read, and the session is still removed",async () => {
            const {ask,running,report} = server(), {id:project} = await ask("projectLoose");
            await ask("taskAdd",{project,title:"장보기",requestId});
            writeFileSync(join(home,".ccc","server","tasks",project + ".json"),"{");
            running.set(project,session);
            await ask("sessionForget",{project,id:session});
            expect(running.size).toBe(0);
            expect(report).toHaveBeenCalled();
            expect((await ask("projectList")).projects).toMatchObject([{id:project}]);
        });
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
