import { ChildProcess, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
// eslint-disable-next-line n/no-unsupported-features/node-builtins -- as in the reader
import { zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claudeLink, codexLink, containerHooks } from "../agent/adapters/claude-link.js";
import { pastConversations } from "../agent/adapters/past.js";
import { rowsOf } from "../agent/adapters/past-database.js";
import { maybeAttachCodexClipboardImage } from "../codex-clipboard-image.js";
import { codexConfigDirectoryAclScript, codexConfigFileAclScript } from "../codex-config-acl.js";
import { profileClaudeDir, profileCodexDir } from "../home-layout.js";
import { maybeUnfinished } from "../inbox/adapters/conflicts.js";
import { placeSkills, removeSkills, type CliPlace } from "../plugin/adapters/skill-copies.js";
import type { Plugin } from "../plugin/domain/index.js";
import { createFileFeature } from "../files/presentation/feature.js";
import { nativeProjects } from "../project/composition/native.js";
import { createTalkFeature } from "../talk/presentation/feature.js";
import { nativeFolders } from "../project/adapters/folders.js";
import { seenFrom } from "../talk/adapters/seen-from.js";
import { talkFiles } from "../talk/adapters/files.js";
import { keptTalks } from "../talk/adapters/kept.js";
import { readShown } from "../talk/adapters/shown.js";
import { createShown } from "../talk/application/shown.js";
import { codexLine } from "../talk/domain/codex.js";
import { plainName } from "../talk/domain/files.js";
import { taskImages } from "../task/adapters/images.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

const exchange = vi.hoisted(() => ({fault:undefined as Error | undefined,locked:undefined as Error | undefined}));
vi.mock("@ccc/safe-files",async original => {
    const actual = await original<typeof import("@ccc/safe-files")>();
    return {...actual,readIn:(...all: Parameters<typeof actual.readIn>) => { if (exchange.locked) throw exchange.locked; return actual.readIn(...all); },
        exchangeIn:(...all: Parameters<typeof actual.exchangeIn>) => { if (exchange.fault) throw exchange.fault; actual.exchangeIn(...all); }};
});

/** What a container can leave in the folders that CCC reads and writes, against each part of CCC that does so. */
const windows = process.platform === "win32", project = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
let home: string, outside: string;
beforeEach(() => {
    home = temporaryHome();
    for (const name of ["HOME","USERPROFILE"]) vi.stubEnv(name,home);
    for (const name of ["CLAUDE_CONFIG_DIR","CODEX_HOME","CCC_PROFILE"]) vi.stubEnv(name,"");
    outside = join(home,"outside"); mkdirSync(outside);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });
const put = (path: string, words: string | Buffer = "x") => { mkdirSync(dirname(path),{recursive:true}); writeFileSync(path,words); return path; };
const pipe = (path: string) => { mkdirSync(dirname(path),{recursive:true}); execFileSync("mkfifo",[path]); return path; };
const link = (to: string, path: string) => { mkdirSync(dirname(path),{recursive:true}); symlinkSync(to,path,"junction"); };
const lines = (...all: unknown[]) => all.map(l => JSON.stringify(l)).join("\n") + "\n";

describe("the look for an unfinished merge", () => {
    it.skipIf(windows)("does not wait for a pipe in the place of .git",{timeout:5000}, () => {
        pipe(join(home,"repo/.git"));
        expect(maybeUnfinished(join(home,"repo"))).toBe(true);
    });
});

describe("the files of CCC in a profile", () => {
    const places = [["ccc-link in Claude",() => profileClaudeDir(),() => claudeLink("default")],["ccc-link in Codex",() => profileCodexDir(),() => codexLink("default")],
        ["the hooks",() => profileClaudeDir(),() => containerHooks("claude","default")]] as const;
    it.each(places)("are not written through a link: %s",(_name,folder,place) => {
        link(outside,join(folder(),"ccc-link"));
        expect(place).toThrow("link");
        expect(readdirSync(outside)).toEqual([]);
    });
    it.skipIf(windows)("replace a pipe",{timeout:5000}, () => {
        const path = join(profileCodexDir(),codexLink("default").slice("/home/ccc/.codex/".length)), before = readFileSync(path);
        rmSync(path); pipe(path);
        codexLink("default");
        expect(readFileSync(path)).toEqual(before);
    });
});

describe("skills of a plugin", () => {
    const revision = "ab".repeat(32), plugin = {name:"tools",version:"1.0.0",description:"d",skills:["one"]} as unknown as Plugin;
    const files = [{path:"skills/one/SKILL.md",bytes:Buffer.from("---\nname: one\ndescription: d\n---\nwords")}];
    const claude: CliPlace = {provider:"claude",environment:"docker",profile:"default"}, codex: CliPlace = {provider:"codex",environment:"docker",profile:"default"};
    const listed = (folder: string) => readdirSync(folder,{recursive:true,withFileTypes:true}).filter(e => e.isFile()).map(e => join(e.parentPath,e.name));
    it.each([["claude",claude],["codex",codex]])("are neither written nor deleted through a link of a container: %s", async (_name,place) => {
        const folder = place.provider === "claude" ? profileClaudeDir() : profileCodexDir(), first = place.provider === "claude" ? "ccc-plugins" : "plugins";
        link(outside,join(folder,first));
        await expect(placeSkills(place,plugin,revision,files)).rejects.toThrow("link");
        expect(readdirSync(outside)).toEqual([]);
        const own = put(join(outside,...(place.provider === "claude" ? ["tools",revision.slice(0,16)] : ["cache","ccc-" + revision.slice(0,16),"tools",revision.slice(0,16)]),"own"));
        await removeSkills("tools",[revision],["default"]);
        expect(existsSync(own)).toBe(true);
    });
    it.each([["claude",claude],["codex",codex]])("are written again when a container changed them, and go with the plugin: %s", async (_name,place) => {
        const folder = place.provider === "claude" ? profileClaudeDir() : profileCodexDir(), argument = await placeSkills(place,plugin,revision,files);
        const all = listed(folder), before = all.map(f => readFileSync(f,"utf8")), skill = all.find(f => f.endsWith("SKILL.md"))!;
        appendFileSync(skill,"more"); put(join(dirname(skill),"extra"));
        if (!windows) pipe(join(dirname(skill),"pipe"));
        expect(await placeSkills(place,plugin,revision,files)).toBe(argument);
        expect(listed(folder)).toEqual(all);
        expect(all.map(f => readFileSync(f,"utf8"))).toEqual(before);
        await removeSkills("tools",[revision],["default"]);
        expect(listed(folder)).toEqual([]);
    });
    it("stay where the user keeps the plugins of Codex on this computer", async () => {
        link(outside,join(home,".codex"));
        await placeSkills({provider:"codex",environment:"local",profile:""},plugin,revision,files);
        expect(listed(outside).some(f => f.endsWith("SKILL.md"))).toBe(true);
        await removeSkills("tools",[revision],[]);
        expect(listed(outside)).toEqual([]);
    });
});

describe("pictures", () => {
    const png = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.alloc(20)]);
    it("of a task come only from the folder, and only from ordinary files",{timeout:5000}, () => {
        const folder = join(home,"work");
        put(join(folder,"a.png"),png); put(join(outside,"b.png"),png); link(outside,join(folder,"linked"));
        expect(taskImages.copy(project,[{root:folder}],"a.png")).toMatch(/\.png$/);
        expect(() => taskImages.copy(project,[{root:folder}],"linked/b.png")).toThrow("no such file");
        truncateSync(put(join(folder,"huge.png"),png),windows ? 2 ** 31 : 2 ** 40); // Windows sets the space aside at once
        expect(() => taskImages.copy(project,[{root:folder}],"huge.png")).toThrow("at most");
        if (windows) return;
        pipe(join(folder,"pipe.png"));
        expect(() => taskImages.copy(project,[{root:folder}],"pipe.png")).toThrow("no file");
    });
    const attach = (root: string) => maybeAttachCodexClipboardImage(root,["codex"],{enabled:true,clipboardUrl:"http://127.0.0.1:1",clipboardToken:"t",timestamp:5,readImage:() => Promise.resolve(png)});
    it.each([".omx",".omx/clipboard-images"])("of the clipboard are not written through a link at %s, and Codex starts without one", async at => {
        const root = join(home,"work"), said = vi.spyOn(console,"error").mockImplementation(() => undefined);
        mkdirSync(root); link(outside,join(root,at));
        expect(await attach(root)).toEqual({args:["codex"]});
        expect(readdirSync(outside)).toEqual([]);
        expect(said).toHaveBeenCalledOnce();
    });
});

