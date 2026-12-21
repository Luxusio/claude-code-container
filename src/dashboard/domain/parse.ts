import type { Problem } from "./document.js";

const tokensOf = (text: string) => text.match(/"(?:[^"\\]|\\.)*"|[{}[\]:,]|[^\s{}[\]:,"]+/g) ?? [];
/** Digits without sign, point and outer zeros, and the place of the last one. Equal for 1.50 and 15e-1. */
function digits(number: string) {
    const [,whole,fraction = "",exponent = "0"] = /^-?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(number) ?? [];
    if (whole === undefined) return number;
    const all = (whole + fraction).replace(/^0+/,""), short = all.replace(/0+$/,"");
    return short && short + "e" + (Number(exponent) - fraction.length + all.length - short.length);
}
/** JavaScript would write such a number back with another value. */
const inexactNumber = (tokens: string[]) => tokens.find(t => /^-?\d/.test(t) && (t.length > 400 || digits(t) !== digits(String(Number(t)))));
/** The second of two equal keys would silently replace the first one. */
function repeatedKey(tokens: string[]): string | undefined {
    const open: (Set<string> | undefined)[] = [];
    for (const [i,token] of tokens.entries()) {
        if (token === "{") open.push(new Set());
        else if (token === "[") open.push(undefined);
        else if (token === "}" || token === "]") open.pop();
        else if (token[0] === '"' && tokens[i + 1] === ":") {
            const keys = open.at(-1), key = JSON.parse(token) as string;
            if (keys?.has(key)) return key;
            keys?.add(key);
        }
    }
    return undefined;
}
/** Reads the code view. Refuses text whose meaning would change when it is written back. */
export function parseCode(text: string): {doc: unknown} | {problem: Problem} {
    const wrong = (message: string) => ({problem:{level:"error" as const,path:"",message}});
    let doc: unknown;
    try { doc = JSON.parse(text); }
    catch (error) {
        if (/^\s*(\/\/|\/\*)/m.test(text)) return wrong("JSON에는 주석을 쓸 수 없습니다. 메모는 \"note\" 같은 항목으로 남기세요. 그대로 보관합니다.");
        const at = /position (\d+)/.exec((error as Error).message)?.[1];
        if (at === undefined) return wrong("JSON 형식이 올바르지 않습니다.");
        const before = text.slice(0,Number(at)).split("\n");
        return wrong("JSON 형식이 올바르지 않습니다. " + before.length + "행 " + (before.at(-1)!.length + 1) + "열을 확인하세요.");
    }
    const tokens = tokensOf(text), number = inexactNumber(tokens), key = repeatedKey(tokens);
    if (number !== undefined) return wrong("이 숫자는 그대로 저장할 수 없습니다. 따옴표로 묶어 문자로 적으세요: " + number.slice(0,60));
    return key === undefined ? {doc} : wrong("같은 항목이 두 번 있습니다: " + key);
}
