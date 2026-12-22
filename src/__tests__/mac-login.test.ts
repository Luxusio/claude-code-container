import { execFileSync, spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync,
    writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loginIdentity } from "../credentials/adapters/login.js";
import { stageLogin } from "../credentials/adapters/mac-login.js";
import { emptyContainer, endFolder, loginRemoved, retryEarlier, unsaved } from "../credentials/adapters/session-folder.js";
import type { BoundNativeRuntimeRunner } from "../container-runtime.js";
import { folderContainer } from "./helpers/login-container.js";
import { standinLogins, type StandinLogins } from "./helpers/login-standin.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let home: string, logins: StandinLogins, box: ReturnType<typeof folderContainer>;
const hour = 3600_000;
beforeEach(async () => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    logins = await standinLogins(home,0);
    box = folderContainer(join(home,"box"));
});
afterEach(() => { logins.close(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });
const claude = (account: string) => ({tool:"claude" as const,identity:loginIdentity(account,"org")});
const codex = (account: string) => ({tool:"codex" as const,identity:loginIdentity(account,account)});
/** Where work of a session goes whose own name is taken. */
const second = (session: string) => join("ccc-kept",session.split(".ccc-session-")[1]);
const folder = (staged: Awaited<ReturnType<typeof stageLogin>>) => box.path(staged.environment[0][1]);

it("shares profile settings and conversations but keeps the login and unknown files out of the profile", async () => {
    logins.claude("A",Date.now() + hour);
    logins.claudeProfile("work","own",Date.now() + hour);
    const state = join(home,".ccc/profiles/work/claude.json");
    writeFileSync(state,JSON.stringify({...JSON.parse(readFileSync(state,"utf8")),userID:"private",mcpServers:{company:{url:"https://mcp.example"}},
        projects:{"/project/a":{hasTrustDialogAccepted:true,history:["private"]}}}));
    const profile = box.path("/home/ccc/.claude");
    mkdirSync(profile,{recursive:true});
    writeFileSync(join(profile,"settings.json"),"{\"model\":\"opus\"}");
    const staged = await stageLogin({...claude("A"),shared:true,profile:"work"},"container",box.runner,logins.host);
    const session = folder(staged);
    expect(readFileSync(join(session,"settings.json"),"utf8")).toContain("opus");
    const local = readFileSync(join(session,".claude.json"),"utf8");
    expect(JSON.parse(local)).toMatchObject({mcpServers:{company:{url:"https://mcp.example"}},projects:{"/project/a":{hasTrustDialogAccepted:true}}});
    expect(local).not.toMatch(/private|oauthAccount/);
    writeFileSync(join(session,"projects/conversation.jsonl"),"turn");
    writeFileSync(join(session,"new-auth.json"),"secret");
    staged.dispose();
    expect(existsSync(session)).toBe(false);
    expect(readFileSync(join(profile,"projects/conversation.jsonl"),"utf8")).toBe("turn");
    expect(readdirSync(profile).filter(name => /auth|credential/.test(name))).toEqual([]);
    // Only stdin carried the token.
    expect(JSON.stringify([box.calls,staged.environment])).not.toMatch(/access-|refresh-/);
});

it("runs two accounts in one profile at the same time", async () => {
    logins.codex("mac","A",Date.now() + hour);
    logins.codex("work","B",Date.now() + hour);
    const first = await stageLogin({...codex("A"),shared:true},"container",box.runner,logins.host);
    const second = await stageLogin({...codex("B"),sources:["work"],shared:true},"container",box.runner,logins.host);
    const account = (staged: typeof first) => JSON.parse(readFileSync(join(folder(staged),"auth.json"),"utf8")).tokens.account_id;
    expect([account(first),account(second)]).toEqual(["A","B"]);
    writeFileSync(join(folder(first),"config.toml"),"model='x'");
    expect(readFileSync(join(folder(second),"config.toml"),"utf8")).toBe("model='x'");
    first.dispose();
    expect(account(second)).toBe("B");
    second.dispose();
});

it("applies every setting of the profile, and none of its logins or caches", async () => {
    logins.codex("mac","A",Date.now() + hour);
    logins.claude("A",Date.now() + hour);
    const fill = (folder: string, names: string[]) => { mkdirSync(folder,{recursive:true}); for (const name of names) writeFileSync(join(folder,name),name); };
    fill(box.path("/home/ccc/.codex"),["auth.json","config.toml","hooks.json","AGENTS.override.md","state_5.sqlite","models_cache.json","installation_id"]);
    fill(box.path("/home/ccc/.codex/rules"),["default.rules"]);
    const first = await stageLogin({...codex("A"),shared:true},"container",box.runner,logins.host), session = folder(first);
    for (const name of ["hooks.json","AGENTS.override.md","rules/default.rules"]) expect(existsSync(join(session,name)),name).toBe(true);
    for (const name of ["state_5.sqlite","models_cache.json","installation_id"]) expect(existsSync(join(session,name)),name).toBe(false);
    expect(readFileSync(join(session,"auth.json"),"utf8")).toContain("access_token");
    fill(box.path("/home/ccc/.claude"),[".credentials.json","settings.json","statusline.sh","policy-limits.json"]);
    fill(box.path("/home/ccc/.claude/output-styles"),["short.md"]);
    logins.claudeProfile("work","own",Date.now() + hour);
    const second = await stageLogin({...claude("A"),shared:true,profile:"work"},"container",box.runner,logins.host);
    expect(readdirSync(folder(second)).sort()).toEqual([".claude.json",".credentials.json","CLAUDE.md","agents","commands","file-history","history.jsonl",
        "keybindings.json","output-styles","plans","plugins","projects","rules","settings.json","skills","statusline.sh","tasks","todos"].sort());
    expect(readFileSync(join(folder(second),".credentials.json"),"utf8")).toContain("access-of-A");
    first.dispose(); second.dispose();
});

it("starts without a shared folder that is a link to a place outside the container", async () => {
    logins.claude("A",Date.now() + hour);
    const profile = box.path("/home/ccc/.claude");
    mkdirSync(profile,{recursive:true});
    for (const name of ["plans","todos","tasks","file-history","skills"]) symlinkSync("/nonexistent/notes",join(profile,name));
    logins.claudeProfile("work","own",Date.now() + hour);
    const staged = await stageLogin({...claude("A"),shared:true,profile:"work"},"container",box.runner,logins.host), names = readdirSync(folder(staged));
    expect(names).toContain("projects");
    expect(names).not.toContain("plans");
    mkdirSync(join(folder(staged),"plans"));
    staged.dispose();
    expect(lstatSync(join(profile,"plans")).isSymbolicLink()).toBe(true);
});

it("never links what belongs to a running process of the profile, such as the Codex daemon of another account", async () => {
    logins.codex("mac","A",Date.now() + hour); logins.codex("work","B",Date.now() + hour);
    const profile = box.path("/home/ccc/.codex"), listeners = [["app-server-control","app-server-control.sock"],["future-daemon/run","control"]].map(([folder,name]) => {
        mkdirSync(join(profile,folder),{recursive:true});
        // The path of a socket is short, so it is created relative to its folder.
        const child = spawn("/usr/bin/python3",["-c","import socket,time,sys; s=socket.socket(socket.AF_UNIX); s.bind(sys.argv[1]); s.listen(); print('ready',flush=True); time.sleep(30)",name],{cwd:join(profile,folder),stdio:["ignore","pipe","inherit"]});
        return once(child.stdout!,"data").then(() => child);
    });
    const running = await Promise.all(listeners);
    try {
        for (const folder of ["app-server-daemon","shell_snapshots","prompts-extra"]) mkdirSync(join(profile,folder));
        for (const name of ["codex.pid","control.socket"]) writeFileSync(join(profile,name),"1");
        const first = await stageLogin({...codex("A"),shared:true},"container",box.runner,logins.host);
        const second = await stageLogin({...codex("B"),sources:["work"],shared:true},"container",box.runner,logins.host);
        for (const session of [first,second].map(folder)) {
            const names = readdirSync(session);
            expect(names).toContain("prompts-extra");
            expect(names.filter(name => /app-server|daemon|pid|socket|snapshots/.test(name))).toEqual([]);
        }
        // Each session that starts a daemon has its own control folder.
        mkdirSync(join(folder(first),"app-server-control"));
        expect(existsSync(join(folder(second),"app-server-control"))).toBe(false);
        first.dispose(); second.dispose();
    } finally { for (const child of running) child.kill("SIGKILL"); }
});

function antigravityLogin() {
    const security = join(home,"bin/agy-login");
    writeFileSync(security,"#!/bin/sh\necho '" + JSON.stringify({token:{access_token:"access-agy",refresh_token:"refresh-agy",token_type:"Bearer",
        expiry:new Date(Date.now() + hour).toISOString()},id_token_email:"a@example.invalid"}) + "'",{mode:0o700});
    return security;
}

it("gives Antigravity the settings of the profile and its own login", async () => {
    const security = antigravityLogin();
    const gemini = box.path("/home/ccc/.gemini");
    mkdirSync(join(gemini,"antigravity-cli"),{recursive:true}); mkdirSync(box.path("/home/ccc/.agents"),{recursive:true});
    for (const name of ["settings.json","GEMINI.md","oauth_creds.json","google_accounts.json","antigravity-cli/settings.json","antigravity-cli/antigravity-oauth-token"]) writeFileSync(join(gemini,name),name);
    const staged = await stageLogin({tool:"agy",identity:loginIdentity("a@example.invalid","agy"),shared:true},"container",box.runner,{...logins.host,security}), session = folder(staged);
    for (const name of [".gemini/settings.json",".gemini/GEMINI.md",".gemini/antigravity-cli/settings.json",".agents"]) expect(existsSync(join(session,name)),name).toBe(true);
    for (const name of [".gemini/oauth_creds.json",".gemini/google_accounts.json"]) expect(existsSync(join(session,name)),name).toBe(false);
    expect(readFileSync(join(session,".gemini/antigravity-cli/antigravity-oauth-token"),"utf8")).toContain("access-agy");
    expect(readFileSync(join(session,".gemini/antigravity-cli/antigravity-oauth-token"),"utf8")).not.toContain("refresh-agy");
    // The first settings of a kind go to the profile, the conversation stays with the account. The login goes.
    writeFileSync(join(session,".gemini/antigravity-cli/keybindings.json"),"keys");
    writeFileSync(join(session,".gemini/antigravity-cli/conversations/1"),"turn");
    staged.dispose();
    expect(readdirSync(join(gemini,"antigravity-cli")).sort()).toEqual(["antigravity-oauth-token","keybindings.json","settings.json"]);
    expect(readFileSync(join(session,".gemini/antigravity-cli/keybindings.json"),"utf8")).toBe("keys");
    expect(readFileSync(box.path("/home/ccc/.ccc-mac-" + loginIdentity("a@example.invalid","agy") + "/conversations/1"),"utf8")).toBe("turn");
    expect(existsSync(join(session,".gemini/antigravity-cli/antigravity-oauth-token"))).toBe(false);
    expect(readdirSync(join(home,"box/dev/shm"))).toEqual([]);
});

function antigravity() {
    const host = {...logins.host,security:antigravityLogin()}, identity = loginIdentity("a@example.invalid","agy");
    return {store:box.path("/home/ccc/.ccc-mac-" + identity),gemini:box.path("/home/ccc/.gemini"),
        start:(runner = box.runner) => stageLogin({tool:"agy",identity,shared:true},"container",runner,host)};
}
const shell = (cwd: string,script: string) => execFileSync("/bin/sh",["-c",script],{cwd,encoding:"utf8"});

it("keeps edits, deletions and new names in the home of Antigravity from one session to the next", async () => {
    const warn = vi.spyOn(console,"error").mockImplementation(() => {}), {start,store,gemini} = antigravity(), seen: string[] = [];
    mkdirSync(gemini,{recursive:true});
    writeFileSync(join(gemini,"GEMINI.md"),"profile");
    for (const script of [
        "echo v > notes.md; echo a > a.md; mkdir app; echo code > app/main.go",
        "sed 's/$/+/' notes.md > .t && mv -f .t notes.md; rm a.md; mkfifo app/s.pipe",
        "sed 's/$/+/' notes.md > .t && mv -f .t notes.md; mv app app2; cd .gemini; echo own > .t && mv -f .t GEMINI.md",
        "cat notes.md app2/main.go .gemini/GEMINI.md; ls",
    ]) {
        const staged = await start();
        seen.push(shell(folder(staged),script));
        staged.dispose();
    }
    expect(seen.at(-1)).toBe("v++\ncode\nown\napp2\nnotes.md\n");
    expect([existsSync(join(gemini,"ccc-kept")),warn.mock.calls]).toEqual([false,[]]);
    expect(readFileSync(join(gemini,"GEMINI.md"),"utf8")).toBe("profile");
    expect(readFileSync(join(store,"home/notes.md"),"utf8")).toBe("v++\n");
});

it.each([["in place","printf %s NEW > settings.json"],["by rename","printf %s NEW > .t && mv -f .t settings.json"]])(
    "takes the settings that an Antigravity CLI saves %s into a new container",async (_name,save) => {
        const {start,store,gemini} = antigravity(), shared = join(gemini,"antigravity-cli/settings.json"), inSession = ".gemini/antigravity-cli";
        for (const value of ["one","two"]) {
            const first = await start(), beside = await start();
            shell(join(folder(first),inSession),save.replace("NEW",value));
            first.dispose();
            expect(readFileSync(join(folder(beside),inSession,"settings.json"),"utf8")).toBe(value);
            beside.dispose();
            expect(readFileSync(shared,"utf8")).toBe(value);
            // The same container again, then a new one.
            for (const fresh of [false,true]) {
                if (fresh) rmSync(store,{recursive:true});
                const next = await start();
                expect(readFileSync(join(folder(next),inSession,"settings.json"),"utf8")).toBe(value);
                next.dispose();
            }
        }
        expect(readdirSync(join(gemini,"antigravity-cli"))).toEqual(["settings.json"]);
    });

it("keeps both settings of Antigravity if the profile got other ones during a session", async () => {
    const {start,gemini} = antigravity(), shared = join(gemini,"antigravity-cli/settings.json");
    mkdirSync(join(shared,".."),{recursive:true});
    writeFileSync(shared,"old");
    const first = await start(), own = join(folder(first),".gemini/antigravity-cli/settings.json");
    shell(join(own,".."),"printf mine > .t && mv -f .t settings.json");
    writeFileSync(shared,"theirs");
    first.dispose();
    (await start()).dispose();
    expect([own,shared].map(file => readFileSync(file,"utf8"))).toEqual(["mine","theirs"]);
});

it.each(["antigravity-cli/settings.json","antigravity-cli"])("lets Antigravity write its settings if %s of the profile is a link to a place outside the container", async linked => {
    const {start,store,gemini} = antigravity(), shared = join(gemini,linked);
    rmSync(shared,{recursive:true,force:true});
    mkdirSync(join(shared,".."),{recursive:true});
    symlinkSync("/nonexistent/dotfiles",shared);
    const first = await start();
    writeFileSync(join(folder(first),".gemini/antigravity-cli/settings.json"),"mine");
    first.dispose();
    const next = await start();
    expect(readFileSync(join(folder(next),".gemini/antigravity-cli/settings.json"),"utf8")).toBe("mine");
    next.dispose();
    expect(readFileSync(join(store,"home/.gemini/antigravity-cli/settings.json"),"utf8")).toBe("mine");
    expect(lstatSync(shared).isSymbolicLink()).toBe(true);
});

it("removes every login of an Antigravity home when the last session ends, and only then", async () => {
    const {start} = antigravity(), first = await start(), second = await start(), at = join(folder(first),".gemini");
    const written = ["oauth_creds.json","google_accounts.json",".credentials.json","antigravity-cli/.token"];
    for (const name of written) writeFileSync(join(at,name),"secret");
    const left = () => written.filter(name => existsSync(join(at,name)));
    first.dispose();
    expect(left()).toEqual(written);
    second.dispose();
    expect(left()).toEqual([]);
    // The container was stopped before a session could end.
    for (const name of written) writeFileSync(join(at,name),"secret");
    box.runner.spawnSync(["exec","c","/bin/sh","-c",retryEarlier]);
    expect(left()).toEqual([]);
});

it("puts the login of an Antigravity account back after a sign-out in one of its sessions", async () => {
    const {start} = antigravity();
    vi.useFakeTimers({toFake:["setInterval","clearInterval"]});
    const first = await start(), second = await start(), login = join(folder(second),".gemini/antigravity-cli/antigravity-oauth-token");
    rmSync(login);
    vi.advanceTimersByTime(60_000);
    await vi.waitFor(() => expect(readFileSync(login,"utf8")).toContain("access-agy"),{timeout:5000});
    first.dispose(); second.dispose();
    expect(existsSync(login)).toBe(false);
});

it("shares one home and one login among the Antigravity sessions of an account until the last one ends", async () => {
    const {start} = antigravity(), [first,second] = await Promise.all([start(),start()]), at = folder(first);
    const login = join(at,".gemini/antigravity-cli/antigravity-oauth-token");
    expect(folder(second)).toBe(at);
    writeFileSync(join(at,"report.md"),"report");
    // A CLI that saves a login of its own. The next start uses the one of the account again.
    rmSync(login); writeFileSync(login,"other");
    const third = await start();
    first.dispose(); third.dispose();
    expect(readFileSync(login,"utf8")).toContain("access-agy");
    rmSync(login); writeFileSync(login,"other");
    second.dispose();
    expect([existsSync(login),readdirSync(join(home,"box/dev/shm"))]).toEqual([false,[]]);
    expect(readFileSync(join(at,"report.md"),"utf8")).toBe("report");
});

it("does not count an Antigravity session that could not start", async () => {
    const {start,store} = antigravity();
    mkdirSync(join(store,"home/.gemini"),{recursive:true});
    writeFileSync(join(store,"home/.gemini/antigravity-cli"),"not a folder");
    await expect(start()).rejects.toThrow(/^Could not stage the login/);
    rmSync(join(store,"home/.gemini/antigravity-cli"));
    (await start()).dispose();
    expect(readdirSync(join(home,"box/dev/shm"))).toEqual([]);
});

it("follows the settings of the profile for which an Antigravity account has no file, and names its home shortly", async () => {
    const {start,gemini} = antigravity(), names = (at: string) => readdirSync(join(at,".gemini")).sort();
    mkdirSync(gemini,{recursive:true});
    writeFileSync(join(gemini,"GEMINI.md"),"one");
    const first = await start(), at = folder(first);
    expect(names(at)).toEqual(["GEMINI.md","antigravity-cli"]);
    first.dispose();
    rmSync(join(gemini,"GEMINI.md")); writeFileSync(join(gemini,"policy.md"),"two");
    (await start()).dispose();
    expect(names(at)).toEqual(["antigravity-cli","policy.md"]);
    // The address of a socket has room for 107 bytes on Linux.
    expect((first.environment[0][1] + "/.gemini/antigravity-cli/").length).toBeLessThan(70);
});

it("removes a login that an Antigravity CLI saved itself from a container that was stopped", async () => {
    const {store} = antigravity(), login = join(store,"home/.gemini/antigravity-cli/antigravity-oauth-token");
    mkdirSync(join(login,".."),{recursive:true});
    writeFileSync(login,"own");
    box.runner.spawnSync(["exec","c","/bin/sh","-c",retryEarlier]);
    expect([existsSync(login),existsSync(join(login,".."))]).toEqual([false,true]);
});

it("keeps only the login in shared memory and removes what a stopped container left behind", async () => {
    logins.codex("mac","A",Date.now() + hour);
    const left = box.path("/home/ccc/.ccc-session-00000000-0000-4000-8000-000000000000");
    mkdirSync(left);
    const staged = await stageLogin({...codex("A"),shared:true},"container",box.runner,logins.host), memory = join(home,"box/dev/shm");
    await vi.waitFor(() => expect(existsSync(left)).toBe(false),{timeout:5000});
    writeFileSync(join(folder(staged),"logs_1.sqlite"),"much");
    expect(readdirSync(memory).flatMap(name => readdirSync(join(memory,name)))).toEqual(["credential"]);
    staged.dispose();
    expect(readdirSync(memory)).toEqual([]);
});

it("keeps work that a CLI creates for the first time, although the profile did not have it before", async () => {
    const warn = vi.spyOn(console,"error").mockImplementation(() => {});
    logins.claude("A",Date.now() + hour); logins.claudeProfile("work","own",Date.now() + hour);
    const profile = box.path("/home/ccc/.claude");
    const staged = await stageLogin({...claude("A"),shared:true,profile:"work"},"container",box.runner,logins.host), session = folder(staged);
    const write = (name: string, text = name) => { mkdirSync(join(session,name,".."),{recursive:true}); writeFileSync(join(session,name),text); };
    for (const name of ["plans/x.md","file-history/a/x@v1","todos/x.json","tasks/1/1.json","history.jsonl"]) {
        write(name);
        expect(readFileSync(join(profile,name),"utf8"),name).toBe(name);
    }
    // Names that CCC does not know yet, next to ones that belong to the account or to a process.
    for (const name of ["future-work/deep/x.md","notes.md","new-token.json","debug/x.log","future.sock","sessions/7.json"]) write(name);
    // Another session wrote one of them meanwhile.
    write("both.md","second");
    writeFileSync(join(profile,"both.md"),"first");
    // Saved as a new file instead of through the link.
    rmSync(join(session,"settings.json")); write("settings.json","{}");
    staged.dispose();
    expect(readFileSync(join(profile,"future-work/deep/x.md"),"utf8")).toBe("future-work/deep/x.md");
    expect(readFileSync(join(profile,"settings.json"),"utf8")).toBe("{}");
    expect(readFileSync(join(profile,"both.md"),"utf8")).toBe("first");
    expect(readFileSync(join(profile,second(session),"both.md"),"utf8")).toBe("second");
    expect(second(session)).toMatch(/^ccc-kept\/\d{4}-\d\d-\d\d-/);
    expect(readdirSync(profile).sort()).toEqual(["agents","both.md","ccc-kept","commands","file-history","future-work","history.jsonl","notes.md",
        "output-styles","plans","plugins","projects","rules","settings.json","skills","tasks","todos"]);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("both.md of this session did not get its own name in the profile"));
    expect(warn.mock.calls[0][0]).toContain(join(profile,second(session)));
    expect(existsSync(session)).toBe(false);
});

