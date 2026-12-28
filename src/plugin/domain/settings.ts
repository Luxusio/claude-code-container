import { PluginError } from "./errors.js";

export type SettingValue = string | number | boolean;
export const settingTypes = ["text","number","boolean","choice","secret"] as const;
export interface SettingDefinition { key: string; title: string; type: typeof settingTypes[number]; choices?: string[]; default?: SettingValue; description?: string; address?: boolean;
    /** `false`: the plugin works without it, so nobody has to be told that it is missing. */
    required?: boolean;
    /** The environment variable in which the servers of a plugin get the value. Without it they do not. */
    env?: string }
/** Values of one version. A value saved for another meaning of the same key is not used, and a secret never becomes a plain value. */
export function settingValues(definitions: readonly SettingDefinition[], saved: Readonly<Record<string,unknown>>, secrets: Readonly<Record<string,string>>) {
    const fits = (definition: SettingDefinition, value: unknown) => { try { return value !== undefined && checkSetting(definition,value) === value; } catch { return false; } };
    return Object.fromEntries(definitions.flatMap(d => {
        const value = (d.type === "secret" ? [secrets[d.key]] : [saved[d.key],d.default]).find(v => fits(d,v));
        return value === undefined ? [] : [[d.key,value]];
    }));
}
const longest = 8000;
export function checkSetting(definition: SettingDefinition, value: unknown): SettingValue {
    const {type,title,choices} = definition;
    if (typeof value === "string" && value.length > longest) throw new PluginError("setting-invalid",title + "의 값이 너무 깁니다. " + longest + "자까지 저장할 수 있습니다. 줄인 뒤 다시 저장하세요.");
    const expected = type === "number" || type === "boolean" ? type : "string";
    if (typeof value !== expected || (typeof value === "number" && !Number.isFinite(value))
        || (type === "choice" && !choices?.includes(value as string))) throw new PluginError("setting-invalid",title + " 값을 확인하세요.");
    return value as SettingValue;
}
