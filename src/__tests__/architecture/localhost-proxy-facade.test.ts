import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as runtimeFacade from "../../container-runtime.js";
import { normalizeNativeRuntimeCall, preloadNativeRuntimeFixture } from "../helpers/native-runtime-fixture.js";
import type { RuntimeName } from "../../runtime/domain/container-runtime.js";
import { setupLocalhostProxy } from "../../localhost-proxy-setup.js";

const probe = vi.hoisted(() => ({ runtime: "docker", spawn: vi.fn(), reach: vi.fn(() => ({reachable:false,latencyMs:7})) }));
vi.mock("child_process", () => ({spawnSync:probe.spawn}));
vi.mock("../../container-runtime.js", async original => ({
    ...await original<typeof import("../../container-runtime.js")>(),
    runtimeCli:()=>probe.runtime,isContainerHostRemote:()=>true,
}));
vi.mock("../../network-reach.js", () => ({detectHostNetworkReach:probe.reach}));

beforeEach(() => {
    probe.runtime = "docker";
    preloadNativeRuntimeFixture(runtimeFacade);
});
afterEach(() => {
    probe.spawn.mock.calls.forEach(call => normalizeNativeRuntimeCall(call));
    vi.restoreAllMocks(); vi.clearAllMocks();
});
const canRunContainerBash = process.platform !== "win32" && existsSync("/bin/bash");
it.each(["docker","podman"])("actual setup selects %s and exact 5000ms proc inspection without any TCP probe", runtime => {
    probe.runtime=runtime; preloadNativeRuntimeFixture(runtimeFacade, {runtime: runtime as RuntimeName});
    probe.spawn.mockReturnValue({status:0}); const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
    setupLocalhostProxy("private-container"); expect(probe.reach).toHaveBeenCalledWith("private-container",{timeoutMs:1500});
    const [command,args,options]=normalizeNativeRuntimeCall(probe.spawn.mock.calls[0]) as [string, string[], unknown]; expect(command).toBe(runtime);
    expect(args.slice(0,4)).toEqual(["exec","private-container","bash","-c"]);
    expect(args[4]).toBe('while read -r slot local_address remote_address state rest; do if [[ "$local_address" == "0100007F:4E1F" && "$state" == "0A" ]]; then exit 0; fi; done < /proc/net/tcp; exit 1');
    expect(options).toEqual({encoding:"utf-8",stdio:["pipe","pipe","pipe"],timeout:5000}); expect(warn).not.toHaveBeenCalled();
});
it.skipIf(!canRunContainerBash).each([
    ["0100007F:4E1F","0A",0], ["00000000:4E1F","0A",1], ["0200007F:4E1F","0A",1],
    ["0100007F:4E20","0A",1], ["0100007F:14E1F","0A",1], ["0100007F:4E1F","01",1],
])("actual production proc script inspects private table %s %s", async (address,state,status) => {
    probe.spawn.mockReturnValue({status:0}); setupLocalhostProxy("private-container");
    const script = (normalizeNativeRuntimeCall(probe.spawn.mock.calls[0])[1] as string[])[4];
    const actual = await vi.importActual<typeof import("child_process")>("child_process");
    const directory=mkdtempSync(join(tmpdir(),"ccc-proxy-proc-")); const table=join(directory,"tcp");
    try {
        writeFileSync(table,`sl local_address rem_address st rest\n0: ${address} 00000000:0000 ${state} rest\n`);
        const result=actual.spawnSync("/bin/bash",["-c",script.replace("/proc/net/tcp",'"$CCC_PRIVATE_TCP_TABLE"')],{
            encoding:"utf-8",timeout:1000,env:{...process.env,PATH:"",BASH_ENV:"",CCC_PRIVATE_TCP_TABLE:table},
        });
        expect(result.error).toBeUndefined(); expect(result.status).toBe(status); expect(result.stderr).toBe("");
    } finally {rmSync(directory,{recursive:true,force:true});}
});
it.each([{status:127},{status:null,error:new Error("timeout")},{status:0,error:new Error("spawn failure")}])("actual setup warns on native observation failure %o", result => {
    probe.runtime="podman"; preloadNativeRuntimeFixture(runtimeFacade, {runtime: "podman"});
    probe.spawn.mockReturnValue(result); const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
    setupLocalhostProxy("private-container"); expect(warn.mock.calls).toEqual([
        ["[ccc] WARNING: localhost proxy daemon not detected — host port access may fail."],
        ["[ccc]   check `podman logs private-container` for entrypoint errors."],
    ]);
});