it("mixes no work of sessions in several containers that share a profile, also after a copy was broken off", () => {
    const one = folderContainer(join(home,"one")), two = folderContainer(join(home,"two")), profile = join(home,"profile");
    const ids = ["1","2"].map(n => "/home/ccc/.ccc-session-00000000-0000-4000-8000-00000000000" + n);
    mkdirSync(profile);
    const run = (container: typeof one, id: string) => container.runner.spawnSync(
        ["exec","c","/bin/sh","-c",endFolder("claude"),"ccc-login","/dev/shm/x",id,profile],{encoding:"utf8"});
    for (const [n,container] of [one,two].entries()) {
        mkdirSync(join(container.path(ids[n]),"work-" + n),{recursive:true});
        writeFileSync(join(container.path(ids[n]),"work-" + n,"file"),"of " + n);
    }
    // The other session is in the middle of its copy. Earlier copies of this one were broken off, one of them by an earlier CCC,
    // and a process with its number runs again.
    const [mine,other] = ids.map(id => join(profile,".ccc-keep-" + id.split(".ccc-session-")[1]));
    for (const place of [mine,mine + "-" + process.pid,other]) { mkdirSync(place); writeFileSync(join(place,"file"),"part"); }
    expect(run(one,ids[0])).toMatchObject({status:0,stdout:loginRemoved + "\n"});
    expect(readdirSync(profile).sort()).toEqual([other.slice(profile.length + 1),"work-0"]);
    expect(readdirSync(join(profile,"work-0"))).toEqual(["file"]);
    expect(readFileSync(join(profile,"work-0/file"),"utf8")).toBe("of 0");
    expect(readFileSync(join(other,"file"),"utf8")).toBe("part");
    expect(run(two,ids[1])).toMatchObject({status:0,stdout:loginRemoved + "\n"});
    expect(readdirSync(join(profile,"work-1"))).toEqual(["file"]);
    expect(readFileSync(join(profile,"work-1/file"),"utf8")).toBe("of 1");
    expect(readdirSync(profile).sort()).toEqual(["work-0","work-1"]);
});

