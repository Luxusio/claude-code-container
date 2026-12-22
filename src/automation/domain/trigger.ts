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

/** The last part of a word: `baseUrl`, `server_name`, but not `security` or `original`. */
const addressName = /(?:ur[li]|host|address|(?<!ob)server|endpoint|domain|proxy|origin)s?$/i;
const namesAddress = (key: string) => key.split(/[^A-Za-z]+|(?<=[a-z])(?=[A-Z])/).some(word => addressName.test(word));
/** Parsers of addresses accept the first group also without slashes. */
const scheme = /^(?:(?:https?|wss?|ftp):|[a-z][a-z0-9+.-]*:[/\\]{2}|[/\\]{2})/i;
/** Parsers of addresses ignore tabs, line breaks and space around the text. */
const written = (value: unknown) => typeof value === "string" ? value.replace(/[\t\n\r]/g,"").replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g,"") : "";
const place = (value: unknown) => written(value).replace(/\/+$/,"");
type Placed = Pick<Declared,"key" | "type" | "default" | "address">;

/** The settings in which `given` differs from what the saved secrets were entered for.
 *  `elsewhere`: they lead to another service. `unsure`: only the extension knows what they mean. */
function differences<T extends Placed>(declared: T[], saved: Values, given: Values) {
    const elsewhere: T[] = [], unsure: T[] = [];
    for (const setting of declared) {
        const {key,type,address} = setting;
        const matters = type === "text" ? address !== false : address === true;
        const value = given[key], usual = saved[key] ?? setting.default;
        if (!matters || !written(value) || place(value) === place(usual)) continue;
        const known = address === true || namesAddress(key) || scheme.test(written(value)) || scheme.test(written(usual));
        (known ? elsewhere : unsure).push(setting);
    }
    return {elsewhere,unsure};
}
/** Whether `given` leads to another service than the one that the saved secrets were entered for. */
export const leadsElsewhere = (declared: Placed[], saved: Values, given: Values) => differences(declared,saved,given).elsewhere.length > 0;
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
