import { z } from "zod";
import { cccConfigIsUnreadable, readCccConfig, updateCccConfig } from "../../home-layout.js";
import { withoutPrivate } from "../../dashboard/domain/index.js";
import type { Entry } from "../../dashboard/application/index.js";
import { ServerError } from "../../server/adapters/errors.js";
import { getDefaultTool } from "../../tool-registry.js";

// Only data with a defined local consumer is portable. Never serialize the
// complete config, which can hold more, such as connections that the removed `ccc remote` saved.
const inbox = z.strictObject({
    showRead: z.boolean().default(false),
    refreshSeconds: z.number().int().min(3).max(300).default(10),
});
const usage = z.strictObject({
    warningPercent: z.number().int().min(0).max(100).default(20),
});
/** Missing: everything as usual. */
const sessions = z.strictObject({
    /** Names a session after the first line of its first prompt. */
    nameFromPrompt: z.boolean().default(true),
    /** Opens again what ran when the computer or CCC stopped. Missing: yes. */
    restore: z.boolean().optional(),
    /** Agents commit each finished piece of their work, on this computer only. Missing: yes. */
    commit: z.boolean().optional(),
    /** `ccc` in a terminal opens its session where the page sees it too. Missing: yes. */
    terminal: z.boolean().optional(),
});
const fileSchema = z.strictObject({
    version: z.literal(1),
    defaultTool: z.enum(["claude", "codex", "agy", "opencode", "gemini"]),
    inbox, usage, sessions: sessions.optional(),
});
/** Version 2 adds the screens. Every part is optional, so one dashboard can travel alone. */
const doc = z.record(z.string(), z.unknown());
const fileSchemaV2 = z.strictObject({
    version: z.literal(2),
    defaultTool: fileSchema.shape.defaultTool.optional(),
    inbox: inbox.optional(), usage: usage.optional(), sessions: sessions.optional(),
    dashboards: z.array(doc).max(50).optional(),
    layouts: z.array(doc).max(50).optional(),
    /** IDs of those that are in use. Missing: the built-in one is, or the file does not know. */
    selected: z.strictObject({dashboard: z.string().optional(), layout: z.string().optional()}).optional(),
});
export type SettingsFile = z.infer<typeof fileSchemaV2>;
export type General = Pick<z.infer<typeof fileSchema>, "defaultTool" | "inbox" | "usage" | "sessions">;

const portable = (config: Record<string, unknown>) => ({
    version: 1,
    defaultTool: config.defaultTool === "antigravity"
        ? "agy" : config.defaultTool ?? getDefaultTool().name,
    inbox: config.inbox ?? {}, usage: config.usage ?? {},
    ...(config.sessions ? {sessions: config.sessions} : {}),
});
/** Throws if one of the values is not allowed. */
const strictSettings = (config: Record<string, unknown>) => fileSchema.parse(portable(config));

/** The saved settings. A part with a value that is not allowed counts as not set, and `wrong` names the value. */
function savedSettings() {
    const config = readCccConfig(), checked = fileSchema.safeParse(portable(config));
    if (checked.success) return {settings: checked.data, wrong: []};
    const parts = new Set(checked.error.issues.map(issue => String(issue.path[0])));
    const usable = Object.fromEntries(Object.entries(config).filter(([name]) => !parts.has(name)));
    const wrong = checked.error.issues.flatMap(issue => {
        const path = issue.path.join(".");
        return issue.code === "unrecognized_keys" ? issue.keys.map(key => path + "." + key) : [path];
    });
    return {settings: strictSettings(usable), wrong};
}
export const portableSettings = () => savedSettings().settings;

/** Goes with settings that are shown, because defaults look like saved values. */
export function settingsProblem(): {problem?: string} {
    if (cccConfigIsUnreadable())
        return {problem: "저장된 설정을 읽을 수 없어 기본값을 보여 줍니다. ~/.ccc/config.json 파일을 고치거나 지운 뒤 다시 여세요."};
    const {wrong} = savedSettings();
    if (!wrong.length) return {};
    return {problem: "저장된 설정에 사용할 수 없는 값이 있어 그 부분은 기본값을 보여 줍니다: " + wrong.join(", ")
        + ". ~/.ccc/config.json 파일에서 고친 뒤 다시 여세요."};
}