it("lets one process at a time move the work of a session, also while a copy outlives its shell", {timeout:30000}, async () => {
    logins.claude("A",Date.now() + hour); logins.claudeProfile("work","own",Date.now() + hour);
    const id = "00000000-0000-4000-8000-000000000001", session = "/home/ccc/.ccc-session-" + id, profile = box.path("/home/ccc/.claude");
    const left = box.path(session), copy = join(profile,".ccc-keep-" + id);
    mkdirSync(left); mkdirSync(join(profile,"projects"),{recursive:true});
    symlinkSync(join(profile,"projects"),join(left,"projects"));
    writeFileSync(join(left,"notes.md"),"complete");
    writeFileSync(copy,"comp");
    // The shell ends, and the program that it started goes on.
    const done = join(home,"done"), slow = 'while [ ! -e "$2" ]; do /bin/sleep 0.05; done';
    const working = box.runner.spawn(["exec","c","/bin/sh","-c",`( /usr/bin/flock 9; echo busy; ( ${slow} ) >/dev/null & ) 9<"$1"`,"x",session,done],
        {stdio:["ignore","pipe","inherit"]});
    await once(working.stdout!,"data");
    const next = await stageLogin({...claude("A"),shared:true,profile:"work"},"container",box.runner,logins.host);
    expect([existsSync(left),readFileSync(copy,"utf8")]).toEqual([true,"comp"]);
    const end = box.runner.spawn(["exec","-i","c","/bin/sh","-c",endFolder("claude"),"ccc-login","/dev/shm/x",session,"/home/ccc/.claude"],{stdio:"ignore"});
    const ended = once(end,"exit");
    await new Promise(next => setTimeout(next,300));
    expect([end.exitCode,readFileSync(copy,"utf8")]).toEqual([null,"comp"]);
    writeFileSync(done,"");
    expect((await ended)[0]).toBe(0);
    expect([existsSync(left),existsSync(copy),readFileSync(join(profile,"notes.md"),"utf8")]).toEqual([false,false,"complete"]);
    next.dispose();
});

