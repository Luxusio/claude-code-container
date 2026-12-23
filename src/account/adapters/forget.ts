import { dropEarlierLogin, earlierLogins } from "../../credentials/adapters/earlier-login.js";
import { profileOf, withoutProfile, type Connections } from "../domain/index.js";
import { connectionStore, copiedStore } from "./store.js";

/** Throws if the state that a removal must change cannot be read. Ask before the folder of the profile is deleted. */
export function checkForgettable() {
    connectionStore.read();
    copiedStore.read();
}

function connected(state: Connections, name: string) {
    const {accounts,separate} = profileOf(state,name);
    return accounts.length > 0 || separate;
}
/** CCC still keeps something about this profile, also if its folder is gone. So a removal that was interrupted can be finished. */
export function remembersProfile(name: string): boolean {
    return earlierLogins().includes(name) || connected(connectionStore.read(),name) || Object.hasOwn(copiedStore.read(),name);
}

/** Drops what CCC keeps about a profile outside its folder. A later profile of that name must not inherit it. */
export function forgetProfile(name: string) {
    dropEarlierLogin(name);
    if (connected(connectionStore.read(),name)) connectionStore.update(state => { Object.assign(state,withoutProfile(state,name)); });
    if (copiedStore.read()[name]) copiedStore.update(all => { delete all[name]; });
}