describe("a file that a session shows", () => {
    it("may lie in a session folder below one that holds sign-in data, and is named by its full path", async () => {
        const folder = join(home,".ccc/sessions/2026-12-01"), read = (file: string) => readShown({folders:[{root:folder}]},file,join(home,"tmp"));
        const own = put(join(folder,"shot.png"),"S");
        expect(String((await read(own)).bytes)).toBe("S");
        for (const secret of [join(folder,".env"),join(folder,".aws/x"),join(home,".ccc/config.json")]) await expect(read(put(secret))).rejects.toThrow("sign-in data");
    });
    it.skipIf(windows)("is not a pipe",{timeout:5000}, async () => {
        pipe(join(home,"work/pipe"));
        await expect(readShown({folders:[{root:join(home,"work")}]},"pipe",home)).rejects.toThrow("no file");
    });
    it("leaves no copy behind if another one of the same call fails", async () => {
        const drop = vi.fn(), one = {id:"f1",name:"a",size:1}, had = {id:"f0",name:"b",size:1}, state = {shown:[],pins:{}};
        const shown = createShown({store:() => ({read:() => state,update:change => change(state)}),kept:(_,path) => path === "had" ? had : undefined,drop,conversation:() => undefined,family:p => [p],changed:vi.fn(),now:() => 1,id:() => "s1",
            take:(_p,_s,path) => path === "bad" ? Promise.reject(new Error("no")) : Promise.resolve(one)});
        await expect(shown.show(project,"s",["a","had","bad"],undefined)).rejects.toThrow("no");
        expect(drop.mock.calls).toEqual([[project,one]]);
        await shown.show(project,"s",["a"],undefined);
        expect(drop).toHaveBeenCalledOnce();
    });
});

