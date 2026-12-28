import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from "vitest";
import type { BoundNativeSpawnSync } from "../container-runtime.js";
import { formatContainerLifecycleCommandHint } from "../container-restart-guidance.js";
import { reportKept, rescueWork } from "../credentials/adapters/kept-work.js";
import { folderContainer } from "./helpers/login-container.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// These scripts run in a Linux container. Windows has neither their shell nor their programs.
const inContainer = it.skipIf(process.platform === "win32");
let home: string, box: ReturnType<typeof folderContainer>, calls: string[], broken: string | undefined, many: string, mounts: object[], labels: object | null;
let warn: MockInstance<typeof console.error>;
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    box = folderContainer(join(home,"box"));
    calls = [];
    broken = undefined;
    many = "";
    mounts = [".claude",".codex",".gemini"].map(name => ({Destination:"/home/ccc/" + name,Source:"/Users/me/" + name}));
    labels = null;
    warn = vi.spyOn(console,"error").mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

const inside = (name: string) => box.path("/home/ccc/" + name);
/** Docker with one stopped container. Its scripts run in the folder. */
const docker = ((args: string[],options: {maxBuffer?: number}) => {
    if (args[0] === "container") return {status:0,stdout:JSON.stringify(args[3].includes("Labels") ? labels : mounts)};
    calls.push(args[0]);
    if (args[0] === broken) return {status:1,stdout:""};
    if (args[0] === "diff") {
        // Folders of this computer are not among the changes.
        const own = readdirSync(inside(""),{recursive:true,encoding:"utf8"}).map(name => "/home/ccc/" + name)
            .filter(path => !mounts.some(mount => path.startsWith((mount as {Destination: string}).Destination + "/")));
        const stdout = ["C /home","C /home/ccc",...own.map(path => "A " + path),""].join("\n") + many;
        return stdout.length > (options.maxBuffer ?? 1024 * 1024) ? {status:null,error:new Error("ENOBUFS"),stdout:""} : {status:0,stdout};
    }
    if (args[0] !== "exec") return {status:0,stdout:""};
    const done = box.runner.spawnSync(args,{...options,encoding:"utf8"});
    return {...done,stdout:done.stdout.replaceAll(inside(""),"/home/ccc/")};
}) as unknown as BoundNativeSpawnSync;
function stoppedSession() {
    mkdirSync(inside(".ccc-session-1"));
    mkdirSync(inside(".claude/projects"),{recursive:true});
    // The link that every session of Claude has.
    symlinkSync(inside(".claude/projects"),inside(".ccc-session-1/projects"));
    writeFileSync(inside(".ccc-session-1/notes.md"),"only copy");
}

it("does not start a container without work of sessions before its removal", () => {
    mkdirSync(inside(".claude"));
    rescueWork(docker,"0123456789abcdef","docker");
    expect(calls).toEqual(["diff"]);
});

inContainer("moves work of sessions into the profile before a container is removed", () => {
    stoppedSession();
    mkdirSync(inside(".ccc-mac-one/conversations"),{recursive:true});
    writeFileSync(inside(".ccc-mac-one/conversations/1"),"turn");
    rescueWork(docker,"0123456789abcdef","docker");
    expect(calls).toEqual(["diff","start","exec","stop","diff"]);
    expect(readFileSync(inside(".claude/notes.md"),"utf8")).toBe("only copy");
    const [folder] = readdirSync(inside(".gemini/ccc-kept"));
    expect(folder).toMatch(/^\d{4}-\d\d-\d\d-0123456789ab$/);
    expect(readFileSync(inside(`.gemini/ccc-kept/${folder}/account-one/conversations/1`),"utf8")).toBe("turn");
});

