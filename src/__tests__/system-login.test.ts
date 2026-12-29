// A temporary HOME and a stand-in launchctl. The real launchd and ~/Library are never touched.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { launchdLogin } from "../system/adapters/login-item.js";
import { systemdLogin } from "../system/adapters/login-linux.js";
import { registryLogin } from "../system/adapters/login-windows.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

const local = it.skipIf(process.platform === "win32");
let home: string, launchctl: string, calls: () => string[];
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    expect(homedir()).toBe(home);
    launchctl = join(home,"launchctl");
    writeFileSync(launchctl,`#!/bin/sh
echo "$@" >> "${home}/calls"
if [ "$1" = print-disabled ]; then cat "${home}/disabled" 2>/dev/null; fi
exit 0
`,{mode:0o755});
    calls = () => existsSync(join(home,"calls")) ? readFileSync(join(home,"calls"),"utf8").trim().split("\n") : [];
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });
const agents = () => join(home,"Library/LaunchAgents");
const item = (entry = join(home,"a & b/dist/index.js"), environment: NodeJS.ProcessEnv = {PATH:"/opt/tools/bin:/usr/bin",LANG:"ko_KR.UTF-8",SECRET_KEY:"do-not-copy"}) =>
    launchdLogin(entry,{launchctl,environment});

local("is off until asked, then writes one private file and never loads it",async () => {
    const login = item();
    expect(await login.state()).toBe("off");
    expect([existsSync(join(home,"Library")),calls()]).toEqual([false,[]]);
    await login.set(true);
    await login.set(true);
    expect(await login.state()).toBe("on");
    const [name,...others] = readdirSync(agents());
    expect(others).toEqual([]);
    const file = join(agents(),name), content = readFileSync(file,"utf8");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(content).not.toContain("do-not-copy");
    expect(new Set(calls().map(line => line.split(" ")[0]))).toEqual(new Set(["enable","print-disabled"]));
    if (process.platform === "darwin") {
        const parsed = JSON.parse(execFileSync("/usr/bin/plutil",["-convert","json","-o","-",file],{encoding:"utf8"}));
        expect(parsed).toMatchObject({RunAtLoad:true,WorkingDirectory:home,EnvironmentVariables:{PATH:"/opt/tools/bin:/usr/bin",LANG:"ko_KR.UTF-8"}});
        expect(parsed.ProgramArguments.slice(1)).toEqual(["--optimize-for-size",join(home,"a & b/dist/system/composition/server-process.js"),"serve"]);
        expect(parsed.KeepAlive).toBeUndefined();
    }
    await login.set(false);
    await login.set(false);
    expect([await login.state(),readdirSync(agents())]).toEqual(["off",[]]);
    expect(calls().some(line => /boot|load|kick/.test(line))).toBe(false);
});

local("tells another installation and a choice in the system settings apart",async () => {
    await item(join(home,"old/dist/index.js")).set(true);
    expect(await item().state()).toBe("other");
    await item().set(true);
    const label = readdirSync(agents())[0].replace(/\.plist$/,"");
    writeFileSync(join(home,"disabled"),`disabled services = {\n\t"${label}.other" => disabled\n\t"${label}" => enabled\n}\n`);
    expect(await item().state()).toBe("on");
    writeFileSync(join(home,"disabled"),`disabled services = {\n\t"${label}" => disabled\n}\n`);
    expect(await item().state()).toBe("blocked");
});

local("notices that the saved Node.js was removed by its version manager",async () => {
    const versioned = join(home,"node & npm/22.1.0/bin"), environment = {PATH:versioned};
    mkdirSync(versioned,{recursive:true});
    symlinkSync(process.execPath,join(versioned,"node"));
    await item(undefined,environment).set(true);
    expect(await item().state()).toBe("on");
    rmSync(join(home,"node & npm"),{recursive:true});
    expect(await item().state()).toBe("stale");
    await item().set(true);
    expect(await item().state()).toBe("on");
});

local("does not say that it is on when launchd did not answer",async () => {
    await item().set(true);
    writeFileSync(launchctl,"#!/bin/sh\nexit 1\n",{mode:0o755});
    await expect(item().state()).rejects.toThrow();
});