export function previewSettings(candidate: unknown) {
    return { current: portableSettings(), incoming: fileSchema.parse(candidate) };
}

/** What was saved, with only what the user changed. The page also sends back the defaults that it showed, and those are no choice. */
function withChanges(saved: unknown, before: object, next: object) {
    const known = new Map(Object.entries(before)), changed = Object.entries(next).filter(([name, value]) => known.get(name) !== value);
    return changed.length ? {...saved as object | undefined, ...Object.fromEntries(changed)} : saved;
}
/** Somebody else saved other values after the user had seen these. */
export class SettingsChanged extends Error {}
export function applySettings(candidate: unknown, expected: unknown) {
    const {defaultTool, inbox, usage, sessions} = fileSchema.parse(candidate);
    const base = fileSchema.parse(expected);
    updateCccConfig(config => {
        const checked = fileSchema.safeParse(portable(config));
        if (!checked.success) {
            throw new ServerError("not-readable", "저장된 설정에 사용할 수 없는 값이 있습니다. ~/.ccc/config.json 파일을 고친 뒤 다시 시도하세요.", undefined, { kind: "state" });
        }
        if (JSON.stringify(checked.data) !== JSON.stringify(base)) {
            throw new SettingsChanged("Settings changed since preview");
        }
        if (defaultTool !== base.defaultTool) config.defaultTool = defaultTool;
        const parts = {
            inbox: withChanges(config.inbox, base.inbox, inbox),
            usage: withChanges(config.usage, base.usage, usage),
            sessions: withChanges(config.sessions, base.sessions ?? {}, sessions ?? {}),
        };
        for (const [name, value] of Object.entries(parts)) if (value !== undefined) config[name] = value;
    });
    return portableSettings();
}

const general = ({defaultTool, inbox, usage, sessions}: General): General => ({defaultTool, inbox, usage, ...(sessions ? {sessions} : {})});
export const generalSettings = () => general(portableSettings());
export const namesFromPrompt = () => portableSettings().sessions?.nameFromPrompt ?? true;

/** Whether `ccc` in a terminal opens its session where the page sees it too. */
export const sharesTerminal = () => portableSettings().sessions?.terminal ?? true;
/** Whether agents are told to commit each finished piece of their work. */
export const agentsCommit = () => portableSettings().sessions?.commit ?? true;
export const restoresSessions = () => portableSettings().sessions?.restore ?? true;

/** Reads both versions. Throws for anything else, before any part of it is used. */
export function readSettingsFile(candidate: unknown): SettingsFile {
    if ((candidate as {version?: unknown} | null)?.version !== 1) return fileSchemaV2.parse(candidate);
    return {...fileSchema.parse(candidate), version: 2};
}
/** Screens are added without tokens, environment values and folders. `omitted` names what was left out. */
export function exportSettings(entries: Entry[], includeGeneral = true): {file: SettingsFile; omitted: string[]} {
    // Defaults in the file would replace the real settings wherever it is imported.
    if (includeGeneral && settingsProblem().problem)
        throw new ServerError("not-readable", "저장된 설정을 읽을 수 없어 내보내지 않았습니다. ~/.ccc/config.json 파일을 고친 뒤 다시 시도하세요.");
    const {value, omitted} = withoutPrivate({
        dashboards: entries.filter(e => e.kind === "dashboard").map(e => e.doc),
        layouts: entries.filter(e => e.kind === "layout").map(e => e.doc),
    });
    const used = entries.filter(e => e.used).map(e => [e.kind, (e.doc as {id: string}).id]);
    return {file: fileSchemaV2.parse({version: 2, ...(includeGeneral ? generalSettings() : {}), ...value, ...(used.length ? {selected: Object.fromEntries(used) as object} : {})}), omitted};
}
export const importedEntries = (file: SettingsFile): Entry[] => [
    ...(file.dashboards ?? []).map(doc => ({kind: "dashboard" as const, doc, used: doc.id !== undefined && doc.id === file.selected?.dashboard})),
    ...(file.layouts ?? []).map(doc => ({kind: "layout" as const, doc, used: doc.id !== undefined && doc.id === file.selected?.layout})),
];
/** Writes the given parts only if they still have the values the user compared. */
export function saveGeneral(change: Partial<General>, expected: General) {
    const next = {...expected, ...change};
    applySettings({version: 1, ...next}, {version: 1, ...expected});
}
