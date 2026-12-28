// What a container gets of the folders of Gemini, Antigravity, OpenCode and Codex in the home of the user. Real files, no container.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, truncateSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetSharedTools, forgetToolFolders, noteEarlierContainers, noteSharedTools, sharedTools, toolBind } from "../credentials/adapters/tool-folders.js";
import { ownToolFolder } from "../home-layout.js";
import { getAllCredentialMounts } from "../tool-registry.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

vi.mock("node:child_process",async original => { const real = await original<typeof import("node:child_process")>(); return {...real,spawnSync:vi.fn(real.spawnSync)}; });

let home: string;
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); vi.stubEnv("USERPROFILE",home); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });
const at = (path: string) => join(home,path), text = (path: string) => readFileSync(path,"utf8");
const put = (path: string, content: string) => { mkdirSync(dirname(at(path)),{recursive:true}); writeFileSync(at(path),content); };
const start = (hostDir: string, profile?: string, isShared?: () => boolean) => { mkdirSync(at(hostDir),{recursive:true}); return toolBind({hostDir,containerDir:"/home/ccc/" + hostDir},at(hostDir),profile,isShared); };
const own = (hostDir: string, ...rest: string[]) => join(ownToolFolder(hostDir),...rest);

it("gives a container one folder per tool, whatever this computer has, and no login of it", () => {
    vi.spyOn(console,"error").mockImplementation(() => undefined);
    const folders = [".gemini",".local/share/opencode",".config/opencode",".agents",".omx"];
    const mounted = () => folders.map(folder => start(folder)), always = folders.map(folder => ({hostPath:own(folder),containerPath:"/home/ccc/" + folder,shared:at(folder)}));
    expect(mounted()).toEqual(always);
    const logins = [".gemini/oauth_creds.json",".gemini/google_accounts.json",".gemini/mcp-oauth-tokens.json",".gemini/antigravity-cli/antigravity-oauth-token",".local/share/opencode/auth.json",".local/share/opencode/opencode.db"];
    for (const login of logins) put(login,"stand-in");
    put(".gemini/settings.json","{\"mine\":1}"); put(".config/opencode/opencode.json","{}"); put(".config/opencode/node_modules/x/index.js","x");
    expect(mounted()).toEqual(always);
    for (const login of logins) expect(existsSync(join(ownToolFolder(""),login)),login).toBe(false);
    expect([text(own(".gemini","settings.json")),text(own(".config/opencode","opencode.json"))]).toEqual(["{\"mine\":1}","{}"]);
    expect(existsSync(own(".config/opencode","node_modules"))).toBe(false);
    // Signed in inside, and signed out or in again on this computer.
    writeFileSync(own(".gemini","oauth_creds.json"),"inside"); unlinkSync(at(logins[0])); rmSync(at(".gemini/tmp"),{recursive:true,force:true});
    expect(mounted()).toEqual(always);
    expect(text(own(".gemini","oauth_creds.json"))).toBe("inside");
});

it("puts no folder of a tool inside of another one", () => {
    const places = [...new Set(getAllCredentialMounts().map(mount => mount.containerDir))];
    expect(places.length).toBeGreaterThan(5);
    // Claude's folder for the connection to an editor has always been one.
    expect(places.filter(inner => places.some(outer => inner.startsWith(outer + "/")))).toEqual(["/home/ccc/.claude/ide"]);
});

it("copies the conversations of Gemini and Antigravity once, so that those of containers go on there", () => {
    const talks = [".gemini/tmp/one/chats/session-1.json",".gemini/antigravity-cli/conversations/a.pb",".gemini/antigravity-cli/brain/a/x"];
    for (const file of talks) put(file,"before");
    put(".gemini/tmp/bin/rg","program");
    start(".gemini");
    const inside = (file: string) => join(ownToolFolder(""),file);
    for (const file of talks) expect(text(inside(file)),file).toBe("before");
    expect(existsSync(own(".gemini","tmp/bin"))).toBe(false);
    unlinkSync(inside(talks[0])); writeFileSync(inside(talks[1]),"went on");
    put(talks[1],"other"); put(".gemini/tmp/two/chats/session-2.json","later");
    start(".gemini");
    expect([existsSync(inside(talks[0])),text(inside(talks[1])),existsSync(own(".gemini","tmp/two"))]).toEqual([false,"went on",false]);
});