local("notices that it does not know a place that this server knows",async () => {
    const before = {PATH:"/usr/bin"}, now = {...before,DOCKER_HOST:"unix:///Users/me/a&b.sock"};
    await item(undefined,before).set(true);
    expect([await item(undefined,{...before,PATH:"/other",SECRET_KEY:"x",CODEX_HOME:join(home,".ccc/profiles/work/codex")}).state(),await item(undefined,now).state()]).toEqual(["on","outdated"]);
    await item(undefined,now).set(true);
    // A server that was started at login or elsewhere may know less.
    expect([await item(undefined,now).state(),await item(undefined,before).state(),await item(undefined,{...now,DOCKER_HOST:"tcp://pc:1"}).state()]).toEqual(["on","on","outdated"]);
});

local("remembers which containers and which folders of the CLIs the user works with, and no keys",async () => {
    const places = {CCC_RUNTIME:"podman",DOCKER_CONTEXT:"colima",DOCKER_HOST:"unix:///Users/me/.colima/docker.sock",CODEX_HOME:"/Users/me/codex"};
    await item(undefined,{PATH:"/usr/bin",...places,CLAUDE_CONFIG_DIR:join(home,".ccc/profiles/work/claude"),HTTPS_PROXY:"http://me:do-not-copy@proxy",ANTHROPIC_API_KEY:"do-not-copy"}).set(true);
    const content = readFileSync(join(agents(),readdirSync(agents())[0]),"utf8");
    for (const [key,value] of Object.entries(places)) expect(content).toContain("<key>" + key + "</key><string>" + value + "</string>");
    // An account of CCC belongs to one session.
    expect(content).not.toMatch(/do-not-copy|PROXY|CLAUDE_CONFIG_DIR/);
});

const units = () => join(home,".config/systemd/user"), unit = () => join(units(),"ccc-server.service");
function linux(entry = join(home,"a & b $1 50%/dist/index.js"), environment: NodeJS.ProcessEnv = {PATH:"/opt/tools/bin:/usr/bin",LANG:"ko_KR.UTF-8",SECRET_KEY:"do-not-copy"}) {
    const systemctl = join(home,"systemctl");
    writeFileSync(systemctl,`#!/bin/sh
echo "$@" >> "${home}/calls"
if [ "$2" = is-enabled ]; then cat "${home}/enabled" 2>/dev/null || echo enabled; fi
[ ! -e "${home}/enabled" ]
`,{mode:0o755});
    return systemdLogin(entry,{systemctl,environment});
}
local("has a unit of the user on Linux that starts nothing now and ends no terminal",async () => {
    const login = linux();
    expect([await login.state(),calls()]).toEqual(["off",[]]);
    await login.set(false);
    await login.set(true);
    await login.set(true);
    expect(await login.state()).toBe("on");
    expect(readdirSync(units())).toEqual(["ccc-server.service"]);
    const content = readFileSync(unit(),"utf8");
    expect(content).toContain('"' + join(home,"a & b $$1 50%%/dist/system/composition/server-process.js") + '" "serve"');
    expect(content).toMatch(/^KillMode=process$/m);
    expect(content).not.toContain("do-not-copy");
    expect((await linux(join(home,"other/dist/index.js")).state())).toBe("other");
    expect(await linux(undefined,{PATH:"/usr/bin",DOCKER_HOST:"unix:///run/user/1000/docker.sock"}).state()).toBe("outdated");
    for (const [said,state] of [["disabled","blocked"],["masked","blocked"]]) {
        writeFileSync(join(home,"enabled"),said + "\n");
        expect(await login.state()).toBe(state);
    }
    writeFileSync(join(home,"enabled"),"");
    await expect(login.state()).rejects.toThrow();
    rmSync(join(home,"enabled"));
    await login.set(false);
    expect([await login.state(),readdirSync(units())]).toEqual(["off",[]]);
    expect(calls().some(line => /start|stop|--now/.test(line))).toBe(false);
});
local("notices on Linux that the saved Node.js is gone",async () => {
    const versioned = join(home,'node $ % " \\ x/bin'), environment = {PATH:versioned};
    mkdirSync(versioned,{recursive:true});
    symlinkSync(process.execPath,join(versioned,"node"));
    await linux(undefined,environment).set(true);
    expect(await linux(undefined,environment).state()).toBe("on");
    rmSync(join(home,'node $ % " \\ x'),{recursive:true});
    expect(await linux(undefined,environment).state()).toBe("stale");
});