it("keeps such work also after CCC was killed or the container was stopped under the session", {timeout:30000}, async () => {
    logins.claude("A",Date.now() + hour); logins.claudeProfile("work","own",Date.now() + hour);
    const child = spawn(process.execPath,["--import",import.meta.resolve("tsx"),fileURLToPath(new URL("helpers/staging-process.ts",import.meta.url)),
        JSON.stringify({request:{...claude("A"),shared:true,profile:"work"},host:logins.host,root:join(home,"box")})],
    {env:{...process.env,HOME:home},stdio:["ignore","pipe","inherit"]});
    const killed = String((await once(child.stdout!,"data"))[0]).trim();
    writeFileSync(join(killed,"notes.md"),"killed");
    child.kill("SIGKILL");
    await vi.waitFor(() => expect(existsSync(killed)).toBe(false),{timeout:5000});
    expect(readFileSync(box.path("/home/ccc/.claude/notes.md"),"utf8")).toBe("killed");
    // A stopped container loses its shared memory and its processes, but not the folder.
    const left = box.path("/home/ccc/.ccc-session-00000000-0000-4000-8000-000000000000"), store = box.path("/home/ccc/.codex");
    mkdirSync(left); mkdirSync(join(store,"sessions"),{recursive:true});
    symlinkSync(join(store,"sessions"),join(left,"sessions"));
    for (const name of ["themes.json","state_5.sqlite","auth.json"]) writeFileSync(join(left,name),name);
    const next = await stageLogin({...claude("A"),shared:true,profile:"work"},"container",box.runner,logins.host);
    await vi.waitFor(() => expect(existsSync(left)).toBe(false),{timeout:5000});
    expect(readdirSync(store).sort()).toEqual(["sessions","themes.json"]);
    next.dispose();
});

