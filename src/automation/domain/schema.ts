import { isObject, type Json } from "./json.js";
import { references, wholeReference } from "./template.js";

/** The part of JSON Schema that the editor uses to check connections. Values are validated fully when a step runs. */
export interface Schema {
    type?: string | string[];
    title?: string;
    description?: string;
    properties?: Record<string,Schema>;
    required?: string[];
    additionalProperties?: boolean | Schema;
    items?: Schema;
    enum?: Json[];
    default?: Json;
    /** The text must begin with fixed words, so an event alone cannot choose the command. */
    "x-ccc-fixed-start"?: boolean;
    /** The name of a field beside this one. If it is given, that names the command and this text is only its input.
     *  Without it this text is needed. */
    "x-ccc-command-in"?: string;
    /** The editor offers what the project has, or what a plugin lists as `<plugin>/<id>`. */
    "x-ccc-choices"?: "checkouts" | "repositories" | "profiles" | "accounts" | `${string}/${string}`;
    [key: string]: unknown;
}
const kinds = (s: Schema) => s.type === undefined ? undefined : Array.isArray(s.type) ? s.type : [s.type];

/** Schema at a path. Undefined: the path cannot exist. An empty schema: nobody declared it. */
export function schemaAt(schema: Schema, path: string[]): Schema | undefined {
    for (const key of path) {
        const types = kinds(schema);
        if (types?.includes("array")) { if (!/^\d+$/.test(key)) return undefined; schema = schema.items ?? {}; continue; }
        if (types && !types.includes("object")) return undefined;
        const next = schema.properties && Object.hasOwn(schema.properties,key) ? schema.properties[key] : undefined;
        if (next) { schema = next; continue; }
        if (isObject(schema.additionalProperties)) { schema = schema.additionalProperties as Schema; continue; }
        if (!schema.properties || schema.additionalProperties === true) return {};
        return undefined;
    }
    return schema;
}
/** Type of a written value before its references are known. */
export function inferred(value: Json, at: (path: string[]) => Schema | undefined): Schema {
    if (typeof value === "string") {
        const whole = wholeReference(value);
        return whole ? at(whole.split(".")) ?? {} : {type:"string"};
    }
    if (value === null) return {type:"null"};
    if (Array.isArray(value)) return {type:"array",...(value.length ? {items:inferred(value[0],at)} : {})};
    if (isObject(value)) return {type:"object",properties:Object.fromEntries(Object.entries(value).map(([k,v]) => [k,inferred(v,at)])),required:Object.keys(value)};
    return {type:typeof value === "number" ? Number.isInteger(value) ? "integer" : "number" : "boolean"};
}
export function fits(from: Schema, to: Schema): boolean {
    const a = kinds(from), b = kinds(to);
    if (!a || !b) return true;
    return a.some(t => b.includes(t) || t === "integer" && b.includes("number"));
}
/** An event may fill in arguments, but neither the first word nor any part of the name of a command. */
function eventChoosesCommand(text: string) {
    if (/^\s*(\{\{|-)/.test(text)) return true;
    return /^\s*\//.test(text) && references(text).length > 0 && !/^\s*\/[^\s{}/][^\s{}]*\s/.test(text);
}
/** The text that says what to do is empty, and no command beside it says that. */
export function needsText({properties = {}}: Schema, key: string, input: Record<string,Json>): boolean {
    const command = properties[key]["x-ccc-command-in"];
    return command !== undefined && (input[key] ?? "") === "" && !isObject(input[command]);
}
const typeNames: Record<string,string> = {string:"글",integer:"정수",number:"숫자",boolean:"예/아니요",array:"목록",object:"여러 값의 묶음",null:"빈 값"};
const typesOf = (types: string[]) => types.map(t => typeNames[t] ?? t).join(" 또는 ");
/** Problems of one written input against the schema of its step. They name a field as the form does, by its title if it has one. */
export function mismatches(value: Json, target: Schema, at: (path: string[]) => Schema | undefined, name = "", beside: Record<string,Json> = {}): string[] {
    const label = name || "입력", actual = inferred(value,at);
    if (!fits(actual,target)) return [`${label}: 필요한 형식은 ${typesOf(kinds(target)!)}, 지금 값은 ${typesOf(kinds(actual)!)}입니다.`];
    const problems: string[] = [];
    if (target.enum && !references(value).length && !target.enum.includes(value)) problems.push(`${label}: 선택할 수 없는 값입니다.`);
    const isInput = target["x-ccc-command-in"] !== undefined && isObject(beside[target["x-ccc-command-in"]]);
    if (target["x-ccc-fixed-start"] && !isInput && typeof value === "string" && eventChoosesCommand(value))
        problems.push(`${label}: ${value.trimStart().startsWith("/") ? "/ 뒤의 명령 이름은 전부 직접 써야 합니다." : "고정된 문구로 시작해야 합니다."}`);
    if (isObject(value)) {
        const named = (key: string) => {
            const field = target.properties && Object.hasOwn(target.properties,key) ? target.properties[key] : undefined;
            return (name ? name + " > " : "") + (typeof field?.title === "string" ? field.title : key);
        };
        for (const key of target.required ?? []) if (!Object.hasOwn(value,key) || value[key] === "") problems.push(named(key) + ": 값이 필요합니다.");
        for (const key of Object.keys(target.properties ?? {})) if (needsText(target,key,value)) problems.push(named(key) + ": 값이 필요합니다.");
        for (const [key,item] of Object.entries(value)) {
            const field = target.properties && Object.hasOwn(target.properties,key) ? target.properties[key] : undefined;
            if (field) problems.push(...mismatches(item,field,at,named(key),value));
            else if (target.properties && target.additionalProperties === false) problems.push(named(key) + ": 이 단계가 받지 않는 값입니다.");
        }
    }
    if (Array.isArray(value) && target.items) value.forEach((item,i) => problems.push(...mismatches(item,target.items!,at,`${label} ${i + 1}`)));
    return problems;
}