const at = "2026-12-01T00:00:00.000Z";
const said = (role: "user" | "assistant", text: string) => ({timestamp:at,type:"response_item",payload:{type:"message",role,content:[{type:role === "user" ? "input_text" : "output_text",text}]}});
const rollout = (id: string, where = "sessions/2026/12/01") => where + "/rollout-2026-12-01T00-00-00-" + id + ".jsonl";
const texts = (found: {entries: object[]} | undefined) => found?.entries.map(e => "text" in e ? e.text : "");

describe("a conversation in a profile", () => {
    const place = (runtime: "claude" | "codex", environment = "docker") => ({runtime,environment,profile:"default"});
    const claudeWords = (id: string) => lines({type:"user",uuid:id,timestamp:at,message:{role:"user",content:"고쳐 줘"}});
    it("is read when it lies there, and not behind a link", async () => {
        const [a,b] = [randomUUID(),randomUUID()], folder = profileClaudeDir();
        put(join(folder,"projects/x",a + ".jsonl"),claudeWords(a));
        expect(texts(await talkFiles().read(place("claude"),a))).toEqual(["고쳐 줘"]);
        put(join(outside,b + ".jsonl"),claudeWords(b)); link(outside,join(folder,"projects/y"));
        await expect(talkFiles().read(place("claude"),b)).rejects.toMatchObject({code:"not-readable"});
        expect(await keptTalks().read({...place("claude"),environment:"docker"},b)).toBeUndefined();
    });
    it("of this computer may lie where the links of the user lead", async () => {
        const id = randomUUID();
        put(join(outside,id + ".jsonl"),claudeWords(id)); link(outside,join(home,".claude/projects/y"));
        expect(texts(await talkFiles().read(place("claude","local"),id))).toEqual(["고쳐 줘"]);
        expect(texts(await keptTalks().read(place("claude","local"),id))).toEqual(["고쳐 줘"]);
    });
    it.each(["moved","deleted"])("of Codex that was %s meanwhile is found or simply gone", async what => {
        const id = randomUUID(), folder = join(home,".codex"), files = talkFiles(), kept = keptTalks(), path = put(join(folder,rollout(id)),lines(said("user","하나")));
        expect(texts(await files.read(place("codex","local"),id))).toEqual(["하나"]);
        expect(texts(await kept.read(place("codex","local"),id))).toEqual(["하나"]);
        if (what === "moved") { mkdirSync(join(folder,"archived_sessions")); renameSync(path,join(folder,rollout(id,"archived_sessions"))); } else rmSync(path);
        const wanted = what === "moved" ? ["하나"] : undefined;
        expect(texts(await files.read(place("codex","local"),id))).toEqual(wanted);
        expect(texts(await kept.read(place("codex","local"),id))).toEqual(wanted);
    });
    it("of Codex is shown when Codex compresses it, and goes on when Codex unpacks it", async () => {
        const id = randomUUID(), folder = join(home,".codex"), files = talkFiles(), path = put(join(folder,rollout(id)),lines(said("user","하나"),said("assistant","둘")));
        const read = async () => texts(await files.read(place("codex","local"),id));
        expect(await read()).toEqual(["하나","둘"]);
        const packed = put(path + ".zst",zstdCompressSync(readFileSync(path))); rmSync(path);
        expect([await read(),await read(),texts(await talkFiles().read(place("codex","local"),id))]).toEqual([["하나","둘"],["하나","둘"],["하나","둘"]]);
        expect((await files.read(place("codex","local"),id))?.version).toBe((await files.read(place("codex","local"),id))?.version);
        put(path,lines(said("user","하나"),said("assistant","둘"),said("user","셋"))); rmSync(packed);
        expect(await read()).toEqual(["하나","둘","셋"]);
    });
    it("of Codex goes on in further files, also in one that begins while somebody looks", async () => {
        vi.useFakeTimers({toFake:["Date"]});
        const id = randomUUID(), folder = join(home,".codex"), files = talkFiles(), name = (time: string) => "sessions/2026/12/02/rollout-2026-12-02T" + time + "-" + id + "_" + randomUUID() + ".jsonl";
        const first = put(join(folder,rollout(id)),lines(said("user","하나")).trimEnd()), read = async () => files.read(place("codex","local"),id);
        try {
            // Its last line has no end yet, so it may be half of one. That another file follows ends it.
            expect(texts(await read())).toEqual([]);
            vi.setSystemTime(Date.now() + 6000);
            const second = put(join(folder,name("01-00-00")),lines(said("assistant","둘"),said("user","셋")));
            expect(texts(await read())).toEqual(["하나","둘","셋"]);
            // Codex compresses the one that it does not go on with.
            put(first + ".zst",zstdCompressSync(readFileSync(first))); rmSync(first);
            writeFileSync(second,readFileSync(second,"utf8") + lines(said("assistant","넷")));
            vi.setSystemTime(Date.now() + 6000);
            const now = await read(); expect(texts(now)).toEqual(["하나","둘","셋","넷"]); expect(new Set(now!.entries.map(e => e.id)).size).toBe(4);
            expect(texts(await talkFiles().read(place("codex","local"),id))).toEqual(["하나","둘","셋","넷"]);
            // Of a long one the end is read, across the files.
            const long = lines(...Array.from({length:300},() => said("assistant","가".repeat(12000)))), third = put(join(folder,name("02-00-00")),long);
            vi.setSystemTime(Date.now() + 6000);
            const end = await read(), again = await talkFiles().read(place("codex","local"),id);
            expect([end!.more,again!.more,again!.entries.length < 300]).toEqual([true,true,true]); expect(end!.entries.at(-1)!.kind).toBe("answer");
            put(join(folder,name("03-00-00")),lines(said("user","끝"))); vi.setSystemTime(Date.now() + 6000);
            expect(texts(await read())?.at(-1)).toBe("끝"); expect(texts(await talkFiles().read(place("codex","local"),id))!.length).toBeGreaterThan(100);
            rmSync(third);
        } finally { vi.useRealTimers(); }
    });
    it("of Codex that is damaged shows what can be read, and is not unpacked again each time", async () => {
        const id = randomUUID(), whole = zstdCompressSync(Buffer.from(lines(said("user","하나"),...Array.from({length:3000},() => said("assistant",randomUUID().repeat(5)))))), files = talkFiles();
        put(join(home,".codex",rollout(id) + ".zst"),whole.subarray(0,whole.length / 2));
        const first = await files.read(place("codex","local"),id);
        expect(first?.missed).toBeGreaterThan(0);
        expect(first?.entries.length).toBeGreaterThan(0);
        expect((await files.read(place("codex","local"),id))?.version).toBe(first?.version);
    });
    it("of Codex is found that began after the last look at the folder", async () => {
        const [a,b] = [randomUUID(),randomUUID()], folder = join(home,".codex"), kept = keptTalks();
        put(join(folder,rollout(a)),lines(said("user","하나")));
        expect(texts(await kept.read(place("codex","local"),a))).toEqual(["하나"]);
        put(join(folder,rollout(b)),lines(said("user","둘")));
        expect(texts(await kept.read(place("codex","local"),b))).toEqual(["둘"]);
    });
    it("is listed without what lies behind a link or is no file, and the list says that something is missing",{timeout:10_000}, async () => {
        const words = (id: string) => lines({type:"user",sessionId:id,cwd:"/project/x",entrypoint:"cli",isSidechain:false,message:{role:"user",content:"일 " + id}}), [a,b,c] = [randomUUID(),randomUUID(),randomUUID()], left = vi.fn();
        const folder = profileClaudeDir();
        put(join(folder,"projects/x",a + ".jsonl"),words(a));
        const all = pastConversations(left);
        expect((await all.claude(folder,true)).map(k => k.id)).toEqual([a]);
        expect(left).not.toHaveBeenCalled();
        put(join(outside,b + ".jsonl"),words(b)); link(outside,join(folder,"projects/y"));
        if (!windows) pipe(join(folder,"projects/x",c + ".jsonl"));
        expect((await all.claude(folder,true)).map(k => k.id)).toEqual([a]);
        expect(left).toHaveBeenCalled();
    });
});

