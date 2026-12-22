/** A setting as an extension declares it. */
export interface Declared {
    key: string;
    title: string;
    type: "text" | "number" | "boolean" | "choice" | "secret";
    choices?: string[];
    default?: string | number | boolean;
    address?: boolean;
}
type Values = Readonly<Record<string,unknown>>;
type Kept = string | number | boolean;
/** A value of a rule that goes to an extension with secrets, and of which nobody knows whether it names another service. */
export interface Sent {
    title: string;
    value: string;
    /** What the settings of the extension say instead. */
    usual: string;
    /** The extension has the same setting itself, so its secrets were saved next to another value. */
    kept: boolean;
}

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
function written(value: unknown) {
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    return typeof value === "string" ? value.replace(/[\t\n\r]/g,"").replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g,"") : "";
}
const place = (value: unknown) => written(value).replace(/\/+$/,"");
type Placed = Pick<Declared,"key" | "type" | "default" | "address">;
/** A number or a switch says nothing by itself. Texts and choices may name a service unless the extension denies it. */
const matters = ({type,address}: Placed) => type === "text" || type === "choice" ? address !== false : address === true;
const isHost = (value: unknown) => hostName.test(written(value));

/** The settings in which `given` differs from what the saved secrets were entered for.
 *  `elsewhere`: they lead to another service. `unsure`: only the extension knows what they mean. */
function differences<T extends Placed>(declared: T[], saved: Values, given: Values) {
    const elsewhere: T[] = [], unsure: T[] = [];
    for (const setting of declared) {
        const {key,address} = setting;
        const value = given[key], usual = saved[key] ?? setting.default;
        if (!matters(setting) || !written(value) || place(value) === place(usual)) continue;
        const known = address === true || namesAddress(key) || scheme.test(written(value)) || scheme.test(written(usual));
        // The extension lists its choices itself. Most of them, such as a board, name no service.
        const harmless = setting.type === "choice" && !isHost(value) && !isHost(usual);
        if (known) elsewhere.push(setting);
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
/** The values that decide where a connection leads, by the same rule as `leadsElsewhere`. Its own secrets are bound to them.
 *  `certain` leaves out what only looks like a host name, because it may as well be the name of a user. */
export function leadingValues(declared: Placed[], given: Values, certain = false): [key: string, value: string][] {
    return declared.flatMap((setting): [string,string][] => {
        const value = place(given[setting.key]);
        if (!matters(setting) || !value) return [];
        const leads = setting.address === true || namesAddress(setting.key) || scheme.test(value) || (!certain && isHost(value));
        return leads ? [[setting.key,value]] : [];
    });
}
/** What the user confirms: exactly these values next to exactly these settings of the extension. */
export const sentText = (trigger: string, sent: Sent[]) => JSON.stringify(["trigger",trigger,sent.map(s => [s.title,s.value,s.usual])]);

function usable({type,choices}: Declared, value: unknown): Kept | undefined {
    if (type === "number") {
        const number = typeof value === "string" && /^\s*\d+(\.\d+)?\s*$/.test(value) ? Number(value) : value;
        return typeof number === "number" && Number.isFinite(number) ? number : undefined;
    }
    if (type === "boolean") return typeof value === "boolean" ? value : undefined;
    if (typeof value !== "string") return undefined;
    return type !== "choice" || choices?.includes(value) ? value : undefined;
}
/** What a trigger gets. A rule may come from somebody else, so it only fills in what the trigger asks for,
 *  and it does not run at all if it would take a saved secret to an address of its own. */
export function triggerValues(declared: Declared[], shared: Declared[], saved: Values, given: Values): {values: Values; problems: string[]; sent: Sent[]; secret: boolean} {
    const problems: string[] = [], own: Record<string,Kept> = {};
    for (const [key,value] of Object.entries(given)) {
        const setting = declared.find(s => s.key === key);
        if (!setting) {
            problems.push("이 시작 조건에 없는 설정입니다. 전체 코드에서 지우세요: " + key.slice(0,100));
            continue;
        }
        if (setting.type === "secret") {
            if (value) problems.push("비밀 값은 규칙에 저장할 수 없습니다: " + key);
            continue;
        }
        const kept = usable(setting,value);
        // An empty field of the form means that the saved value counts.
        if (value === null || value === "" && (kept === undefined || Object.hasOwn(saved,key))) continue;
        if (kept === undefined) problems.push(setting.title + ": 이 시작 조건이 받지 않는 값입니다.");
        else own[key] = kept;
    }
    const secrets = [...declared,...shared].filter(s => s.type === "secret"), secret = secrets.some(s => !!saved[s.key]);
    // The extension may say only once what its setting means.
    const known = declared.map(s => ({...s,address:s.address ?? shared.find(o => o.key === s.key)?.address}));
    const {elsewhere,unsure} = differences(known,saved,own);
    if (secret && elsewhere.length)
        problems.push("규칙의 주소가 Extension 설정의 주소와 다릅니다. 저장한 비밀 값은 다른 주소로 보내지 않습니다. 규칙에서 주소를 지우고 Extension 설정에서 정하세요.");
    // Also without a saved secret, because the user may save one later.
    const sent = !secrets.length ? [] : unsure.map(({key,title}): Sent =>
        ({title,value:written(own[key]),usual:written(saved[key]),kept:shared.some(s => s.key === key)}));
    return {values:{...saved,...own},problems,sent,secret};
}
