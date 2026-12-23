// A temporary HOME and a stand-in launchctl. The real launchd and ~/Library are never touched.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { launchdLogin } from "../system/adapters/login-item.js";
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