describe("a database of another tool", () => {
    const wanted = [{table:"t",must:true as const,columns:{id:"id"},where:{}}];
    const make = (path: string, sql: string) => { const db = new DatabaseSync(path); db.exec(sql); db.close(); return path; };
    it("gives the rows of a table, also while its tool has it open", async () => {
        const path = join(home,"a.db"), db = new DatabaseSync(path);
        db.exec("pragma journal_mode = wal; create table t (id text); insert into t values ('one')");
        expect(await rowsOf(path,wanted,home)).toEqual([{id:"one",table:"t"}]);
        db.close();
        expect(await rowsOf(join(home,"none.db"),wanted,home)).toEqual([]);
    });
    it("cannot keep CCC busy: a view is no table", async () => {
        const endless = "with recursive n(id) as (select 1 union all select id + 1 from n) select id from n";
        await expect(rowsOf(make(join(home,"view.db"),"create view t as " + endless),wanted,home)).rejects.toThrow("No table t");
    });
    it.skipIf(windows)("ends by itself while SQLite waits, even if nobody ends it",{timeout:10_000}, async () => {
        const path = make(join(home,"slow.db"),"create table t (id text)");
        pipe(path + "-journal");
        const started = Date.now();
        await expect(rowsOf(path,wanted,home,300)).rejects.toThrow("in time");
        expect(Date.now() - started).toBeLessThan(1000);
        const kill = vi.spyOn(ChildProcess.prototype,"kill").mockReturnValue(true);
        await expect(rowsOf(path,wanted,home,300)).rejects.toThrow("in time");
        expect(kill).toHaveBeenCalled();
        expect(Date.now() - started).toBeGreaterThan(1300);
    });
    it("is not read behind a link or from a pipe",{timeout:5000}, async () => {
        make(join(outside,"a.db"),"create table t (id text)"); mkdirSync(join(home,"in")); link(outside,join(home,"in/linked"));
        await expect(rowsOf(join(home,"in/linked/a.db"),wanted,join(home,"in"))).rejects.toThrow("outside");
        if (!windows) await expect(rowsOf(pipe(join(home,"in/pipe.db")),wanted,join(home,"in"))).rejects.toThrow("no ordinary file");
    });
});

