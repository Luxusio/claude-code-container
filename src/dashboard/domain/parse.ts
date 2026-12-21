import type { Problem } from "./document.js";

/** The second of two equal keys would silently replace the first one. */
function repeatedKey(text: string): string | undefined {
    const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}[\]:,]|[^\s{}[\]:,"]+/g) ?? [], open: (Set<string> | undefined)[] = [];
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
    const key = repeatedKey(text);
    return key === undefined ? {doc} : wrong("같은 항목이 두 번 있습니다: " + key);
}
