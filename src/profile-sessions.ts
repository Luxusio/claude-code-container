import { existsSync, readdirSync } from "fs";
import { locksDir } from "./home-layout.js";
import { readClaim } from "./environment/adapters/container.js";
import { keeper } from "./session/domain/session-claims.js";
import { observeActiveSessionsForContainer } from "./session.js";

/** What may still use this profile, in every project. `kept`: containers that the page keeps running. No session shows them. */
export function liveSessionsOfProfile(name: string): { sessions: string[]; kept: string[] } {
    const folder = locksDir();
    // <project>-<hash>--p--<profile>--<session>.lock
    const containers = (existsSync(folder) ? readdirSync(folder) : []).flatMap(file => {
        const prefix = file.endsWith(".lock") ? file.slice(0, file.lastIndexOf("--")) : "";
        return prefix.endsWith(`--p--${name}`) && /-[0-9a-f]{12}$/.test(prefix.slice(0, -`--p--${name}`.length)) ? [prefix] : [];
    });
    const live = [...new Set(containers)].flatMap(prefix => observeActiveSessionsForContainer(prefix).map(claim => ({ claim, own: readClaim(prefix, claim).tool === keeper })));
    const of = (own: boolean) => live.filter(entry => entry.own === own).map(entry => entry.claim);
    return { sessions: of(false), kept: of(true) };
}
