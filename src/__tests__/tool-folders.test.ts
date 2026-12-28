// What a container gets of the folders of Gemini, Antigravity, OpenCode and Codex in the home of the user. Real files, no container.
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { areShared, copyToolSettings, earlierToolBind, forgetShared, forgetToolFolders, noteShared, toolBind } from "../credentials/adapters/tool-folders.js";
import { ownToolFolder } from "../home-layout.js";
import { getAllCredentialMounts } from "../tool-registry.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let home: string;
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); vi.stubEnv("USERPROFILE",home); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });
const at = (path: string) => join(home,path), text = (path: string) => readFileSync(path,"utf8");
const put = (path: string, content: string) => { mkdirSync(dirname(at(path)),{recursive:true}); writeFileSync(at(path),content); };
const bindOf = (hostDir: string, profile?: string) => { mkdirSync(at(hostDir),{recursive:true}); return toolBind({hostDir,containerDir:"/home/ccc/" + hostDir},at(hostDir),profile); };
const start = (hostDir: string, profile?: string, container = "ccc-one") => {
    const {hostPath,containerPath,shared} = bindOf(hostDir,profile);
    copyToolSettings([{hostPath,containerPath,shared}],container,profile);
    return {hostPath,containerPath};
};
const own = (hostDir: string, ...rest: string[]) => join(ownToolFolder(hostDir),...rest);

it("gives a container one folder per tool, whatever this computer has, and no login of it", () => {
    vi.spyOn(console,"error").mockImplementation(() => undefined);
    const folders = [".gemini",".local/share/opencode",".config/opencode",".agents",".omx"];
    const mounted = () => folders.map(folder => start(folder)), always = folders.map(folder => ({hostPath:own(folder),containerPath:"/home/ccc/" + folder}));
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

it("puts no folder of a tool inside of another one, which Docker Desktop on Windows cannot always read", () => {
    const places = [...new Set(getAllCredentialMounts().map(mount => mount.containerDir))];
    expect(places.length).toBeGreaterThan(5);
    // Claude's folder for the connection to an editor has always been one, and two levels work.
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
    expect(readlinkSync(own(".gemini","skills/b"))).toBe("../../.agents/skills/b");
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

it("lets a container of an earlier version go on with the folder of the computer, which a new one never gets", () => {
    const bind = bindOf(".gemini"), shared = {hostPath:at(".gemini"),containerPath:"/home/ccc/.gemini"};
    // Docker Desktop writes the same folder in ways of its own.
    for (const source of [at(".gemini"),"C:\\Users\\one\\.gemini","/run/desktop/mnt/host/c/Users/one/.gemini","/elsewhere"]) expect(earlierToolBind(bind,source),source).toEqual(shared);
    for (const source of [own(".gemini"),"C:\\Users\\one\\.ccc\\tools\\default\\home\\.gemini",undefined]) expect(earlierToolBind(bind,source),source).toBe(bind);
    expect(earlierToolBind(bindOf(".gemini","work"),own(".gemini"),"work")).toEqual(shared);
    const other = {hostPath:at(".claude"),containerPath:"/home/ccc/.claude"};
    expect(earlierToolBind(other,"/elsewhere")).toBe(other);
    expect(lstatSync(join(ownToolFolder(""),"../copied"),{throwIfNoEntry:false})).toBeUndefined();
});

it("brings the conversations that a container had in the shared folder along when that one is made anew", () => {
    put(".gemini/tmp/one/chats/session-1.json","1");
    start(".gemini");
    expect([noteShared("ccc-two"),noteShared("ccc-two"),areShared(),areShared("work")]).toEqual([true,false,true,false]);
    put(".gemini/tmp/two/chats/session-2.json","2"); put(".gemini/oauth_creds.json","login");
    writeFileSync(own(".gemini","tmp/one/chats/session-1.json"),"went on");
    start(".gemini");
    expect(existsSync(own(".gemini","tmp/two"))).toBe(false);
    // Making it can fail, and is tried again.
    for (let attempt = 0; attempt < 2; attempt++) { rmSync(own(".gemini","tmp/two"),{recursive:true,force:true}); start(".gemini",undefined,"ccc-two"); }
    expect([text(own(".gemini","tmp/two/chats/session-2.json")),text(own(".gemini","tmp/one/chats/session-1.json")),existsSync(own(".gemini","oauth_creds.json"))]).toEqual(["2","went on",false]);
    forgetShared("ccc-two");
    expect(areShared()).toBe(false);
});

it("leaves the folder of a profile with settings of its own as it is", () => {
    const folder = at(".ccc/profiles/work/shared/.gemini");
    expect(toolBind({hostDir:".gemini",containerDir:"/home/ccc/.gemini"},folder,"work")).toEqual({hostPath:folder,containerPath:"/home/ccc/.gemini"});
});
