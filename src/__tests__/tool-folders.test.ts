// What a container gets of the folders of Gemini, Antigravity, OpenCode and Codex in the home of the user. Real files, no container.
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetToolFolders, ownToolFolder, toolBinds, type ToolBind } from "../credentials/adapters/tool-folders.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let home: string;
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); vi.stubEnv("USERPROFILE",home); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });
const at = (path: string) => join(home,path), text = (path: string) => readFileSync(path,"utf8");
const put = (path: string, content: string) => { mkdirSync(dirname(at(path)),{recursive:true}); writeFileSync(at(path),content); };
const start = (hostDir: string, profile?: string) => { mkdirSync(at(hostDir),{recursive:true}); return toolBinds({hostDir,containerDir:"/home/ccc/" + hostDir},at(hostDir),profile); };
/** Where a file of the container really lies: in the bind whose place is the longest beginning of its path. */
function real(binds: ToolBind[], path: string) {
    const full = "/home/ccc/" + path, found = binds.filter(b => full === b.containerPath || full.startsWith(b.containerPath + "/")).sort((a,b) => b.containerPath.length - a.containerPath.length)[0];
    return join(found.hostPath,full.slice(found.containerPath.length));
}
const own = (hostDir: string, ...rest: string[]) => join(ownToolFolder(hostDir),...rest);

it("shares the login and the conversations of Gemini and Antigravity, and nothing that can name a program", () => {
    put(".gemini/settings.json","{\"mine\":1}");
    put(".gemini/antigravity-cli/antigravity-oauth-token","stand-in");
    const binds = start(".gemini");
    for (const path of ["oauth_creds.json","google_accounts.json","tmp/one/chats/session-1.jsonl","ccc-kept/x","antigravity-cli/conversations/a","antigravity-cli/brain/a","antigravity-cli/antigravity-oauth-token"])
        expect(real(binds,".gemini/" + path),path).toBe(at(".gemini/" + path));
    for (const path of ["settings.json",".env","extensions/x/gemini-extension.json","commands/x.toml","policies/x.toml","skills/x/SKILL.md","GEMINI.md","config/mcp_config.json","history/one/.gitconfig","tmp/bin/rg",
        "antigravity-cli/settings.json","antigravity-cli/plugins/x/hooks.json","antigravity-cli/bin/agentapi","something-new"])
        expect(real(binds,".gemini/" + path),path).toBe(own(".gemini",path));
    expect(text(own(".gemini","settings.json"))).toBe("{\"mine\":1}");
    // Every place that Docker needs is there, so it makes none in the folder of the user.
    for (const {containerPath,hostPath} of binds) { expect(existsSync(hostPath),hostPath).toBe(true); expect(existsSync(own(containerPath.slice("/home/ccc/".length))) || containerPath.endsWith("/tmp/bin")).toBe(true); }
    expect(existsSync(at(".gemini/tmp/bin"))).toBe(true);
});

it("shares the database and login of OpenCode, but neither its programs and repositories nor its settings", () => {
    put(".config/opencode/opencode.json","{}"); put(".config/opencode/node_modules/x/index.js","x"); put(".local/share/opencode/auth.json","{}");
    const data = start(".local/share/opencode"), settings = start(".config/opencode");
    for (const path of ["auth.json","opencode.db","opencode.db-wal","storage/a"]) expect(real(data,".local/share/opencode/" + path)).toBe(at(".local/share/opencode/" + path));
    for (const path of ["bin/gopls","snapshot/a/config","worktree/a"]) expect(real(data,".local/share/opencode/" + path)).toBe(own(".local/share/opencode",path));
    expect(real(settings,".config/opencode/opencode.json")).toBe(own(".config/opencode","opencode.json"));
    expect(text(own(".config/opencode","opencode.json"))).toBe("{}");
    expect(existsSync(own(".config/opencode","node_modules"))).toBe(false);
    for (const folder of [".agents",".omx"]) expect(start(folder)).toEqual([{hostPath:own(folder),containerPath:"/home/ccc/" + folder}]);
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
    // An earlier container could have left a link in the place of a shared folder.
    rmSync(at(".gemini/tmp"),{recursive:true}); symlinkSync(home,at(".gemini/tmp"));
    expect(start(".gemini").map(b => b.hostPath)).not.toContain(at(".gemini/tmp"));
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

it("takes away the empty place of a login that this computer no longer has", () => {
    const token = "antigravity-cli/antigravity-oauth-token";
    put(".gemini/" + token,"stand-in"); start(".gemini");
    expect(text(own(".gemini",token))).toBe("");
    unlinkSync(at(".gemini/" + token));
    expect(start(".gemini").map(b => b.hostPath)).not.toContain(at(".gemini/" + token));
    expect(existsSync(own(".gemini",token))).toBe(false);
    writeFileSync(own(".gemini",token),"signed in inside"); start(".gemini");
    expect(text(own(".gemini",token))).toBe("signed in inside");
});

it("leaves the folder of a profile with settings of its own as it is", () => {
    const folder = at(".ccc/profiles/work/shared/.gemini");
    expect(toolBinds({hostDir:".gemini",containerDir:"/home/ccc/.gemini"},folder,"work")).toEqual([{hostPath:folder,containerPath:"/home/ccc/.gemini"}]);
});