it("keeps the only copy of work that could not be copied, names the real cause and tries again", {timeout:30000}, async () => {
    const warn = vi.spyOn(console,"error").mockImplementation(() => {});
    logins.claude("A",Date.now() + hour); logins.claudeProfile("work","own",Date.now() + hour);
    const profile = box.path("/home/ccc/.claude"), start = () => stageLogin({...claude("A"),shared:true,profile:"work"},"container",box.runner,logins.host);
    const staged = await start(), session = folder(staged);
    writeFileSync(join(session,"notes.md"),"only copy");
    // Some programs replace the link to the login with a file.
    rmSync(join(session,".credentials.json"));
    writeFileSync(join(session,".credentials.json"),"secret");
    chmodSync(profile,0o500);
    try {
        staged.dispose();
        expect(readFileSync(join(session,"notes.md"),"utf8")).toBe("only copy");
        expect(existsSync(join(session,".credentials.json"))).toBe(false);
        expect(warn.mock.calls.flat()).toEqual([expect.stringMatching(/Files of this session could not be copied .*disk space.*permissions/)]);
        // The helper of the session does the same work once more.
        await vi.waitFor(() => expect(readdirSync(join(home,"box/dev/shm"))).toEqual([]),{timeout:5000});
        warn.mockClear();
        const next = await start();
        await vi.waitFor(() => expect(warn).toHaveBeenCalled(),{timeout:5000});
        expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Files of an earlier session could not be copied"));
        expect(readFileSync(join(session,"notes.md"),"utf8")).toBe("only copy");
        next.dispose();
    } finally { chmodSync(profile,0o700); }
    warn.mockClear();
    const last = await start();
    await vi.waitFor(() => expect(existsSync(session)).toBe(false),{timeout:5000});
    expect(readFileSync(join(profile,"notes.md"),"utf8")).toBe("only copy");
    last.dispose();
    expect(warn).not.toHaveBeenCalled();
});

/** The folder of a session of Claude that is over. */
function earlier(n: number, container = box) {
    const session = container.path("/home/ccc/.ccc-session-00000000-0000-4000-8000-00000000000" + n), profile = container.path("/home/ccc/.claude");
    mkdirSync(session);
    mkdirSync(join(profile,"projects"),{recursive:true});
    symlinkSync(join(profile,"projects"),join(session,"projects"));
    return {session,profile};
}

it("moves work of earlier sessions to a second name if the profile has its own by now, and says where", {timeout:30000}, async () => {
    const warn = vi.spyOn(console,"error").mockImplementation(() => {});
    logins.claude("A",Date.now() + hour); logins.claudeProfile("work","own",Date.now() + hour);
    const all = [earlier(1),earlier(2)], {profile} = all[0];
    for (const [n,{session}] of all.entries()) {
        writeFileSync(join(session,`notes-${n}.md`),"only copy");
        writeFileSync(join(profile,`notes-${n}.md`),"other session");
    }
    const staged = await stageLogin({...claude("A"),shared:true,profile:"work"},"container",box.runner,logins.host);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2),{timeout:5000});
    expect(warn.mock.calls.flat()).toEqual(all.map(({session},n) => expect.stringContaining(
        `notes-${n}.md of an earlier session did not get its own name in the profile. It is kept in ${join(profile,second(session))} `)));
    for (const [n,{session}] of all.entries()) {
        expect(existsSync(session)).toBe(false);
        expect(readFileSync(join(profile,second(session),`notes-${n}.md`),"utf8")).toBe("only copy");
        expect(readFileSync(join(profile,`notes-${n}.md`),"utf8")).toBe("other session");
    }
    staged.dispose();
});

