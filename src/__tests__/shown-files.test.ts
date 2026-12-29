import { spawn as run } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dropFile, keepFile, keptFile } from "../talk/adapters/attachments.js";
import { NotShown, readShown, shownStore } from "../talk/adapters/shown.js";
import { createShown } from "../talk/application/shown.js";
import { withFiles } from "../talk/domain/files.js";
import { finder, type TalkEntry } from "../talk/domain/entry.js";
import { mayShow, pinsIn, withPins } from "../talk/domain/shown.js";
import { createHandover } from "../talk/presentation/attach.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** Pictures and files in both directions. Real files; a stand-in takes the place of Docker. */
const project = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
let home: string, folder: string, temporary: string;
const spawn = vi.fn();
vi.mock("../container-runtime.js",async original => ({...await original<object>(),bindNativeRuntimeInvocation:() => ({spawn})}));
beforeEach(() => {
    home = temporaryHome(); vi.stubEnv("HOME",home); vi.stubEnv("USERPROFILE",home); spawn.mockReset();
    [folder,temporary] = ["work","tmp"].map(name => join(home,name));
    for (const path of [join(folder,"web"),temporary,join(folder,".ssh")]) mkdirSync(path,{recursive:true});
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

const file = (path: string, words = "x") => { writeFileSync(path,words); return path; };
const read = (path: string, folders = [{root:folder,below:"web"}]) => readShown({folders},path,temporary).then(({name,bytes}) => name + ":" + bytes.toString());

it("takes a file from the folder of the session or from the temporary ones, and from nowhere else", async () => {
    file(join(folder,"web/a.png"),"A"); file(join(folder,"top.md"),"T"); file(join(temporary,"shot.png"),"S"); const outside = file(join(home,"private.txt"));
    expect(await read("a.png")).toBe("a.png:A");
    expect(await read("../top.md")).toBe("top.md:T");
    expect(await read(join(temporary,"shot.png"))).toBe("shot.png:S");
    for (const path of [outside,"../../private.txt","gone.png","."]) await expect(read(path)).rejects.toThrow(NotShown);
});

it("follows no link out of the folder", async () => {
    mkdirSync(join(home,"other")); file(join(home,"other/x.png"));
    symlinkSync(join(home,"other"),join(folder,"link"),"junction");
    await expect(read("../link/x.png")).rejects.toThrow("no such file");
});

it.skipIf(process.platform === "win32")("reads nothing outside of the folder while a program swaps a folder of it for a link", async () => {
    mkdirSync(join(home,"other")); file(join(home,"other/x.txt"),"OUTSIDE");
    mkdirSync(join(folder,"real")); file(join(folder,"real/x.txt"),"INSIDE");
    const swap = run(process.execPath,["-e",`const fs = require("node:fs"), [real,outside,name] = process.argv.slice(1);
        for (;;) { fs.renameSync(real,name); fs.renameSync(name,real); fs.symlinkSync(outside,name); fs.unlinkSync(name); }`,
    join(folder,"real"),join(home,"other"),join(folder,"swapped")]);
    try {
        const found = new Set<string>(), end = Date.now() + 5000, here = process.cwd();
        for (let last = Infinity; Date.now() < Math.min(end,last);) {
            const text = await read("../swapped/x.txt").catch(() => "");
            if (text && !found.has(text)) { found.add(text); last = Date.now() + 1000; }
        }
        expect([...found]).toEqual(["x.txt:INSIDE"]);
        expect(process.cwd()).toBe(here);
    } finally { swap.kill("SIGKILL"); }
});

it("shows nothing that can hold keys, wherever it lies", async () => {
    for (const name of [".env",".env.local","server.key","id_ed25519",".ssh/config",".git/config","credentials.json","sub/.aws/x"]) expect([name,mayShow(name)]).toEqual([name,false]);
    for (const name of ["a.png","docs/keyboard.md","environment.ts","monkey.txt"]) expect([name,mayShow(name)]).toEqual([name,true]);
    file(join(folder,".env"),"SECRET=1"); file(join(folder,".ssh/known"));
    await expect(read("../.env")).rejects.toThrow("sign-in data");
    await expect(read("../.ssh/known")).rejects.toThrow("sign-in data");
});

const container = {invocation:{},containerId:"c1",cwd:"/project/x"} as never;
/** One `docker exec` that ends with this. */
const answers = (code: number, output = Buffer.alloc(0)) => spawn.mockImplementationOnce(() => {
    const child = Object.assign(new EventEmitter(),{stdout:new PassThrough(),stdin:new PassThrough(),kill() { /* it ends by itself */ }});
    child.stdin.resume();
    child.stdout.end(output);
    child.stdout.on("end",() => child.emit("close",code)); child.stdout.on("newListener",() => undefined);
    if (!output.length) setTimeout(() => child.emit("close",code),5);
    return child;
});

it("reads the temporary files of a container inside of it, and never those of this computer", async () => {
    const here = file(join(temporary,"mine.png"));
    answers(0,Buffer.from("/tmp/shot.png\0PNG"));
    expect((await readShown({folders:[{root:folder}],container},"/tmp/shot.png",temporary)).bytes.toString()).toBe("PNG");
    // On Linux it lies in /tmp, and the container is asked for its own file of that name.
    if (here.startsWith("/tmp/")) answers(3);
    await expect(readShown({folders:[{root:folder}],container},here,temporary)).rejects.toThrow(NotShown);
    // A link there can lead to a file with keys.
    answers(0,Buffer.from("/tmp/.ssh/id_rsa\0KEY"));
    await expect(readShown({folders:[{root:folder}],container},"/tmp/innocent.png",temporary)).rejects.toThrow("sign-in data");
});

const projects = {resolve:() => ({checkout:{path:folder}})} as never;
it("brings the files of a message to where its agent works", async () => {
    const {path,own} = keepFile(project,"화면.png",Buffer.from("PNG")), found = vi.fn(async () => container), hand = createHandover(projects,undefined,found), words = withFiles("고쳐 줘",[path,"/etc/passwd"]);
    expect(await hand(project,{environment:"local"},words)).toBe(words);
    expect(found).not.toHaveBeenCalled();
    answers(0);
    expect(await hand(project,{environment:"docker",profile:"work"},words)).toBe(withFiles("고쳐 줘",[`/tmp/ccc-files/${own}/화면.png`,"/etc/passwd"]));
    expect(found).toHaveBeenCalledWith(folder,folder,"work");
    expect(spawn.mock.calls[0][0]).toEqual(expect.arrayContaining(["exec","-i","c1",own,"화면.png"]));
    answers(1);
    await expect(hand(project,{environment:"docker"},words)).rejects.toMatchObject({code:"attachment-undelivered"});
    expect(await hand(project,{environment:"docker"},"말뿐")).toBe("말뿐");
    // Then it is the same message for the page.
    const entry = {kind:"user",id:"1",at:1,text:withFiles("고쳐 줘",[`/tmp/ccc-files/${own}/화면.png`])} as TalkEntry;
    expect(finder([entry])(withFiles("고쳐 줘",[path]),1)).toBe(true);
    expect(finder([entry])("고쳐 줘",1)).toBe(false);
});

const talks = new Map<string,string>();
const start = () => { let n = 0; return createShown({store:shownStore,now:() => ++n,id:() => "id" + n,family:id => [id],conversation:id => talks.get(id),changed() { /* nobody looks */ },
    kept:(project,path) => { const f = keptFile(project,path); return f && {id:f.own,name:f.name,size:f.size}; },
    take:async (project,_,path) => { const {bytes,name} = await readShown({folders:[{root:folder}]},path,temporary), {own} = keepFile(project,name,bytes); return {id:own,name,size:bytes.length}; },drop:(project,file) => { dropFile(project,file.id); }}); };

it("keeps what a session showed, also when its folder and the session are gone", async () => {
    const shown = start(), source = file(join(folder,"a.png"),"A"); talks.clear(); talks.set("s1","talk");
    await shown.show(project,"s1",["a.png"],"고친 화면","r1"); await shown.show(project,"s1",["a.png"],"고친 화면","r1");
    rmSync(source); talks.set("s2","talk");
    const [one,...more] = start().of(project,{session:"s2",conversation:"talk"});
    expect(more).toEqual([]);
    expect(one).toMatchObject({caption:"고친 화면",files:[{name:"a.png",size:1}]});
    expect(readFileSync(keptFile(project,"/shown/" + one.files[0].id + "/a.png")!.path,"utf8")).toBe("A");
    expect(shown.of(project,{session:"other",conversation:"other"})).toEqual([]);
});

it("shows a picture of a thread in the main conversation as the thread's, with the same comments", async () => {
    const shown = start(); file(join(folder,"a.png")); talks.clear(); talks.set("thread","talk");
    const {files:[first]} = await shown.show(project,"thread",["a.png"],undefined), [path] = shown.since(project,"thread",0).map(f => keptFile(project,f.id + "/" + f.name)!.path);
    await shown.show(project,"main",[path],undefined);
    shown.mark(project,first.id,[{x:28,y:44,text:"여기 간격"}]);
    expect(shown.of(project,{session:"main"})).toMatchObject([{by:"talk",files:[{id:first.id,pins:[{x:28,y:44,text:"여기 간격"}]}]}]);
    expect(shown.of(project,{session:"thread"})[0]).not.toHaveProperty("by");
});

it("tells an agent the places in words and finds them there again", () => {
    const pins = [{x:28.2,y:44,text:"간격을\n줄여 줘"},{x:0,y:100,text:"[여기]도"}], said = withPins(pins,"/shown/a/b.png","/shown/c/b (표시).png");
    expect(said).toContain("1. [28%, 44%] 간격을 줄여 줘");
    expect(pinsIn(said)).toEqual({picture:"/shown/a/b.png",pins:[{x:28,y:44,text:"간격을 줄여 줘"},{x:0,y:100,text:"[여기]도"}]});
    expect(pinsIn(withFiles("그냥 말",["/shown/a/b.png"]))).toBeUndefined();
});

it("bumps shown.version monotonically past the 100-pin and kept-entry caps and across worktree family (Step 4 A#6)", async () => {
    const familyProject = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    let n = 0;
    const shown = createShown({
        store:shownStore,now:() => ++n,id:() => "id" + n,
        family:id => id === project ? [project,familyProject] : [id],
        conversation:() => undefined,changed() {},
        kept:(p,path) => { const f = keptFile(p,path); return f && {id:f.own,name:f.name,size:f.size}; },
        take:async (p,_,path) => { const {bytes,name} = await readShown({folders:[{root:folder}]},path,temporary), {own} = keepFile(p,name,bytes); return {id:own,name,size:bytes.length}; },
        drop:(p,f) => { dropFile(p,f.id); },
    });
    file(join(folder,"a.png"),"A");
    const first = await shown.show(project,"s1",["a.png"],undefined);
    const v1 = shown.version(project);
    expect(v1).toBeGreaterThan(0);
    // Add 100 pins to hit the 100-pin cap on the file, then add pin #101 -> version MUST still advance!
    const hundred = Array.from({length:100},(_,i) => ({x:1,y:2,text:"p" + i}));
    shown.mark(project,first.files[0].id,hundred);
    const vAtCap = shown.version(project);
    expect(vAtCap).toBeGreaterThan(v1);
    shown.mark(project,first.files[0].id,[{x:3,y:4,text:"p101"}]);
    const vPastCap = shown.version(project);
    expect(vPastCap).toBeGreaterThan(vAtCap);
    expect(shown.of(project,{session:"s1"})[0].files[0].pins?.at(-1)?.text).toBe("p101");
    // Also verify family project version bumps when mark() propagates to a worktree sibling containing the same shown file id.
    const famBefore = shown.version(familyProject);
    const copy = await shown.show(familyProject,"s2",["a.png"],undefined);
    shownStore(familyProject).update(s => { s.shown[0].files[0].id = first.files[0].id; });
    const famAfterShow = shown.version(familyProject);
    expect(famAfterShow).toBeGreaterThan(famBefore);
    expect(copy.files).toHaveLength(1);
    shown.mark(project,first.files[0].id,[{x:5,y:6,text:"p102"}]);
    expect(shown.version(familyProject)).toBeGreaterThan(famAfterShow);
    // Also verify version advances when shown entries are at the 2000 kept-entry cap (length stays 2000).
    shownStore(project).update(s => {
        while (s.shown.length < 2000) s.shown.push({id:"seed-" + s.shown.length,at:1,session:"s1",files:[]});
    });
    const vBeforeKeptCap = shown.version(project);
    await shown.show(project,"s1",["a.png"],"cap");
    expect(shown.version(project)).toBeGreaterThan(vBeforeKeptCap);
});
