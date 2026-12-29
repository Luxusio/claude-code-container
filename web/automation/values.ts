import { h, type Child, type Option } from "../ui";
import type { Comparison } from "../../src/automation/domain/template.js";
import type { Json } from "./model";
import { workComputer } from "../app/within";

/** Fixed values of CCC's own steps, by the name of the field. */
export const fixedNames: Record<string,Record<string,string>> = {
    runtime:{claude:"Claude",codex:"Codex",antigravity:"Antigravity",shell:"터미널"},
    environment:{get local() { return workComputer(); },docker:"Docker 컨테이너"},
    mode:{shared:"연결된 폴더 그대로 사용",fork:"새 작업 사본 만들기"},
    until:{ended:"세션이 끝날 때까지",completed:"작업을 완료로 표시할 때까지"},
};
/** A value as text in a field. */
export const written = (value: Json | undefined) => value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value);
/** A value that is no longer offered stays visible instead of silently becoming another one. */
export const offered = (options: Option[], value: string) => options.some(o => o.value === value) ? options : [{value,label:value || "선택"},...options];
/** Several fields under one name. */
export const group = (label: string, content: Child[], hint?: string) => h("div",{class:"auto-group",attrs:{role:"group","aria-label":label}},
    h("span",{class:"auto-name"},label),hint && h("small",{class:"ui-quiet"},hint),...content);
/** What a value is compared with, as text in one field. Several are divided by commas, and stay as they are kept if one of them has a comma itself. */
export const basis = (to: Json | undefined) => Array.isArray(to) && to.every(v => ["string","number"].includes(typeof v) && !/^\s|[,[]|\{\{|\s$/.test(String(v))) ? to.join(", ") : written(to);
/** The other way round. A text that names other values is only divided when the rule runs. */
export function basisOf(is: Comparison["is"], text: string): Json {
    if (is !== "one-of" || text.includes("{{")) return text;
    if (text.trimStart().startsWith("[")) try { return JSON.parse(text) as Json; } catch { /* Not complete yet, or only a text. */ }
    const each = text.split(",").map(v => v.trim()).filter(Boolean);
    return each.length > 1 ? each : text;
}
