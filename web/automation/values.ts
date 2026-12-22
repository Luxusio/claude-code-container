import { h, type Child, type Option } from "../ui";
import type { Json } from "./model";

/** A value as text in a field. */
export const written = (value: Json | undefined) => value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value);
/** A value that is no longer offered stays visible instead of silently becoming another one. */
export const offered = (options: Option[], value: string) => options.some(o => o.value === value) ? options : [{value,label:value || "선택"},...options];
/** Several fields under one name. */
export const group = (label: string, content: Child[], hint?: string) => h("div",{class:"auto-group",attrs:{role:"group","aria-label":label}},
    h("span",{class:"auto-name"},label),hint && h("small",{class:"ui-quiet"},hint),...content);