it("loses no work if CCC is killed and nobody reads what the cleanup prints", {timeout:30000}, async () => {
    logins.claude("A",Date.now() + hour); logins.claudeProfile("work","own",Date.now() + hour);
    const request = {...claude("A"),shared:true,profile:"work"};
    const child = spawn(process.execPath,["--import",import.meta.resolve("tsx"),fileURLToPath(new URL("helpers/staging-process.ts",import.meta.url)),
        JSON.stringify({request,host:logins.host,root:join(home,"box")})],{env:{...process.env,HOME:home},stdio:["ignore","pipe","inherit"]});
    const killed = String((await once(child.stdout!,"data"))[0]).trim(), profile = box.path("/home/ccc/.claude");
    writeFileSync(join(killed,"notes.md"),"killed");
    writeFileSync(join(profile,"notes.md"),"other session");
    child.kill("SIGKILL");
    await vi.waitFor(() => expect(readdirSync(join(home,"box/dev/shm"))).toEqual([]),{timeout:5000});
    expect(existsSync(killed)).toBe(false);
    expect(readFileSync(join(profile,second(killed),"notes.md"),"utf8")).toBe("killed");
    // The same for a reader that goes away in the middle.
    const {session} = earlier(1);
    for (const name of ["a.md","b.md","c.md"]) { writeFileSync(join(session,name),"mine"); writeFileSync(join(profile,name),"other"); }
    const retry = box.runner.spawn(["exec","c","/bin/sh","-c",retryEarlier],{stdio:["ignore","pipe","inherit"]});
    retry.stdout!.destroy();
    await once(retry,"exit");
    expect([existsSync(session),readdirSync(join(profile,second(session))).sort()]).toEqual([false,["a.md","b.md","c.md"]]);
});

it("says that work is still on its way if the end of a session takes too long, and does not lose it", {timeout:30000}, async () => {
    const warn = vi.spyOn(console,"error").mockImplementation(() => {});
    logins.claude("A",Date.now() + hour); logins.claudeProfile("work","own",Date.now() + hour);
    const done = join(home,"done"), slow = join(home,"slow-cp"), profile = box.path("/home/ccc/.claude");
    writeFileSync(slow,`#!/bin/sh\nwhile [ ! -e "${done}" ]; do /bin/sleep 0.05; done\nexec /bin/cp "$@"\n`,{mode:0o700});
    const slowly = (args: string[]) => args.map(arg => arg.replaceAll("/bin/cp",slow));
    const runner = {
        spawn: (args: string[],options: object) => box.runner.spawn(slowly(args),options),
        // The limit ends the client. The script in the container goes on.
        spawnSync(args: string[],options: object) {
            const output = join(home,"output"), started = ["exec","c","/bin/sh","-c",
                'out="$1"; shift; "$@" >"$out" 2>/dev/null & /bin/sleep 1; /bin/cat "$out"',"x",output];
            const {stdout} = box.runner.spawnSync([...started,...slowly(args).slice(2)],options as {encoding: "utf8"});
            return {status:null,stdout};
        },
    } as unknown as BoundNativeRuntimeRunner;
    try {
        const staged = await stageLogin({...claude("A"),shared:true,profile:"work"},"container",runner,logins.host), session = folder(staged);
        writeFileSync(join(session,"notes.md"),"mine");
        writeFileSync(join(profile,"notes.md"),"other");
        staged.dispose();
        expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/login of this session is removed\. Its files are still on their way/));
        writeFileSync(done,"");
        await vi.waitFor(() => expect(existsSync(session)).toBe(false),{timeout:10000});
        expect(readFileSync(join(profile,second(session),"notes.md"),"utf8")).toBe("mine");
    } finally { writeFileSync(done,""); }
});

/** Every file below a folder with its text, without copies that are not complete. */
function filesOf(root: string, name = ""): Record<string, string> {
    return Object.assign({},...readdirSync(join(root,name),{withFileTypes:true}).filter(e => !e.name.startsWith(".ccc-keep-") && !e.isSymbolicLink())
        .filter(e => e.isDirectory() || e.isFile()).map(e => e.isDirectory() ? filesOf(root,join(name,e.name)) : {[join(name,e.name)]:readFileSync(join(root,name,e.name),"utf8")}));
}

it("has the source or the finished copy after an interruption at any step", {timeout:110000}, async () => {
    const work = {"new/deep/a":"a","taken/c":"mine","settings.json":"mine","tool/notes.md":"of a process"};
    /** Ends the shell after the change with this number. 0: never. Returns how many there were. */
    async function interrupted(at: number) {
        const root = join(home,"step-" + at), container = folderContainer(root), count = join(root,"count");
        const {session,profile} = earlier(1,container), id = session.split("/").at(-1)!;
        // Every program that changes something. Nothing changes between them.
        const counted = ["cp","mv","rm","mkdir","chmod"].reduce((text,name) => {
            writeFileSync(join(root,name),`#!/bin/sh\n/bin/${name} "$@"; s=$?\nread -r n <"${count}"; n=$((n + 1)); echo "$n" >"${count}"\n`
                + `if [ "$n" = ${at} ]; then kill -9 $PPID; fi\nexit $s\n`,{mode:0o700});
            return text.replaceAll(new RegExp(`/bin/${name}(?= )`,"g"),join(root,name));
        },endFolder("claude"));
        for (const [name,text] of Object.entries(work)) { mkdirSync(join(session,name,".."),{recursive:true}); writeFileSync(join(session,name),text); }
        execFileSync("/usr/bin/mkfifo",[join(session,"tool/control")]);
        writeFileSync(join(session,".credentials.json"),"login");
        mkdirSync(join(profile,"taken"));
        for (const name of ["taken/c","settings.json"]) writeFileSync(join(profile,name),"other");
        writeFileSync(count,"0\n");
        const run = (script: string, args: string[] = []) => once(
            container.runner.spawn(["exec","c","/bin/sh","-c",script,"x",...args],{stdio:"ignore"}),"exit");
        await run(counted,["/dev/shm/x","/home/ccc/" + id,"/home/ccc/.claude"]);
        const now = existsSync(session) ? filesOf(session) : {}, there = filesOf(profile);
        for (const [name,text] of Object.entries(work)) {
            const copies = [name,join(second(session),name),join("ccc-kept/latest",name)].map(place => there[place]);
            expect([now[name],...copies],`${name} at ${at}`).toContain(text);
        }
        // A later start of another session does the rest.
        await run(retryEarlier);
        expect(filesOf(profile),`profile at ${at}`).toEqual({"new/deep/a":"a","taken/c":"other",[join(second(session),"taken/c")]:"mine",[join(second(session),"tool/notes.md")]:"of a process",
            "settings.json":"other","ccc-kept/latest/settings.json":"mine"});
        expect(readdirSync(profile).filter(name => name.startsWith(".")),`incomplete at ${at}`).toEqual([]);
        expect(readdirSync(container.path("/home/ccc")),`home at ${at}`).toEqual([".claude"]);
        return Number(readFileSync(count,"utf8"));
    }
    const steps = await interrupted(0);
    expect(steps).toBeGreaterThan(15);
    for (let first = 1; first <= steps; first += 10) {
        await Promise.all(Array.from({length:Math.min(10,steps - first + 1)},(_,i) => interrupted(first + i)));
    }
});

