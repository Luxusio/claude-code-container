import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nativeAccountPorts } from "../account/composition/native.js";
import { accountFeature } from "../account/presentation/feature.js";
import { coordinator } from "../agent/adapters/server.js";
import { accountsInUse } from "../credentials/adapters/account-routing.js";
import { loginIdentity, nativeLoginHost } from "../credentials/adapters/login.js";
import { createProfile } from "../profile.js";
import type { PreparedDocker } from "../execution/adapters/docker.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import { createSessions } from "../server/composition/sessions.js";
import { sessionApi } from "../server/presentation/api.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { ownerClient, type OwnerClient } from "../terminal/adapters/owner-client.js";
import { standinLogins, type StandinLogins } from "./helpers/login-standin.js";
import { launcher, stopOwner, temporaryHome } from "./helpers/terminal-owner.js";

// Real terminal owner, session processes, requests and state. A script stands for `ccc`, so no container is started.
let home: string, owner: OwnerClient, logins: StandinLogins;
beforeEach(async () => {
    home = temporaryHome();
    for (const name of ["CCC_PROFILE","CCC_CODEX_ACCOUNTS","CCC_CLAUDE_ACCOUNTS"]) vi.stubEnv(name,"");
    vi.stubEnv("HOME",home);
    owner = ownerClient({launcher});
    logins = await standinLogins(home,0);
});
afterEach(async () => { owner.close(); await stopOwner(home); logins.close(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

it.skipIf(process.platform === "win32")("runs two accounts of one profile and another profile at the same time in one project", {timeout:60000}, async () => {
    const entry = join(home,"ccc.mjs"), hour = Date.now() + 3600_000, client = randomUUID();
    writeFileSync(entry,"console.log('ACCOUNT=' + process.env.CCC_PROFILE + '|' + (process.env.CCC_SESSION_ACCOUNT ?? 'own') + '|');setInterval(()=>{},1000);");
    mkdirSync(join(home,"app"));
    createProfile("company"); createProfile("personal");
    logins.codex("mac","A",hour); logins.codex("company","B",hour); logins.codex("personal","C",hour);
    const projects = nativeProjects(), project = projects.open(join(home,"app")).project.id;
    const agents = coordinator(() => () => {},20000);
    const events = createEvents(Date.now,vi.fn()), context = {events,projects,owner,operations:nativeOperations(),services:{}} as unknown as FeatureContext;
    const feature = accountFeature(changed => nativeAccountPorts(changed,logins.host,async (provider,profile) => ({provider,profile,windows:[],state:"failed"})))(context);
    const hosted = {coordinator:agents,port:1,watch:vi.fn()};
    const sessions = createSessions({projects,owner,entry,hosted:() => hosted,host:async () => hosted,accounts:() => context.services.accounts,
        // Stands for a container that already runs.
        container:() => ({}) as PreparedDocker});
    const api = sessionApi({projects,owner,sessions,events,features:[feature],changed:async () => undefined});
    const call = async (action: string, input: object = {}) => {
        const {status,body} = await api({action,...input});
        if (status !== 200) throw Object.assign(new Error(JSON.stringify(body)),body);
        return body as any;
    };
    for (const [source,alias] of [["mac","own"],["company","office"]]) {
        const change = {kind:"connect",profile:"company",runtime:"codex",source,alias};
        await call("accountApply",{change,requestId:randomUUID(),stamp:(await call("accountPreview",{change})).stamp});
    }
    const start = (profile: string, extra: object = {}) => call("sessionStart",{project,environment:"docker",runtime:"codex",profile,client,requestId:randomUUID(),cols:200,rows:24,...extra}) as Promise<{id: string; pid: number}>;
    const says = async (id: string) => {
        let text = "";
        await vi.waitFor(async () => { text = (await owner.call("read",{project,id,client,after:0,wait:200})).data; expect(text).toMatch(/ACCOUNT=.*\|.*\|/s); },{timeout:10000});
        return /ACCOUNT=([^|]*)\|([^|]*)\|/s.exec(text.replace(/\s/g,""))!.slice(1);
    };
    const [one,two,three] = await Promise.all([start("company"),start("company"),start("personal")]);
    const [a,b,c] = await Promise.all([one,two,three].map(s => says(s.id)));
    expect([a[0],b[0],c[0]]).toEqual(["company","company","personal"]);
    expect([a[1],b[1]].sort()).toEqual([`codex:${loginIdentity("A","A")}:mac`,`codex:${loginIdentity("B","B")}:company`].sort());
    // Nothing is connected to this profile. It works as before, and CCC claims no account for it.
    expect(c[1]).toBe("own");
    const service = context.services.accounts!;
    expect([one,two].map(s => service.accountOf(s.id)?.label).sort()).toEqual(["office","own"]);
    expect(service.accountOf(three.id)).toBeUndefined();

    // Another login on the Mac does not move the running session, and is not used for a new one.
    const pinned = [one,two].find(s => service.accountOf(s.id)?.label === "own")!;
    logins.codex("mac","D",hour);
    expect(service.accountOf(pinned.id)?.label).toBe("own");
    expect((await says((await start("company")).id))[1]).toBe(`codex:${loginIdentity("B","B")}:company`);

    // The process counts, not the server that started it.
    expect(accountsInUse("codex")).toHaveLength(3);
    await owner.call("claim",{project,id:pinned.id,client});
    await owner.call("stop",{project,id:pinned.id,client});
    await vi.waitFor(() => expect(accountsInUse("codex")).not.toContain(loginIdentity("A","A")),{timeout:10000});
    await expect(start("company",{environment:"local",account:randomUUID()})).rejects.toMatchObject({code:"unsupported"});
    const requestId = randomUUID(), chosen = service.accountOf([one,two].find(s => s !== pinned)!.id)!;
    const explicit = await start("company",{account:chosen.account,requestId});
    expect((await start("company",{account:chosen.account,requestId})).id).toBe(explicit.id);
    await expect(start("company",{account:randomUUID(),requestId})).rejects.toMatchObject({code:"conflict"});
    await expect(start("company",{account:randomUUID()})).rejects.toMatchObject({code:"unknown-account"});
    agents.shutdown();
});

it("never combines a temporary HOME with the Keychain of the OS account", () => {
    const host = nativeLoginHost();
    expect(host.platform).not.toBe("darwin");
    expect(host.binaries).toEqual([join(home,".local/bin")]);
});
