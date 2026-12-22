import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BoundNativeSpawnSync } from "../container-runtime.js";
import { reportKept, rescueWork } from "../credentials/adapters/kept-work.js";
import { folderContainer } from "./helpers/login-container.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let home: string, box: ReturnType<typeof folderContainer>, calls: string[], broken: string | undefined;
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    box = folderContainer(join(home,"box"));
    calls = [];
    broken = undefined;
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

const inside = (name: string) => box.path("/home/ccc/" + name);
/** Docker with one stopped container. Its scripts run in the folder. */
const docker = ((args: string[],options: object) => {
    calls.push(args[0]);
    if (args[0] === broken) return {status:1,stdout:""};
    if (args[0] === "diff") {
        const names = readdirSync(inside("")).flatMap(name => [`A /home/ccc/${name}`,`A /home/ccc/${name}/projects`]);
        return {status:0,stdout:["C /home","C /home/ccc",...names,""].join("\n")};
    }
    return args[0] === "exec" ? box.runner.spawnSync(args,options) : {status:0,stdout:""};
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
    rescueWork(docker,"0123456789abcdef","work");
    expect(calls).toEqual(["diff"]);
});

it("moves work of sessions into the profile before a container is removed", () => {
    stoppedSession();
    mkdirSync(inside(".ccc-mac-one/conversations"),{recursive:true});
    writeFileSync(inside(".ccc-mac-one/conversations/1"),"turn");
    rescueWork(docker,"0123456789abcdef","work");
    expect(calls).toEqual(["diff","start","exec","stop","diff"]);
    expect(readFileSync(inside(".claude/notes.md"),"utf8")).toBe("only copy");
    const [folder] = readdirSync(inside(".gemini/ccc-kept"));
    expect(folder).toMatch(/^\d{4}-\d\d-\d\d-0123456789ab$/);
    expect(readFileSync(inside(`.gemini/ccc-kept/${folder}/account-one/conversations/1`),"utf8")).toBe("turn");
});

it.each(["diff","start","exec","stop"])("refuses the removal if it cannot prove that no work is left: %s fails", command => {
    stoppedSession();
    broken = command;
    expect(() => rescueWork(docker,"0123456789abcdef","work")).toThrow(/It was not removed\. .*ccc rm --force/);
    // The user asked for the removal in any case.
    expect(() => rescueWork(docker,"0123456789abcdef","work",true)).not.toThrow();
    expect(existsSync(inside(command === "stop" ? ".claude/notes.md" : ".ccc-session-1/notes.md"))).toBe(true);
});

it("names the folder on this computer where it knows it", () => {
    const warn = vi.spyOn(console,"error").mockImplementation(() => {});
    const lines = ["/home/ccc/.claude/ccc-kept/1/notes.md","/home/ccc/.claude/ccc-kept/1/b\u001b[2J.md","/home/ccc/.gemini/ccc-kept/1/x"];
    reportKept(lines,"this session","work");
    reportKept(lines.slice(0,1),"this session");
    expect(warn.mock.calls.flat()).toEqual([
        expect.stringContaining(`notes.md, b??2J.md of this session could not get its own name, because something else has it. It is kept in ${home}/.ccc/profiles/work/claude/ccc-kept/1.`),
        expect.stringContaining("/home/ccc/.gemini/ccc-kept/1 in the container."),
        expect.stringContaining("/home/ccc/.claude/ccc-kept/1 in the container."),
    ]);
});
