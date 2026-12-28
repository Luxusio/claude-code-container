import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { _setRuntimeInfoForTest } from "../container-runtime.js";
import { agentCommand } from "../server/composition/agent-start.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

const home = temporaryHome();
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

it("passes a first input as one argument of an interactive session", () => {
    // This computer may have no container program.
    _setRuntimeInfoForTest({runtime:"docker"});
    const base = {provider:"claude" as const,cwd:home,profile:"default",port:4321,key:"k",entry:"/ccc/index.js",program:{file:"/bin/claude",args:[]}};
    const text = "/talos:develop AB-1; $(x)", prompt = {text,mode:"terminal" as const};
    const here = agentCommand({...base,environment:"local",prompt});
    expect(here).toMatchObject({mode:"pty"});
    expect(here.args.at(-1)).toBe(text);
    expect(here.args).not.toContain("-p");
    expect(agentCommand({...base,environment:"docker",prompt}).args.at(-1)).toBe(text);
    expect(() => agentCommand({...base,environment:"docker",prompt:{text:"--help",mode:"terminal"}})).toThrow(expect.objectContaining({code:"unsupported"}));
    expect(() => agentCommand({...base,provider:"antigravity",environment:"docker",prompt})).toThrow(expect.objectContaining({code:"unsupported"}));
});
