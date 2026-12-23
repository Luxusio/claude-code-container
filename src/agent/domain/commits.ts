/** What agents are told about saving their work, with their prompts. CCC itself never commits. A session that hears nothing keeps the habits of its CLI. */
const rule = "The user has turned on automatic commits in CCC. If this folder is in a Git repository, commit your own work locally each time you finish a unit of it, "
    + "without asking, so that the user can review it commit by commit. Look at git status before your first edit: changes that are there already belong to the user or to another session. "
    + "Commit only what you changed, by naming the paths (git commit -m ... -- <paths>), never with git add -A or git commit -a. If a file also holds changes of others, commit only your parts of it, "
    + "or leave it uncommitted and say so. Never push, amend, rebase, switch branches, skip hooks or set a Git identity for this. Do not commit secrets or while a merge or rebase is going on. "
    + "If the user or the instructions of the project say otherwise about commits, follow them.";
const reminder = "CCC: automatic commits are on. Commit each finished unit of your own work locally, only the paths you changed, and never push.";
const ended = "The user has turned off automatic commits in CCC. From now on commit only when the user asks.";

/** One per coordinator. The whole rule goes out with the first prompt of a conversation, then one line, which also outlives a summary of the conversation. */
export function commitRule(enabled: () => boolean) {
    const told = new Set<string>(), conversations = new Map<string,string>();
    return {
        /** For the next prompt of a session. "" if there is nothing to say. */
        text(session: string) {
            const known = told.has(session);
            if (!enabled()) {
                told.delete(session);
                return known ? ended : "";
            }
            told.add(session);
            return known ? reminder : rule;
        },
        /** The CLI shows another conversation, which has not heard the rule. The first one is reported together with its first prompt. */
        conversation(session: string, id: string) {
            const before = conversations.get(session);
            conversations.set(session,id);
            if (before !== undefined && before !== id) told.delete(session);
        },
    };
}
/** Room that a prompt keeps for it. */
export const longestCommitRule = rule.length + 1;
