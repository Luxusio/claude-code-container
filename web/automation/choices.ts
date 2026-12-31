import type { App } from "../app/contract";
import type { Choices } from "./model";

const runtimes: Record<string,string> = {claude:"Claude",codex:"Codex",antigravity:"Antigravity"};
export const noChoices: Choices = {checkouts:[],repositories:[],profiles:[],accounts:[]};

/** What the fields of a form offer. */
export function choicesFrom(app: App) {
    /** Shared by all forms and filled later: looking the logins up takes a while, and no form waits for it. */
    const accounts: Choices["accounts"] = [];
    const accountListeners = new Set<(accounts: Choices["accounts"]) => void>();
    let known = false, epoch = 0;
    return {
        async of(project?: string): Promise<Choices> {
            const found = await app.request<Choices>("automationChoices",project ? {project} : {}).catch(() => noChoices);
            return {...found,accounts};
        },
        forgetAccounts() { epoch++; known = false; },
        /** Says whether the accounts to offer changed. */
        async loadAccounts() {
            if (known) return false;
            const mine = ++epoch;
            known = true;
            const found = await app.request("accountList").catch(() => { if (mine === epoch) known = false; return undefined; });
            if (!found || mine !== epoch) return false;
            // The account has to belong to the profile of the step, so the profiles are part of the name.
            const profiles = (id: string) => found.profiles.filter(p => p.accounts.includes(id)).map(p => p.name).join(", ");
            const before = JSON.stringify(accounts);
            accounts.splice(0,accounts.length,...found.accounts.map(a => ({id:a.id,
                label:[a.alias,runtimes[a.runtime] ?? a.runtime,profiles(a.id)].filter(Boolean).join(" · ")})));
            const changed = JSON.stringify(accounts) !== before;
            if (changed) for (const listener of [...accountListeners]) listener([...accounts]);
            return changed;
        },
        onAccounts(listener: (accounts: Choices["accounts"]) => void) {
            accountListeners.add(listener);
            return () => { accountListeners.delete(listener); };
        },
    };
}
