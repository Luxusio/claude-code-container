import { existsSync, readdirSync } from "fs";
import { locksDir } from "./home-layout.js";
import { observeActiveSessionsForContainer } from "./session.js";

/** The sessions of this profile that may still run, in every project. */
export function liveSessionsOfProfile(name: string): string[] {
    const folder = locksDir();
    // <project>-<hash>--p--<profile>--<session>.lock
    const containers = (existsSync(folder) ? readdirSync(folder) : []).flatMap(file => {
        const prefix = file.endsWith(".lock") ? file.slice(0, file.lastIndexOf("--")) : "";
        return prefix.endsWith(`--p--${name}`) && /-[0-9a-f]{12}$/.test(prefix.slice(0, -`--p--${name}`.length)) ? [prefix] : [];
    });
    return [...new Set(containers)].flatMap(prefix => observeActiveSessionsForContainer(prefix));
}
