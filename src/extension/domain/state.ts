import type { Described } from "./contributions.js";
import { ExtensionError } from "./errors.js";
import type { Manifest, Permission } from "./manifest.js";

export type Source = {type: "folder"; path: string} | {type: "git"; url: string; ref?: string; commit: string} | {type: "file"; name: string};
export interface Version {
    /** Hash of all files. Also the name of the private copy. */
    revision: string;
    manifest: Manifest;
    at: number;
    /** The user confirmed exactly this list of permissions. */
    approved: boolean;
    /** It was active at least once. */
    ran: boolean;
    contributions: Described[];
}
export interface Problem { code: string; message: string; at: number; revision?: string }
export interface Installed {
    id: string;
    source: Source;
    enabled: boolean;
    /** Load changes of the connected folder. Off after the user returned to an earlier version. */
    follow: boolean;
    active?: string;
    waiting?: string;
    versions: Version[];
    problem?: Problem;
}
export type SettingValue = string | number | boolean;
export interface State {
    extensions: Installed[];
    /** Copies that running work still uses. Sessions use the holder `session:<id>`. */
    holds: {holder: string; extension: string; revision: string}[];
    /** By extension or built-in module. Secrets are stored elsewhere. */
    settings: Record<string,Record<string,SettingValue>>;
}
export const versionOf = (extension: Installed, revision: string | undefined) => extension.versions.find(v => v.revision === revision);

/** The version whose permissions count as confirmed: the active one, or the last one confirmed before a failure. */
export const confirmed = (extension: Installed) => versionOf(extension,extension.active) ?? extension.versions.filter(v => v.approved).at(-1);
export function addedPermissions(extension: Installed, manifest: Manifest): Permission[] {
    const known = confirmed(extension)?.manifest.permissions ?? [];
    return manifest.permissions.filter(p => !known.includes(p));
}
/** A first install and a package file from elsewhere are always shown to the user before their code runs. */
export const needsReview = (extension: Installed, manifest: Manifest) =>
    !confirmed(extension) || extension.source.type === "file" || addedPermissions(extension,manifest).length > 0;

/** Copies nobody needs. Five versions that worked stay available for a return. */
export function disposable(extension: Installed, held: readonly string[]): string[] {
    const free = extension.versions.filter(v => ![extension.active,extension.waiting,...held].includes(v.revision)).sort((a,b) => b.at - a.at);
    return [...free.filter(v => v.ran).slice(5),...free.filter(v => !v.ran).slice(1)].map(v => v.revision);
}

/** Wait before the next start after a crash. Undefined: it failed too often, so the user decides. */
export function restartDelay(crashes: readonly number[], now: number, delays: readonly number[]): number | undefined {
    return delays[crashes.filter(at => now - at < 600000).length - 1];
}

export interface SettingDefinition { key: string; title: string; type: "text" | "number" | "boolean" | "choice" | "secret"; choices?: string[]; default?: SettingValue; description?: string }
export function checkSetting(definition: SettingDefinition, value: unknown): SettingValue {
    const {type,title,choices} = definition;
    const expected = type === "number" || type === "boolean" ? type : "string";
    if (typeof value !== expected || (typeof value === "number" && !Number.isFinite(value)) || (typeof value === "string" && value.length > 8000)
        || (type === "choice" && !choices?.includes(value as string))) throw new ExtensionError("setting-invalid",title + " 값을 확인하세요.");
    return value as SettingValue;
}
