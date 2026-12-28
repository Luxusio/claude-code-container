import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { withSharedMutationLock, writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { cccHome, profileCodexDir, runDir } from "../../home-layout.js";
import { validateProfileName } from "../../home/application/profile-catalog.js";
import { ownedDirectory, readProfileJson } from "./private-file.js";
import { sameProcess } from "../../process/adapters/process-start.js";

// An earlier CCC moved the Codex login of a connected profile out of its folder and left a copy there that nobody could renew.
// This puts each login back, once. Then Codex keeps it itself, like every other login.

const folder = () => join(cccHome(),"server/account/logins");
const kept = (profile: string) => join(folder(),profile,"auth.json");
const own = (profile: string) => join(profileCodexDir(profile),"auth.json");

/** Profiles with such a login. The profile itself can be gone. */
export function earlierLogins(): string[] {
    try { return readdirSync(folder()).filter(validateProfileName); }
    catch { return []; }
}
/** A program that the earlier CCC started to renew this login. It outlives that CCC, and would write over the file or use its token up. */
function isRenewing(profile: string): boolean {
    let names: string[];
    try { names = readdirSync(join(runDir(),"logins")); }
    catch { return false; }
    return names.filter(name => /^codex-[a-f0-9]{64}-/.test(name) && name.slice(71) === profile + ".renewal").some(name => {
        try {
            const file = join(runDir(),"logins",name), [pid,,ended] = readFileSync(file,"utf8").split("\n"), {mtimeMs,birthtimeMs} = statSync(file);
            return /^[1-9]\d*$/.test(pid) && ended !== "ended" && sameProcess(Number(pid),birthtimeMs || mtimeMs);
        } catch { return false; }
    });
}
type CodexFile = {tokens?: {refresh_token?: unknown}} | undefined;
function refreshToken(file: string): unknown {
    try { return (readProfileJson(file) as CodexFile)?.tokens?.refresh_token; }
    catch { return undefined; }
}
/** False: not now. A sign-in that the profile has got since stays, and so does the earlier login, until the profile is removed. */
export function returnEarlierLogin(profile: string): boolean {
    if (!existsSync(kept(profile))) return true;
    if (!existsSync(profileCodexDir(profile)) || !ownedDirectory(join(folder(),profile)) || isRenewing(profile)) return false;
    return withSharedMutationLock(join(folder(),".return.lock"),() => {
        const token = refreshToken(kept(profile)), there = refreshToken(own(profile));
        // Nothing that could be used.
        if (!token) return true;
        // The copy of the earlier CCC has an empty one. The same one: an earlier return was interrupted.
        if (there && there !== token) return true;
        if (!there) {
            // A file without any login of this kind, for example with an API key, belongs to the user.
            if (existsSync(own(profile)) && there !== "") return true;
            writeJsonFileAtomically(own(profile),readProfileJson(kept(profile)));
        }
        dropEarlierLogin(profile);
        return true;
    },{waitMs:5000,staleMs:120000});
}
/** For a profile that is removed. */
export function dropEarlierLogin(profile: string) {
    if (validateProfileName(profile)) rmSync(join(folder(),profile),{recursive:true,force:true});
}
