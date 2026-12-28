import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, chownSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BoundNativeSpawnSync } from "../container-runtime.js";
import { createHostCredentialRefresh } from "../credentials/application/host-refresh.js";
import { createNativeHostCredentialRefreshPorts } from "../credentials/adapters/host-refresh.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

const line = vi.hoisted(() => ({ends:""}));
vi.mock("../credentials/adapters/system-line-ends.js",() => ({systemLineEnds:() => line.ends}));

// The container is a folder. Its scripts run in the shell of this computer.
const inContainer = it.skipIf(process.platform === "win32");
let tools: string | undefined, root: string, change: (script: string) => string;
let home: string, project: string, warned: string[], earlier: string;
const inside = (path: string) => join(home,"box",path);
const git = (...args: string[]) => spawnSync("git",args,{cwd:inside("home/ccc"),encoding:"utf8",
    env:{PATH:process.env.PATH,HOME:inside("home/ccc"),GIT_CONFIG_NOSYSTEM:"1"}});
const value = (key: string) => git("config",key).stdout.trim();
const own = () => readFileSync(inside("home/ccc/.gitconfig"),"utf8");
const here = (text: string) => text.replaceAll("/tmp/",inside("tmp/")).replaceAll("/home/ccc",inside("home/ccc"))
    .replaceAll("/usr/local/lib/ccc",inside("usr/local/lib/ccc")).replaceAll("/host-stage",inside("host-stage")).replaceAll("chown ccc:ccc","true");
const docker = ((args: string[],options: object) => {
    if (args[0] === "container") return {status:0,stdout:project + "\n"};
    if (args[0] === "cp") return spawnSync("cp",["-P",args[1],here(args[2].slice(args[2].indexOf(":") + 1))]);
    if (root) writeFileSync(join(home,"root/.gitconfig"),root);
    const env = {...process.env,HOME:join(home,"root"),PATH:tools ?? process.env.PATH};
    return spawnSync("/bin/sh",args.slice(args.indexOf("-c")).map((arg,i) => i === 1 ? change(here(arg)) : ["/tmp/ccc-host-gitconfig","/tmp/.ssh-copy"].includes(arg) ? here(arg) : arg),{...options,cwd:home,env});
}) as unknown as BoundNativeSpawnSync;
const start = () => { createHostCredentialRefresh(createNativeHostCredentialRefreshPorts(() => "docker",docker)).syncGit("box"); };
const host = (text: string, name = ".gitconfig") => writeFileSync(join(home,name),text);

