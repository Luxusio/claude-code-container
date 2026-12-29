import { createHmac, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import type { IncomingHttpHeaders } from "node:http";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { localRegistry } from "../automation/adapters/steps.js";
import { createAutomations } from "../automation/composition/automations.js";
import type { Definition } from "../automation/domain/index.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** Who may start a rule by its webhook. The real engine, storage and rules. */
let origins = ["http://127.0.0.1:1"];
let home: string, s: ReturnType<typeof createAutomations>;
beforeEach(async () => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    const fail = (error: unknown) => { throw error; };
    s = createAutomations({projects:nativeProjects(),events:createEvents(Date.now,fail),origin:() => origins[0],origins:() => origins,report:fail,
        sessions:{list:async () => ({sessions:[]})},services:{contributions:localRegistry()}} as unknown as FeatureContext,Date.now);
    await s.open();
});
afterEach(async () => {
    s.stop();
    await s.engine.idle();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
/** A rule that is on and has a secret, unless `renew` is false. */
function listening(renew = true) {
    const draft: Definition = {trigger:{type:"webhook",settings:{}},limit:3,steps:[{id:"note",type:"transform",input:{a:"b"}}]};
    const {id} = s.rules.create(randomUUID(),{name:"규칙",draft});
    s.rules.activate(id,1);
    s.publishRules();
    return {id,secret:renew ? s.webhook.renew(id).secret : ""};
}
const body = Buffer.from('{"issue":{"key":"A-1"}}'), none = "0".repeat(43);
const signature = (key: string, ...parts: (string | Buffer)[]) =>
    "sha256=" + parts.reduce((mac,part) => mac.update(part),createHmac("sha256",key)).digest("hex");
async function send(rule: string, headers: IncomingHttpHeaders, content: Buffer = body) {
    const {status} = await s.webhook.receive({path:rule,headers:{"x-ccc-delivery":randomUUID(),...headers},body:content});
    return status;
}
const runs = () => s.runs.list().length;

it("starts a rule only for a sender that knows its present secret", async () => {
    const {id,secret} = listening(), other = listening().secret;
    for (const headers of [{authorization:"Bearer " + secret},{"x-gitlab-token":secret}]) expect(await send(id,headers),Object.keys(headers)[0]).toBe(202);
    expect(runs()).toBe(2);
    const later = s.webhook.renew(id).secret;
    const wrong: IncomingHttpHeaders[] = [{},{authorization:secret},{authorization:"Bearer "},...[secret,other,none,later + "x",later.slice(1)].flatMap(key =>
        [{authorization:"Bearer " + key},{"x-gitlab-token":key}])];
    for (const headers of wrong) expect(await send(id,headers),JSON.stringify(headers)).toBe(401);
    expect(runs()).toBe(2);
    expect(await send(id,{authorization:"Bearer " + later})).toBe(202);
});

it("takes a signed event only as it was signed", async () => {
    const {id,secret} = listening(), delivery = randomUUID(), changed = Buffer.from('{"issue":{"key":"A-2"}}');
    const own = {"x-ccc-delivery":delivery,"x-ccc-signature":signature(secret,delivery,".",body)}, hub = {"x-hub-signature-256":signature(secret,body)};
    const wrong: [IncomingHttpHeaders,Buffer?][] = [
        [own,changed],[hub,changed],
        [{...own,"x-ccc-delivery":randomUUID()}],
        [{...own,"x-ccc-signature":signature(none,delivery,".",body)}],[{"x-hub-signature-256":signature(none,body)}],
        [{...own,"x-ccc-signature":hub["x-hub-signature-256"]}],[{"x-hub-signature-256":"sha256="}],
        // A signature that is there has to be right, whatever else is.
        [{...own,"x-ccc-signature":"x",...hub}],[{"x-hub-signature-256":"x",authorization:"Bearer " + secret}],
    ];
    for (const [headers,content] of wrong) expect(await send(id,headers,content),JSON.stringify(headers)).toBe(401);
    expect(runs()).toBe(0);
    for (const headers of [own,hub]) expect(await send(id,headers)).toBe(202);
    expect(runs()).toBe(2);
});

it("tells nobody whether a rule without a secret exists, also not with the key that CCC compares with then", async () => {
    const {id} = listening(false);
    const empty = [{authorization:"Bearer " + none},{"x-gitlab-token":none},{"x-hub-signature-256":signature(none,body)}];
    for (const rule of [id,randomUUID(),"__proto__"]) for (const headers of empty) expect(await send(rule,headers),rule).toBe(401);
    expect(runs()).toBe(0);
});

it("calls an address moved only when CCC does not listen there any more", async () => {
    const {id} = listening();
    origins = ["http://127.0.0.1:2","http://127.0.0.1:1"];
    expect(s.webhook.address(id)).toEqual({url:"http://127.0.0.1:2/hooks/automation/" + id,ready:true});
    origins = ["http://127.0.0.1:2"];
    expect(s.webhook.address(id)).toMatchObject({before:"http://127.0.0.1:1/hooks/automation/" + id});
});

it("answers the ping of a new webhook of GitHub and starts nothing for it", async () => {
    const {id,secret} = listening(), content = Buffer.from('{"zen":"x","hook_id":1}'), headers = {"x-github-delivery":randomUUID(),"x-hub-signature-256":signature(secret,content)};
    expect(await send(id,{...headers,"x-github-event":"ping","x-hub-signature-256":signature(none,content)},content)).toBe(401);
    expect(await send(id,{...headers,"x-github-event":"ping"},content)).toBe(200);
    expect(runs()).toBe(0);
    expect(await send(id,{...headers,"x-github-event":"issues"},content)).toBe(202);
    expect(runs()).toBe(1);
});
