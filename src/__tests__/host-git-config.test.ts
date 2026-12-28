import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BoundNativeSpawnSync } from "../container-runtime.js";
import { createHostCredentialRefresh } from "../credentials/application/host-refresh.js";
import { createNativeHostCredentialRefreshPorts } from "../credentials/adapters/host-refresh.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

const line = vi.hoisted(() => ({ends:""}));
vi.mock("../credentials/adapters/system-line-ends.js",() => ({systemLineEnds:() => line.ends}));

// The container is a folder. Its scripts run in the shell of this computer.
const inContainer = it.skipIf(process.platform === "win32");
let home: string, project: string, warned: string[];
const inside = (path: string) => join(home,"box",path);
const git = (...args: string[]) => spawnSync("git",args,{cwd:inside("home/ccc"),encoding:"utf8",
    env:{PATH:process.env.PATH,HOME:inside("home/ccc"),GIT_CONFIG_NOSYSTEM:"1"}});
const value = (key: string) => git("config",key).stdout.trim();
const own = () => readFileSync(inside("home/ccc/.gitconfig"),"utf8");
const here = (text: string) => text.replaceAll("/tmp/",inside("tmp/")).replaceAll("/home/ccc",inside("home/ccc"))
    .replaceAll("/usr/local/lib/ccc",inside("usr/local/lib/ccc")).replaceAll("chown ccc:ccc","true");
const docker = ((args: string[],options: object) => {
    if (args[0] === "container") return {status:0,stdout:project + "\n"};
    if (args[0] === "cp") return spawnSync("cp",["-P",args[1],here(args[2].slice(args[2].indexOf(":") + 1))]);
    return spawnSync("/bin/sh",args.slice(args.indexOf("-c")).map((arg,i) => i === 1 || ["/tmp/ccc-host-gitconfig","/tmp/.ssh-copy"].includes(arg) ? here(arg) : arg),{...options,cwd:home});
}) as unknown as BoundNativeSpawnSync;
const start = () => { createHostCredentialRefresh(createNativeHostCredentialRefreshPorts(() => "docker",docker)).syncGit("box"); };
const host = (text: string, name = ".gitconfig") => writeFileSync(join(home,name),text);

beforeEach(() => {
    home = temporaryHome(); line.ends = ""; warned = [];
    for (const [name,given] of Object.entries({HOME:home,USERPROFILE:home,GIT_CONFIG_NOSYSTEM:"1"})) vi.stubEnv(name,given);
    vi.stubEnv("GIT_CONFIG_GLOBAL",undefined);
    vi.spyOn(console,"error").mockImplementation(text => { warned.push(text); });
    project = join(home,"work/app");
    for (const path of [project,inside("home/ccc"),inside("tmp/.ssh-copy")]) mkdirSync(path,{recursive:true});
    execFileSync("git",["init","-q",project]);
    // As the image has it.
    writeFileSync(inside("home/ccc/.gitconfig"),"[safe]\n\tdirectory = *\n");
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

inContainer("keeps what was set in the container at the next start, and still follows the computer", () => {
    host("[user]\n\tname = Me\n\temail = one@example.org\n");
    start();
    expect([value("user.email"),value("safe.directory"),existsSync(inside("home/ccc/.gitconfig.ccc-earlier"))]).toEqual(["one@example.org","*",false]);
    git("config","--global","user.email","inside@example.org");
    git("config","--global","alias.st","status");
    const before = own();
    host("[user]\n\tname = Myself\n\temail = two@example.org\n");
    start();
    expect(own()).toBe(before);
    expect(["user.name","user.email","alias.st"].map(value)).toEqual(["Myself","inside@example.org","status"]);
    expect(warned).toEqual([]);
});

inContainer("keeps a copy of settings that an earlier CCC mixed with those of the computer", () => {
    host("[user]\n\tname = Me\n");
    writeFileSync(inside("home/ccc/.gitconfig"),"[user]\n\tname = Me\n[safe]\n\tdirectory = *\n[alias]\n\tst = status\n");
    start();
    expect(value("user.name")).toBe("Me");
    expect(readFileSync(inside("home/ccc/.gitconfig.ccc-earlier"),"utf8")).toContain("st = status");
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
