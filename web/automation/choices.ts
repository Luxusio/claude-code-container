import type { App } from "../app/contract";
import type { Choices } from "./model";

const runtimes: Record<string,string> = {claude:"Claude",codex:"Codex",antigravity:"Antigravity"};
export const noChoices: Choices = {checkouts:[],repositories:[],profiles:[],accounts:[]};
interface Accounts { accounts: {id: string; runtime: string; alias: string}[]; profiles: {name: string; accounts: string[]}[] }

/** What the fields of a form offer. */
export function choicesFrom(app: App) {
    /** Shared by all forms and filled later: looking the logins up takes a while, and no form waits for it. */
    const accounts: Choices["accounts"] = [];
    let known = false;
    return {
        async of(project?: string): Promise<Choices> {
            const found = project ? await app.request<Choices>("automationChoices",{project}).catch(() => noChoices) : noChoices;
            return {...found,accounts};
        },
        forgetAccounts() { known = false; },
        /** Says whether there are accounts to offer that were not known before. */
        async loadAccounts() {
            if (known) return false;
            known = true;
            const found = await app.request<Accounts>("accountList").catch(() => { known = false; return undefined; });
            if (!found) return false;
            // The account has to belong to the profile of the step, so the profiles are part of the name.
            const profiles = (id: string) => found.profiles.filter(p => p.accounts.includes(id)).map(p => p.name).join(", ");
            accounts.splice(0,accounts.length,...found.accounts.map(a => ({id:a.id,
                label:[a.alias,runtimes[a.runtime] ?? a.runtime,profiles(a.id)].filter(Boolean).join(" · ")})));
            return accounts.length > 0;
        },
    };
}