beforeEach(() => {
    home = temporaryHome(); line.ends = root = ""; tools = undefined; change = script => script; warned = [];
    for (const [name,given] of Object.entries({HOME:home,USERPROFILE:home,GIT_CONFIG_NOSYSTEM:"1"})) vi.stubEnv(name,given);
    vi.stubEnv("GIT_CONFIG_GLOBAL",undefined);
    vi.spyOn(console,"error").mockImplementation(text => { warned.push(text); });
    project = join(home,"work/app"); earlier = inside("home/ccc/.gitconfig.ccc-earlier");
    for (const path of [project,inside("home/ccc"),inside("tmp/.ssh-copy"),join(home,"root")]) mkdirSync(path,{recursive:true});
    execFileSync("git",["init","-q",project]);
    // As the image has it.
    writeFileSync(inside("home/ccc/.gitconfig"),"[safe]\n\tdirectory = *\n");
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

inContainer("keeps what was set in the container at the next start, and still follows the computer", () => {
    host("[user]\n\tname = Me\n\temail = one@example.org\n");
    start();
    expect([value("user.email"),value("safe.directory"),existsSync(earlier)]).toEqual(["one@example.org","*",false]);
    git("config","--global","user.email","inside@example.org");
    git("config","--global","alias.st","status");
    host("[user]\n\tname = Myself\n\temail = two@example.org\n");
    start();
    expect(["user.name","user.email","alias.st"].map(value)).toEqual(["Myself","inside@example.org","status"]);
    expect(warned).toEqual([]);
});

// As in a real container: the script runs as root, and the home belongs to somebody else. Nobody but root can try it.
it.skipIf(process.getuid?.() !== 0)("brings the settings as root into the home of the user, and remembers what it brought", () => {
    for (const path of [home,inside(""),inside("home")]) chmodSync(path,0o755);
    for (const path of ["home/ccc","home/ccc/.gitconfig"]) chownSync(inside(path),1000,1000);
    host("[user]\n\tname = Me\n");
    start();
    host("[user]\n\tname = Myself\n");
    start();
    expect(warned).toEqual([]);
    const {uid,gid} = statSync(inside("home/ccc/.gitconfig"));
    expect([uid,gid]).toEqual([1000,1000]);
    expect(own()).toContain("name = Myself");
    expect(readFileSync(inside("usr/local/lib/ccc/host-gitconfig"),"utf8")).toContain("name = Myself");
    expect(readdirSync(inside("home/ccc"))).toEqual([".gitconfig"]);
});

inContainer("changes the user of the program only as the system allows it", () => {
    // In the container it starts as root. Once it is the user, the system refuses to set the groups.
    const rules = `import os
me = [0]
def groups(_):
    if me[0] != 0: raise PermissionError(1, "Operation not permitted")
os.geteuid, os.setgroups, os.setegid, os.seteuid = lambda: me[0], groups, lambda _: None, lambda uid: me.__setitem__(0, uid)
`;
    change = script => script.replace("import fcntl, os",() => rules + "import fcntl, os");
    if (process.getuid!() === 0) chownSync(inside("home/ccc"),1000,1000);
    host("[user]\n\tname = Me\n");
    start();
    expect([value("user.name"),warned,readdirSync(inside("home/ccc")).sort()]).toEqual(["Me",[],[".gitconfig"]]);
});

inContainer("shows programs that ask only for the settings of the user the ones of the computer", () => {
    host("[user]\n\tname = Me\n[include]\n\tpath = more\n[remote \"a.b\"]\n\tfetch = +one\n\tfetch = +two\n");
    start();
    const all = (key: string) => git("config","--global","--get-all",key).stdout.trim().split("\n");
    // A name beside the file still means the file beside ~/.gitconfig.
    writeFileSync(inside("home/ccc/more"),"[alias]\n\tlg = log\n");
    expect([all("user.name"),all("remote.a.b.fetch"),value("alias.lg")]).toEqual([["Me"],["+one","+two"],"log"]);
    host("[user]\n\tname = Me\n[include]\n\tpath = more\n[remote \"a.b\"]\n\tfetch = +three\n\tfetch = +one\n");
    start();
    expect(all("remote.a.b.fetch")).toEqual(["+three","+one"]);
});

inContainer("follows a setting that the computer dropped, and leaves one alone that was dropped in the container", () => {
    host("[user]\n\tname = Me\n[core]\n\tautocrlf = true\n[pull]\n\trebase\n");
    start();
    expect(git("config","--bool","pull.rebase").stdout.trim()).toBe("true");
    git("config","--global","--unset","core.autocrlf");
    host("[user]\n\tname = Myself\n[core]\n\tautocrlf = true\n");
    start();
    start();
    expect(["user.name","core.autocrlf","pull.rebase"].map(value)).toEqual(["Myself","",""]);
});

inContainer("keeps the settings that an earlier CCC mixed with those of the computer", () => {
    host("[user]\n\tname = Me\n");
    writeFileSync(inside("home/ccc/.gitconfig"),"[user]\n\tname = Me\n[safe]\n\tdirectory = *\n[alias]\n\tst = status\n");
    start();
    expect(["user.name","alias.st"].map(value)).toEqual(["Me","status"]);
    expect([existsSync(earlier),warned]).toEqual([false,[]]);
});

inContainer("says so when it replaces a value that an earlier CCC left, and keeps every such file", () => {
    host("[user]\n\temail = new@example.org\n");
    writeFileSync(inside("home/ccc/.gitconfig"),"[user]\n\temail = old@example.org\n[alias]\n\tst = status\n");
    start();
    expect(["user.email","alias.st"].map(value)).toEqual(["new@example.org","status"]);
    expect(readFileSync(earlier,"utf8")).toContain("old@example.org");
    expect(warned.join()).toContain("/home/ccc/.gitconfig.ccc-earlier");
    // Git reads nothing at all of such a file.
    writeFileSync(inside("home/ccc/.gitconfig"),"[user\n");
    start();
    expect(value("user.email")).toBe("new@example.org");
    expect([readFileSync(earlier,"utf8"),readFileSync(earlier + "-2","utf8")]).toEqual([expect.stringContaining("old@example.org"),"[user\n"]);
});

inContainer("adds what is missing to a file that the user put there, once, and never replaces the file", () => {
    host("[user]\n\tname = Me\n\temail = me@example.org\n");
    start();
    const dotfile = inside("home/ccc/dotfiles");
    writeFileSync(dotfile,"# mine\n[user]\n\tname = Dot\n");
    rmSync(inside("home/ccc/.gitconfig"));
    symlinkSync("dotfiles",inside("home/ccc/.gitconfig"));
    start();
    expect([value("user.name"),value("user.email"),readlinkSync(inside("home/ccc/.gitconfig")),own()]).toEqual(["Dot","me@example.org","dotfiles",expect.stringContaining("# mine")]);
    git("config","--global","--unset","user.email");
    start();
    expect([value("user.email"),existsSync(earlier),warned]).toEqual(["",false,[]]);
});

inContainer("goes on from the file that included the settings of the computer", () => {
    const included = inside("usr/local/lib/ccc/host-gitconfig");
    mkdirSync(dirname(included),{recursive:true});
    writeFileSync(included,"[user]\n\tname = Old\n\temail = old@example.org\n");
    writeFileSync(inside("home/ccc/.gitconfig"),`[include]\n\tpath = ${included}\n[user]\n\temail = inside@example.org\n`);
    host("[user]\n\tname = Me\n\temail = me@example.org\n");
    start();
    expect(["user.name","user.email","include.path"].map(value)).toEqual(["Me","inside@example.org",""]);
});

inContainer("knows whether the file still is what CCC wrote", () => {
    const written = () => { try { return readFileSync(inside("usr/local/lib/ccc/gitconfig"),"utf8") === own(); } catch { return false; } };
    host("[user]\n\tname = Me\n");
    start();
    expect(written()).toBe(true);
    host("[user]\n\tname = Myself\n");
    start();
    expect(written()).toBe(true);
    git("config","--global","alias.st","status");
    expect(written()).toBe(false);
    start();
    expect(written()).toBe(false);
});

inContainer("reads settings with a byte order mark behind the ends of lines of the computer", () => {
    line.ends = "[core]\n\tautocrlf = true\n";
    host("\uFEFF[user]\n\tname = Me\n");
    start();
    expect([value("core.autocrlf"),value("user.name"),warned]).toEqual(["true","Me",[]]);
});

inContainer("changes nothing if Git cannot read the settings", () => {
    host("[user]\n\tname = Me\n");
    start();
    host("[user\nname = broken\n");
    start();
    expect(value("user.name")).toBe("Me");
    expect(warned.join()).toContain("failed to install host .gitconfig");
});

inContainer("uses neither the tools of the project nor the settings of root", () => {
    const shims = join(home,"shims"); mkdirSync(shims);
    for (const name of ["python3","git"]) { writeFileSync(join(shims,name),"#!/bin/sh\nexit 1\n"); chmodSync(join(shims,name),0o755); }
    host("[user]\n\tname = Me\n");
    tools = shims + delimiter + process.env.PATH; root = "[user\n";
    start();
    expect([value("user.name"),warned]).toEqual(["Me",[]]);
});

inContainer("brings back what the start of an earlier image emptied, and ends that", () => {
    host("[user]\n\tname = Me\n\temail = me@example.org\n");
    const stage = inside("host-stage/gitconfig"); mkdirSync(dirname(stage));
    // As the entrypoint of that image does it.
    const restart = () => { if (existsSync(stage)) { writeFileSync(inside("home/ccc/.gitconfig"),readFileSync(stage)); git("config","--global","--add","safe.directory","*"); } };
    writeFileSync(stage,""); restart(); start();
    writeFileSync(stage,""); restart();
    expect(value("user.name")).toBe("");
    start();
    expect([value("user.name"),value("user.email"),existsSync(earlier),existsSync(stage),warned]).toEqual(["Me","me@example.org",false,false,[]]);
    git("config","--global","user.email","inside@example.org");
    restart(); start();
    expect(["user.name","user.email"].map(value)).toEqual(["Me","inside@example.org"]);
});

inContainer("tries a change again at the next start if a Git holds the file, and says which file is in the way", () => {
    host("[user]\n\tname = Me\n");
    start();
    const lock = inside("home/ccc/.gitconfig.lock"), before = own();
    writeFileSync(lock,"");
    host("[user]\n\tname = Myself\n[pull]\n\trebase = true\n");
    start();
    expect([own(),readFileSync(lock,"utf8")]).toEqual([before,""]);
    expect(warned.join()).toContain("/home/ccc/.gitconfig.lock is in the way");
    rmSync(lock);
    start();
    expect(["user.name","pull.rebase"].map(value)).toEqual(["Myself","true"]);
});

inContainer("goes on after a start that was stopped while it held the file", () => {
    host("[user]\n\tname = Me\n");
    writeFileSync(inside("home/ccc/.gitconfig.ccc-next"),"half");
    linkSync(inside("home/ccc/.gitconfig.ccc-next"),inside("home/ccc/.gitconfig.lock"));
    start();
    expect([value("user.name"),warned]).toEqual(["Me",[]]);
    expect(readdirSync(inside("home/ccc")).filter(name => name.startsWith(".gitconfig"))).toEqual([".gitconfig"]);
    expect(readdirSync(inside("usr/local/lib/ccc")).sort()).toEqual(["gitconfig","host-gitconfig","host-gitconfig.lock"]);
});

inContainer("changes nothing if one of the values cannot be written, and tries again", () => {
    host("[user]\n\tname = Me\n\temail = one@example.org\n");
    start();
    git("config","--global","alias.st","status");
    const before = own();
    host("[user]\n\tname = Myself\n\temail = two@example.org\n[core]\n\tpager = -x\n");
    // Git fails at the second change.
    change = script => script.replace("def change(*args):","count = [0]\ndef change(*args):\n    count[0] += 1\n    if count[0] == 2: sys.exit(1)\n   ");
    start();
    expect([own(),warned.join()]).toEqual([before,expect.stringContaining("failed to install host .gitconfig")]);
    change = script => script;
    start();
    expect(["user.name","user.email","core.pager","alias.st"].map(value)).toEqual(["Myself","two@example.org","-x","status"]);
});

inContainer("commits as the user does in this folder, also if included files say so", () => {
    host("[user]\n\tname = Me\n\temail = me@home.example\n\tsigningkey = " + join(home,".ssh/id_rsa") + "\n[includeIf \"gitdir:~/work/\"]\n\tpath = .gitconfig-work\n");
    host("[user]\n\temail = me@work.example\n\tsigningkey = " + join(home,".ssh/id_ed25519.pub") + "\n[gpg]\n\tformat = ssh\n",".gitconfig-work");
    // A repository says that only for itself, and the container can read it there.
    execFileSync("git",["-C",project,"config","user.name","Only here"]);
    // Nothing that a repository names is started.
    for (const key of ["core.fsmonitor","core.pager","pager.config","core.editor","alias.config","filter.x.clean"]) execFileSync("git",["-C",project,"config",key,"touch " + join(home,"ran")]);
    for (const name of [".ccc-copy-complete","id_ed25519.pub","id_ed25519"]) writeFileSync(inside("tmp/.ssh-copy/" + name),"");
    start();
    expect(["user.name","user.email","gpg.format"].map(value)).toEqual(["Me","me@work.example","ssh"]);
    // The public half of the key was copied too.
    expect(value("user.signingkey")).toMatch(/\/tmp\/\.ssh-copy\/id_ed25519\.pub$/);
    expect(existsSync(join(home,"ran"))).toBe(false);
});

inContainer("takes the settings from where a link leads", () => {
    host("[user]\n\tname = Me\n","dotfile");
    symlinkSync("dotfile",join(home,".gitconfig"));
    start();
    expect([value("user.name"),warned]).toEqual(["Me",[]]);
});

inContainer("brings the settings in as the root of a container, who becomes its user for the file and must come back", () => {
    // Whoever is not root must not set the groups.
    change = script => script.replace("home = os.stat(os.path.dirname(own))",`acting = [0]
def only_root(*_):
    if acting[0]: raise PermissionError("only root may do this")
os.geteuid, os.setgroups, os.setegid = lambda: acting[0], only_root, only_root
os.seteuid = lambda user: acting.__setitem__(0, user)
class home: st_uid = st_gid = 1000`);
    for (const name of ["Me","Me","Myself"]) {
        host(`[user]\n\tname = ${name}\n`);
        start();
        expect([value("user.name"),warned,readdirSync(inside("home/ccc")).filter(file => file.startsWith(".gitconfig"))]).toEqual([name,[],[".gitconfig"]]);
        expect(git("config","--global","alias.st","status").status).toBe(0);
    }
});
