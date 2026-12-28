import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { accountFeature } from "../account/presentation/feature.js";
import { coordinator } from "../agent/adapters/server.js";
import { createProfile } from "../profile.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import { createSessions } from "../server/composition/sessions.js";
import { sessionApi } from "../server/presentation/api.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { ownerClient, type OwnerClient } from "../terminal/adapters/owner-client.js";
import { standinLogins } from "./helpers/login-standin.js";
import { launcher, stopOwner, temporaryHome } from "./helpers/terminal-owner.js";

// Where a container reaches this computer depends on the engine, which these tests do without.
vi.mock("../docker.js",async original => ({...await original<object>(),isDockerDesktop:() => false}));

// Real terminal owner, session processes, requests and state. A script stands for `ccc`, so no container is started.
let home: string, owner: OwnerClient;
beforeEach(() => {
    home = temporaryHome();
    for (const name of ["CCC_PROFILE","CCC_CODEX_ACCOUNTS","CCC_CLAUDE_ACCOUNTS"]) vi.stubEnv(name,"");
    vi.stubEnv("HOME",home);
    owner = ownerClient({launcher});
});
afterEach(async () => { owner.close(); await stopOwner(home); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

it.skipIf(process.platform === "win32")("runs the accounts of two profiles at the same time in one project, each with the login of its profile", async () => {
    const entry = join(home,"ccc.mjs"), client = randomUUID(), logins = standinLogins(home);
    writeFileSync(entry,"console.log('PROFILE=' + (process.env.CCC_PROFILE ?? 'default') + '|');setInterval(()=>{},1000);");
    mkdirSync(join(home,"app"));
    for (const name of ["company","personal"]) { createProfile(name); logins.codex(name); }
    // A name for terminals does not count here.
    vi.stubEnv("CCC_CODEX_ACCOUNTS","personal");
    const projects = nativeProjects(), project = projects.open(join(home,"app")).project.id;
    const agents = coordinator(() => () => {},20000);
    const events = createEvents(Date.now,vi.fn()), context = {events,projects,owner,operations:nativeOperations(),services:{}} as unknown as FeatureContext;
    const feature = accountFeature()(context), hosted = {coordinator:agents,port:1,watch:vi.fn()};
    const sessions = createSessions({projects,owner,entry,hosted:() => hosted,host:async () => hosted,accounts:() => context.services.accounts,
        container:(_root,cwd) => ({invocation:{} as never,containerId:"a".repeat(64),cwd})});
    const api = sessionApi({projects,owner,sessions,events,features:[feature],changed:async () => undefined});
    const call = async (action: string, input: object = {}) => {
        const {status,body} = await api({action,...input});
        if (status !== 200) throw Object.assign(new Error(JSON.stringify(body)),body);
        return body as any;
    };
    const change = {kind:"connect",profile:"company",runtime:"codex",alias:"office"};
    await call("accountApply",{change,requestId:randomUUID(),stamp:(await call("accountPreview",{change})).stamp});
    const start = (profile: string, extra: object = {}) => call("sessionStart",{project,environment:"docker",runtime:"codex",profile,client,requestId:randomUUID(),cols:200,rows:24,...extra}) as Promise<{id: string}>;
    const says = async (id: string) => {
        let text = "";
        await vi.waitFor(async () => { text = (await owner.call("read",{project,id,client,after:0,wait:200})).data; expect(text).toMatch(/PROFILE=.*\|/s); });
        return /PROFILE=([^|]*)\|/s.exec(text.replace(/\s/g,""))![1];
    };
    const [one,two,three] = await Promise.all([start("company"),start("personal"),start("default")]);
    expect(await Promise.all([one,two,three].map(s => says(s.id)))).toEqual(["company","personal","default"]);
    const service = context.services.accounts!;
    expect(service.accountOf(one.id)?.label).toBe("office");
    // Nothing is connected to these profiles, and CCC claims no account for them.
    expect([two,three].map(s => service.accountOf(s.id))).toEqual([undefined,undefined]);

    await expect(start("company",{environment:"local",account:randomUUID()})).rejects.toMatchObject({code:"unsupported"});
    const requestId = randomUUID(), {account} = service.accountOf(one.id)!, explicit = await start("company",{account,requestId});
    expect((await start("company",{account,requestId})).id).toBe(explicit.id);
    await expect(start("company",{account:randomUUID(),requestId})).rejects.toMatchObject({code:"conflict"});
    await expect(start("company",{account:randomUUID()})).rejects.toMatchObject({code:"unknown-account"});
    expect(logins.untouched()).toBe(true);
    agents.shutdown();
});
