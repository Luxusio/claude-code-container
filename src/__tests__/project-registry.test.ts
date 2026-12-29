import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { driveWatch, drives } from "../project/adapters/drives.js";
import { createProjects } from "../project/application/projects.js";
import { nativeProjects } from "../project/composition/native.js";
import type { ProjectFolders } from "../project/ports/store.js";
import { sessionList } from "../server/composition/session-list.js";
import { temporaryHome } from "./helpers/terminal-owner.js";
import { trialHome } from "../../scripts/real-tests/trial-home.cjs";

/** Other names under which the system answers, as macOS does for a folder that was renamed only in its letter case. */
const system = vi.hoisted(() => ({renamed:undefined as {from: string; to: string} | undefined}));
vi.mock("../real-path.js",async original => {
    const actual = await original<typeof import("../real-path.js")>();
    return {...actual,realPath(path: string) { const real = actual.realPath(path), {from,to} = system.renamed ?? {from:"",to:""}; return from && real.startsWith(from) ? to + real.slice(from.length) : real; }};
});

let home: string, file: string;
const folder = (path: string) => { mkdirSync(join(home,path),{recursive:true}); return join(home,path); };
beforeEach(() => {
    home = temporaryHome();
    file = join(home,".ccc/server/projects.json");
    vi.stubEnv("HOME",home);
});
afterEach(() => {
    system.renamed = undefined;
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});

it("keeps one persistent ID per folder, whatever its name or link", () => {
    const a = folder("one/app"), b = folder("two/app");
    symlinkSync(a,join(home,"link"));
    const first = nativeProjects().open(a).project;
    expect(nativeProjects().open(join(home,"link")).project.id).toBe(first.id);
    const second = nativeProjects().open(b).project;
    expect(second.id).not.toBe(first.id);
    expect(second.name).toBe(first.name);
    expect(nativeProjects().find(a)?.project.id).toBe(first.id);
    // Windows has no such modes. There the home folder itself is private.
    if (process.platform === "win32") return;
    expect(lstatSync(file).mode & 0o777).toBe(0o600);
    expect(lstatSync(join(home,".ccc/server")).mode & 0o777).toBe(0o700);
});

it("follows a moved folder and never mistakes a new one for it", () => {
    const projects = nativeProjects();
    const original = folder("app");
    const {project,checkout} = projects.open(original);
    renameSync(original,join(home,"renamed"));
    expect(projects.list()[0].checkouts[0].state).toBe("missing");
    expect(() => projects.resolve(project.id)).toThrow(expect.objectContaining({code:"folder-missing"}));
    // Someone else's folder appears at the old path.
    folder("app");
    expect(projects.list()[0].checkouts[0].state).toBe("replaced");
    expect(() => projects.resolve(project.id)).toThrow(expect.objectContaining({code:"folder-replaced"}));
    const found = projects.open(join(home,"renamed"));
    expect([found.project.id,found.checkout.id]).toEqual([project.id,checkout.id]);
    expect(projects.resolve(project.id).cwd).toBe(join(home,"renamed"));
    expect(projects.open(original).project.id).not.toBe(project.id);
    // A path replaced by a link is not the registered folder either.
    renameSync(join(home,"renamed"),join(home,"third"));
    symlinkSync(join(home,"third"),join(home,"renamed"));
    expect(() => projects.resolve(project.id)).toThrow(expect.objectContaining({code:"folder-missing"}));
});

it("keeps the earlier paths of a connected folder, and only while it is the same folder", () => {
    const projects = nativeProjects(), {project,checkout} = projects.open(folder("main")), at = (name: string) => join(home,name);
    const {id} = projects.connect(project.id,folder("one")).checkouts[1];
    const earlier = () => nativeProjects().located([])[0].checkouts.find(c => c.id === id)!.earlier;
    const move = (from: string, to: string) => { renameSync(at(from),at(to)); projects.connect(project.id,at(to)); };
    expect(earlier()).toEqual([]);
    move("one","two");
    move("two","three");
    expect(earlier()).toEqual([at("one"),at("two")]);
    projects.connect(project.id,at("three"));
    expect(earlier()).toEqual([at("one"),at("two")]);
    move("three","one");
    expect(earlier()).toEqual([at("two"),at("three")]);
    projects.relink(project.id,id,folder("another"));
    expect(earlier()).toEqual([]);
    expect(projects.located([])[0].checkouts[0]).toMatchObject({id:checkout.id,earlier:[]});
});

