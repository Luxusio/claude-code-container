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
    /** Where exactly these files came from, for example the commit. */
    source?: Source;
    /** Private files of the source that did not get into the copy. */
    omitted?: string[];
    /** Files in the copy whose names may stand for secret values. */
    doubtful?: string[];
}
export interface Problem { code: string; message: string; at: number; revision?: string }
export interface Installed {
    id: string;
    /** Where to look for a new version. */
    source: Source;
    enabled: boolean;
    /** Load changes of the connected folder. Off after the user returned to an earlier version. */
    follow: boolean;
    active?: string;
    waiting?: string;
    /** Confirmed, but this server could not run it before a restart. The next one loads it. */
    wanted?: string;
    /** The user did not want this one. Only an explicit reload offers it again. */
    declined?: string;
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

/** The content that was read from the source last, not one the user returned to. */
export const isLatest = (extension: Installed, version: Version) => extension.versions.every(v => v.at <= version.at);

/** The version whose permissions count as confirmed: the active one, or the last one confirmed before a failure. */
export const confirmed = (extension: Installed) => versionOf(extension,extension.active) ?? extension.versions.filter(v => v.approved).at(-1);
export function addedPermissions(extension: Installed, manifest: Manifest): Permission[] {
    const known = confirmed(extension)?.manifest.permissions ?? [];
    return manifest.permissions.filter(p => !known.includes(p));
}
/** Whether the user has to see this version before its code runs. */
export function needsReview(extension: Installed, version: Version): boolean {
    const current = confirmed(extension);
    if (!current) return true;
    // Code from elsewhere: looking for an update never runs one, also not an earlier version that came back.
    if (extension.source.type !== "folder") return ![current.revision,extension.wanted].includes(version.revision);
    // A connected folder is what the user works on. It is loaded with every saved change.
    return !version.approved && addedPermissions(extension,version.manifest).length > 0;
}
export interface FileChange { path: string; change: "added" | "changed" | "removed" }
export function changedFiles(before: readonly {path: string; sha256: string}[], after: readonly {path: string; sha256: string}[]): FileChange[] {
    const old = new Map(before.map(f => [f.path,f.sha256])), now = new Set(after.map(f => f.path));
    const added = after.filter(f => old.get(f.path) !== f.sha256).map((f): FileChange => ({path:f.path,change:old.has(f.path) ? "changed" : "added"}));
    const removed = before.filter(f => !now.has(f.path)).map((f): FileChange => ({path:f.path,change:"removed"}));
    return [...added,...removed].sort((a,b) => a.path < b.path ? -1 : 1);
}

/** Copies nobody needs. Five versions that worked stay available for a return. */
export function disposable(extension: Installed, held: readonly string[]): string[] {
    const free = extension.versions.filter(v => ![extension.active,extension.waiting,extension.wanted,...held].includes(v.revision)).sort((a,b) => b.at - a.at);
    return [...free.filter(v => v.ran).slice(5),...free.filter(v => !v.ran).slice(1)].map(v => v.revision);
}

/** Wait before the next start after a crash. Undefined: it failed too often, so the user decides. */
export function restartDelay(crashes: readonly number[], now: number, delays: readonly number[]): number | undefined {
    return delays[crashes.filter(at => now - at < 600000).length - 1];
}

export interface SettingDefinition { key: string; title: string; type: "text" | "number" | "boolean" | "choice" | "secret"; choices?: string[]; default?: SettingValue; description?: string; address?: boolean }
/** Values of one version. A value saved for another meaning of the same key is not used, and a secret never becomes a plain value. */
export function settingValues(definitions: readonly SettingDefinition[], saved: Readonly<Record<string,unknown>>, secrets: Readonly<Record<string,string>>) {
    const fits = (definition: SettingDefinition, value: unknown) => { try { return value !== undefined && checkSetting(definition,value) === value; } catch { return false; } };
    return Object.fromEntries(definitions.flatMap(d => {
        const value = (d.type === "secret" ? [secrets[d.key]] : [saved[d.key],d.default]).find(v => fits(d,v));
        return value === undefined ? [] : [[d.key,value]];
    }));
}
export function checkSetting(definition: SettingDefinition, value: unknown): SettingValue {
    const {type,title,choices} = definition;
    const expected = type === "number" || type === "boolean" ? type : "string";
    if (typeof value !== expected || (typeof value === "number" && !Number.isFinite(value)) || (typeof value === "string" && value.length > 8000)
        || (type === "choice" && !choices?.includes(value as string))) throw new ExtensionError("setting-invalid",title + " 값을 확인하세요.");
    return value as SettingValue;
}
