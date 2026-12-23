import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loginIdentity, readLogin, readLoginSnapshot } from "../credentials/adapters/login.js";
import { standinLogins, type StandinLogins } from "./helpers/login-standin.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

const looked = vi.hoisted(() => ({up:() => {}}));
// Looking a process up takes a while on a busy computer. Here the renewal always ends during that time.
vi.mock("../credentials/adapters/process-start.js",async original => ({...await original<object>(),sameProcess(pid: number) {
    looked.up();
    for (;;) {
        try { process.kill(pid,0); } catch { return false; }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);
    }
}}));

let home: string, logins: StandinLogins;
beforeEach(async () => { home = temporaryHome(); vi.stubEnv("HOME",home); logins = await standinLogins(home,0); });
afterEach(() => { logins.close(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

it.skipIf(process.platform === "win32").each([["had expired",-1000],["still works",60_000]])("does not renew again if the running renewal of a login that %s ends while CCC looks it up", async (_name,left) => {
    const auth = join(home,".codex/auth.json"), next = join(home,"next.json");
    logins.codex("mac","A",Date.now() + 3600_000);
    renameSync(auth,next);
    logins.codex("mac","A",Date.now() + left);
    const old = await readLoginSnapshot("codex","mac",logins.host), renewed = JSON.parse(readFileSync(next,"utf8")).tokens.access_token;
    const folder = join(home,".ccc/run/logins"), file = join(folder,"codex-" + loginIdentity("A","A") + "-mac.renewal");
    mkdirSync(folder,{recursive:true,mode:0o700});
    // Stands for a run that another CCC process started. It stores the new login and ends once CCC has read the old one.
    // Not a direct child, because this test blocks while it ends and could not collect it.
    const work = `printf '%s\\n%s\\n' "$$" ${old.expiresAt} > "$1"; echo ready; while [ ! -e "$4" ]; do sleep 0.01; done; mv "$2" "$3"; echo ended >> "$1"`;
    const run = spawn("/bin/sh",["-c",'/bin/sh -c "$0" "$@" &',work,"run",file,next,auth,join(home,"go")],{stdio:["ignore","pipe","ignore"]});
    await once(run.stdout,"data");
    const up = vi.spyOn(looked,"up").mockImplementation(() => writeFileSync(join(home,"go"),""));
    const result = await readLogin("codex",loginIdentity("A","A"),["mac"],logins.host);
    expect(up).toHaveBeenCalled();
    expect(logins.refreshes).toEqual([]);
    expect(result).toMatchObject({state:"ready"});
    expect(JSON.stringify(result)).toContain(renewed);
});