/** The registry of Windows as reg.exe shows it. */
function registry() {
    const values = new Map<string,string>();
    return {values,reg:async ([what,key,,name,...more]: string[]) => {
        const at = key + "\\" + name;
        if (what === "add") { values.set(at,"REG_SZ    " + more[3]); return ""; }
        if (!values.has(at)) return undefined;
        if (what === "delete") { values.delete(at); return ""; }
        return "\r\n" + key + "\r\n    " + name + "    " + values.get(at) + "\r\n\r\n";
    }};
}
it("starts on Windows without a window, and after an update the new version",async () => {
    vi.stubEnv("USERPROFILE",home);
    const {values,reg} = registry(), programs = join(home,"Programs/ccc"), of = (release: string) => join(programs,"releases",release,"dist/index.js");
    mkdirSync(join(programs,"releases"),{recursive:true});
    writeFileSync(join(programs,"ccc.mjs"),"import { writeFileSync } from \"node:fs\"; writeFileSync(" + JSON.stringify(join(home,"started")) + ",JSON.stringify([process.cwd(),process.argv.slice(1)]));");
    const login = registryLogin(of("release-1"),{reg});
    expect(await login.state()).toBe("off");
    await login.set(false);
    await login.set(true);
    expect([await login.state(),await registryLogin(of("release-2"),{reg}).state(),await registryLogin(join(home,"other/dist/index.js"),{reg}).state()]).toEqual(["on","on","other"]);
    const [[key,command]] = [...values], file = /"([^"]*login\.mjs)"$/.exec(command)![1];
    expect(command).toMatch(/conhost\.exe" --headless "/);
    execFileSync(process.execPath,[file],{cwd:programs,env:{...process.env,HOME:home,USERPROFILE:home}});
    expect(JSON.parse(readFileSync(join(home,"started"),"utf8"))).toEqual([homedir(),[join(programs,"ccc.mjs"),"agent","serve"]]);
    const chosen = key.replace("\\Run\\","\\Explorer\\StartupApproved\\Run\\");
    values.set(chosen,"REG_BINARY    030000004D");
    expect(await login.state()).toBe("blocked");
    await login.set(true);
    expect([await login.state(),values.has(chosen)]).toEqual(["on",false]);
    await login.set(false);
    expect([await login.state(),existsSync(file),values.size]).toEqual(["off",false,0]);
});
it("starts the present build of the Windows app after an update, and keeps the choice of the user",async () => {
    vi.stubEnv("USERPROFILE",home);
    const {values,reg} = registry(), of = (build: string) => registryLogin(join(home,"CCC/runtime",build,"ccc/dist/index.js"),{reg});
    await of("2").renew!();
    expect(values.size).toBe(0);
    await of("1").set(true);
    const [[key]] = [...values], chosen = key.replace("\\Run\\","\\Explorer\\StartupApproved\\Run\\");
    expect(await of("2").state()).toBe("other");
    values.set(chosen,"REG_BINARY    030000004D");
    await of("2").renew!();
    expect(await of("2").state()).toBe("blocked");
    values.delete(chosen);
    expect([await of("2").state(),await of("1").state()]).toEqual(["on","other"]);
    // Another installation of CCC has not become this one.
    const other = registryLogin(join(home,"other/dist/index.js"),{reg});
    await other.renew!();
    expect(await of("2").state()).toBe("on");
    await other.set(true);
    await of("2").renew!();
    expect(await other.state()).toBe("on");
});
local("leaves nothing behind on Linux where no systemd of the user runs",async () => {
    const login = linux();
    await login.set(true);
    const before = readFileSync(unit(),"utf8");
    writeFileSync(join(home,"systemctl"),"#!/bin/sh\nexit 1\n",{mode:0o755});
    await expect(login.set(true)).rejects.toThrow();
    expect(readFileSync(unit(),"utf8")).toBe(before);
    mkdirSync(join(units(),"default.target.wants"));
    symlinkSync(unit(),join(units(),"default.target.wants/ccc-server.service"));
    await login.set(false);
    expect([await login.state(),readdirSync(join(units(),"default.target.wants"))]).toEqual(["off",[]]);
    await expect(login.set(true)).rejects.toThrow();
    expect(await login.state()).toBe("off");
});
