import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";

/** The secret itself is needed to check a signature. It stays in this private file and is shown once. */
const store = jsonStore<Record<string,string>>({file:"automation/webhooks.json",version:1,schema:z.record(z.uuid(),z.string()),initial:() => ({}),secrets:Object.values});
/** The server that the sender of each rule was told about. */
const origins = jsonStore<Record<string,string>>({file:"automation/webhook-origins.json",version:1,schema:z.record(z.uuid(),z.string()),initial:() => ({})});
export const tellOrigin = (rule: string, origin: string) => { origins.update(all => { all[rule] = origin; }); };
export const toldOrigin = (rule: string): string | undefined => origins.read()[rule];
export function renewSecret(rule: string, origin: string) {
    const secret = randomBytes(32).toString("base64url");
    store.update(secrets => { secrets[rule] = secret; });
    tellOrigin(rule,origin);
    return secret;
}
export const hasSecret = (rule: string) => Object.hasOwn(store.read(),rule);
export const dropSecret = (rule: string) => { if (hasSecret(rule)) { store.update(secrets => { delete secrets[rule]; }); origins.update(all => { delete all[rule]; }); } };

const same = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(),createHash("sha256").update(b).digest());
const text = (value: string | string[] | undefined) => typeof value === "string" ? value : "";

/** Undefined unless the sender knows the secret of this rule. */
export function verifiedDelivery(rule: string, headers: IncomingHttpHeaders, body: Buffer): {delivery: string} | undefined {
    const known = store.read(), secret = Object.hasOwn(known,rule) ? known[rule] : undefined;
    // The same work for unknown rules, so that the answer does not tell which rules exist.
    const key = secret ?? "0".repeat(43);
    // GitLab gives events that one event caused the same event ID. Only the key is one per delivery. Older versions send none.
    const names = ["x-ccc-delivery","x-github-delivery","idempotency-key","x-gitlab-event-uuid"];
    const delivery = names.map(name => text(headers[name])).find(Boolean) ?? "";
    const sign = (...parts: (string | Buffer)[]) => { const mac = createHmac("sha256",key); for (const p of parts) mac.update(p); return "sha256=" + mac.digest("hex"); };
    const own = text(headers["x-ccc-signature"]), hub = text(headers["x-hub-signature-256"]);
    const bearer = /^Bearer (.+)$/.exec(text(headers.authorization))?.[1] ?? text(headers["x-gitlab-token"]);
    const valid = own ? same(own,sign(delivery,".",body)) : hub ? same(hub,sign(body)) : same(bearer,key);
    return valid && secret ? {delivery} : undefined;
}
