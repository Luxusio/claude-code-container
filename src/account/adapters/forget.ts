import { forgetLogin } from "../../credentials/adapters/kept-login.js";
import { profileOf, withoutProfile } from "../domain/index.js";
import { connectionStore, copiedStore } from "./store.js";

/** Drops what CCC keeps about a profile outside its folder. A later profile of that name must not inherit it. */
export function forgetProfile(name: string) {
    forgetLogin(name);
    const {accounts,separate} = profileOf(connectionStore.read(),name);
    if (accounts.length || separate || connectionStore.read().accounts.some(a => a.sources.includes(name))) connectionStore.update(state => { Object.assign(state,withoutProfile(state,name)); });
    if (copiedStore.read()[name]) copiedStore.update(all => { delete all[name]; });
}
