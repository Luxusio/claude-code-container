import { expect, it } from "vitest";
import { once } from "node:events";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { coordinator } from "../agent/adapters/server.js";
import { inboxRequests, inboxSource } from "../agent/presentation/inbox.js";
import { portableSettings } from "../home/presentation/settings.js";

it("aggregates the notices of two coordinators without their keys and refuses unknown targets", async () => {
    const dir = mkdtempSync(join(tmpdir(),"inbox-"));
    const hosts = [1,2].map(() => coordinator((_key,_provider,_task,done) => {
        done(true,"<img src=x>"); return () => {};
    }));
    const call = inboxRequests(inboxSource(dir)) as (action: string, params: Record<string,unknown>) => Promise<any>;
    try {
        for (const [index,h] of hosts.entries()) {
            h.server.listen(0,"127.0.0.1");
            await once(h.server,"listening");
            const port=(h.server.address() as {port:number}).port;
            writeFileSync(join(dir,String(index).repeat(24)+".json"),JSON.stringify({
                project:"project-"+index,port,pid:process.pid,admin:h.admin,
            }),{mode:0o600});
            await fetch("http://127.0.0.1:"+port+"/spawn",{method:"POST",headers:{Authorization:"Bearer "+h.admin},
                body:JSON.stringify({provider:"claude",text:"job"})});
        }
        const snapshot=await call("list",{});
        expect(snapshot.projects).toBe(2);
        expect(snapshot.rows).toHaveLength(2);
        for(const host of hosts) expect(JSON.stringify(snapshot)).not.toContain(host.admin);
        const {key,id,session}=snapshot.rows[0];
        await expect(call("read",{key:"../file",id})).rejects.toThrow();
        await expect(call("terminalList",{key,id})).rejects.toThrow();
        expect(await call("read",{key,id})).toEqual({status:"read"});
        expect(await call("result",{key,id:session})).toMatchObject({result:"<img src=x>"});
    } finally {
        hosts.forEach(h=>h.shutdown()); rmSync(dir,{recursive:true,force:true});
    }
});

it("opens the web panel with legacy Gemini defaults", () => {
    expect(portableSettings({defaultTool:"gemini"}).defaultTool).toBe("agy");
});

it("exports only whitelisted portable fields", () => {
    const safe = portableSettings({defaultTool:"codex",remote:{key:"private"},credentials:"sensitive",inbox:{showRead:true}});
    expect(safe).toEqual({version:1,defaultTool:"codex",inbox:{showRead:true,refreshSeconds:10},usage:{warningPercent:20}});
    expect(()=>portableSettings({usage:{warningPercent:400}})).toThrow();
    expect(()=>portableSettings({inbox:{token:"secret"}})).toThrow();
});