it("does not trust another folder because the one before it was trusted", () => {
    const projects = nativeProjects(), {project,checkout} = projects.open(folder("main"));
    projects.trust(project.id,true);
    projects.relink(project.id,checkout.id,folder("main"));
    expect(projects.trusts(project.id)).toBe(true);
    projects.relink(project.id,checkout.id,folder("another"));
    expect(projects.trusts(project.id)).toBe(false);
});

it("ends the connection of a deleted folder only if it still leads there", () => {
    const projects = nativeProjects(), {project,checkout} = projects.open(folder("main"));
    const {id} = projects.connect(project.id,folder("one")).checkouts[1];
    const identityOf = (id: string) => projects.located([])[0].checkouts.find(c => c.id === id)!.identity;
    const before = identityOf(id), connected = () => projects.list()[0].checkouts.map(c => c.id);
    projects.relink(project.id,id,folder("another"));
    expect(projects.release(project.id,id,before)).toBe("changed");
    expect(connected()).toEqual([checkout.id,id]);
    // The same folder at another path is still the one that was deleted.
    const now = identityOf(id);
    renameSync(join(home,"another"),join(home,"moved"));
    projects.connect(project.id,join(home,"moved"));
    expect(projects.release(project.id,id,now)).toBe("done");
    expect(projects.release(project.id,id,now)).toBe("changed");
    expect(projects.release(project.id,checkout.id,identityOf(checkout.id))).toBe("last");
    expect(connected()).toEqual([checkout.id]);
});

it("keeps two projects apart when their folders are exchanged", () => {
    const projects = nativeProjects();
    const a = projects.open(folder("a")).project, b = projects.open(folder("b")).project;
    renameSync(join(home,"a"),join(home,"t"));
    renameSync(join(home,"b"),join(home,"a"));
    expect(projects.open(join(home,"a")).project.id).toBe(b.id);
    expect(projects.find(join(home,"a"))?.project.id).toBe(b.id);
    expect(projects.open(join(home,"t")).project.id).toBe(a.id);
    expect(projects.resolve(a.id).cwd).toBe(join(home,"t"));
    expect(projects.resolve(b.id).cwd).toBe(join(home,"a"));
});

it("recognises a folder on a volume that was mounted under another device number", () => {
    const projects = nativeProjects();
    const {project} = projects.open(folder("volume/app"));
    const state = JSON.parse(readFileSync(file,"utf8"));
    state.projects[0].checkouts[0].identity.device = "999999";
    writeFileSync(file,JSON.stringify(state));
    expect(projects.list()[0].checkouts[0].state).toBe("ready");
    expect(projects.resolve(project.id).cwd).toBe(join(home,"volume/app"));
});

it("connects several folders to one project, each to one project only", () => {
    const projects = nativeProjects();
    const a = projects.open(folder("a")).project, b = projects.open(folder("b")).project;
    const {checkouts} = projects.connect(a.id,folder("lib"));
    expect(checkouts.map(c => c.path)).toEqual([join(home,"a"),join(home,"lib")]);
    expect(projects.connect(a.id,join(home,"lib")).checkouts).toHaveLength(2);
    expect(() => projects.connect(b.id,join(home,"lib"))).toThrow(expect.objectContaining({code:"folder-taken"}));
    expect(() => projects.relink(b.id,b.checkouts[0].id,join(home,"lib"))).toThrow(expect.objectContaining({code:"folder-taken"}));
    // The other folder belongs to the same project, so nobody is sent to another one.
    expect(() => projects.relink(a.id,checkouts[0].id,join(home,"lib"))).toThrow(expect.objectContaining({code:"folder-connected"}));
    expect(() => projects.resolve(b.id,checkouts[1].id)).toThrow(expect.objectContaining({code:"unknown-checkout"}));
    expect(() => projects.disconnect(b.id,b.checkouts[0].id)).toThrow(expect.objectContaining({code:"in-use"}));
    for (const path of ["relative","/nonexistent-folder-of-ccc"]) expect(() => projects.connect(a.id,path)).toThrow();
    writeFileSync(join(home,"file"),"");
    expect(() => projects.connect(a.id,join(home,"file"))).toThrow(expect.objectContaining({code:"folder-invalid"}));
});