it("takes away a folder that is gone on this computer, unless a container has something in it", () => {
    put(".agents/skills/a/SKILL.md","a"); put(".agents/skills/b/SKILL.md","b");
    start(".agents");
    writeFileSync(own(".agents","skills/b/mine"),"inside");
    rmSync(at(".agents/skills"),{recursive:true});
    start(".agents");
    expect([existsSync(own(".agents","skills/a")),existsSync(own(".agents","skills/b/SKILL.md")),text(own(".agents","skills/b/mine"))]).toEqual([false,false,"inside"]);
});

it("brings later changes of this computer, keeps what a container changed otherwise, and never writes back", () => {
    put(".config/opencode/opencode.json","1"); put(".config/opencode/agents/a.md","a");
    start(".config/opencode");
    writeFileSync(own(".config/opencode","opencode.json"),"by the container"); writeFileSync(own(".config/opencode","new.json"),"new");
    start(".config/opencode");
    expect(text(own(".config/opencode","opencode.json"))).toBe("by the container");
    put(".config/opencode/opencode.json","22"); unlinkSync(at(".config/opencode/agents/a.md"));
    start(".config/opencode");
    expect(text(own(".config/opencode","opencode.json"))).toBe("22");
    expect(existsSync(own(".config/opencode","agents/a.md"))).toBe(false);
    expect(text(own(".config/opencode","new.json"))).toBe("new");
    expect(existsSync(at(".config/opencode/new.json"))).toBe(false);
    // Each profile has its own, and it goes with the profile.
    start(".config/opencode","work");
    expect(existsSync(join(ownToolFolder(".config/opencode","work"),"new.json"))).toBe(false);
    forgetToolFolders("work");
    expect(existsSync(ownToolFolder(".config/opencode","work"))).toBe(false);
});

it("copies no login and no link that leads away, and writes through none that a container made", () => {
    vi.spyOn(console,"error").mockImplementation(() => undefined);
    put("secret","secret"); put(".gemini/gemini-credentials.json","login"); put(".gemini/settings.json","1"); put(".gemini/skills/a/auth.md","kept");
    symlinkSync(at("secret"),at(".gemini/away")); symlinkSync("../../.agents/skills/b",at(".gemini/skills/b"));
    start(".gemini");
    expect(existsSync(own(".gemini","gemini-credentials.json"))).toBe(false);
    expect(lstatSync(own(".gemini","away"),{throwIfNoEntry:false})).toBeUndefined();
    expect(text(own(".gemini","skills/a/auth.md"))).toBe("kept");
    expect(readlinkSync(own(".gemini","skills/b")).replaceAll("\\","/")).toBe("../../.agents/skills/b");
    rmSync(own(".gemini","skills"),{recursive:true}); symlinkSync(home,own(".gemini","skills"));
    unlinkSync(own(".gemini","settings.json")); symlinkSync(at("secret"),own(".gemini","settings.json"));
    put(".gemini/settings.json","22"); put(".gemini/skills/a/auth.md","changed");
    start(".gemini");
    expect(text(at("secret"))).toBe("secret");
    expect(existsSync(at("a"))).toBe(false);
    expect([text(own(".gemini","settings.json")),text(own(".gemini","skills/a/auth.md"))]).toEqual(["22","changed"]);
});

it("copies the list of conversations once, whole, and leaves the one of the container alone", () => {
    mkdirSync(at(".gemini/antigravity-cli"),{recursive:true});
    const database = new DatabaseSync(at(".gemini/antigravity-cli/conversation_summaries.db")), copy = own(".gemini","antigravity-cli/conversation_summaries.db");
    // Still open, so the row is only in the file beside it.
    database.exec("pragma journal_mode=wal; create table one(a); insert into one values (1)");
    start(".gemini");
    const count = () => { const db = new DatabaseSync(copy); try { return db.prepare("select count(*) as n from one").get(); } finally { db.close(); } };
    expect(count()).toEqual({n:1});
    database.exec("insert into one values (2)"); database.close();
    utimesSync(at(".gemini/antigravity-cli/conversation_summaries.db"),1,1);
    start(".gemini");
    expect(count()).toEqual({n:1});
});

