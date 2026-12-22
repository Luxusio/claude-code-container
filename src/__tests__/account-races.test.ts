import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nativeAccountPorts } from "../account/composition/native.js";
import type { AccountPorts } from "../account/ports/index.js";
import { accountFeature } from "../account/presentation/feature.js";
import { accountsInUse } from "../credentials/adapters/account-routing.js";
import { loginIdentity } from "../credentials/adapters/login.js";
import { createProfile } from "../profile.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import type { Feature, FeatureContext } from "../server/presentation/feature.js";
import type { AccountService } from "../server/presentation/services.js";
import { standinLogins, type StandinLogins } from "./helpers/login-standin.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** Real state files, locks and requests. Logins and usage are stand-ins. A test may act between two steps of a request. */
let home: string, logins: StandinLogins, ports: AccountPorts, service: AccountService, feature: Feature;
beforeEach(async () => {
    home = temporaryHome();
    for (const name of ["CCC_PROFILE","CCC_CLAUDE_ACCOUNTS","CCC_CODEX_ACCOUNTS","CCC_AGY_ACCOUNTS"]) vi.stubEnv(name,"");
    vi.stubEnv("HOME",home);
    logins = await standinLogins(home,0);
    createProfile("work");
    const later = Date.now() + 3600000;
    logins.codex("mac","A",later);
    logins.codex("work","B",later);
    const events = createEvents(Date.now,error => { throw error; });
    const context = {events,operations:nativeOperations(),services:{},projects:nativeProjects()} as unknown as FeatureContext;
    feature = accountFeature(changed => {
        const native = nativeAccountPorts(changed,logins.host,async (provider,profile) => ({provider,profile,windows:[],state:"failed"}));
        ports = {...native,logins:{...native.logins},bindings:{...native.bindings}};
        return ports;
    })(context);
    service = context.services.accounts!;
});
afterEach(() => {
    void feature.stop?.();
    logins.close();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
const preview = async (change: object) => (await feature.actions!.accountPreview.run({change} as never) as {stamp: string}).stamp;
const apply = async (change: object, stamp: string) => feature.actions!.accountApply.run({change,stamp,requestId:randomUUID()} as never);
const connect = (source: string, alias: string) => ({kind:"connect",profile:"work",runtime:"codex",source,alias});
const aliases = async () => (await feature.actions!.accountList.run({} as never) as {accounts: {alias: string}[]}).accounts.map(a => a.alias);

it("refuses a change of the accounts when another window made one while the logins were read", async () => {
    const mine = connect("mac","mine"), theirs = connect("work","theirs");
    const [stamp,other] = [await preview(mine),await preview(theirs)], {find} = ports.logins;
    ports.logins.find = async (...args) => {
        const found = await find(...args);
        ports.logins.find = find;
        await apply(theirs,other);
        return found;
    };
    await expect(apply(mine,stamp)).rejects.toMatchObject({code:"changed"});
    expect(await aliases()).toEqual(["theirs"]);
    await apply(mine,await preview(mine));
    expect((await aliases()).sort()).toEqual(["mine","theirs"]);
});

it("counts no account as in use when the start of its session could not be stored", async () => {
    const change = connect("mac","mine");
    await apply(change,await preview(change));
    const {update} = ports.bindings, assign = () => service.assign({session:randomUUID(),profile:"work",runtime:"codex"});
    ports.bindings.update = () => {
        expect(accountsInUse("codex")).toEqual([loginIdentity("A","A")]);
        throw new Error("disk full");
    };
    await expect(assign()).rejects.toThrow("disk full");
    expect(accountsInUse("codex")).toEqual([]);
    ports.bindings.update = update;
    await assign();
    expect(accountsInUse("codex")).toEqual([loginIdentity("A","A")]);
});
