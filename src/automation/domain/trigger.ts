import { differences, written, type Placed } from "./address.js";

/** A setting as a plugin declares it. */
export interface Declared extends Placed {
    title: string;
    choices?: string[];
    /** The list of a plugin that knows the names of the values. */
    choicesFrom?: string;
}
type Values = Readonly<Record<string,unknown>>;
type Kept = string | number | boolean;
/** A value of a rule that goes to a plugin with secrets, and of which nobody knows whether it names another service. */
export interface Sent {
    title: string;
    value: string;
    /** What the settings of the plugin say instead. */
    usual: string;
    /** The plugin has the same setting itself, so its secrets were saved next to another value. */
    kept: boolean;
}

/** What the user confirms: exactly these values next to exactly these settings of the plugin. */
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
    // The plugin may say only once what its setting means.
    const known = declared.map(s => ({...s,address:s.address ?? shared.find(o => o.key === s.key)?.address}));
    const {elsewhere,unsure} = differences(known,saved,own);
    if (secret && elsewhere.length)
        problems.push("규칙의 주소가 플러그인 설정의 주소와 다릅니다. 저장한 비밀 값은 다른 주소로 보내지 않습니다. 규칙에서 주소를 지우고 플러그인 설정에서 정하세요.");
    // Also without a saved secret, because the user may save one later.
    const sent = !secrets.length ? [] : unsure.map(({key,title}): Sent =>
        ({title,value:written(own[key]),usual:written(saved[key]),kept:shared.some(s => s.key === key)}));
    return {values:{...saved,...own},problems,sent,secret};
}
