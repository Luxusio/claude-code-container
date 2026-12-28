/** What agents are told about saving their work, with their prompts. CCC itself never commits. A session that hears nothing keeps the habits of its CLI. */
const rule = "The user has turned on automatic commits in CCC. If this folder is in a Git repository, commit your own work locally each time you finish a unit of it, "
    + "without asking, so that the user can review it commit by commit. Look at git status before your first edit: changes that are there already belong to the user or to another session. "
    + "Commit only what you changed, by naming the paths (git commit -m ... -- <paths>), never with git add -A or git commit -a. If a file also holds changes of others, commit only your parts of it, "
    + "or leave it uncommitted and say so. Never push, amend, rebase, switch branches, skip hooks or set a Git identity for this. Do not commit secrets or while a merge or rebase is going on. "
    + "If the user or the instructions of the project say otherwise about commits, follow them.";
const reminder = "CCC: automatic commits are on. Commit each finished unit of your own work locally, only the paths you changed, and never push.";
const ended = "The user has turned off automatic commits in CCC. From now on commit only when the user asks.";

/** Whether a conversation of a session hears something for the first time. */
export function firstTime() {
    const told = new Set<string>(), conversations = new Map<string,string>();
    return {
        first(session: string) {
            const fresh = !told.has(session);
            told.add(session);
            return fresh;
        },
        forget:(session: string) => told.delete(session),
        /** The CLI shows another conversation, which has heard nothing. The first one is reported together with its first prompt. */
        conversation(session: string, id: string) {
            const before = conversations.get(session);
            conversations.set(session,id);
            if (before !== undefined && before !== id) told.delete(session);
        },
    };
}
/** One per coordinator. The whole rule goes out with the first prompt of a conversation, then one line, which also outlives a summary of the conversation. */
/** Sessions that know the rule, with the conversation in which they heard it, "" while that is not known. Kept, because an agent goes on with it after CCC
 *  has started again or the conversation was opened in another session. */
export type SavedCommitRule = Record<string,string>;
const longest = 300;
export function commitRule(enabled: () => boolean, saved: SavedCommitRule = {}) {
    const heard = new Map(Object.entries(saved)), shows = new Map([...heard].filter(([,id]) => id));
    return {
        /** For the next prompt of a session. "" if there is nothing to say. */
        text(session: string) {
            if (!enabled()) return heard.delete(session) ? ended : "";
            const isNew = !heard.has(session);
            if (isNew) heard.set(session,shows.get(session) ?? "");
            for (const old of [...heard.keys()].slice(0,-longest)) heard.delete(old);
            return isNew ? rule : reminder;
        },
        conversation(session: string, id: string) {
            const before = shows.get(session), isKnown = [...heard].some(([other,of]) => other !== session && of === id);
            shows.set(session,id);
            for (const old of [...shows.keys()].slice(0,-longest)) shows.delete(old);
            // The first one is reported together with its first prompt. Another one has heard nothing, unless it did in an earlier session.
            if (isKnown || heard.has(session) && (before === undefined || before === id)) heard.set(session,id);
            else heard.delete(session);
            for (const [other,of] of [...heard]) if (other !== session && of === id) heard.delete(other);
        },
        saved:(): SavedCommitRule => Object.fromEntries(heard),
    };
}
/** Room that a prompt keeps for it. */
export const longestCommitRule = rule.length + 1;
