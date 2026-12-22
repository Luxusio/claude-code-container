import { withSharedMutationLock } from "@ccc/device-lab/device-lab-shared-state.js";
import { z } from "zod";
import { cccConfigIsUnreadable, configFile, readCccConfig, updateCccConfig } from "../../home-layout.js";
import { withoutPrivate } from "../../dashboard/domain/index.js";
import type { Entry } from "../../dashboard/application/index.js";
import { getDefaultTool } from "../../tool-registry.js";

// Only data with a defined local consumer is portable. Never serialize the
// complete config, which also contains remote connection metadata.
const inbox = z.strictObject({
    showRead: z.boolean().default(false),
    refreshSeconds: z.number().int().min(3).max(300).default(10),
});
const usage = z.strictObject({
    warningPercent: z.number().int().min(0).max(100).default(20),
});
const fileSchema = z.strictObject({
    version: z.literal(1),
    defaultTool: z.enum(["claude", "codex", "agy", "opencode"]),
    inbox, usage,
});
/** Version 2 adds the screens. Every part is optional, so one dashboard can travel alone. */
const doc = z.record(z.string(), z.unknown());
const fileSchemaV2 = z.strictObject({
    version: z.literal(2),
    defaultTool: fileSchema.shape.defaultTool.optional(),
    inbox: inbox.optional(), usage: usage.optional(),
    dashboards: z.array(doc).max(50).optional(),
    layouts: z.array(doc).max(50).optional(),
});
export type SettingsFile = z.infer<typeof fileSchemaV2>;
export type General = Pick<z.infer<typeof fileSchema>, "defaultTool" | "inbox" | "usage">;

export function portableSettings(config = readCccConfig()) {
    return fileSchema.parse({
        version: 1,
        defaultTool: config.defaultTool === "antigravity" || config.defaultTool === "gemini"
            ? "agy" : config.defaultTool ?? getDefaultTool().name,
        inbox: config.inbox ?? {}, usage: config.usage ?? {},
    });
}

/** Goes with settings that are shown, because an unreadable file looks like the usual values. */
export const settingsProblem = (): {problem?: string} => cccConfigIsUnreadable()
    ? {problem: "저장된 설정을 읽을 수 없어 기본값을 보여 줍니다. ~/.ccc/config.json 파일을 고치거나 지운 뒤 다시 여세요."} : {};

export function previewSettings(candidate: unknown) {
    return { current: portableSettings(), incoming: fileSchema.parse(candidate) };
}

export function applySettings(candidate: unknown, expected: unknown) {
    const {defaultTool, inbox, usage} = fileSchema.parse(candidate);
    const base = fileSchema.parse(expected);
    return withSharedMutationLock(configFile() + ".web.lock", () => {
        updateCccConfig(config => {
            if (JSON.stringify(portableSettings(config)) !== JSON.stringify(base)) {
                throw new Error("Settings changed since preview");
            }
            Object.assign(config, {defaultTool, inbox, usage});
        });
        return portableSettings();
    });
}

const general = ({defaultTool, inbox, usage}: General): General => ({defaultTool, inbox, usage});
export const generalSettings = () => general(portableSettings());

/** Reads both versions. Throws for anything else, before any part of it is used. */
export function readSettingsFile(candidate: unknown): SettingsFile {
    if ((candidate as {version?: unknown} | null)?.version !== 1) return fileSchemaV2.parse(candidate);
    return {...fileSchema.parse(candidate), version: 2};
}
/** Screens are added without tokens, environment values and folders. `omitted` names what was left out. */
export function exportSettings(entries: Entry[], includeGeneral = true): {file: SettingsFile; omitted: string[]} {
    const {value, omitted} = withoutPrivate({
        dashboards: entries.filter(e => e.kind === "dashboard").map(e => e.doc),
        layouts: entries.filter(e => e.kind === "layout").map(e => e.doc),
    });
    return {file: fileSchemaV2.parse({version: 2, ...(includeGeneral ? generalSettings() : {}), ...value}), omitted};
}
export const importedEntries = (file: SettingsFile): Entry[] => [
    ...(file.dashboards ?? []).map(doc => ({kind: "dashboard" as const, doc})),
    ...(file.layouts ?? []).map(doc => ({kind: "layout" as const, doc})),
];
/** Writes the given parts only if they still have the values the user compared. */
export function saveGeneral(change: Partial<General>, expected: General) {
    const next = {...expected, ...change};
    applySettings({version: 1, ...next}, {version: 1, ...expected});
}