it("keeps of a file that the CLI writes again and again only the newest version", () => {
    const {session,profile} = earlier(1), id = session.split("/").at(-1)!, kept = join(profile,"ccc-kept/latest/settings.json");
    writeFileSync(join(profile,"settings.json"),"profile");
    const end = (text: string, time: number) => {
        mkdirSync(session,{recursive:true});
        writeFileSync(join(session,"settings.json"),text);
        utimesSync(join(session,"settings.json"),time,time);
        const args = ["/dev/shm/x","/home/ccc/" + id,"/home/ccc/.claude"];
        return box.runner.spawnSync(["exec","c","/bin/sh","-c",endFolder("claude"),"x",...args],{encoding:"utf8"}).stdout;
    };
    expect(end("first",1000)).toContain(kept);
    expect(end("third",3000)).toContain(kept);
    // Work of an earlier session that was moved late.
    expect(end("second",2000)).toBe(loginRemoved + "\n");
    expect(end("profile",4000)).toBe(loginRemoved + "\n");
    expect([readdirSync(join(profile,"ccc-kept")),readFileSync(kept,"utf8")]).toEqual([["latest"],"third"]);
});

it("keeps a folder in which a process had a socket, but does not share it with later sessions", () => {
    const {session,profile} = earlier(1), id = session.split("/").at(-1)!;
    mkdirSync(join(session,"tool"));
    writeFileSync(join(session,"tool/notes.md"),"mine");
    execFileSync("/usr/bin/mkfifo",[join(session,"tool/control"),join(session,"pipe")]);
    box.runner.spawnSync(["exec","c","/bin/sh","-c",endFolder("claude"),"x","/dev/shm/x","/home/ccc/" + id,"/home/ccc/.claude"]);
    expect(filesOf(profile)).toEqual({[join(second(session),"tool/notes.md")]:"mine"});
    expect(existsSync(session)).toBe(false);
});

it("removes nothing of a folder that it does not recognize, except its login", () => {
    const session = box.path("/home/ccc/.ccc-session-1");
    mkdirSync(session);
    for (const name of ["notes.md","auth.json"]) writeFileSync(join(session,name),name);
    expect(box.runner.spawnSync(["exec","c","/bin/sh","-c",retryEarlier],{encoding:"utf8"}).stdout.trim()).toBe(box.path("/home/ccc/ccc-kept/1"));
    expect(filesOf(box.path("/home/ccc"))).toEqual({"ccc-kept/1/notes.md":"notes.md"});
});

it("moves what a container keeps per account into the profile before the container is removed", () => {
    const store = (name: string) => box.path("/home/ccc/.ccc-mac-" + name);
    for (const folder of ["conversations","brain"]) mkdirSync(join(store("one"),folder),{recursive:true});
    writeFileSync(join(store("one"),"conversations/1"),"turn");
    mkdirSync(join(store("empty"),"projects"),{recursive:true});
    for (let i = 0; i < 2; i++) {
        box.runner.spawnSync(["exec","c","/bin/sh","-c",emptyContainer,"x","day-container"]);
        expect(filesOf(box.path("/home/ccc"))).toEqual({".gemini/ccc-kept/day-container/account-one/conversations/1":"turn"});
        expect(readdirSync(box.path("/home/ccc"))).toEqual([".gemini"]);
    }
});

it("moves the home of an Antigravity account without its logins, sockets and links to the profile", () => {
    const at = box.path("/home/ccc/.ccc-mac-one/home"), cli = join(at,".gemini/antigravity-cli"), gemini = box.path("/home/ccc/.gemini");
    mkdirSync(cli,{recursive:true}); mkdirSync(join(at,"app/run"),{recursive:true}); mkdirSync(box.path("/home/ccc/.ccc-mac-one/conversations"));
    mkdirSync(gemini); writeFileSync(join(gemini,"GEMINI.md"),"profile"); symlinkSync(join(gemini,"GEMINI.md"),join(at,".gemini/GEMINI.md"));
    symlinkSync("main.go",join(at,"app/own-link"));
    for (const file of ["antigravity-oauth-token","oauth_creds.json","settings.json"]) writeFileSync(join(cli,file),file);
    writeFileSync(join(at,"app/main.go"),"code");
    execFileSync("/usr/bin/mkfifo",[join(at,"app/run/control")]);
    box.runner.spawnSync(["exec","c","/bin/sh","-c",emptyContainer,"x","day-container"]);
    const kept = join(gemini,"ccc-kept/day-container/account-one/home");
    expect(readdirSync(kept,{recursive:true,encoding:"utf8"}).sort()).toEqual([".gemini",".gemini/antigravity-cli",
        ".gemini/antigravity-cli/settings.json","app","app/main.go","app/own-link","app/run"]);
    expect(existsSync(box.path("/home/ccc/.ccc-mac-one"))).toBe(false);
});

