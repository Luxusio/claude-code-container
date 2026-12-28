import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { hostProgram, refreshProgramFolders, registeredPaths, windowsProgramFolders, withoutProgramSearch } from "@ccc/device-lab/program-search.js";
import { ask } from "../git/adapters/process.js";
import { initialize } from "../git/adapters/run.js";
import { captureNativeRuntimeInvocation } from "../runtime/adapters/container-runtime-invocation.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

const root = fileURLToPath(new URL("../../",import.meta.url)), windows = process.platform === "win32";
let folder: string;
beforeEach(() => { folder = temporaryHome(); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(folder,{recursive:true,force:true}); });

it("is the first thing that every process of CCC loads", () => {
    for (const file of ["src/index.ts","src/clipboard-server.ts","src/session-ownership-guardian.ts","src/system/composition/server-process.ts","src/terminal/composition/owner-process.ts",
        "src/environment/composition/environment-process.ts","src/server/composition/container-thread.ts","src/plugin/composition/host-process.ts","packages/device-lab/src/broker-entry.ts","device-lab-mcp/server.mjs"]) {
        const [first] = /^import .*$/m.exec(readFileSync(join(root,file),"utf8")) ?? [];
        expect([file,first]).toEqual([file,expect.stringContaining("program-search.")]);
    }
});

it("reads the folders of PATH as Windows does, without those that depend on the current folder", () => {
    expect(windowsProgramFolders('C:\\a;;"D:\\b;c";.;tools;C:rel;\\\\server\\share\\bin;C:/d')).toEqual(["C:\\a","D:\\b;c","\\\\server\\share\\bin","C:\\d"]);
});

it("reads what the registry says about PATH", () => {
    const printed = "\r\nHKEY_LOCAL_MACHINE\\X\r\n    Path    REG_EXPAND_SZ    %SystemRoot%\\system32;%Nothing%\\x;C:\\도구\r\n\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_SZ    C:\\a b;%SystemRoot%\r\n\r\n";
    expect(registeredPaths(printed,{SYSTEMROOT:"C:\\Windows"})).toEqual(["C:\\Windows\\system32;%Nothing%\\x;C:\\도구","C:\\a b;%SystemRoot%"]);
});

it.runIf(windows)("finds a program that was installed after the start, and keeps what it had in front", () => {
    vi.stubEnv("CCC_PROGRAM_FOLDERS","");
    vi.stubEnv("HOME",folder);
    vi.stubEnv("PATH",join(folder,"first"));
    mkdirSync(join(folder,".local","bin"),{recursive:true});
    copyFileSync(join(process.env.SystemRoot!,"System32","hostname.exe"),join(folder,".local","bin","ccc-probe.exe"));
    refreshProgramFolders();
    const [first,...others] = windowsProgramFolders(process.env.PATH!);
    expect(first).toBe(join(folder,"first"));
    expect(others.map(f => f.toLowerCase())).toContain(join(process.env.SystemRoot!,"system32").toLowerCase());
    expect(hostProgram("ccc-probe")).toBe(join(folder,".local","bin","ccc-probe.exe"));
});

it.runIf(windows)("finds Git without a new start, once it is installed", () => {
    vi.stubEnv("CCC_PROGRAM_FOLDERS","");
    vi.stubEnv("HOME",folder);
    vi.stubEnv("PATH",join(folder,"first"));
    mkdirSync(join(folder,".local","bin"),{recursive:true});
    copyFileSync(join(process.env.SystemRoot!,"System32","hostname.exe"),join(folder,".local","bin","ccc-later.exe"));
    // Windows is not asked more often than every three seconds.
    const now = performance.now();
    vi.spyOn(performance,"now").mockReturnValue(now + 10000);
    try { expect(hostProgram("ccc-later")).toBe(join(folder,".local","bin","ccc-later.exe")); }
    finally { vi.restoreAllMocks(); }
});

it.runIf(existsSync("/usr/bin/git") && process.platform === "linux")("does not take the offer of macOS to install Git for Git", async () => {
    vi.stubEnv("PATH","/usr/bin");
    const system = Object.getOwnPropertyDescriptor(process,"platform")!;
    Object.defineProperty(process,"platform",{...system,value:"darwin"});
    // This computer has no xcode-select, so it names no folder with a Git.
    try { expect(existsSync(hostProgram("git"))).toBe(false); }
    finally { Object.defineProperty(process,"platform",system); }
});

it("says that Git is missing when a folder is to keep its changes", async () => {
    vi.stubEnv("PATH",folder);
    vi.stubEnv("CCC_PROGRAM_FOLDERS","given");
    await expect(initialize(folder)).rejects.toMatchObject({code:"git-missing"});
});

it("leaves the terminals of the user as they were", () => {
    expect(withoutProgramSearch({NODEFAULTCURRENTDIRECTORYINEXEPATH:"ccc",A:"1"})).toEqual({A:"1"});
    expect(withoutProgramSearch({NoDefaultCurrentDirectoryInExePath:"1"})).toEqual({NoDefaultCurrentDirectoryInExePath:"1"});
});

it.runIf(windows)("uses the installed programs in every folder", async () => {
    const other = join(process.env.SystemRoot!,"System32","hostname.exe");
    vi.stubEnv("NoDefaultCurrentDirectoryInExePath",undefined);
    for (const name of ["git.exe","docker.exe","podman.exe"]) copyFileSync(other,join(folder,name));
    const {out,code} = await ask(["rev-parse","--git-dir"],{cwd:folder});
    // Git itself says that this is no repository. The other program would succeed.
    expect([code,out.toString()]).toEqual([128,""]);
    expect(basename(hostProgram("git")).toLowerCase()).toBe("git.exe");
    vi.stubEnv("PATH",".;" + join(folder,"none"));
    vi.stubEnv("CCC_PROGRAM_FOLDERS","given");
    expect(hostProgram("git")).toBe("git");
    expect(() => captureNativeRuntimeInvocation("docker",{cwd:folder})).toThrow();
});

it.runIf(windows)("does the same for programs that are started by name", () => {
    mkdirSync(join(folder,"project"));
    copyFileSync(join(process.env.SystemRoot!,"System32","hostname.exe"),join(folder,"project","only-here.exe"));
    const built = join(root,"packages/device-lab/dist/program-search.js");
    if (!existsSync(built)) return;
    const env = {...process.env};
    for (const name of Object.keys(env)) if (/^nodefaultcurrent/i.test(name)) delete env[name];
    const start = (first: string) => spawnSync(process.execPath,["--input-type=module","-e",
        first + `const {spawnSync}=await import("node:child_process");process.stdout.write(String(spawnSync("only-here",{cwd:"project"}).error?.code))`],{cwd:folder,env,encoding:"utf8"}).stdout;
    expect(start("")).toBe("undefined");
    expect(start(`await import(${JSON.stringify(new URL("../../packages/device-lab/dist/program-search.js",import.meta.url).href)});`)).toBe("ENOENT");
});
