import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureCredentialHostDir } from "../../docker.js";
import { defaultProfileDir, ensureDefaultProfileDir } from "../../home-layout.js";
import { ensureClaudePermissionDefaults } from "../../profile.js";
import { getAllCredentialMounts } from "../../tool-registry.js";
import { DATA_DIR, getClaudeDir, getClaudeJsonFile } from "../../utils.js";

/** Creates every folder and file of a profile that a container mounts. */
export function ensureDirs(profile?: string): void {
    mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    const claudeDir = getClaudeDir(profile);
    // A new default-profile folder is marked as the no-profile account (home-layout.ts).
    if (claudeDir === join(defaultProfileDir(), "claude")) ensureDefaultProfileDir();
    mkdirSync(claudeDir, { recursive: true, mode: 0o700 });
    ensureClaudePermissionDefaults(claudeDir);
    // Ensure claude.json exists for file mount (onboarding state)
    const claudeJsonFile = getClaudeJsonFile(profile);
    if (!existsSync(claudeJsonFile)) {
        writeFileSync(claudeJsonFile, "{}", { mode: 0o600 });
    }
    // Prepare every coding-agent credential dir unconditionally so any tool the
    // user later invokes already has its host source on disk.
    for (const mount of getAllCredentialMounts()) {
        ensureCredentialHostDir(mount, profile);
    }
}
