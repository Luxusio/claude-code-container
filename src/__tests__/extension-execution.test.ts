import { expect, it, vi } from "vitest";
import { platform, type Request } from "@ccc/extension-sdk";
import { shell } from "@ccc/runtime-shell";
import { builtins } from "../execution/composition/builtins.js";

const request: Request = { requestId:"one", projectId:"p", profileId:"dev",
    environmentId:"local", runtimeId:"shell", checkoutIds:["a"], cwdRef:"a",
    argv:[process.execPath,"-e",'console.log(process.argv[1])',"한글 && echo bad"] };

it("registers only Local and Docker, with explicit target selection and no fallback", () => {
    const hostFolder = vi.fn(()=>process.cwd());
    const api = builtins({hostFolder,container(){throw Error("not prepared");}});
    expect(api.environments).toEqual(["local","docker"]);
    for(const options of [{environmentId:"ssh"},{environmentId:"docker"},{runtimeId:"missing"},
        {cwdRef:"b"},{argv:[]},{argv:["echo","null\0byte"]}]) {
        expect(()=>api.start({...request,...options},vi.fn())).toThrow();
    }
    expect(hostFolder).not.toHaveBeenCalled();
});
it("checks SDK compatibility and duplicate registrations", () => {
    expect(()=>platform([], [shell,shell])).toThrow();
    expect(()=>platform([], [{...shell,sdk:2 as 1}])).toThrow();
});
it("preserves literal argv and refuses duplicate in-flight executions", async () => {
    const api = builtins({hostFolder:()=>process.cwd(),container(){throw Error();}});
    const out:string[] = [];
    const execution = api.start(request,(_,text)=>out.push(text));
    expect(()=>api.start(request,vi.fn())).toThrow();
    expect(await execution.completed).toEqual({state:"finished",code:0});
    expect(out.join("").trim()).toBe(request.argv[3]);
    expect((await api.start({...request,argv:["ccc-test-nonexistent-command"]},vi.fn()).completed).state).toBe("failed");
});
