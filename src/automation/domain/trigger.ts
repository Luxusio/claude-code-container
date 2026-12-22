/** A setting as an extension declares it. */
export interface Declared { key: string; title: string; type: "text" | "number" | "boolean" | "choice" | "secret"; choices?: string[] }
type Values = Readonly<Record<string,unknown>>;
type Kept = string | number | boolean;

const label = "[\\p{L}\\p{N}_-]+";
const host = "(?:localhost|\\[[0-9a-f:.]+\\]|\\d{1,3}(?:\\.\\d{1,3}){3}|" + label + "(?:\\." + label + ")*\\.\\p{L}[\\p{L}\\p{N}-]+|" + label + "(?=:\\d))";
/** With a scheme, or a host name with an optional login, port and path. A search text or `group/name` is none. */
const addressLike = new RegExp("^(?:(?:https?|wss?|ftp|ssh|git|tcp):|[/\\\\]{2}|(?:[^\\s/@]+@)?" + host + "\\.?(?::\\d+)?(?:[/?#]|$))","iu");
const addressName = /ur[li]|host|address|server|endpoint|domain|proxy|origin/i;
/** Parsers of addresses ignore tabs, line breaks and space around the text. */
const written = (value: unknown) => typeof value === "string" ? value.replace(/[\t\n\r]/g,"").replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g,"") : "";
const place = (value: unknown) => written(value).replace(/\/+$/,"");

/** Whether `given` leads to another service than the one that the saved secrets were entered for. */
export function leadsElsewhere(declared: Pick<Declared,"key" | "type">[], saved: Values, given: Values): boolean {
    return declared.some(({key,type}) => {
        if (type !== "text" || !written(given[key])) return false;
        const names = addressName.test(key) || addressLike.test(written(given[key])) || addressLike.test(written(saved[key]));
        return names && place(given[key]) !== place(saved[key]);
    });
}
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
export function triggerValues(declared: Declared[], shared: Declared[], saved: Values, given: Values): {values: Values; problems: string[]} {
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
    const secret = [...declared,...shared].some(s => s.type === "secret" && !!saved[s.key]);
    if (secret && leadsElsewhere(declared,saved,own))
        problems.push("규칙의 주소가 Extension 설정의 주소와 다릅니다. 저장한 비밀 값은 다른 주소로 보내지 않습니다. 규칙에서 주소를 지우고 Extension 설정에서 정하세요.");
    return {values:{...saved,...own},problems};
}