inContainer.each(["diff","start","exec","stop"])("refuses the removal if it cannot prove that no work is left: %s fails", command => {
    stoppedSession();
    broken = command;
    expect(() => rescueWork(docker,"0123456789abcdef","docker")).toThrow("It was not removed. Copy what you need out of it, then remove it with `docker rm 0123456789abcdef`.");
    // The user asked for the removal in any case.
    expect(() => rescueWork(docker,"0123456789abcdef","docker",true)).not.toThrow();
    expect(existsSync(inside(command === "stop" || command === "diff" ? ".claude/notes.md" : ".ccc-session-1/notes.md"))).toBe(true);
});

const said = () => warn.mock.calls.flat().join("\n");

inContainer.each([false,true])("checks a container with very many changed files like any other, forced: %s", force => {
    many = "A /home/ccc/.npm/_cacache/content-v2/sha512/00/11/of-some-package\n".repeat(30_000);
    rescueWork(docker,"0123456789abcdef","docker",force);
    expect([calls,said()]).toEqual([["diff"],""]);
    stoppedSession();
    rescueWork(docker,"0123456789abcdef","docker",force);
    expect(calls).toEqual(["diff","diff","start","exec","stop","diff"]);
    expect(readFileSync(inside(".claude/notes.md"),"utf8")).toBe("only copy");
});

inContainer("still moves the work if the container is removed in any case and the check fails", () => {
    stoppedSession();
    broken = "diff";
    rescueWork(docker,"0123456789abcdef","docker",true);
    expect(calls).toEqual(["diff","start","exec","stop","diff"]);
    expect(readFileSync(inside(".claude/notes.md"),"utf8")).toBe("only copy");
    expect(said()).toContain("CCC could not check whether the container still has work of earlier sessions. If it has any, this work is removed");
});

inContainer("moves what an Antigravity session left in its home out of the container, and says where", () => {
    mkdirSync(inside(".ccc-mac-one/home"),{recursive:true});
    mkdirSync(inside(".ccc-mac-one/conversations"));
    writeFileSync(inside(".ccc-mac-one/conversations/1"),"turn");
    writeFileSync(inside(".ccc-mac-one/home/report.md"),"only copy");
    rescueWork(docker,"0123456789abcdef","docker");
    expect(readdirSync(inside(""))).toEqual([".gemini"]);
    const [folder] = readdirSync(inside(".gemini/ccc-kept"));
    expect(readFileSync(inside(`.gemini/ccc-kept/${folder}/account-one/home/report.md`),"utf8")).toBe("only copy");
    expect(warn.mock.calls.flat()).toEqual([
        expect.stringMatching(/account-one of an earlier session .* It is kept in \/Users\/me\/\.gemini\/ccc-kept\/[\d-]+-0123456789ab\.$/),
    ]);
});