it("copies what lies in the folder itself, and nothing that a link in a conversation leads to", () => {
    vi.spyOn(console,"error").mockImplementation(() => undefined);
    put("secret","secret"); put(".gemini/tmp/x/chats/session-1.json","talk"); put(".gemini/settings.json","{}");
    symlinkSync("../../../secret",at(".gemini/tmp/x/link")); symlinkSync("../secret",at(".gemini/installation_id")); symlinkSync(at("secret"),at(".gemini/tmp/x/whole"));
    start(".gemini");
    expect(["tmp/x/link","tmp/x/whole","installation_id"].map(path => lstatSync(own(".gemini",path),{throwIfNoEntry:false}))).toEqual([undefined,undefined,undefined]);
    expect([text(own(".gemini","tmp/x/chats/session-1.json")),text(own(".gemini","settings.json"))]).toEqual(["talk","{}"]);
});

it("replaces no list of conversations that a session in a container has open", () => {
    const list = ".gemini/antigravity-cli/conversation_summaries.db", copy = join(ownToolFolder(""),list), go = () => start(".gemini",undefined,() => true);
    mkdirSync(dirname(at(list)),{recursive:true});
    const database = new DatabaseSync(at(list)), count = () => { const db = new DatabaseSync(copy,{readOnly:true}); try { return db.prepare("select count(*) as n from one").get(); } finally { db.close(); } };
    database.exec("create table one(a)"); go();
    database.exec("insert into one values (1)"); utimesSync(at(list),1,1); writeFileSync(copy + "-wal",""); go();
    rmSync(copy + "-wal");
    expect(count()).toEqual({n:0});
    database.close(); go();
    expect(count()).toEqual({n:1});
});

it("notices a conversation that is only in the file beside the list", () => {
    const list = ".gemini/antigravity-cli/conversation_summaries.db", go = () => start(".gemini",undefined,() => true);
    mkdirSync(dirname(at(list)),{recursive:true});
    const database = new DatabaseSync(at(list)), count = () => { const db = new DatabaseSync(join(ownToolFolder(""),list),{readOnly:true}); try { return db.prepare("select count(*) as n from one").get(); } finally { db.close(); } };
    database.exec("pragma journal_mode=wal; create table one(a)"); go();
    const {mtimeMs,size} = statSync(at(list));
    database.exec("insert into one values (1)");
    expect(statSync(at(list))).toMatchObject({mtimeMs,size});
    go();
    expect(count()).toEqual({n:1});
    // Closed, there is no file beside it any more.
    database.exec("insert into one values (2)"); database.close(); go();
    expect(count()).toEqual({n:2});
});

it("lets SQLite open only private copies of a list, and none whose other file is a link", () => {
    vi.spyOn(console,"error").mockImplementation(() => undefined);
    const list = ".gemini/antigravity-cli/conversation_summaries.db", copy = join(ownToolFolder(""),list);
    mkdirSync(dirname(at(list)),{recursive:true});
    const other = new DatabaseSync(at("other.db"));
    other.exec("pragma journal_mode=wal; create table one(a)");
    copyFileSync(at("other.db"),at(list)); symlinkSync(at("other.db-wal"),at(list + "-wal"));
    start(".gemini");
    expect(existsSync(copy)).toBe(false);
    unlinkSync(at(list + "-wal")); copyFileSync(at("other.db-wal"),at(list + "-wal")); other.close();
    // In the middle of a change.
    writeFileSync(at(list + "-journal"),"x"); start(".gemini");
    expect(existsSync(copy)).toBe(false);
    writeFileSync(at(list + "-journal"),"");
    vi.mocked(spawnSync).mockClear();
    start(".gemini");
    expect(existsSync(copy)).toBe(true);
    expect(vi.mocked(spawnSync).mock.calls.flatMap(([,args]) => args ?? []).filter(arg => arg.includes(home))).toEqual([]);
});

