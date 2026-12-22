import { existsSync } from "node:fs";
import { keptProfiles } from "../../credentials/adapters/kept-login.js";
import { dropLogin, giveLogin } from "../../credentials/adapters/login.js";
import { profileCodexDir } from "../../home-layout.js";
import { profileOf, unusedSources, withoutProfile, type Connections } from "../domain/index.js";
import { connectionStore, copiedStore } from "./store.js";

/** Throws if the state that a removal must change cannot be read. Ask before the folder of the profile is deleted. */
export function checkForgettable() {
    connectionStore.read();
    copiedStore.read();
}

function connected(state: Connections, name: string) {
    const {accounts,separate} = profileOf(state,name);
    // As a source, "mac" is the login of this computer and not that of a profile with this name.
    const source = name !== "mac" && state.accounts.some(a => a.sources.includes(name));
    return accounts.length > 0 || separate || source;
}
/** CCC still keeps something about this profile, also if its folder is gone. So a removal that was interrupted can be finished. */
export function remembersProfile(name: string): boolean {
    return keptProfiles().includes(name) || connected(connectionStore.read(),name) || Object.hasOwn(copiedStore.read(),name);
}

/** Drops what CCC keeps about a profile outside its folder. A later profile of that name must not inherit it.
 *  Only this deletes a held login for good: a missing folder can come back. Throws while that login is being renewed. */
export function forgetProfile(name: string) {
    dropLogin(name);
    if (connected(connectionStore.read(),name)) connectionStore.update(state => {
        const rest = withoutProfile(state,name);
        // A login of another profile that only this one used goes back to its own place.
        for (const source of unusedSources(state,rest)) if (source !== name && existsSync(profileCodexDir(source))) try { giveLogin(source); } catch { /* The server does it at its next start. */ }
        Object.assign(state,rest);
    });
    if (copiedStore.read()[name]) copiedStore.update(all => { delete all[name]; });
}
