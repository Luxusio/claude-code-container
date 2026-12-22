import { existsSync } from "node:fs";
import { giveLogin } from "../../credentials/adapters/login.js";
import { forgetLogin } from "../../credentials/adapters/kept-login.js";
import { profileCodexDir } from "../../home-layout.js";
import { profileOf, unusedSources, withoutProfile } from "../domain/index.js";
import { connectionStore, copiedStore } from "./store.js";

/** Throws if the state that a removal must change cannot be read. Ask before the folder of the profile is deleted. */
export function checkForgettable() {
    connectionStore.read();
    copiedStore.read();
}

/** Drops what CCC keeps about a profile outside its folder. A later profile of that name must not inherit it. */
export function forgetProfile(name: string) {
    forgetLogin(name);
    const {accounts,separate} = profileOf(connectionStore.read(),name);
    if (accounts.length || separate || connectionStore.read().accounts.some(a => a.sources.includes(name))) connectionStore.update(state => {
        const rest = withoutProfile(state,name);
        // A login of another profile that only this one used goes back to its own place.
        for (const source of unusedSources(state,rest)) if (source !== name && existsSync(profileCodexDir(source))) try { giveLogin(source); } catch { /* The server does it at its next start. */ }
        Object.assign(state,rest);
    });
    if (copiedStore.read()[name]) copiedStore.update(all => { delete all[name]; });
}
