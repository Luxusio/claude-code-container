import { it, expect, vi } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startInbox } from "../agent/presentation/inbox.js";
import { configFile } from "../home-layout.js";

it("exports only portable fields, previews without writing and rejects stale or untrusted changes", async () => {
    const temp = mkdtempSync(join(tmpdir(), "ccc-web-"));
    const config = join(temp, ".ccc", "config.json");
    mkdirSync(join(temp, ".ccc"));
    const original = {defaultTool:"claude",remote:{token:"keep private"},custom:7};
    const read = () => JSON.parse(readFileSync(config,"utf8"));
    writeFileSync(config, JSON.stringify(original));
    vi.stubEnv("HOME",temp);
    vi.stubEnv("USERPROFILE",temp);
    const {server,url} = await startInbox();
    try {
        expect(configFile()).toBe(config);
        const post = (action:string, candidate?:unknown, expected?:unknown, origin=new URL(url).origin) =>
            fetch(url, {method:"POST", headers:{Origin:origin, "Content-Type":"application/json"},
                body:JSON.stringify({action,candidate,expected})});
        const current = await (await post("settings")).json();
        expect(current).toEqual({version:1, defaultTool:"claude", inbox:{showRead:false,refreshSeconds:10},usage:{warningPercent:20}});
        const candidate = {...current,defaultTool:"codex"};
        expect(await (await post("previewSettings",candidate)).json()).toEqual({current,incoming:candidate});
        expect((await post("applySettings",candidate,current,"https://example.org")).status).toBe(403);
        expect((await post("applySettings",candidate)).status).toBe(409);
        for (const attrs of [{remote:{}},{inbox:{refreshSeconds:0}},{usage:{token:"private"}},{version:2}]) {
            expect((await post("previewSettings",{...candidate,...attrs})).status).toBe(409);
            expect((await post("applySettings",{...candidate,...attrs},current)).status).toBe(409);
        }
        expect(read()).toEqual(original);
        expect(await (await post("applySettings",candidate,current)).json()).toEqual(candidate);
        expect((await post("applySettings",current,current)).status).toBe(409);
        expect(read()).toEqual({...original,defaultTool:"codex",inbox:current.inbox,usage:current.usage});
    } finally {
        server.close();
        vi.unstubAllEnvs();
        rmSync(temp,{recursive:true,force:true});
    }
});
