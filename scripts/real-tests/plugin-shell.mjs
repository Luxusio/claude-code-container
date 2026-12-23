// Run against an already built release and a local CCC image. No project or home mounts.
import { execFileSync } from "node:child_process";
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtins } from "../../dist/execution/composition/builtins.js";
import { captureNativeRuntimeInvocation } from "../../dist/container-runtime.js";

const directory = mkdtempSync(join(tmpdir(),"ccc-shell-"));
const invocation = captureNativeRuntimeInvocation("docker");
const docker = (...args) => execFileSync("docker",args,{encoding:"utf8",timeout:15000}).trim();
let containerId;
try {
    writeFileSync(join(directory,"marker.txt"), "체크");
    containerId = docker("run","--rm","-d","--pull=never","--network","none","--mount",
        "type=bind,source="+directory+",target=/sample,readonly","--entrypoint","sleep","ccc:latest","60");
    const api = builtins({hostFolder:()=>directory,container:()=>({containerId,invocation,cwd:"/sample"})});
    assert.deepEqual(api.environments,["local","docker"]);
    for (const environmentId of api.environments) {
        const run = (argv,write=()=>{}) => api.start({environmentId,projectId:"p",profileId:"dev",requestId:"one",
            checkoutIds:["a"],cwdRef:"a",runtimeId:"shell",argv},write);
        let text="";
        const ok = run(["sh","-c",'cat marker.txt; printf "%s" "$1"', "sh", " $HOME; echo nope"],(_,s)=>{text+=s});
        assert.deepEqual(await ok.completed,{state:"finished",code:0});
        assert.equal(text,"체크 $HOME; echo nope");
        assert.deepEqual(await run(["sh","-c","exit 7"]).completed,{state:"failed",code:7});
        const task = run(["sh","-c","echo ready; exec sleep 8"],(_,s)=>{if (s.includes("ready")) task.cancel()});
        assert.equal((await task.completed).state,"cancelled");
        if (environmentId==="docker") assert(!docker("top",containerId).includes("sleep 8"));
        console.log(environmentId,"PASS");
    }
} finally {
    if (containerId) docker("rm","-f",containerId);
    rmSync(directory,{recursive:true,force:true});
}
