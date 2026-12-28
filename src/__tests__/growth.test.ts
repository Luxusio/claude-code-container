// What CCC keeps for long must neither stop it nor grow without end.
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { saidFile } from "../agent/adapters/said-file.js";
import type { SavedCoordinator } from "../agent/adapters/server.js";
import { turnLog } from "../failure/adapters/log-file.js";
import { remembered } from "../private-json.js";
import { driveWatch } from "../project/adapters/drives.js";
import { createProjects } from "../project/application/projects.js";
import type { Registry } from "../project/domain/registry.js";
import { sessionNames } from "../server/adapters/names.js";
import { linksVersion, saveCoordinator } from "../server/adapters/state.js";
import { attachmentFolder, keepFile, markSent, removeUnsent } from "../talk/adapters/attachments.js";
import { createHandover } from "../talk/presentation/attach.js";
import { withFiles } from "../talk/domain/files.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let home: string;
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); vi.stubEnv("USERPROFILE",home); });
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(home,{recursive:true,force:true}); });
const failing = (error: unknown) => { throw error; };

it("looks only at the folder of the project that somebody asks for", () => {
    const identity = {device:"1",inode:"1",born:"1"}, observe = vi.fn((_path: string) => identity);
    const registry: Registry = {version:1,projects:Array.from({length:200},(_,i) => ({id:"p" + i,name:"p" + i,createdAt:1,archived:false,checkouts:[{id:"c" + i,path:"/p" + i,identity}]}))};
    const projects = createProjects({read:() => registry,update:run => run(registry)},{observe} as never,{id:randomUUID,now:() => 1},driveWatch());
    for (const {id} of projects.list(true)) expect(projects.list(true).find(p => p.id === id)?.checkouts.filter(c => c.state === "ready" && c.state === "ready")).toHaveLength(1);
    expect(observe).toHaveBeenCalledTimes(200);
    // The page still gets all of them.
    expect(JSON.parse(JSON.stringify(projects.list()))[7].checkouts).toEqual([{id:"c7",path:"/p7",state:"ready"}]);
});

it("reads a list again only after it changed, and lets nobody change what all get", () => {
    const file = join(home,"list.json"), read = vi.fn(() => JSON.parse(fs.readFileSync(file,"utf8")) as {names: string[]}), look = remembered(() => file,read);
    expect(look).toThrow();
    fs.writeFileSync(file,'{"names":["a"]}');
    expect([look(),look(),look()]).toEqual(Array(3).fill({names:["a"]}));
    expect(read).toHaveBeenCalledTimes(2);
    expect(() => look().names.push("b")).toThrow(TypeError);
    // As every store does it.
    fs.writeFileSync(file + ".new",'{"names":["b"]}'); fs.renameSync(file + ".new",file);
    expect(look()).toEqual({names:["b"]});
    const names = sessionNames({enabled:() => true,report:failing}), project = randomUUID(), session = randomUUID();
    expect(names.read(project).size).toBe(0);
    for (const name of ["하나","둘"]) { names.rename(project,session,name); expect(names.read(project).get(session)).toBe(name); }
});

it("keeps what an earlier version can read before it writes agent links and waiting messages in the new form", () => {
    const project = randomUUID(), links: SavedCoordinator = {port:43210,keys:[],sessions:[],messages:[],external:{},commitRule:{}};
    const save = (path: string, value: object) => { const file = join(home,".ccc/server",path); fs.mkdirSync(dirname(file),{recursive:true,mode:0o700}); fs.writeFileSync(file,JSON.stringify(value),{mode:0o600}); return file; };
    const read = (file: string) => JSON.parse(fs.readFileSync(file,"utf8")) as unknown;
    const first = save("state/coordinator-" + project + ".json",links);
    saveCoordinator(project,{...links,port:43211}); saveCoordinator(project,{...links,port:43212});
    expect([read(first + ".v1"),read(first)]).toEqual([links,{version:linksVersion,...links,port:43212}]);
    const old = {version:1,sessions:{a:{said:[{id:"1",text:"안녕",at:1,reach:"waiting"}],done:[]}}}, second = save("said/" + project + ".json",old), said = saidFile(project,failing);
    said.keep(said.read()); said.keep({});
    expect([read(second + ".v1"),read(second)]).toEqual([old,{version:2,sessions:{}}]);
    // Nothing is kept of a file that is in the new form already.
    const next = randomUUID(), fresh = saidFile(next,failing);
    fresh.keep({}); fresh.keep({});
    expect(fs.readdirSync(join(home,".ccc/server/said")).filter(name => name.startsWith(next))).toEqual([next + ".json"]);
});

it("removes files that were chosen and never sent, and no other one", async () => {
    const project = randomUUID(), day = 86400000, now = Date.now(), bytes = Buffer.from("x");
    const age = (own: string) => { const mark = join(attachmentFolder(project),own,".unsent"); if (fs.existsSync(mark)) fs.utimesSync(mark,new Date(now - 31 * day),new Date(now - 31 * day)); };
    const [forgotten,sent,marked,recent] = Array.from({length:4},() => keepFile(project,"a.png",bytes,true)), shown = keepFile(project,"a.png",bytes);
    const words = withFiles("봐 줘",[sent.path]);
    expect(await createHandover({resolve:failing})(project,{environment:"local"},words)).toBe(words);
    markSent(marked.path);
    for (const {own} of [forgotten,sent,marked,shown]) age(own);
    removeUnsent(now,failing);
    expect([forgotten,sent,marked,recent,shown].map(({path}) => fs.existsSync(path))).toEqual([false,true,true,true,true]);
    expect(fs.existsSync(dirname(forgotten.path))).toBe(false);
});

it("keeps a long log as the one before and begins a new one", () => {
    const file = join(home,"owner.log");
    turnLog(file);
    fs.writeFileSync(file,"short"); turnLog(file);
    expect(fs.readdirSync(home)).toContain("owner.log");
    for (const letter of ["a","b"]) { fs.writeFileSync(file,letter.repeat(1024 * 1024 + 1)); turnLog(file); }
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.readFileSync(file + ".old","utf8")[0]).toBe("b");
});