it("resolves folders inside the checkout only, and archives without touching files", () => {
    const projects = nativeProjects();
    const root = folder("app"), inside = folder("app/pkg"), outside = folder("outside");
    symlinkSync(outside,join(root,"escape"));
    symlinkSync(inside,join(root,"alias"));
    const {project} = projects.open(root);
    expect(projects.resolve(project.id,undefined,"pkg").cwd).toBe(inside);
    expect(projects.resolve(project.id,undefined,"alias").cwd).toBe(inside);
    for (const path of ["escape","../outside",outside,"pkg/../../outside"])
        expect(() => projects.resolve(project.id,undefined,path), path).toThrow(expect.objectContaining({code:"folder-outside"}));
    projects.archive(project.id,true);
    expect(projects.list()).toEqual([]);
    expect(projects.list(true)).toMatchObject([{id:project.id,archived:true}]);
    expect(existsSync(inside)).toBe(true);
    // Opening the folder again is an explicit request to work in it.
    expect(projects.open(root).project).toMatchObject({id:project.id,archived:false});
});

it("reads the state of earlier versions and imports existing folders once", () => {
    const agents = join(home,".ccc/run/agents");
    mkdirSync(agents,{recursive:true});
    const known = folder("known");
    const old = (name: string, value: object | string) => writeFileSync(join(agents,name.repeat(24) + ".json"),typeof value === "string" ? value : JSON.stringify(value),{mode:0o600});
    old("a",{port:1,admin:"x",pid:1,project:known});
    old("b",{port:1,admin:"x",pid:1,project:join(home,"deleted")});
    old("c",{port:1,admin:"x",pid:1}); // before the path was recorded
    old("d","{");
    const projects = nativeProjects();
    expect(projects.list().map(p => p.checkouts[0].path)).toEqual([known]);
    expect(existsSync(file)).toBe(false); // reading alone writes nothing
    const {project} = projects.open(known);
    projects.archive(project.id,true);
    expect(projects.list(true).map(p => p.id)).toEqual([project.id]);
    expect(projects.list()).toEqual([]);
});

it("refuses newer, damaged or exposed state without changing it", () => {
    const projects = nativeProjects();
    projects.open(folder("app"));
    const saved = readFileSync(file,"utf8");
    for (const [content,code] of [['{"version":2,"projects":[]}',"state-newer"],["{\"version\":1,","state-unreadable"],['{"version":1,"projects":[{}]}',"state-unreadable"]]) {
        writeFileSync(file,content);
        expect(() => projects.open(folder("other"))).toThrow(expect.objectContaining({code,...(code === "state-unreadable" ? {details:{file}} : {})}));
        expect(readFileSync(file,"utf8")).toBe(content);
    }
    writeFileSync(file,saved);
    if (process.platform === "win32") return;
    chmodSync(file,0o644);
    expect(() => projects.list()).toThrow(expect.objectContaining({code:"state-unreadable"}));
});

it.skipIf(process.platform === "win32")("loses no project when processes register at once, also after one died in the middle", async () => {
    folder(".ccc/server");
    chmodSync(join(home,".ccc/server"),0o700);
    // A lock whose holder is gone and a half-written file it left behind.
    writeFileSync(file + ".lock",JSON.stringify({token:"dead",pid:2147480000}),{mode:0o600});
    writeFileSync(file + ".2147480000.0f0f0f0f-0000-4000-8000-000000000000.tmp","{\"vers",{mode:0o600});
    const module = pathToFileURL(fileURLToPath(new URL("../project/composition/native.ts",import.meta.url))).href;
    const script = `const {nativeProjects}=await import(${JSON.stringify(module)});for(const p of process.argv.slice(1))nativeProjects().open(p);`;
    const runs = Array.from({length:5},(_,n) => {
        const own = [0,1,2].map(i => folder(`p${n}/app${i}`));
        return spawn(process.execPath,["--import",import.meta.resolve("tsx"),"--input-type=module","-e",script,...own,folder("shared")],
            {env:{...process.env,...trialHome(home)},stdio:["ignore","ignore","inherit"]});
    });
    expect((await Promise.all(runs.map(run => once(run,"close")))).map(([code]) => code)).toEqual([0,0,0,0,0]);
    const paths = nativeProjects().list().map(p => p.checkouts[0].path);
    expect(paths).toHaveLength(16);
    expect(new Set(paths).size).toBe(16);
    expect(readdirSync(join(home,".ccc/server")).filter(f => f.endsWith(".lock"))).toEqual([]);
});