it("runs no module of the project when it repairs the rights of the settings of Codex", () => {
    for (const script of [codexConfigFileAclScript("1000"),codexConfigDirectoryAclScript("1000")]) expect(script).toContain("/usr/bin/python3 -I - 1000 ");
});

it("tells what Codex adds itself from what the user writes about it", () => {
    const user = (...parts: string[]) => codexLine({timestamp:at,type:"response_item",payload:{type:"message",role:"user",content:parts.map(text => ({type:"input_text",text}))}},1).map(t => "text" in t ? t.text : t);
    for (const own of ["<environment_context>\n  <cwd>/x</cwd>\n</environment_context>","# AGENTS.md instructions for /x\n\n<INSTRUCTIONS>\na\n</INSTRUCTIONS>","<skill>\n<name>a</name>\n</skill>","<user_action>\n  <context>User initiated a review task.</context>\n  <action>review</action>\n</user_action>\n"]) expect(user(own)).toEqual([]);
    for (const mine of ["<div>이거 왜 깨져?</div>","<skill> 태그가 뭐야?","# AGENTS.md instructions 가 뭐야?","<Button> 고쳐 줘","<user_action> 태그가 뭐야?"]) expect(user(mine)).toEqual([mine]);
    expect(user("<image name=[Image #1]>","</image>","이 화면 고쳐 줘")).toEqual(["이 화면 고쳐 줘"]);
});

