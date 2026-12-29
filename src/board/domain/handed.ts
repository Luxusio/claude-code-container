const rule = "Before you begin, add a task for this work with task_add. When it is done, report it with task_update: result and evidence. If only the user can help, set it to blocked with the reason.)";
/** Goes with work that a conversation gives away. Without a report nobody could tell the user that it is done. */
export const howToReport = {
    main:"\n\n(From the main conversation of this project in CCC. " + rule,
    assistant:"\n\n(From the user's main agent in CCC. " + rule,
};
/** Goes with a question to several AIs, the same for each of them. */
export const askRule = "\n\n(CCC asks several AIs the same, each on its own. Answer here, completely and from your own judgment. You may read the project, but change no files and start no work.)";
/** The words without what CCC adds for the agent. `from`: who gave the work away. Undefined: these are words of the user. */
export function orderIn(said: string): {text: string; from?: keyof typeof howToReport} {
    for (const from of ["main","assistant"] as const) if (said.includes(howToReport[from])) return {text:said.replace(howToReport[from],""),from};
    return {text:said.replace(askRule,"")};
}
