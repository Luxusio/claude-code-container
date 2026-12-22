import { createHash } from "node:crypto";
import { withoutLogin, written } from "../../automation/domain/index.js";
import { pastOf, serviceName, type Connection, type Past } from "../domain/index.js";
import { leadOf, tellingSettings, type AddedKind } from "./extension.js";

type Settings = NonNullable<Connection["settings"]>;
export const digest = (text: string) => createHash("sha256").update(text).digest("hex");

/** The only place that decides which values of a connection may leave the server. It runs when they are stored and when the extension
 *  declares them anew. The outcome is stored with the connection, so nobody has to work it out again without the extension.
 *  `became`: what the extension calls a secret now. It belongs to the stored secrets. */
export function decided(kind: AddedKind, connection: Connection): {connection: Connection; became: Record<string,string>} {
    const settings: Settings = {}, shown: Settings = {}, became: Record<string,string> = {};
    for (const [key,value] of Object.entries(connection.settings ?? {})) {
        const setting = kind.settings.find(s => s.key === key), before = connection.shown?.[key];
        if (setting?.type === "secret") {
            if (typeof value === "string" && value) became[key] = value;
            continue;
        }
        settings[key] = value;
        // What this version does not declare stays as it was decided. Without a decision nobody knows that it is harmless.
        const open = setting ? withoutLogin(setting,value) ?? value : before;
        if (open !== undefined) shown[key] = open;
    }
    return {connection:{...connection,settings,shown,...leadOf(kind,settings),moving:undefined},became};
}
/** Names of the settings whose address holds a login. A new one is refused, so an earlier CCC stored it. */
export const settingsWithLogin = ({settings = {},shown = {}}: Connection) =>
    Object.keys(shown).filter(key => shown[key] !== settings[key]);

type KindOf = (kind: Connection["kind"]) => AddedKind | undefined;
/** What the connection was, when `next` takes the place of `before`. Holds no secret and no login. */
export function pastWithout(before: Connection, next: Connection, kindOf: KindOf): Past[] | undefined {
    const kind = kindOf(before.kind), known = kind ? decided(kind,before).connection : before;
    const open = (c: Connection, shown: Connection["shown"]) => ({...c,settings:shown});
    const past = pastOf(open(before,known.shown),open(next,next.shown),c => tellingSettings(kindOf(c.kind),c));
    return past?.map(entry => scrubbed(entry,before,kindOf));
}
const settingOf = (kind: AddedKind | undefined, key: string) => kind?.settings.find(s => s.key === key);
function cleaned(kind: AddedKind | undefined, key: string, value: unknown) {
    // A setting that this version does not declare any more may have been an address.
    return kind && withoutLogin(settingOf(kind,key) ?? {key,type:"text"},value);
}
const holdsLogin = (baseUrl: string) => baseUrl.split(" ").some(url => withoutLogin({key:"url",type:"text"},url) !== undefined);
/** Whether the addresses that are stored now must not be kept. Asked before a value leaves the settings, because only then it can be told. */
export const isClosed = (c: Connection, kindOf: KindOf) =>
    scrubbed({kind:c.kind,baseUrl:c.baseUrl,service:c.service,settings:{}},c,kindOf).name !== undefined;
/** Of an address that must not be kept only its hash stays. It still tells which events were named after it. */
export function scrubbed(entry: Past, at: Connection, kindOf: KindOf): Past {
    const kind = kindOf(entry.kind), secret = (key: string) => settingOf(kind,key)?.type === "secret";
    const then = [at.kind === entry.kind ? at.settings ?? {} : {},entry.settings].flatMap(all => Object.entries(all));
    const hidden = then.filter(([key,value]) => secret(key) || cleaned(kind,key,value) !== undefined)
        .flatMap(([,value]) => [String(value).trim(),written(value)].map(text => text.replace(/\/+$/,""))).filter(Boolean);
    const told = entry.service === undefined ? [] : JSON.parse(entry.service) as [string,string][];
    const undecided = !kind && at.kind === entry.kind && at.shown === undefined;
    const isPresent = at.kind === entry.kind && at.baseUrl === entry.baseUrl && at.service === entry.service;
    const holds = undecided || isPresent && at.moving?.closed || holdsLogin(entry.baseUrl) || hidden.some(text => entry.baseUrl.includes(text))
        || told.some(([key,value]) => secret(key) || cleaned(kind,key,value) !== undefined);
    const settings = Object.fromEntries(Object.entries(entry.settings).filter(([key]) => !secret(key))
        .map(([key,value]) => [key,cleaned(kind,key,value) ?? value]));
    const name = serviceName(entry);
    if (!holds || !name) return {...entry,settings};
    return {kind:entry.kind,baseUrl:"",name:digest(name),settings,unknown:entry.unknown};
}