it("cuts the name of a file between letters, not within one", () => {
    const name = plainName("😀".repeat(200) + ".png");
    expect(Buffer.from(name).toString()).toBe(name);
    expect(plainName("a\ud83d.png")).toBe("a_.png");
    const long = plainName("😀".repeat(60) + "." + "가".repeat(11));
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(255);
    expect([long.endsWith("." + "가".repeat(11)),plainName(long)]).toEqual([true,long]);
});

it("names the files of a project as the folder of the session sees them", () => {
    expect(seenFrom("/p","/p",["a","b/c"])).toEqual(["a","b/c"]);
    expect(seenFrom("/p","/p/web/app",["web/app/a.ts","web/b.ts","web/app2/c","app/d","web/app"])).toEqual(["a.ts","../b.ts","../app2/c","../../app/d","../app"]);
});

it("proposes files after an @ as the folder of the session sees them", async () => {
    const root = join(home,"work"), folder = "web/app";
    put(join(root,"web/app/near.ts")); put(join(root,"web/near-by.ts"));
    const projects = nativeProjects(), {project:found,checkout} = projects.open(root), session = randomUUID();
    const sessions = {list:() => Promise.resolve({sessions:[{id:session,source:"ccc",refs:{cwdRef:checkout.id,folder}}]})};
    const {actions} = createTalkFeature({projects,sessions,services:{},events:{publish:vi.fn()}} as never);
    expect(await actions!.talkFind.run({project:found.id,session,query:"near"} as never)).toEqual({files:["near.ts","../near-by.ts"]});
});

it("says that another program has a file open when Windows does not let it be replaced", async () => {
    const root = join(home,"work"), path = put(join(root,"a.txt"),"old");
    const projects = nativeProjects(), {project:found,checkout} = projects.open(root), {actions} = createFileFeature({projects} as never);
    const at = {project:found.id,checkout:checkout.id,path:"a.txt"}, {revision} = await actions!.fileRead.run(at as never) as {revision: string};
    vi.spyOn(process,"platform","get").mockReturnValue("win32");
    for (const code of ["EPERM","EACCES","EBUSY"]) {
        exchange.fault = Object.assign(new Error(code),{code,syscall:"rename"});
        try { await expect((async () => actions!.fileWrite.run({...at,text:"new",revision} as never))()).rejects.toMatchObject({code:"busy"}); }
        finally { exchange.fault = undefined; }
    }
    expect(readFileSync(path,"utf8")).toBe("old");
});

it("says that another program has a file open, not that a permission is missing, when Windows lets nobody read it", async () => {
    const root = join(home,"work"); put(join(root,"a.txt"),"old");
    const projects = nativeProjects(), {project:found,checkout} = projects.open(root), {actions} = createFileFeature({projects} as never);
    const at = {project:found.id,checkout:checkout.id,path:"a.txt"}, {revision} = await actions!.fileRead.run(at as never) as {revision: string};
    exchange.locked = Object.assign(new Error("EBUSY"),{code:"EBUSY",syscall:"open"});
    try {
        const refused = {code:"files-open"};
        await expect((async () => actions!.fileRead.run(at as never))()).rejects.toMatchObject(refused);
        await expect((async () => actions!.fileWrite.run({...at,text:"new",revision} as never))()).rejects.toMatchObject(refused);
    } finally { exchange.locked = undefined; }
});

// macOS counts letters, Linux counts bytes.
it.skipIf(windows)("says that the name of a new project is too long", () => {
    expect(() => nativeFolders.named("가".repeat(process.platform === "darwin" ? 300 : 100))).toThrow(expect.objectContaining({code:"name-invalid"}));
});