inContainer("leaves hidden files of an Antigravity home in the container, and names them", () => {
    const at = inside(".ccc-mac-one/home");
    mkdirSync(inside(".ccc-mac-one/conversations"),{recursive:true});
    for (const file of [".netrc",".config/gh/hosts.yml",".gemini/.env",".gemini/.credentials.json","app/.git/HEAD"]) {
        mkdirSync(join(at,file,".."),{recursive:true});
        writeFileSync(join(at,file),file);
    }
    // Whoever removes the container loses them, so the user has to say it.
    expect(() => rescueWork(docker,"0123456789abcdef","docker")).toThrow(/^Hidden files of earlier sessions are only in the container, in \/home\/ccc\/\.ccc-hidden-[^/]+\. It was not removed\. Copy what you need out of it, then remove it with `docker rm /);
    expect(() => rescueWork(docker,"0123456789abcdef","docker",true)).not.toThrow();
    const [folder] = readdirSync(inside(".gemini/ccc-kept")), kept = inside(`.gemini/ccc-kept/${folder}/account-one/home`);
    const files = (root: string) => readdirSync(root,{recursive:true,withFileTypes:true}).filter(f => f.isFile()).map(f => f.name).sort();
    expect([readdirSync(kept).sort(),files(kept)]).toEqual([[".gemini","app"],["HEAD"]]);
    const [hidden] = readdirSync(inside("")).filter(name => name.startsWith(".ccc-hidden-")), aside = inside(hidden + "/home");
    for (const file of [".netrc",".config/gh/hosts.yml",".gemini/.env"]) expect(readFileSync(join(aside,file),"utf8")).toBe(file);
    expect(existsSync(join(aside,".gemini/.credentials.json"))).toBe(false);
    expect(said().replace(".netrc, .config",".config, .netrc")).toContain(".config, .netrc of an earlier session can hold logins, so CCC did not copy them to this computer. "
        + `They are in /home/ccc/${hidden}/home of`);
});

inContainer("changes nothing in an Antigravity home whose copy fails, and tries again at the next removal", () => {
    const at = inside(".ccc-mac-one/home"), files = [".config/gh/hosts.yml",".gemini/.env",".netrc","notes.md"];
    mkdirSync(inside(".ccc-mac-one/conversations"),{recursive:true});
    for (const file of files) {
        mkdirSync(join(at,file,".."),{recursive:true});
        writeFileSync(join(at,file),file);
    }
    mkdirSync(inside(".gemini"));
    // Nothing can be written there.
    writeFileSync(inside(".gemini/ccc-kept"),"");
    expect(() => rescueWork(docker,"0123456789abcdef","docker")).toThrow("It was not removed.");
    expect(files.filter(file => existsSync(join(at,file)))).toEqual(files);
    expect(readdirSync(inside("")).sort()).toEqual([".ccc-mac-one",".gemini"]);
    expect(said()).toBe("");
    rmSync(inside(".gemini/ccc-kept"));
    expect(() => rescueWork(docker,"0123456789abcdef","docker")).toThrow("Hidden files of earlier sessions are only in the container");
    expect(existsSync(at)).toBe(false);
});

inContainer("copies the rest of an Antigravity home that has hidden folders without write permission", () => {
    const at = inside(".ccc-mac-one/home");
    mkdirSync(inside(".ccc-mac-one/conversations"),{recursive:true});
    mkdirSync(join(at,".zro"),{recursive:true});
    writeFileSync(join(at,".zro/file"),"text");
    writeFileSync(join(at,"notes.md"),"only copy");
    chmodSync(join(at,".zro"),0o500);
    expect(() => rescueWork(docker,"0123456789abcdef","docker")).toThrow("Hidden files of earlier sessions are only in the container");
    const [folder] = readdirSync(inside(".gemini/ccc-kept"));
    expect(readdirSync(inside(`.gemini/ccc-kept/${folder}/account-one/home`))).toEqual(["notes.md"]);
    expect(said()).toContain(".zro of an earlier session can hold logins");
});

inContainer("copies nothing of an Antigravity home that has only hidden files", () => {
    mkdirSync(inside(".ccc-mac-one/conversations"),{recursive:true});
    mkdirSync(inside(".ccc-mac-one/home"));
    writeFileSync(inside(".ccc-mac-one/home/.netrc"),"login");
    expect(() => rescueWork(docker,"0123456789abcdef","docker")).toThrow("Hidden files of earlier sessions are only in the container");
    expect(existsSync(inside(".gemini"))).toBe(false);
    expect(said()).toContain(".netrc of an earlier session can hold logins");
});

inContainer("leaves no folder behind that Docker created again for a project that is gone", () => {
    stoppedSession();
    const project = join(home,"gone/project"), there = join(home,"there");
    mkdirSync(there);
    mounts.push(...[project,there].map(Source => ({Type:"bind",Source,Destination:"/project" + Source})));
    const starting = ((args: string[],options: object) => {
        if (args[0] === "start") mkdirSync(project,{recursive:true});
        return docker(args,options);
    }) as unknown as BoundNativeSpawnSync;
    rescueWork(starting,"0123456789abcdef","docker");
    expect([existsSync(join(home,"gone")),existsSync(there)]).toEqual([false,true]);
    expect(readFileSync(inside(".claude/notes.md"),"utf8")).toBe("only copy");
});

it.runIf(process.platform === "linux")("rescues the work of a container whose SSH agent is gone since the last login", () => {
    stoppedSession();
    const agent = join(home,"ssh-1/agent.1");
    mounts.push({Type:"bind",Source:agent,Destination:"/tmp/ssh-agent.sock"});
    const starting = ((args: string[],options: object) => args[0] === "start" && !existsSync(agent) ? {status:1,stdout:""} : docker(args,options)) as unknown as BoundNativeSpawnSync;
    rescueWork(starting,"0123456789abcdef","docker",true);
    expect(readFileSync(inside(".claude/notes.md"),"utf8")).toBe("only copy");
    expect(existsSync(join(home,"ssh-1"))).toBe(false);
});

it("names the project folder and the profile of the container that stays, not those of the caller", () => {
    stoppedSession();
    broken = "start";
    const project = join(home,"its project");
    mkdirSync(project);
    labels = {"ccc.project.path":project,"ccc.profile":"work"};
    const refused = () => rescueWork(docker,"0123456789abcdef","podman");
    expect(refused).toThrow(formatContainerLifecycleCommandHint({workspacePath:project,runtime:"podman",profile:"work",operation:"rm",force:true}));
    labels = {"ccc.project.path":project,"ccc.profile":""};
    expect(refused).toThrow(formatContainerLifecycleCommandHint({workspacePath:project,runtime:"podman",operation:"rm",force:true}));
    // A command of CCC could not reach the container from here.
    labels = {"ccc.project.path":join(home,"gone"),"ccc.profile":"work"};
    expect(refused).toThrow("then remove it with `podman rm 0123456789abcdef`.");
    labels = {"ccc.project.path":project};
    expect(refused).toThrow("then remove it with `podman rm 0123456789abcdef`.");
});

inContainer("does not call a place in the container kept if the container goes away", () => {
    mkdirSync(inside(".ccc-session-9"));
    writeFileSync(inside(".ccc-session-9/n.md"),"of an unknown kind");
    rescueWork(docker,"0123456789abcdef","docker",true);
    expect(warn.mock.calls).toEqual([[
        "[ccc] The container still has work of earlier sessions in /home/ccc/ccc-kept. This work is removed with the container."]]);
});

inContainer("does not take a profile folder that only the container has for a safe place", () => {
    mounts = [];
    mkdirSync(inside(".ccc-mac-one/projects"),{recursive:true});
    writeFileSync(inside(".ccc-mac-one/projects/1"),"turn");
    expect(() => rescueWork(docker,"0123456789abcdef","docker")).toThrow(/still has work of earlier sessions in \/home\/ccc\/\.claude\/ccc-kept\./);
    expect(said()).toBe("");
});

it("names the folder on this computer where the container has one", () => {
    mounts = [{Destination:"/home/ccc/.claude",Source:"/Users/me/work/claude"}];
    reportKept(["/home/ccc/.claude/ccc-kept/1/notes.md","/home/ccc/.claude/ccc-kept/1/b\u001b[2J.md","/home/ccc/.gemini/ccc-kept/1/x"],"this session",docker,"c");
    expect(warn.mock.calls.flat()).toEqual([
        "[ccc] notes.md, b??2J.md of this session did not get its own name in the profile. It is kept in /Users/me/work/claude/ccc-kept/1.",
        "[ccc] x of this session did not get its own name in the profile. It is kept in /home/ccc/.gemini/ccc-kept/1 in the container.",
    ]);
});

it.each(["/mnt","/run/desktop/mnt/host"])("names the place on a Windows computer as Windows does, for an engine that calls it %s", first => {
    mounts = [{Destination:"/home/ccc/.claude",Source:first + "/c/Users/me/.claude"}];
    const platform = process.platform;
    try {
        Object.defineProperty(process,"platform",{value:"win32"});
        reportKept(["/home/ccc/.claude/ccc-kept/1/notes.md"],"this session",docker,"0123456789abcdef");
    } finally { Object.defineProperty(process,"platform",{value:platform}); }
    expect(warn.mock.lastCall![0]).toContain("It is kept in c:/Users/me/.claude/");
});