it("starts and ends a session while work of an earlier one is still being copied", {timeout:30000}, async () => {
    const warn = vi.spyOn(console,"error").mockImplementation(() => {});
    logins.claude("A",Date.now() + hour); logins.claudeProfile("work","own",Date.now() + hour);
    const {session} = earlier(1), copying = join(home,"copying"), done = join(home,"done"), slow = join(home,"slow-cp");
    writeFileSync(join(session,"large.md"),"much");
    // Stands for a large folder with a file that cannot be copied. It ends when the test says so.
    writeFileSync(slow,`#!/bin/sh\n: > "${copying}"\nwhile [ ! -e "${done}" ]; do /bin/sleep 0.05; done\nexit 1\n`,{mode:0o700});
    const runner = {...box.runner,spawn(args: string[],options: object) {
        return box.runner.spawn(args.map(arg => arg.replaceAll("/bin/cp",slow)),options);
    }} as unknown as BoundNativeRuntimeRunner;
    try {
        const staged = await stageLogin({...claude("A"),shared:true,profile:"work"},"container",runner,logins.host);
        await vi.waitFor(() => expect(existsSync(copying)).toBe(true),{timeout:5000});
        expect(readFileSync(join(folder(staged),".credentials.json"),"utf8")).toContain("access-of-A");
        staged.dispose();
        expect([existsSync(folder(staged)),existsSync(session),warn.mock.calls]).toEqual([false,true,[]]);
    } finally { writeFileSync(done,""); }
    await vi.waitFor(() => expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Files of an earlier session could not be copied")),{timeout:5000});
    expect(readFileSync(join(session,"large.md"),"utf8")).toBe("much");
});

it("moves the rest when one file cannot be copied, and does not take what it moved for work of another session", () => {
    const id = "/home/ccc/.ccc-session-00000000-0000-4000-8000-000000000001", session = box.path(id), profile = join(home,"profile");
    mkdirSync(profile); mkdirSync(join(session,"a-folder"),{recursive:true});
    writeFileSync(join(session,"a-folder/file"),"moved");
    chmodSync(join(session,"a-folder"),0o500);
    writeFileSync(join(session,"closed.md"),"closed",{mode:0});
    const end = () => box.runner.spawnSync(["exec","c","/bin/sh","-c",endFolder("claude"),"ccc-login","/dev/shm/x",id,profile],{encoding:"utf8"});
    for (let i = 0; i < 2; i++) {
        expect(end()).toMatchObject({status:unsaved,stdout:loginRemoved + "\n"});
        expect([readdirSync(session),readdirSync(profile)]).toEqual([["closed.md"],["a-folder"]]);
    }
    chmodSync(join(session,"closed.md"),0o600);
    expect(end()).toMatchObject({status:0,stdout:loginRemoved + "\n"});
    expect([existsSync(session),readdirSync(profile).sort()]).toEqual([false,["a-folder","closed.md"]]);
});

it("goes on when the system has no file descriptor left for a renewal", async () => {
    vi.useFakeTimers({toFake:["setInterval","clearInterval"]});
    const warn = vi.spyOn(console,"error").mockImplementation(() => {});
    logins.claude("A",Date.now() + hour);
    let full = false;
    const runner = {...box.runner,spawn(...args: Parameters<typeof box.runner.spawn>) {
        if (!full) return box.runner.spawn(...args);
        // What Node.js returns then: no streams, and the event a moment later.
        const child = new EventEmitter();
        process.nextTick(() => child.emit("error",Object.assign(new Error("spawn EMFILE"),{code:"EMFILE"})));
        return child;
    }} as unknown as BoundNativeRuntimeRunner;
    const staged = await stageLogin(claude("A"),"container",runner,logins.host);
    full = true;
    logins.claude("A",Date.now() + 60_000);
    vi.advanceTimersByTime(60_000);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining("Cannot renew the login")),{timeout:15000});
    staged.dispose();
});

it("delivers a renewed login to the running session and never switches its account", async () => {
    vi.useFakeTimers({toFake:["setInterval","clearInterval"]});
    const warn = vi.spyOn(console,"error").mockImplementation(() => {});
    logins.claude("A",Date.now() + hour);
    const staged = await stageLogin(claude("A"),"container",box.runner,logins.host);
    const token = () => JSON.parse(readFileSync(join(folder(staged),".credentials.json"),"utf8")).claudeAiOauth.accessToken;
    expect(token()).toBe("access-of-A");
    // Some programs replace a file instead of writing to it.
    rmSync(join(folder(staged),".credentials.json"));
    writeFileSync(join(folder(staged),".credentials.json"),readFileSync(join(home,"keychain.json")));
    logins.claude("A",Date.now() + 60_000);
    vi.advanceTimersByTime(60_000);
    // Three programs run one after the other for this.
    await vi.waitFor(() => expect(token()).toMatch(/^access-\d/),{timeout:15000});
    expect(lstatSync(join(folder(staged),".credentials.json")).isSymbolicLink()).toBe(true);
    expect(logins.refreshes).toHaveLength(1);
    const kept = token();
    logins.claude("B",Date.now() + hour);
    // The look of a minute is left out while the one before it still ends. The next minute looks again.
    await vi.waitFor(() => {
        vi.advanceTimersByTime(60_000);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("No account switch"));
    });
    expect(token()).toBe(kept);
    staged.dispose();
});

it("removes the temporary login when the session process is killed", {timeout:30000}, async () => {
    logins.claude("A",Date.now() + hour);
    const child = spawn(process.execPath,["--import",import.meta.resolve("tsx"),fileURLToPath(new URL("helpers/staging-process.ts",import.meta.url)),
        JSON.stringify({request:claude("A"),host:logins.host,root:join(home,"box")})],{env:{...process.env,HOME:home},stdio:["ignore","pipe","inherit"]});
    const session = String((await once(child.stdout!,"data"))[0]).trim();
    expect(existsSync(join(session,".credentials.json"))).toBe(true);
    child.kill("SIGKILL");
    await vi.waitFor(() => expect(existsSync(session)).toBe(false),{timeout:5000});
});

it("keeps MCP and trust settings only from the profile, and refuses a login that changed or a broken container", async () => {
    logins.claude("A",Date.now() + hour);
    await expect(stageLogin(claude("B"),"container",box.runner,logins.host)).rejects.toThrow("no longer signed in");
    const broken = {spawn() { throw new Error("access-of-A"); },spawnSync() { throw new Error("access-of-A"); }} as unknown as BoundNativeRuntimeRunner;
    await expect(stageLogin(claude("A"),"container",broken,logins.host)).rejects.toThrow(/^Could not stage the login/);
    appendFileSync(join(home,"keychain.json"),"broken");
    await expect(stageLogin(claude("A"),"container",box.runner,logins.host)).rejects.toThrow(/^Could not stage the login/);
    expect(readdirSync(join(home,"box/dev/shm"))).toEqual([]);
});
