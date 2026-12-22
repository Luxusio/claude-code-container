/** The only rules that tell what an address is and whether it holds a login: for rules, connections and built-in services. */

/** What an extension says about a setting. */
export interface Placed {
    key: string;
    type: "text" | "number" | "boolean" | "choice" | "secret";
    default?: string | number | boolean;
    address?: boolean;
}
type Values = Readonly<Record<string,unknown>>;

/** The last part of a word: `baseUrl`, `hostname`, `server_name`, but not `security` or `original`. */
const addressName = /(?:ur[li]|(?:host|address|(?<!ob)server|endpoint|domain|proxy|origin)(?:name)?)s?$/i;
const namesAddress = (key: string) => key.split(/[^A-Za-z]+|(?<=[a-z])(?=[A-Z])/).some(word => addressName.test(word));
/** Parsers of addresses accept the first group also without slashes. */
const scheme = /^(?:(?:https?|wss?|ftp):|[a-z][a-z0-9+.-]*:[/\\]{2}|[/\\]{2})/i;
/** A whole text that can be the name of a computer: dots, a port or an IP address, perhaps with a path. */
const hostName = new RegExp("^(?:" + [
    String.raw`\[[0-9a-f:.]+\]`,"localhost",String.raw`\d{1,3}(?:\.\d{1,3}){3}`,
    String.raw`(?:[\p{L}\p{N}_-]+\.)+\p{L}[\p{L}\p{N}-]*\.?`,
    String.raw`[\p{L}\p{N}_-]+(?=:\d)`,
].join("|") + String.raw`)(?::\d+)?(?:[/?#]\S*)?$`,"iu");

/** Parsers of addresses ignore tabs, line breaks and space around the text. A number may stand for a service too. */
export function written(value: unknown) {
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    return typeof value === "string" ? value.replace(/[\t\n\r]/g,"").replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g,"") : "";
}
const place = (value: unknown) => written(value).replace(/\/+$/,"");

/** Without the login, if the text is read as an address. The same text when there is none. */
function cleaned(value: unknown) {
    const text = written(value);
    const [start] = scheme.exec(text) ?? [""];
    const slashes = /^[/\\]*/.exec(text.slice(start.length))![0];
    const lead = start + slashes, rest = text.slice(lead.length);
    if (!rest.includes("@")) return text;
    const web = /^https?:/i.test(start);
    // An address may leave out how to connect.
    const full = /^[a-z]/i.test(start) ? text : "any://" + rest;
    // `git@host:team/app` names nobody's password. In any other text that is no valid address nobody can tell which part is one.
    if (!URL.canParse(full)) return !web && !rest.slice(0,rest.indexOf("@")).includes(":") ? text : lead + rest.slice(rest.lastIndexOf("@") + 1);
    const {username,password} = new URL(full);
    // `git@` in the address of a repository is no secret.
    if (!password && !(web && username)) return text;
    const authority = (web ? /^[^/\\?#]*/ : /^[^/?#]*/).exec(rest)![0];
    return lead + rest.slice(authority.lastIndexOf("@") + 1);
}
const isHost = (value: unknown) => hostName.test(cleaned(value));

/** A number or a switch says nothing by itself. Texts and choices may name a service unless the extension denies it. */
const matters = ({type,address}: Placed) => type === "text" || type === "choice" ? address !== false : address === true;
/** Marked, named like an address, or written like one. `certain` leaves out what only looks like a host name, because it may
 *  as well be the name of a user. */
const isAddress = ({key,address}: Placed, value: unknown, certain: boolean) =>
    address === true || namesAddress(key) || scheme.test(written(value)) || !certain && isHost(value);

/** A setting that is no secret, without the login of its address. `undefined`: it holds none. */
export function withoutLogin(setting: Placed, value: unknown): string | undefined {
    if (typeof value !== "string" || setting.type === "secret") return undefined;
    // With a scheme it is an address, whatever the extension says about the setting.
    if (!scheme.test(written(value)) && !(matters(setting) && isAddress(setting,value,false))) return undefined;
    const text = cleaned(value);
    return text === written(value) ? undefined : text;
}
/** An address of the web, as text for a link and for the name of a service. */
export function webAddress(setting: Placed, value: unknown): string | undefined {
    if (setting.type !== "text" && setting.type !== "choice" || !/^https?:\/\//i.test(written(value))) return undefined;
    return (withoutLogin(setting,value) ?? written(value)).replace(/\/+$/,"");
}

/** The settings in which `given` differs from what the saved secrets were entered for.
 *  `elsewhere`: they lead to another service. `unsure`: only the extension knows what they mean. */
export function differences<T extends Placed>(declared: T[], saved: Values, given: Values) {
    const elsewhere: T[] = [], unsure: T[] = [];
    for (const setting of declared) {
        const value = given[setting.key], usual = saved[setting.key] ?? setting.default;
        if (!matters(setting) || !written(value) || place(value) === place(usual)) continue;
        // The extension lists its choices itself. Most of them, such as a board, name no service.
        const harmless = setting.type === "choice" && !isHost(value) && !isHost(usual);
        if (isAddress(setting,value,true) || isAddress(setting,usual,true)) elsewhere.push(setting);
        else if (!harmless) unsure.push(setting);
    }
    return {elsewhere,unsure};
}
/** Whether the values of a connection lead to another service than the one that the saved secrets were entered for.
 *  Nobody confirms these values like those of a rule, so a text that looks like a host name counts as well. */
export function leadsElsewhere(declared: Placed[], saved: Values, given: Values) {
    const {elsewhere,unsure} = differences(declared,saved,given);
    return elsewhere.length > 0 || unsure.some(({key,default:usual}) => isHost(given[key]) || isHost(saved[key] ?? usual));
}
/** The values that decide where a connection leads, by the same rule as `leadsElsewhere`, without a login.
 *  Its own secrets are bound to them. */
export function leadingValues(declared: Placed[], given: Values, certain = false): [key: string, value: string][] {
    return declared.flatMap((setting): [string,string][] => {
        const {key} = setting, value = place(withoutLogin(setting,given[key]) ?? given[key]);
        return matters(setting) && value && isAddress(setting,value,certain) ? [[key,value]] : [];
    });
}
