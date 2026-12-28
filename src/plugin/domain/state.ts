import type { Described } from "./contributions.js";
import type { Permission, Provided } from "./kinds.js";
import type { Plugin } from "./plugin.js";
import type { SettingValue } from "./settings.js";

export type Source = {type: "folder"; path: string} | {type: "git"; url: string; ref?: string; commit: string} | {type: "file"; name: string};
export interface Version {
    /** Hash of all files. Also the name of the private copy. */
    revision: string;
    manifest: Plugin;
    at: number;
    /** The user confirmed what this version may do. */
    approved: boolean;
    /** It was active at least once. */
    ran: boolean;
    contributions: Described[];
    /** Where exactly these files came from, for example the commit. */
    source: Source;
    /** Private files of the source that did not get into the copy. */
    omitted: string[];
    /** Files in the copy whose names may stand for secret values. */
    doubtful: string[];
}
export interface Problem { code: string; message: string; at: number; revision?: string }
export interface Installed {
    id: string;
    /** Where to look for a new version. */
    source: Source;
    /** A container could write in the connected folder at some time. That stays so when its session is gone: nobody knows what it left there. */
    contained?: true;
    enabled: boolean;
    /** Where its skills, servers and views are offered. `main` works for all of CCC. */
    projects: "all" | string[];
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
export interface State {
    plugins: Installed[];
    /** Copies that running work still uses. Sessions use the holder `session:<id>`. */
    holds: {holder: string; plugin: string; revision: string}[];
    /** By plugin or built-in module. Secrets are stored elsewhere. */
    settings: Record<string,Record<string,SettingValue>>;
}
export const versionOf = (plugin: Installed, revision: string | undefined) => plugin.versions.find(v => v.revision === revision);

/** The content that was read from the source last, not one the user returned to. */
export const isLatest = (plugin: Installed, version: Version) => plugin.versions.every(v => v.at <= version.at);

/** The version whose permissions count as confirmed: the active one, or the last one confirmed before a failure. */
export const confirmed = (plugin: Installed) => versionOf(plugin,plugin.active) ?? plugin.versions.filter(v => v.approved).at(-1);
/** What a version may do that the confirmed one could not. `main` and `servers`: it runs code of that sort for the first time. */
export interface Added { permissions: Permission[]; provides: Provided[]; domains: string[]; main: boolean; servers: boolean }
export function added(plugin: Installed, manifest: Plugin): Added {
    const known = confirmed(plugin)?.manifest, news = <T>(now: readonly T[], before: readonly T[] = []) => now.filter(item => !before.includes(item));
    const runs = (p?: Plugin) => Object.keys(p?.servers ?? {}).length > 0;
    return {permissions:news(manifest.permissions,known?.permissions),provides:news(manifest.provides,known?.provides),domains:news(manifest.domains,known?.domains),
        main:manifest.main !== undefined && known?.main === undefined,servers:runs(manifest) && !runs(known)};
}
const isMore = ({permissions,provides,domains,main,servers}: Added) => main || servers || permissions.length + provides.length + domains.length > 0;
/** Whether the user has to see this version before its code runs. `contained`: a container can write in the connected folder, or could. */
export function needsReview(plugin: Installed, version: Version, contained = plugin.contained === true): boolean {
    const current = confirmed(plugin);
    if (!current) return true;
    // Code from elsewhere: looking for an update never runs one, also not an earlier version that came back.
    if (plugin.source.type !== "folder") return ![current.revision,plugin.wanted].includes(version.revision);
    // A connected folder is what the user works on. It is loaded with every saved change.
    // Unless what runs in a container could save them too. It would get out of there that way.
    // What already waits for the user goes on waiting, whatever changed around it.
    return !version.approved && (contained || plugin.waiting === version.revision || isMore(added(plugin,version.manifest)));
}
export interface FileChange { path: string; change: "added" | "changed" | "removed" }
export function changedFiles(before: readonly {path: string; sha256: string}[], after: readonly {path: string; sha256: string}[]): FileChange[] {
    const old = new Map(before.map(f => [f.path,f.sha256])), now = new Set(after.map(f => f.path));
    const added = after.filter(f => old.get(f.path) !== f.sha256).map((f): FileChange => ({path:f.path,change:old.has(f.path) ? "changed" : "added"}));
    const removed = before.filter(f => !now.has(f.path)).map((f): FileChange => ({path:f.path,change:"removed"}));
    return [...added,...removed].sort((a,b) => a.path < b.path ? -1 : 1);
}

/** Copies nobody needs. Five versions that worked stay available for a return. */
export function disposable(plugin: Installed, held: readonly string[]): string[] {
    const free = plugin.versions.filter(v => ![plugin.active,plugin.waiting,plugin.wanted,...held].includes(v.revision)).sort((a,b) => b.at - a.at);
    return [...free.filter(v => v.ran).slice(5),...free.filter(v => !v.ran).slice(1)].map(v => v.revision);
}

/** Wait before the next start after a crash. Undefined: it failed too often, so the user decides. */
export function restartDelay(crashes: readonly number[], now: number, delays: readonly number[]): number | undefined {
    return delays[crashes.filter(at => now - at < 600000).length - 1];
}
