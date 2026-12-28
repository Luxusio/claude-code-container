import { AutomationError, canonical, isObject, type Json } from "./json.js";

const hole = /\{\{([^{}]*)\}\}/g;
const path = /^[A-Za-z_][\w-]*(\.[\w$-]+)*$/;
const control = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const argument = /^[\p{L}\p{N}][\p{L}\p{N}_.:/#@+-]{0,199}$/u;
export type Lookup = (path: string[]) => Json | undefined;

export const wholeReference = (text: string) => { const m = /^\{\{([^{}]*)\}\}$/.exec(text.trim()); return m && path.test(m[1].trim()) ? m[1].trim() : undefined; };
/** Every reference of a value. Malformed ones are returned as they are, so a check can name them. */
export function references(value: Json): string[] {
    if (typeof value === "string") return [...value.matchAll(hole)].map(m => m[1].trim());
    return Array.isArray(value) ? value.flatMap(references) : isObject(value) ? Object.values(value).flatMap(references) : [];
}
export const validReference = (text: string) => path.test(text);

/** Reads own properties only, so event content cannot reach a prototype. */
export function pick(value: Json | undefined, keys: string[]): Json | undefined {
    for (const key of keys) {
        if (Array.isArray(value)) value = /^\d+$/.test(key) ? value[Number(key)] : undefined;
        else value = isObject(value) && Object.hasOwn(value,key) ? value[key] : undefined;
    }
    return value;
}

function insert(name: string, value: Json, command: boolean) {
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean")
        throw new AutomationError("input","문장 안에는 글자나 숫자만 넣을 수 있습니다: " + name);
    const text = String(value);
    // One value stays one argument. It cannot add words, lines or options to the command.
    if (command && !argument.test(text)) throw new AutomationError("input","명령에 넣을 수 없는 값입니다: " + name);
    if (text.length > 20000 || control.test(text)) throw new AutomationError("input","너무 길거나 제어 문자가 있는 값입니다: " + name);
    return text;
}

/** Replaces references once. Inserted text is never read as a template again. */
export function resolve(value: Json, lookup: Lookup): Json {
    const find = (name: string) => {
        if (!path.test(name)) throw new AutomationError("input","잘못된 연결입니다: " + name.slice(0,100));
        const found = lookup(name.split("."));
        if (found === undefined) throw new AutomationError("input","연결한 값이 없습니다: " + name);
        return found;
    };
    if (typeof value === "string") {
        const whole = wholeReference(value);
        if (whole) return find(whole);
        const command = value.trimStart().startsWith("/");
        return value.replace(hole,(_,name: string) => insert(name.trim(),find(name.trim()),command));
    }
    if (Array.isArray(value)) return value.map(v => resolve(v,lookup));
    return isObject(value) ? Object.fromEntries(Object.entries(value).map(([k,v]) => [k,resolve(v,lookup)])) : value;
}

export const comparisons = ["equals","not-equals","contains","one-of","exists","missing","above","below"] as const;
export interface Comparison { value: Json; is: typeof comparisons[number]; to?: Json }
/** `not` holds if its tests do not all hold, so `not` of the tests of one group is "otherwise". */
export type Test = Comparison | {all: Test[]} | {any: Test[]} | {not: Test[]};
export const isComparison = (test: Test): test is Comparison => "is" in test;
/** Every comparison, however deep it is. */
export const compared = (tests: Test[]): Comparison[] => tests.flatMap(t => isComparison(t) ? [t] : compared("all" in t ? t.all : "any" in t ? t.any : t.not));
/** A number, or a text that says one. Nothing else has an order. */
const numberOf = (value: Json) => typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
/** All tests must hold. A missing value fails every comparison except `missing`. */
export function holds(tests: Test[], lookup: Lookup): boolean {
    /** Undefined if a value that it names is missing, alone or inside of a text. */
    const found = (value: Json) => {
        const whole = typeof value === "string" ? wholeReference(value) : undefined;
        if (whole) return lookup(whole.split("."));
        return references(value).some(name => validReference(name) && lookup(name.split(".")) === undefined) ? undefined : resolve(value,lookup);
    };
    const one = (test: Test): boolean => {
        if ("all" in test) return test.all.every(one);
        if ("any" in test) return test.any.some(one);
        if ("not" in test) return !test.not.every(one);
        const {value,is,to} = test;
        const left = found(value);
        const present = left !== undefined && left !== null && left !== "";
        if (is === "exists") return present;
        if (is === "missing") return !present;
        if (left === undefined) return false;
        const right = found(to ?? null);
        if (right === undefined) return false;
        // A form field delivers text. Compare numbers and booleans by what they say.
        const same = (a: Json, b: Json) => canonical(a) === canonical(b) || !isObject(a) && !isObject(b) && String(a) === String(b);
        switch (is) {
            case "equals": return same(left,right);
            case "not-equals": return !same(left,right);
            case "contains": return Array.isArray(left) ? left.some(v => same(v,right)) : typeof left === "string" && left.includes(String(right));
            case "one-of": return (Array.isArray(right) ? right : String(right).split(",").map(s => s.trim())).some(v => same(left,v));
            default: {
                const [a,b] = [numberOf(left),numberOf(right)];
                return is === "above" ? a > b : a < b;
            }
        }
    };
    return tests.every(one);
}