it("gives the projects of an earlier version the same IDs at every reading, and stores them on request", () => {
    const agents = folder(".ccc/run/agents"), old = join(agents,"a".repeat(24) + ".json");
    writeFileSync(old,JSON.stringify({port:1,admin:"x",pid:1,project:folder("app")}),{mode:0o600});
    const read = () => nativeProjects().list(true);
    const [first] = read();
    expect(first).toMatchObject({name:"app",checkouts:[{state:"ready"}]});
    expect(first.id).not.toBe(first.checkouts[0].id);
    expect(read()).toEqual([first]);
    expect(nativeProjects().resolve(first.id,first.checkouts[0].id).cwd).toBe(join(home,"app"));
    // Reading writes nothing. The server stores the list, because it removes such files itself when it ends.
    expect(existsSync(file)).toBe(false);
    nativeProjects().keep();
    rmSync(old);
    expect(read()).toEqual([first]);
});

/** One project on each drive, by the name of the drive. `touched`: the folders that the server itself looked at, and so waited for. */
function onDrives(names: string[], ask: (path: string) => Promise<{dev: bigint}>) {
    const touched: string[] = [], identity = (path: string) => ({device:path.slice(1),inode:"1",born:"1"}), watch = driveWatch(ask);
    const all = names.map(name => ({id:randomUUID(),name,createdAt:1,archived:false,checkouts:[{id:randomUUID(),path:"/" + name,identity:identity("/" + name)}]}));
    const folders = {observe(path: string) { touched.push(path); return identity(path); },tree(path: string) { touched.push(path); return {origin:"/origin",sure:true}; },
        canonical:(path: string) => ({path,name:path,identity:identity(path)}),within:(root: string) => root};
    const projects = createProjects({read:() => ({version:1,projects:all}),update() { throw new Error("nothing changes here"); }},folders as unknown as ProjectFolders,{id:randomUUID,now:Date.now},watch);
    return {projects,all,touched,watch,states:() => projects.shown().map(p => p.checkouts[0].state)};
}
it("does not wait for a drive that is gone, never calls its folders missing, and says when it is back", async () => {
    vi.useFakeTimers();
    try {
        let hangs = false, back!: () => void;
        const asked: string[] = [], changed = vi.fn(), {projects,all,touched,watch,states} = onDrives(["disk","network"],path => {
            asked.push(path);
            return hangs && path === "/network" ? new Promise(done => { back = () => done({dev:2n}); }) : Promise.resolve({dev:path === "/network" ? 2n : 1n});
        });
        watch.onChange(changed);
        await projects.look();
        expect([states(),changed.mock.calls.length]).toEqual([["ready","ready"],0]);
        hangs = true; asked.length = touched.length = 0;
        const looked = projects.look();
        await vi.advanceTimersByTimeAsync(2100);
        await looked;
        expect(states()).toEqual(["ready","away"]);
        expect(() => projects.resolve(all[1].id)).toThrow(expect.objectContaining({code:"folder-away"}));
        expect(projects.located(["/disk"])[1].checkouts[0]).toMatchObject({path:"/network",state:"away"});
        expect(projects.whereIs(all[1].checkouts[0],[])).toBeUndefined();
        // It still belongs to its repository.
        expect(projects.shown()[1].checkouts[0].origin).toBe("/origin");
        expect([watch.isAway("/network" + sep + "src"),watch.isAway("/networks")]).toEqual([true,false]);
        expect(touched).not.toContain("/network");
        // It is asked once, so it holds one thread and not one for each look.
        await vi.advanceTimersByTimeAsync(5000);
        await projects.look();
        expect(asked.filter(path => path === "/network")).toHaveLength(1);
        expect(changed).toHaveBeenCalledTimes(1);
        back();
        await vi.advanceTimersByTimeAsync(0);
        expect(changed).toHaveBeenCalledTimes(2);
        expect(states()).toEqual(["ready","ready"]);
    } finally { vi.useRealTimers(); }
});
it("tells a drive that refuses at once from a folder that is gone", async () => {
    let code = "EHOSTDOWN";
    const {projects,states,watch} = onDrives(["network"],path => path === "/network" ? Promise.reject(Object.assign(new Error(code),{code})) : Promise.resolve({dev:1n}));
    await projects.look();
    expect(states()).toEqual(["away"]);
    code = "ENOENT";
    await projects.look();
    expect(watch.isAway("/network")).toBe(false);
});
it("goes by the drive where a folder is now, not by the number that was recorded once", async () => {
    vi.useFakeTimers();
    try {
        const own = {path:"/home/app",identity:{device:"1",inode:"1",born:"1"}}, stick = {path:"/stick/app",identity:{device:"7",inode:"2",born:"1"}};
        // The network folder was recorded when it had the number that the disk of CCC has today, and another one the number of the stick.
        const gone = {path:"/network/app",identity:{device:"1",inode:"3",born:"1"}}, other = {path:"/share/app",identity:{device:"7",inode:"4",born:"1"}};
        const watch = driveWatch(path => /^\/(network|share)/.test(path) ? new Promise(() => { /* never answers */ }) : Promise.resolve({dev:path.startsWith("/stick") ? 7n : 1n}));
        const looked = watch.look([own,stick,gone,other]), aways = () => [own,stick,gone,other].map(f => watch.isAway(f.path));
        await vi.advanceTimersByTimeAsync(2100);
        await looked;
        expect(aways()).toEqual([false,false,true,true]);
        await watch.look([own,stick,gone,other]);
        expect(aways()).toEqual([false,false,true,true]);
    } finally { vi.useRealTimers(); }
});
const placed = (path: string, device: string) => ({path,identity:{device,inode:path,born:"1"}});
const never = () => new Promise<never>(() => { /* never answers */ });
it("asks again by itself until a drive is back, and brings back also those whose recorded number was the same", async () => {
    vi.useFakeTimers();
    try {
        let refuses = true;
        const gone = placed("/network/app","7"), stick = placed("/stick/app","7"), changed = vi.fn();
        const watch = driveWatch(path => path.startsWith("/network") && refuses ? Promise.reject(Object.assign(new Error("down"),{code:"EHOSTDOWN"})) : Promise.resolve({dev:path.startsWith("/stick") ? 8n : 1n}));
        watch.onChange(changed);
        await watch.look([gone,stick]);
        await vi.advanceTimersByTimeAsync(0);
        expect([watch.isAway(gone.path),watch.isAway(stick.path)]).toEqual([true,false]);
        await vi.advanceTimersByTimeAsync(60_000);
        expect([watch.isAway(gone.path),changed.mock.calls.length],"nothing new is told").toEqual([true,1]);
        refuses = false;
        await vi.advanceTimersByTimeAsync(10_000);
        expect([watch.isAway(gone.path),changed.mock.calls.length]).toEqual([false,2]);
        expect(vi.getTimerCount(),"nobody is asked any more").toBe(0);
    } finally { vi.useRealTimers(); }
});
it("tells when a folder was moved away and when it is back, and nothing while it stays as it is", async () => {
    let there = true;
    const report = placed("/home/report","1"), changed = vi.fn();
    const watch = driveWatch(() => there ? Promise.resolve({dev:1n}) : Promise.reject(Object.assign(new Error("gone"),{code:"ENOENT"}))), look = async () => { await watch.look([report]); await watch.look([report]); return changed.mock.calls.length; };
    watch.onChange(changed);
    expect(await look()).toBe(0);
    there = false;
    expect([await look(),watch.isAway(report.path)]).toEqual([1,false]);
    there = true;
    expect(await look()).toBe(2);
});
it("leaves threads for others however many drives hang, also the one of CCC", async () => {
    vi.useFakeTimers();
    try {
        let open = 0;
        const answers: (() => void)[] = [], shares = ["/a/1","/b/1","/c/1","/c/2"].map((path,i) => placed(path,String(20 + i))), own = placed("/home/app","1");
        const watch = driveWatch(path => {
            if (!/^\/[abc]\//.test(path)) return Promise.resolve({dev:1n});
            open++;
            return new Promise(done => { answers.push(() => { open--; done({dev:BigInt(path.charCodeAt(1))}); }); });
        });
        // The folder on the disk of CCC comes last in the list and is still known. The third question goes to the third drive, and nobody touches the folder that was not asked.
        const looked = watch.look([...shares,own]);
        await vi.advanceTimersByTimeAsync(4100);
        await looked;
        expect([open,watch.isAway(own.path),...shares.map(f => watch.isAway(f.path))]).toEqual([3,false,true,true,true,true]);
        await watch.look([...shares,own]);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(open).toBe(3);
        // Each that answers makes room for the next one.
        while (answers.length) { answers.shift()!(); await vi.advanceTimersByTimeAsync(0); expect(open).toBeLessThanOrEqual(3); }
        expect(shares.map(f => watch.isPending(f.path))).toEqual([false,false,false,false]);
        expect(shares.map(f => watch.isAway(f.path))).toEqual([false,false,false,false]);
        const other = driveWatch(() => never()), stuck = other.look([own]);
        await vi.advanceTimersByTimeAsync(6100);
        await stuck;
        expect(other.isAway(own.path)).toBe(true);
    } finally { vi.useRealTimers(); }
});
/** Two folders on the disk of CCC, one on a stick and others that answer as `rest` says, looked at every 3 s. All but the first two have been recorded
 *  with the number of the stick, as after a new start. */
async function table(rest: Record<string,(n: number) => {after: number; code?: string}>, seconds: number) {
    const paths = ["/own/1","/own/2",...Object.keys(rest),"/stick/1"], asked = new Map<string,number>();
    let open = 0, most = 0, longest = 0;
    const falsely = new Set<string>(), away = new Set<string>(), unasked = new Set<string>(), touchable = new Set<string>();
    /** The first question about them ended or is late. The others count as away. */
    const settled = new Set<string>(), aways = () => paths.filter(path => settled.has(path) && watch.isAway(path));
    const watch = driveWatch(path => {
        const n = (asked.get(path) ?? 0) + 1, answer = rest[path]?.(n);
        asked.set(path,n);
        if (answer) setTimeout(() => settled.add(path),Math.min(answer.after,2000)); else settled.add(path);
        if (!answer) return Promise.resolve({dev:path.startsWith("/stick") ? 7n : 1n});
        most = Math.max(most,++open);
        return new Promise((done,failed) => { if (answer.after < Infinity) setTimeout(() => { open--; if (answer.code) failed(Object.assign(new Error("down"),{code:answer.code})); else done({dev:9n}); },answer.after); });
    });
    const folders = paths.map(path => placed(path,path.startsWith("/own") ? "1" : "7")), looks: Promise<void>[] = [];
    let first: string[] = [];
    for (let at = 0; at < seconds * 1000; at += 500) {
        if (at % 3000 === 0) { const from = Date.now(); looks.push(watch.look(folders).then(() => { longest = Math.max(longest,Date.now() - from); if (!at) first = aways(); })); }
        await vi.advanceTimersByTimeAsync(500);
        for (const path of paths) {
            if (!settled.has(path)) { if (!watch.isAway(path)) touchable.add(path); }
            else if (watch.isAway(path)) (rest[path] ? away : falsely).add(path);
            if (path.startsWith("/own") && watch.isPending(path)) unasked.add(path);
        }
    }
    await vi.advanceTimersByTimeAsync(2500);
    await Promise.all(looks);
    return {watch,asked,first,facts:{falsely:[...falsely],unasked:[...unasked],touchable:[...touchable],away:[...away].sort(),isQuick:longest <= 2500,most}};
}
it.each<[string,Record<string,(n: number) => {after: number; code?: string}>,string[]]>([
    ["a NAS that never answers",{"/nas/1":() => ({after:Infinity}),"/nas/2":() => ({after:Infinity})},["/nas/1","/nas/2"]],
    ["a NAS that fails after 8 s",{"/nas/1":() => ({after:8000,code:"EHOSTDOWN"}),"/nas/2":() => ({after:8000,code:"ENOENT"})},["/nas/1","/nas/2"]],
    ["two dead drives with several folders",{"/a/1":() => ({after:Infinity}),"/b/1":() => ({after:Infinity}),"/a/2":() => ({after:Infinity}),"/b/2":() => ({after:Infinity})},["/a/1","/b/1"]],
    ["40 slow folders",Object.fromEntries(Array.from({length:40},(_,i) => ["/slow/" + i,() => ({after:1500})])),[]],
])("takes no healthy folder along and ends every look: %s",async (_name,rest,away) => {
    vi.useFakeTimers();
    try {
        const {watch,asked,first,facts} = await table(rest,60);
        expect(facts).toEqual({falsely:[],unasked:[],touchable:[],away,isQuick:true,most:2});
        expect(first).toEqual(away);
        // With both questions taken the stick was never asked, so nobody may touch it.
        expect(watch.isAway("/stick/1")).toBe(!asked.has("/stick/1"));
        if (!away.length) expect(Object.keys(rest).filter(path => !asked.has(path))).toEqual([]);
    } finally { vi.useRealTimers(); }
});
it("touches no folder that was not asked yet, also when another look comes before a question is late", async () => {
    vi.useFakeTimers();
    try {
        const {projects,all,touched,states} = onDrives(["a","b","c","disk"],path => /^\/[abc]$/.test(path) ? never() : Promise.resolve({dev:1n}));
        const looks = [projects.look()];
        await vi.advanceTimersByTimeAsync(1000);
        looks.push(projects.look());
        await vi.advanceTimersByTimeAsync(0);
        expect(states()).toEqual(["away","away","away","away"]);
        await vi.advanceTimersByTimeAsync(2500);
        await Promise.all(looks);
        expect([states(),projects.located(["/disk"]).map(p => p.checkouts[0].state)]).toEqual([["away","away","away","away"],["away","away","away","away"]]);
        for (const {id,checkouts:[folder]} of all) {
            expect(() => projects.resolve(id)).toThrow(expect.objectContaining({code:"folder-away"}));
            expect(projects.whereIs(folder,["/disk"])).toBeUndefined();
        }
        expect(touched).toEqual([]);
    } finally { vi.useRealTimers(); }
});
it("asks first for what is on no drive in doubt, and says when a folder can be used that nobody could ask about in time", async () => {
    vi.useFakeTimers();
    try {
        const asked: string[] = [], changed = vi.fn(), folders = [...["/nas/1","/nas/2","/nas/3"].map(path => placed(path,"7")),placed("/stick/1","8")];
        const watch = driveWatch(path => {
            asked.push(path);
            return path.startsWith("/nas") ? new Promise((_done,failed) => { setTimeout(() => failed(Object.assign(new Error("down"),{code:"EHOSTDOWN"})),20_000); }) : Promise.resolve({dev:path === "/stick/1" ? 8n : 1n});
        });
        watch.onChange(changed);
        const looked = watch.look(folders);
        await vi.advanceTimersByTimeAsync(0);
        expect([asked.slice(1),watch.isAway("/stick/1")]).toEqual([["/nas/1","/stick/1","/nas/2"],false]);
        await vi.advanceTimersByTimeAsync(2500);
        await looked;
        // Both questions hang. One that comes now is asked all the same, and another folder of the NAS waits until one of them gives up.
        const copy = placed("/usb/1","9");
        await watch.look([...folders,copy]);
        expect([watch.isAway(copy.path),asked.at(-1)]).toEqual([false,copy.path]);
        changed.mockClear();
        await vi.advanceTimersByTimeAsync(17_600);
        expect(asked.at(-1)).toBe("/nas/3");
        await vi.advanceTimersByTimeAsync(2100);
        expect(changed).toHaveBeenCalled();
        // One that the user opens needs no question.
        const other = placed("/usb/2","9");
        watch.answered(other);
        void watch.look([...folders,copy,other]);
        expect(watch.isAway(other.path)).toBe(false);
    } finally { vi.useRealTimers(); }
});
it("asks a healthy drive that was never asked although two others never answer", async () => {
    vi.useFakeTimers();
    try {
        const {projects,all,watch,states} = onDrives(["a","b","D"],path => path === "/a" || path === "/b" ? never() : Promise.resolve({dev:path === "/D" ? 4n : 1n}));
        const looked = projects.look();
        await vi.advanceTimersByTimeAsync(2100);
        await looked;
        expect(states()).toEqual(["away","away","ready"]);
        expect(projects.resolve(all[2].id)).toBeDefined();
        // Also a copy that is only planned.
        watch.include(() => [{path:"/copy"}]);
        await projects.look();
        expect(watch.isAway("/copy")).toBe(false);
    } finally { vi.useRealTimers(); }
});
it("still says where a healthy folder is while its drive is asked again", async () => {
    vi.useFakeTimers();
    try {
        let hangs = false;
        const {projects,all:[{checkouts:[folder]}],touched,watch} = onDrives(["stick"],path => hangs && path === "/stick" ? never() : Promise.resolve({dev:1n}));
        await projects.look();
        watch.answered({path:"/stick",identity:{...folder.identity,device:"8"}});
        expect(projects.whereIs(folder,[])).toBe("/stick");
        hangs = true; touched.length = 0;
        const looked = projects.look();
        await vi.advanceTimersByTimeAsync(1000);
        expect([watch.isPending("/stick"),projects.whereIs(folder,[]),projects.located([])[0].checkouts[0].state,touched]).toEqual([true,"/stick","ready",[]]);
        await vi.advanceTimersByTimeAsync(1600);
        await looked;
        expect(projects.whereIs(folder,[])).toBeUndefined();
    } finally { vi.useRealTimers(); }
});
it("asks also for the folders that others name", async () => {
    const watch = driveWatch(path => path === "/copy" ? Promise.reject(Object.assign(new Error("down"),{code:"EHOSTDOWN"})) : Promise.resolve({dev:1n}));
    watch.include(() => [{path:"/copy"}]);
    await watch.look([]);
    expect(watch.isAway("/copy" + sep + "src")).toBe(true);
});
it("opens a project after only the letter case of its folder was changed", () => {
    const projects = nativeProjects(), path = folder("App"), {id} = projects.open(path).project;
    folder("App/src"); folder("app/src");
    system.renamed = {from:path,to:join(home,"app")};
    expect(projects.resolve(id).cwd).toBe(path);
    expect(projects.resolve(id,undefined,"src").cwd).toBe(join(path,"src"));
    expect(() => projects.resolve(id,undefined,"..")).toThrow(expect.objectContaining({code:"folder-outside"}));
});
it("counts a session as waiting while CCC itself asks something for it", async () => {
    const projects = nativeProjects(), {id,checkouts} = projects.open(folder("app")).project;
    const terminal = {id:"s",title:"Claude · 1",state:"running",mode:"pty",createdAt:1,refs:{projectId:id,cwdRef:checkouts[0].id,runtime:"claude",environment:"local"}};
    let since: number | undefined = 5;
    const {list} = sessionList({projects,owner:{call:async () => ({sessions:[terminal]})} as never,agentsOf:() => ({list:() => []}) as never,asksOf:() => ({since:() => since}),conversations:{of:() => new Map()}});
    const activity = async () => (await list(id)).sessions[0].activity;
    expect(await activity()).toEqual({state:"waiting",since:5});
    since = undefined;
    expect(await activity()).toBeUndefined();
});
it("forgets nothing about sessions while the folder of a command cannot be asked for", async () => {
    const projects = nativeProjects(), path = folder("app"), {id} = projects.open(path).project, read = vi.fn(() => new Map<string,string>());
    const {list} = sessionList({projects,owner:{call:async () => ({sessions:[]})} as never,agentsOf:() => ({list:() => []}) as never,conversations:{of:() => new Map()},
        names:{read,pinned:() => new Set(),beginnings:() => new Map()} as never,elsewhere:async () => []});
    await list(id);
    expect(read).toHaveBeenLastCalledWith(id,new Set());
    const away = vi.spyOn(drives,"isAway").mockImplementation(at => at === path);
    try {
        await list(id);
        expect(read).toHaveBeenLastCalledWith(id,undefined);
        expect(() => projects.open(path)).toThrow(expect.objectContaining({code:"folder-away"}));
    } finally { away.mockRestore(); }
});