it("goes on copying conversations while a container of an earlier version is left, but over none that changed in the copy", () => {
    const talk = (n: number) => `.gemini/tmp/x/chats/session-${n}.json`, inside = (n: number) => join(ownToolFolder(""),talk(n)), old = new Date("2026-01-02T03:04:05.678Z");
    let isLeft = true;
    const go = () => start(".gemini",undefined,() => isLeft);
    for (const n of [1,2,3]) { put(talk(n),"before"); utimesSync(at(talk(n)),old,old); }
    go();
    // The lists show the newest of each, so a copy is no newer than its original.
    expect(Math.round(statSync(inside(1)).mtimeMs)).toBe(old.getTime());
    writeFileSync(inside(2),"went on inside"); unlinkSync(inside(3));
    put(talk(1),"went on"); put(talk(2),"went on here too"); put(talk(4),"new");
    go();
    expect([1,2,4].map(n => text(inside(n)))).toEqual(["went on","went on inside","new"]);
    expect(existsSync(inside(3))).toBe(false);
    // The last words before that container was gone.
    put(talk(4),"new and longer"); isLeft = false;
    go();
    expect(text(inside(4))).toBe("new and longer");
    put(talk(5),"of this computer"); isLeft = true;
    go();
    expect(existsSync(inside(5))).toBe(false);
});

it("ends the copying of conversations only when all were copied, and names one that is too large once", () => {
    const said = vi.spyOn(console,"error").mockImplementation(() => undefined), list = ".gemini/antigravity-cli/conversation_summaries.db", large = ".gemini/tmp/x/chats/large.json";
    const named = () => said.mock.calls.flat().filter(line => String(line).includes("large.json")).length;
    put(large,""); truncateSync(at(large),33 * 1024 * 1024);
    start(".gemini",undefined,() => true);
    mkdirSync(dirname(at(list)),{recursive:true});
    const database = new DatabaseSync(at(list));
    database.exec("create table one(a)"); database.close();
    // Another program is in the middle of a change.
    writeFileSync(at(list + "-journal"),"x"); put(".gemini/tmp/x/chats/a.json","a");
    start(".gemini");
    expect([existsSync(own(".gemini","antigravity-cli/conversation_summaries.db")),existsSync(own(".gemini","tmp/x/chats/a.json"))]).toEqual([false,true]);
    rmSync(at(list + "-journal")); put(".gemini/tmp/x/chats/a.json","longer");
    start(".gemini");
    expect([existsSync(own(".gemini","antigravity-cli/conversation_summaries.db")),text(own(".gemini","tmp/x/chats/a.json"))]).toEqual([true,"longer"]);
    // That was the last time, although the large one is still there.
    put(".gemini/tmp/x/chats/b.json","b"); start(".gemini");
    expect([existsSync(own(".gemini","tmp/x/chats/b.json")),named()]).toEqual([false,1]);
});

it("notes which containers still share the folders, tells the user once, and remembers those that are gone", () => {
    noteEarlierContainers([{project:"a",profile:"default"},{project:"b",profile:"work"},{project:"c",profile:"../gone"}],["default","work"]);
    expect([[...sharedTools()],[...sharedTools("work")]]).toEqual([[["a",true]],[["b",true]]]);
    expect([noteSharedTools("a"),noteSharedTools("a")]).toEqual([true,false]);
    noteEarlierContainers([{project:"a",profile:"default"}],["default","work"]);
    expect([noteSharedTools("a"),[...sharedTools("work")]]).toEqual([false,[["b",false]]]);
    forgetSharedTools("a"); forgetSharedTools("never");
    expect([...sharedTools()]).toEqual([["a",false]]);
});

it("leaves the folder of a profile with settings of its own as it is", () => {
    const folder = at(".ccc/profiles/work/shared/.gemini");
    expect(toolBind({hostDir:".gemini",containerDir:"/home/ccc/.gemini"},folder,"work")).toEqual({hostPath:folder,containerPath:"/home/ccc/.gemini"});
});
