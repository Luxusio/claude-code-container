import { expect, it } from "vitest";
import { once } from "node:events";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { coordinator } from "../agent/adapters/server.js";
import { inboxSource, startInbox } from "../agent/presentation/inbox.js";
import { portableSettings } from "../home/presentation/settings.js";

it("aggregates two coordinators over private loopback, excludes agent keys and rejects cross-origin writes", async () => {
    const dir = mkdtempSync(join(tmpdir(),"inbox-"));
    const hosts = [1,2].map(() => coordinator((_key,_provider,_task,done) => {
        done(true,"<img src=x>"); return () => {};
    }));
    const {server,url}=await startInbox(inboxSource(dir));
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
        const origin=new URL(url).origin;
        const call=(data:object,from=origin)=>fetch(url,{method:"POST",headers:{Origin:from,"Content-Type":"application/json"},body:JSON.stringify(data)});
        expect((await fetch(origin)).status).toEqual(404);
        expect((await fetch(url)).headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
        const snapshot=await (await call({action:"list"})).json();
        expect(snapshot.projects).toBe(2);
        expect(snapshot.rows).toHaveLength(2);
        for(const host of hosts) expect(JSON.stringify(snapshot)).not.toContain(host.admin);
        const {key,id,session}=snapshot.rows[0];
        expect((await call({key,id,action:"read"},"http://example.org")).status).toBe(403);
        expect((await call({key:"../file",id,action:"read"})).status).toBe(409);
        expect(await (await call({key,id,action:"read"})).json()).toEqual({status:"read"});
        expect(await (await call({key,id:session,action:"result"})).json()).toMatchObject({result:"<img src=x>"});
    } finally {
        server.close(); hosts.forEach(h=>h.shutdown()); rmSync(dir,{recursive:true,force:true});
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
