import { dropEarlierLogin, earlierLogins } from "../../credentials/adapters/earlier-login.js";
import { withoutProfile, type Connections } from "../domain/index.js";
import { loginPlaces } from "../../credentials/adapters/login.js";
import { forgetToolFolders } from "../../credentials/adapters/tool-folders.js";
import { connectionStore, copiedStore, reportedUsageStore } from "./store.js";

/** Throws if the state that a removal must change cannot be read. Ask before the folder of the profile is deleted. */
export function checkForgettable() {
    connectionStore.read();
    copiedStore.read();
}

/** Also a record in which nothing is set any more. For a new profile it would count as the user's choice. */
const recorded = (state: Connections, name: string) => state.profiles.some(p => p.name === name);
/** CCC still keeps something about this profile, also if its folder is gone. So a removal that was interrupted can be finished. */
export function remembersProfile(name: string): boolean {
    return earlierLogins().includes(name) || recorded(connectionStore.read(),name) || Object.hasOwn(copiedStore.read(),name);
}

/** What a CLI told about a login that is gone. The next login at the same place can be another account. */
export function dropUsage(...identities: string[]) {
    const known = reportedUsageStore.read();
    if (identities.some(i => Object.hasOwn(known,i))) reportedUsageStore.update(all => { for (const i of identities) delete all[i]; });
}

/** Drops what CCC keeps about a profile outside its folder. A later profile of that name must not inherit it. */
export function forgetProfile(name: string) {
    dropEarlierLogin(name);
    forgetToolFolders(name);
    if (recorded(connectionStore.read(),name)) connectionStore.update(state => { Object.assign(state,withoutProfile(state,name)); });
    if (Object.hasOwn(copiedStore.read(),name)) copiedStore.update(all => { delete all[name]; });
    dropUsage(...loginPlaces(name));
}
