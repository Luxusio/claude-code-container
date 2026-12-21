import { withSharedMutationLock } from "@ccc/device-lab/device-lab-shared-state.js";
import { z } from "zod";
import { configFile, readCccConfig, updateCccConfig } from "../../home-layout.js";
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
export function portableSettings(config = readCccConfig()) {
    return fileSchema.parse({
        version: 1,
        defaultTool: config.defaultTool === "antigravity" || config.defaultTool === "gemini"
            ? "agy" : config.defaultTool ?? getDefaultTool().name,
        inbox: config.inbox ?? {}, usage: config.usage ?? {},
    });
}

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
